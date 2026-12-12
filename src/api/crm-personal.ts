import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Config } from '../config.js'
import { collection, transaction, type Database } from '../db.js'
import { settleCredits } from '../credit-settlement.js'
import { widgetKeySettings } from '../widget-access.js'
import { publishJobEvent } from '../job-events.js'
import { encodeOwnConnection, ownApiKeySchema, ownBaseUrlSchema, ownModelSchema } from '../own-connection.js'
import { normalizeArticleFields } from '../worker/provider.js'
import { listModelsForCustomer } from './catalog.js'
import { customerScope } from './crm-session.js'
import { ApiError, idSchema, notFound, timestampSchema } from './errors.js'
import { pageOf, readCursor } from './public.js'
import { usage } from './quota.js'

const connectionFields = z.object({ base_url: ownBaseUrlSchema, api_key: ownApiKeySchema, model: ownModelSchema }).strict()
const jobQuery = z.object({
  website_id: idSchema.optional(), cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(12),
}).strict()
const jobFields = {
  _id: 1, site_id: 1, status: 1, mode: 1, key_mode: 1, quota_mode: 1, keyword: 1, model: 1,
  created_at: 1, scheduled_at: 1, publish_at: 1, publication_canceled_at: 1, writing_stage: 1,
}

function owner(request: FastifyRequest) {
  const id = customerScope(request)
  if (!id) throw new ApiError(403, 'customer_required', 'Chức năng dành cho tài khoản khách hàng cá nhân.')
  return id
}

// Only include the customer's writing data. Never serialize a raw job, AI
// attempt, pricing record, encrypted connection or webhook credentials.
async function personalRows(db: Database, customerId: string, rows: Record<string, any>[]) {
  const creditJobs = rows.filter(row => row.quota_mode === 'credits').map(row => row._id)
  const [charges, sites, deliveries] = await Promise.all([
    creditJobs.length ? collection(db, 'quota_reservations').find({ customer_id: customerId, job_id: { $in: creditJobs } },
      { projection: { job_id: 1, amount: 1, pending_cost: 1, status: 1 } }).toArray() : [],
    collection(db, 'sites').find({ customer_id: customerId, _id: { $in: rows.map(row => row.site_id) } },
      { projection: { name: 1 } }).toArray(),
    collection(db, 'webhook_deliveries').find({ job_id: { $in: rows.map(row => row._id) }, event: 'article.ready' },
      { projection: { job_id: 1, site_id: 1, status: 1, id_post: 1, attempt_count: 1 } }).toArray(),
  ])
  const costs = new Map(charges.map(row => [row.job_id, row] as const))
  const names = new Map(sites.map(site => [site._id, site.name]))
  const sent = new Map(deliveries.map(item => [item.job_id, item]))
  // Manual resend resets attempt_count, but never erases the delivery history.
  const pending = deliveries.filter(item => item.status === 'pending' && item.attempt_count === 0).map(item => item._id)
  const attempted = new Set(pending.length
    ? await collection(db, 'webhook_attempts').distinct('delivery_id', { delivery_id: { $in: pending } })
    : [])
  return rows.map(row => {
    const delivery = sent.get(row._id)
    const cost = costs.get(row._id)
    const awaitingSend = row.status === 'ready' && delivery?.status === 'pending' && delivery.attempt_count === 0 && !attempted.has(delivery._id)
    const preparing = Boolean(row.publish_at) && (['queued', 'writing'].includes(row.status) || awaitingSend)
    return {
      ...(cost ? { quota_mode: 'credits', credit_amount: cost.amount, credit_status: cost.pending_cost ? 'pending' : cost.status } : {}),
      id: row._id, keyword: row.keyword, model: row.model, website_name: names.get(row.site_id),
      website_id: row.site_id, status: row.status, writing_stage: row.writing_stage,
      mode: row.mode, key_mode: row.key_mode, created_at: row.created_at,
      scheduled_at: row.scheduled_at, publish_at: row.publish_at,
      delivery_status: row.publication_canceled_at ? 'canceled' : delivery?.status, id_post: delivery?.id_post,
      can_cancel: row.mode === 'scheduled' && !row.publication_canceled_at && (row.status === 'scheduled' || preparing),
    }
  })
}

export function registerPersonal(app: FastifyInstance, db: Database, config: Config) {
  app.get('/personal/plan', async request => {
    const customerId = owner(request)
    const { at } = z.object({ at: timestampSchema.optional() }).strict().parse(request.query)
    const when = at ? new Date(at) : new Date()
    const customer = await collection(db, 'customers').findOne({ _id: customerId }, { projection: {
      key_mode: 1, quota_mode: 1, credit_value_vnd: 1, allowed_models: 1, starts_at: 1, ends_at: 1, daily_limit: 1, monthly_limit: 1, max_length: 1,
      'personal_ai.id': 1, 'personal_ai.base_url': 1, 'personal_ai.model': 1,
    } })
    if (!customer) throw notFound()
    const pkg = { ...customer, id: customerId }
    const [quota, models] = await Promise.all([
      usage(db, pkg, when),
      customer.key_mode === 'service' ? listModelsForCustomer(db, config, pkg) : [],
    ])
    const connection = customer.personal_ai
    return {
      ...quota, at: when,
      models: models.map(item => ({ model: item.model, display_name: item.display_name, credit_hold: item.credit_hold, credit_holds: item.credit_holds, provider: item.provider_display_name ?? item.provider })),
      connection: connection ? { id: connection.id, base_url: connection.base_url, model: connection.model } : null,
    }
  })

  app.put('/personal/connection', { bodyLimit: 8 * 1024 }, async (request, reply) => {
    const customerId = owner(request)
    const { base_url, api_key, model } = connectionFields.parse(request.body)
    const saved = await collection(db, 'customers').updateOne({ _id: customerId, 'login.enabled': true }, {
      $set: { personal_ai: { id: randomUUID(), base_url, model, encrypted_key: encodeOwnConnection(api_key, base_url, config.encryptionKey) } },
    })
    if (!saved.matchedCount) throw notFound()
    return reply.code(204).send()
  })

  app.delete('/personal/connection', async (request, reply) => {
    const customerId = owner(request)
    await collection(db, 'customers').updateOne({ _id: customerId }, { $unset: { personal_ai: '' } })
    return reply.code(204).send()
  })

  app.put('/personal/websites/:id/widget-key', async (request, reply) => {
    const customerId = owner(request)
    const { id } = z.object({ id: idSchema }).parse(request.params)
    const { enabled, revision } = z.object({ enabled: z.boolean(), revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(request.body)
    await transaction(db, async source => {
      const session = source.session
      const sites = collection(source, 'sites')
      const filter = { _id: id, customer_id: customerId }
      const site = await sites.findOne(filter, { session })
      if (!site) throw notFound()
      const customer = await collection(source, 'customers').findOne({ _id: customerId }, {
        session, projection: { 'login.enabled': 1, 'personal_ai.id': 1, 'personal_ai.model': 1 },
      })
      if (!customer || widgetKeySettings(site, customer)?.revision !== revision) {
        throw new ApiError(409, 'connection_changed', 'Kết nối đã thay đổi. Tải lại website để xác nhận quyền dùng key.')
      }
      if (enabled && (!site.token_hash || !site.signing_public_key)) {
        throw new ApiError(409, 'widget_setup_required', 'Cấp token và đăng ký khóa ký máy chủ trước khi bật key cho widget.')
      }
      await sites.updateOne(filter, enabled ? {
        $set: { widget_key: { id: randomUUID(), connection_id: customer.personal_ai.id }, updated_at: new Date() },
      } : { $unset: { widget_key: '' }, $set: { updated_at: new Date() } }, { session })
    })
    return reply.code(204).send()
  })

  app.get('/personal/jobs', async request => {
    const customerId = owner(request)
    const { website_id, cursor, limit } = jobQuery.parse(request.query)
    const [time, id] = readCursor(cursor)
    const rows = await collection(db, 'jobs').find({
      customer_id: customerId, ...(website_id ? { site_id: website_id } : {}),
      ...(time ? { $or: [{ created_at: { $lt: new Date(time) } }, { created_at: new Date(time), _id: { $lt: id } }] } : {}),
    }, { projection: jobFields }).sort({ created_at: -1, _id: -1 }).limit(limit + 1).toArray()
    const jobs = await personalRows(db, customerId, rows)
    return pageOf(jobs.map(row => ({ ...row, cursor_at: row.created_at.toISOString(), cursor_id: row.id })), limit)
  })

  app.get('/personal/jobs/:id', async request => {
    const customerId = owner(request)
    const { id } = z.object({ id: idSchema }).parse(request.params)
    const job = await collection(db, 'jobs').findOne({ _id: id, customer_id: customerId }, {
      projection: { ...jobFields, result: 1, error_message: 1 },
    })
    if (!job) throw notFound()
    const [row] = await personalRows(db, customerId, [job])
    return { ...row, error_message: job.error_message,
      article: job.status === 'ready' && job.result?.[0] ? normalizeArticleFields(job.result[0]) : null }
  })

  app.delete('/personal/schedules/:id', async (request, reply) => {
    const customerId = owner(request)
    const { id } = z.object({ id: idSchema }).parse(request.params)
    const changed = () => new ApiError(409, 'schedule_not_editable', 'Lịch đã được xử lý. Hãy tải lại để xem trạng thái mới.')
    await transaction(db, async source => {
      const options = { session: source.session }
      const jobs = collection(source, 'jobs')
      const filter = { _id: id, customer_id: customerId, mode: 'scheduled' }
      const job = await jobs.findOne(filter, options)
      if (!job) throw notFound()
      if (job.status === 'canceled' || job.publication_canceled_at) return
      const now = new Date()
      if (job.status === 'scheduled' || (job.publish_at && job.status === 'queued')) {
        const canceled = await jobs.updateOne({ ...filter, status: job.status }, {
          $set: { status: 'canceled', encrypted_key: null, updated_at: now }, $inc: { version: 1 },
        }, options)
        if (!canceled.matchedCount) throw changed()
        if (job.quota_mode === 'credits') {
          await settleCredits(source, customerId, id, { failed: true })
          return
        }
        await collection(source, 'quota_reservations').updateOne({
          customer_id: customerId, job_id: id, status: 'reserved',
        }, { $set: { status: 'released' } }, options)
        return
      }
      // After writing starts, keep the article and its usage. Suppress delivery
      // only if the worker has never sent it, taking the same write locks.
      if (!job.publish_at || !['writing', 'ready'].includes(job.status)) throw changed()
      const updated = await jobs.updateOne({ ...filter, status: job.status }, {
        $set: { publication_canceled_at: now, updated_at: now }, $inc: { version: 1 },
      }, options)
      if (!updated.matchedCount) throw changed()
      if (job.status === 'ready') {
        const removed = await collection(source, 'webhook_deliveries').findOneAndDelete({
          job_id: id, site_id: job.site_id, event: 'article.ready', status: 'pending', attempt_count: 0,
        }, options)
        if (!removed || await collection(source, 'webhook_attempts').findOne({ delivery_id: removed._id }, options)) throw changed()
      }
    })
    publishJobEvent(db, { type: 'job.updated', job_id: id })
    return reply.code(204).send()
  })
}
