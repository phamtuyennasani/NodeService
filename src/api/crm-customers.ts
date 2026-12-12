import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Config } from '../config.js'
import { collection, sessionOf, transaction, type Database, type MongoSource } from '../db.js'
import { digest, issueToken, seal } from '../security.js'
import { validateWebhookUrl } from '../worker/webhook.js'
import { assertAvailableModels, listModelsForCustomer, modelIdSchema } from './catalog.js'
import { ApiError, articleLengthSchema, idSchema, moneySchema, notFound, periodSchema, quantitySchema, timestampSchema } from './errors.js'
import { pageOf, readCursor } from './public.js'
import { packageOf, usage, type Package } from './quota.js'
import { settleCredits } from '../credit-settlement.js'
import { ContentCatalogError, syncSiteContentCatalog, validateContentCatalogUrl, type CatalogSyncOptions } from '../site-content-pull.js'
import { normalizeSitePublicKey, siteProofRequired } from '../site-proof.js'
import { writePartnerSiteRoute, deletePartnerSiteRoute } from '../workspaces.js'
import { widgetKeySettings, type WidgetKeyGrant } from '../widget-access.js'
import { customerScope } from './crm-session.js'
import { loginFields, loginSummary, prepareLogin, removeLogin, saveLogin, type CustomerLogin } from './customer-login.js'

const nullableString = (max: number) => z.string().trim().max(max).nullable().optional()
const customerFields = z.object({ login: loginFields.optional(), name: z.string().trim().min(1).max(160), email: nullableString(320), phone: nullableString(80), notes: nullableString(4000), key_mode: z.enum(['own', 'service']).optional(), quota_mode: z.enum(['articles', 'credits']).optional(), credit_value_vnd: z.number().int().positive().max(1_000_000).nullable().optional(), daily_limit: z.number().int().nonnegative().max(1_000_000_000).nullable().optional(), monthly_limit: z.number().int().nonnegative().max(1_000_000_000).nullable().optional(), allowed_models: z.array(modelIdSchema).max(100).nullable().optional(), max_length: quantitySchema.nullable().optional(), active_from: timestampSchema.nullable().optional(), active_until: timestampSchema.nullable().optional() }).strict()
const websiteFields = z.object({ customer_id: idSchema, name: z.string().trim().min(1).max(160), domain: z.string().trim().min(1).max(253), webhook_url: nullableString(2048), content_catalog_url: z.string().trim().max(2048).nullable().optional() }).strict()
const listQuery = z.object({ q: z.string().trim().max(160).optional(), cursor: z.string().max(2048).optional(), id: idSchema.optional(), limit: z.coerce.number().int().min(1).max(500).default(250), customer_id: idSchema.optional() })
const idParams = z.object({ id: idSchema }); const nameCursor = z.string().min(1).max(160)
type CustomerDoc = Package & { personal_ai?: { id: string, model: string }, login?: CustomerLogin, _id: string, name: string, email: string | null, phone: string | null, notes: string | null, starts_at: Date | null, ends_at: Date | null, created_at: Date, updated_at: Date }
type SiteDoc = { widget_key?: WidgetKeyGrant, _id: string, customer_id: string, name: string, domain: string, webhook_url: string | null, proof_required?: boolean, signing_public_key?: string | null, content_catalog_url?: string | null, content_catalog_checked_at?: Date | null, site_content_synced_at?: Date | null, content_catalog_error?: string | null, content_catalog_count?: number, webhook_secret: string | null, token_hash?: string | null, token_prefix?: string | null, last_used_at?: Date | null, created_at: Date, updated_at: Date }
function normalizeDomain(domain: string) { try { const parsed = new URL(domain.includes('://') ? domain : 'https://' + domain); if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash || !parsed.hostname) throw new Error(); return parsed.host } catch { throw new ApiError(400, 'invalid_domain', 'Vui lòng nhập tên miền hoặc địa chỉ gốc của website.') } }
async function customerArguments(source: MongoSource, fields: z.infer<typeof customerFields>, existing?: CustomerDoc) {
  const personal = Boolean(existing?.login || fields.login)
  const from = fields.active_from ? new Date(fields.active_from) : null
  const until = fields.active_until ? new Date(fields.active_until) : null
  if (from && until && from >= until) throw new ApiError(400, 'invalid_package_period', 'Ngày hết hạn phải sau ngày bắt đầu gói.')

  const keyMode = fields.key_mode ?? 'own'
  const credits = keyMode === 'service' && fields.quota_mode === 'credits'
  const models = keyMode === 'service' && !credits ? [...new Set(fields.allowed_models ?? [])] : []
  const daily = fields.daily_limit ?? (personal || credits ? fields.monthly_limit : null)
  if (keyMode === 'service' && (daily == null || fields.monthly_limit == null || (!credits && !models.length))) {
    throw new ApiError(400, 'package_incomplete', credits ? 'Nhập số Credit mỗi tháng.' : 'Gói dịch vụ cần hạn mức ngày, hạn mức tháng và ít nhất một model.')
  }
  if (keyMode === 'service' && !credits && (Number(daily) > 1_000_000 || Number(fields.monthly_limit) > 1_000_000)) {
    throw new ApiError(400, 'invalid_article_limit', 'Hạn mức theo bài tối đa 1.000.000 bài.')
  }
  const terms: Omit<Package, 'id'> = {
    quota_mode: credits ? 'credits' : 'articles', credit_value_vnd: credits ? fields.credit_value_vnd ?? 1 : null,
    key_mode: keyMode, daily_limit: daily ?? null, monthly_limit: fields.monthly_limit ?? null,
    allowed_models: models, max_length: fields.max_length ?? null, starts_at: from, ends_at: until,
  }
  // The login form resubmits the full package. A retired model must not
  // prevent revoking access or resetting a password on an unchanged package.
  const unchanged = existing?.login && fields.login && isDeepStrictEqual(packageOf(existing), { id: existing._id, ...terms })
  if (!unchanged) {
    if ((personal || credits) && keyMode === 'service' && terms.max_length != null && terms.max_length < articleLengthSchema.minValue!) {
      throw new ApiError(400, 'invalid_package_length', `Độ dài tối đa của gói phải từ ${articleLengthSchema.minValue} từ.`)
    }
    await assertAvailableModels(source, models)
  }
  return { name: fields.name, email: fields.email ?? null, phone: fields.phone ?? null, notes: fields.notes ?? null, ...terms }
}
async function websiteArguments(fields: z.infer<typeof websiteFields>, config: Config) {
  const domain = normalizeDomain(fields.domain)
  const webhook_url = fields.webhook_url || null
  if (webhook_url) {
    try { validateWebhookUrl(webhook_url, config.allowLocalWebhooks) } catch { throw new ApiError(400, 'invalid_webhook_url', 'URL nhận bài không hợp lệ hoặc không thể truy cập.') }
  }
  const catalogUrl = fields.content_catalog_url?.trim() || null
  let content_catalog_url: string | null = null
  if (catalogUrl) {
    try { content_catalog_url = validateContentCatalogUrl(catalogUrl, domain).toString() }
    catch { throw new ApiError(400, 'invalid_content_catalog_url', 'URL danh mục cần là HTTPS thuộc đúng tên miền website, không có tài khoản hoặc fragment.') }
  }
  return { customer_id: fields.customer_id, name: fields.name, domain, webhook_url, content_catalog_url }
}

function siteFilter(request: FastifyRequest, id?: string, customerId?: string) {
  const owner = customerScope(request)
  if (owner && customerId && customerId !== owner) throw notFound()
  return { ...(id ? { _id: id } : {}), ...(owner || customerId ? { customer_id: owner ?? customerId } : {}) }
}

export function registerCustomers(app: FastifyInstance, db: Database, config: Config, catalogDependencies: Pick<CatalogSyncOptions, 'fetchCatalog'> = {}) {
  app.get('/customers', async request => { const { q, limit, cursor, id } = listQuery.parse(request.query); const [name, cursorId] = readCursor(cursor, nameCursor); const customers = await collection<CustomerDoc>(db, 'customers').find(id ? { _id: id } : {}).sort({ name: 1, _id: 1 }).toArray(); const rows: any[] = []; for (const customer of customers) { if (q && !`${customer.name} ${customer.email ?? ''} ${customer.phone ?? ''} ${customer._id}`.toLowerCase().includes(q.toLowerCase())) continue; if (name && (customer.name < name || (customer.name === name && customer._id <= cursorId!))) continue; const websiteCount = await collection(db, 'sites').countDocuments({ customer_id: customer._id }); const articleCount = await collection(db, 'jobs').countDocuments({ customer_id: customer._id, status: 'ready' }); rows.push({ id: customer._id, login: loginSummary(customer.login), name: customer.name, email: customer.email, phone: customer.phone, notes: customer.notes, key_mode: customer.key_mode, quota_mode: customer.quota_mode ?? 'articles', credit_value_vnd: customer.credit_value_vnd ?? null, daily_limit: customer.daily_limit, monthly_limit: customer.monthly_limit, allowed_models: customer.allowed_models ?? [], max_length: customer.max_length, active_from: customer.starts_at, active_until: customer.ends_at, created_at: customer.created_at, website_count: websiteCount, article_count: articleCount, cursor_at: customer.name, cursor_id: customer._id }); if (rows.length >= limit + 1) break } return pageOf(rows, limit) })
  app.post('/customers', async (request, reply) => {
    const fields = customerFields.parse(request.body)
    const values = await customerArguments(db, fields)
    const now = new Date()
    const id = randomUUID()
    const doc = { _id: id, ...values, created_at: now, updated_at: now }
    const credentials = await prepareLogin(fields.login)
    const login = credentials ? await transaction(db, async client => {
      const linked = await saveLogin(client, id, values, credentials)
      await collection(client, 'customers').insertOne({ ...doc, login: linked }, { session: client.session })
      return linked
    }) : undefined
    if (!credentials) await collection(db, 'customers').insertOne(doc)
    return reply.code(201).send({ id, ...values, login: loginSummary(login), active_from: values.starts_at,
      active_until: values.ends_at, created_at: now, website_count: 0, article_count: 0 })
  })
  app.patch('/customers/:id', async request => {
    const { id } = idParams.parse(request.params)
    const patch = customerFields.partial().parse(request.body)
    const credentials = await prepareLogin(patch.login)
    return transaction(db, async client => {
      const session = sessionOf(client)
      const existing = await collection<CustomerDoc>(client, 'customers').findOne({ _id: id }, { session })
      if (!existing) throw notFound()
      const personal = Boolean(existing.login || credentials)
      const values = { name: existing.name, email: existing.email, phone: existing.phone, notes: existing.notes,
        quota_mode: existing.quota_mode, credit_value_vnd: existing.credit_value_vnd,
        key_mode: existing.key_mode, daily_limit: existing.daily_limit, monthly_limit: existing.monthly_limit,
        allowed_models: existing.allowed_models, max_length: existing.max_length,
        active_from: existing.starts_at?.toISOString() ?? null, active_until: existing.ends_at?.toISOString() ?? null, ...patch }
      if (values.key_mode === 'service' && (values.quota_mode ?? 'articles') !== (existing.quota_mode ?? 'articles')) {
        if (patch.monthly_limit == null) throw new ApiError(400, 'package_incomplete', 'Nhập hạn mức tháng cho loại gói mới.')
        if (patch.daily_limit === undefined) values.daily_limit = patch.monthly_limit
      }
      if ((personal || values.quota_mode === 'credits') && patch.monthly_limit !== undefined && patch.daily_limit === undefined &&
          existing.daily_limit === existing.monthly_limit) values.daily_limit = patch.monthly_limit
      const args = await customerArguments(client, values, existing)
      const login = await saveLogin(client, id, args, credentials, existing.login)
      await collection(client, 'customers').updateOne({ _id: id }, {
        $set: { ...args, ...(login ? { login } : {}), updated_at: new Date() },
      }, { session })
      const websiteCount = await collection(client, 'sites').countDocuments({ customer_id: id }, { session })
      const articleCount = await collection(client, 'jobs').countDocuments({ customer_id: id, status: 'ready' }, { session })
      return { id, ...args, login: loginSummary(login), active_from: args.starts_at, active_until: args.ends_at,
        created_at: existing.created_at, website_count: websiteCount, article_count: articleCount }
    })
  })
  app.delete('/customers/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params)
    await transaction(db, async client => {
      const session = sessionOf(client)
      const existing = await collection<CustomerDoc>(client, 'customers').findOne({ _id: id }, { session })
      if (!existing) throw notFound()
      const website = await collection(client, 'sites').findOne({ customer_id: id }, { projection: { _id: 1 }, session })
      const job = await collection(client, 'jobs').findOne({ customer_id: id }, { projection: { _id: 1 }, session })
      if (website || job) throw new ApiError(409, 'customer_has_history', 'Không thể xóa khách hàng còn website hoặc lịch sử viết bài. Hãy xóa các website và bài viết trước.')
      if (existing.login) await removeLogin(client, id, existing.login)
      await collection(client, 'quota_reservations').deleteMany({ customer_id: id }, { session })
      await collection(client, 'customers').deleteOne({ _id: id }, { session })
    })
    return reply.code(204).send()
  })
  app.get('/customers/:id/models', async request => {
    const { id } = idParams.parse(request.params)
    const customer = await collection<CustomerDoc>(db, 'customers').findOne({ _id: id })
    if (!customer) throw notFound()
    return { data: await listModelsForCustomer(db, config, packageOf(customer)) }
  })
  app.get('/customers/:id/usage', async request => {
    const { id } = idParams.parse(request.params)
    const { date } = z.object({ date: periodSchema.optional() }).parse(request.query)
    const customer = await collection<CustomerDoc>(db, 'customers').findOne({ _id: id })
    if (!customer) throw notFound()
    const when = date ? new Date(`${date}T00:00:00+07:00`) : new Date()
    const result = await usage(db, packageOf(customer), when)
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(when).slice(0, 7)
    // Unresolved charges remain visible across month and plan changes.
    const reservations = await collection(db, 'quota_reservations').find({
      customer_id: id, status: { $in: ['used', 'reserved'] },
      $or: [{ quota_month: month }, { pending_cost: true }],
    }).sort({ pending_cost: -1, quota_day: -1, job_id: -1 }).limit(100).toArray()
    const jobs = await collection(db, 'jobs').find({ _id: { $in: reservations.map(row => row.job_id) } },
      { projection: { keyword: 1, scheduled_at: 1, site_id: 1 } }).toArray()
    const sites = await collection(db, 'sites').find({ customer_id: id, _id: { $in: jobs.map(job => job.site_id) } },
      { projection: { name: 1 } }).toArray()
    const names = new Map(sites.map(site => [site._id, site.name]))
    const byId = new Map(jobs.map(job => [job._id, job]))
    return { ...result, reservations: reservations.map(row => {
      const job = byId.get(row.job_id)
      return {
        job_id: row.job_id, quota_day: row.quota_day, status: row.status, keyword: job?.keyword,
        scheduled_at: job?.scheduled_at ?? null, website_name: names.get(job?.site_id) ?? '',
        quota_mode: row.quota_mode ?? 'articles', amount: row.amount ?? 1, pending_cost: row.pending_cost,
        credit_value_vnd: row.credit_value_vnd, actual_vnd: row.actual_vnd, waived_credits: row.waived_credits,
        pending_reason: row.pending_reason, reported_vnd: row.reported_vnd,
      }
    }) }
  })
  app.post('/customers/:id/credits/:job_id/settle', async (request, reply) => {
    const { id, job_id } = idParams.extend({ job_id: idSchema }).parse(request.params)
    const { actual_vnd } = z.object({ actual_vnd: moneySchema }).strict().parse(request.body)
    await transaction(db, source => settleCredits(source, id, job_id, { confirmedVnd: actual_vnd }))
    return reply.code(204).send()
  })
  app.get('/websites', async request => { const { q, limit, customer_id, cursor, id } = listQuery.parse(request.query); const [name, cursorId] = readCursor(cursor, nameCursor); const sites = await collection<SiteDoc>(db, 'sites').find(siteFilter(request, id, customer_id)).sort({ name: 1, _id: 1 }).toArray(); const rows: any[] = []; for (const site of sites) { const customer = await collection<CustomerDoc>(db, 'customers').findOne({ _id: site.customer_id }); if (!customer || (q && !`${site.name} ${site.domain} ${customer.name}`.toLowerCase().includes(q.toLowerCase())) || (name && (site.name < name || (site.name === name && site._id <= cursorId!)))) continue; rows.push({ id: site._id, name: site.name, ...(customerScope(request) ? { widget_key: widgetKeySettings(site, customer) } : {}), customer_id: site.customer_id, customer_name: customer.name, key_mode: customer.key_mode, quota_mode: customer.quota_mode ?? 'articles', domain: site.domain, webhook_url: site.webhook_url, content_catalog_url: site.content_catalog_url ?? null, content_catalog_checked_at: site.content_catalog_checked_at ?? null, content_catalog_synced_at: site.site_content_synced_at ?? null, content_catalog_error: site.content_catalog_error ?? null, content_catalog_count: site.content_catalog_count ?? 0, proof_required: siteProofRequired({ id: site._id, token_hash: site.token_hash ?? null, proof_required: site.proof_required, signing_public_key: site.signing_public_key }), signing_key_fingerprint: site.signing_public_key ? digest(site.signing_public_key) : null, token_hint: site.token_prefix ?? null, last_seen_at: site.last_used_at ?? null, webhook_secret_configured: Boolean(site.webhook_secret), created_at: site.created_at, article_count: await collection(db, 'jobs').countDocuments({ site_id: site._id, status: 'ready' }), cursor_at: site.name, cursor_id: site._id }); if (rows.length >= limit + 1) break } return pageOf(rows, limit) })
  app.post('/websites', async (request, reply) => {
    const owner = customerScope(request)
    const fields = (owner ? websiteFields.extend({ customer_id: idSchema.default(owner) }) : websiteFields).parse(request.body)
    if (owner && fields.customer_id !== owner) throw notFound()
    const values = await websiteArguments(fields, config)
    const now = new Date()
    const doc = { _id: randomUUID(), ...values, proof_required: true, signing_public_key: null, webhook_secret: owner ? null : seal(issueToken(), config.encryptionKey), last_used_at: null, created_at: now, updated_at: now }
    await transaction(db, async client => {
      const session = sessionOf(client)
      // Lock the parent so customer deletion cannot commit alongside a new site.
      const customer = await collection(client, 'customers').updateOne({ _id: fields.customer_id }, { $inc: { relation_version: 1 } }, { session })
      if (!customer.matchedCount) throw notFound()
      await collection(client, 'sites').insertOne(doc, { session })
      await writePartnerSiteRoute(client, doc._id)
    })
    return reply.code(201).send({ id: doc._id })
  })
  app.patch('/websites/:id', async request => {
    const { id } = idParams.parse(request.params)
    const patch = websiteFields.partial().parse(request.body)
    return transaction(db, async client => {
      const session = sessionOf(client)
      const existing = await collection<SiteDoc>(client, 'sites').findOne(siteFilter(request, id), { session })
      if (!existing) throw notFound()
      const fields = { customer_id: existing.customer_id, name: existing.name, domain: existing.domain, webhook_url: existing.webhook_url, content_catalog_url: existing.content_catalog_url ?? null, ...patch }
      if (customerScope(request) && fields.customer_id !== existing.customer_id) throw notFound()
      if (fields.customer_id !== existing.customer_id && await collection(client, 'jobs').findOne({ site_id: id }, { session })) throw new ApiError(409, 'website_has_history', 'Website đã có lịch sử viết. Hãy tạo website mới cho khách hàng khác.')
      const values = await websiteArguments(fields, config)
      const customer = await collection(client, 'customers').updateOne({ _id: fields.customer_id }, { $inc: { relation_version: 1 } }, { session })
      if (!customer.matchedCount) throw notFound()
      const transferred = values.customer_id !== existing.customer_id
      const resetCatalog = values.domain !== existing.domain || transferred || values.content_catalog_url !== (existing.content_catalog_url ?? null)
      // A previous owner may still hold the token, signing key and webhook secret.
      // A new owner must establish a fresh connection before using the website.
      if (transferred) await writePartnerSiteRoute(client, id, null)
      await collection(client, 'sites').updateOne(siteFilter(request, id), {
        $set: { ...values, updated_at: new Date(), ...(transferred ? {
          proof_required: true, signing_public_key: null, webhook_secret: null,
          webhook_url: patch.webhook_url ? values.webhook_url : null, content_catalog_url: patch.content_catalog_url ? values.content_catalog_url : null,
        } : {}) },
        ...(resetCatalog ? { $unset: {
          site_content_synced_at: '', content_catalog_checked_at: '', content_catalog_error: '', content_catalog_count: '',
          content_catalog_lease_token: '', content_catalog_lease_expires_at: '',
          ...(transferred || values.domain !== existing.domain ? { widget_key: '' } : {}),
          ...(transferred ? { token_hash: '', token_prefix: '', last_used_at: '' } : {}),
        } } : {}),
      }, { session })
      if (resetCatalog) {
        await collection(client, 'site_content').deleteMany({ site_id: id }, { session })
      }
      return { id }
    })
  })
  app.post('/websites/:id/content-catalog/check', async request => {
    const { id } = idParams.parse(request.params)
    const site = await collection<SiteDoc>(db, 'sites').findOne(siteFilter(request, id))
    if (!site) throw notFound()
    if (!site.content_catalog_url) throw new ApiError(400, 'content_catalog_not_configured', 'Hãy lưu URL danh mục liên kết trước khi kiểm tra.')
    try {
      return await syncSiteContentCatalog(db, id, {
        force: true, expectedCustomerId: site.customer_id, expectedDomain: site.domain, expectedUrl: site.content_catalog_url,
        ...catalogDependencies,
      })
    } catch (error) {
      if (error instanceof ContentCatalogError) throw new ApiError(422, error.code, error.message)
      throw error
    }
  })
  app.delete('/websites/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params)
    await transaction(db, async client => {
      const session = sessionOf(client)
      const existing = await collection<SiteDoc>(client, 'sites').findOne(siteFilter(request, id), { session })
      if (!existing) throw notFound()
      if (await collection(client, 'jobs').findOne({ site_id: id }, { projection: { _id: 1 }, session })) {
        throw new ApiError(409, 'website_has_history', 'Không thể xóa website còn lịch sử viết bài. Hãy xóa các bài viết và yêu cầu trước.')
      }
      await collection(client, 'site_content').deleteMany({ site_id: id }, { session })
      await collection(client, 'sites').deleteOne(siteFilter(request, id), { session })
      await deletePartnerSiteRoute(client, id)
    })
    return reply.code(204).send()
  })
  app.post('/websites/:id/token', async request => {
    const { id } = idParams.parse(request.params)
    const token = issueToken()
    await transaction(db, async source => {
      const result = await collection(source, 'sites').updateOne(siteFilter(request, id), {
        $unset: { widget_key: '' },
        $set: { token_hash: digest(token), token_prefix: token.slice(0, 9), last_used_at: null, updated_at: new Date() },
      }, { session: source.session })
      if (!result.matchedCount) throw notFound()
      await writePartnerSiteRoute(source, id, digest(token))
    })
    return { token }
  })
  app.put('/websites/:id/signing-key', async request => {
    const { id } = idParams.parse(request.params)
    const { public_key, expected_fingerprint } = z.object({
      public_key: z.string().max(1024), expected_fingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    }).strict().parse(request.body)
    const key = normalizeSitePublicKey(public_key)
    return transaction(db, async source => {
      const session = sessionOf(source)
      const site = await collection<SiteDoc>(source, 'sites').findOne(siteFilter(request, id), { session })
      if (!site) throw notFound()
      const fingerprint = site.signing_public_key ? digest(site.signing_public_key) : null
      if (fingerprint !== expected_fingerprint) throw new ApiError(409, 'site_key_changed', 'Khóa ký đã thay đổi. Tải lại website trước khi xác nhận.')
      await collection(source, 'sites').updateOne(siteFilter(request, id), { $set: {
        proof_required: true, signing_public_key: key, updated_at: new Date(),
      }, ...(site.signing_public_key !== key ? { $unset: { widget_key: '' } } : {}) }, { session })
      return { proof_required: true, signing_key_fingerprint: digest(key) }
    })
  })
  app.delete('/websites/:id/token', async (request, reply) => {
    const { id } = idParams.parse(request.params)
    await transaction(db, async source => {
      const result = await collection(source, 'sites').updateOne(siteFilter(request, id), {
        $unset: { token_hash: '', token_prefix: '', widget_key: '' }, $set: { updated_at: new Date() },
      }, { session: source.session })
      if (!result.matchedCount) throw notFound()
      await writePartnerSiteRoute(source, id, null)
    })
    return reply.code(204).send()
  })
  app.post('/websites/:id/webhook-secret', async request => { const { id } = idParams.parse(request.params); const secret = issueToken(); const result = await collection(db, 'sites').updateOne(siteFilter(request, id), { $set: { webhook_secret: seal(secret, config.encryptionKey), updated_at: new Date() } }); if (!result.matchedCount) throw notFound(); return { secret } })
}
// @ts-nocheck

