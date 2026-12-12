import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import test from 'node:test'
import type { HTTPMethods } from 'fastify'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { collection, connect, type Database } from '../src/db.js'
import { migrate } from '../src/migrate.js'
import { assertEncryptionContext } from '../src/encryption-context.js'
import { browserBodyHash } from '../src/crm-proof.js'
import { crmSessionCookieName } from '../src/api/crm-session.js'
import { digest, hashPassword, verifyPassword } from '../src/security.js'
import { DatabaseJobEvents, publishJobEvent } from '../src/job-events.js'
import { partnerConfig, partnerDatabase } from '../src/workspaces.js'
import { effectiveConfig } from '../src/runtime-settings.js'
import { runWebhookOnce } from '../src/worker/delivery.js'
import { runWriterOnce } from '../src/worker/writer.js'
import { creditHoldAt } from '../src/credit-quote.js'
import { WorkerError } from '../src/worker/provider.js'
import { siteProofMessage } from '../src/site-proof.js'
import { browserProofFixture } from './crm-proof-fixture.js'

test('live events keep root and partner groups isolated even when job IDs match', async () => {
  const root = {} as Database
  const first = { partnerId: randomUUID() } as Database
  const second = { partnerId: randomUUID() } as Database
  const rows = [root, first, second].map(db => ({ db, source: new DatabaseJobEvents(db), events: [] as unknown[] }))
  try {
    for (const row of rows) row.source.subscribe(event => row.events.push(event))
    for (const [index, row] of rows.entries()) {
      publishJobEvent(row.db, { type: 'job.updated', job_id: 'same-job-id', status: String(index) })
    }
    for (const [index, row] of rows.entries()) assert.deepEqual(row.events, [{ type: 'job.updated', job_id: 'same-job-id', status: String(index) }])
  } finally { await Promise.all(rows.map(row => row.source.close())) }
})

test('partner accounts isolate CRM, public APIs, configuration and worker results in MongoDB', {
  skip: !process.env.CRM_TEST_MONGODB_URI,
  timeout: 120_000,
}, async t => {
  const databaseName = `crm_partner_test_${randomBytes(10).toString('hex')}`
  const root = connect(process.env.CRM_TEST_MONGODB_URI!, databaseName)
  let app: Awaited<ReturnType<typeof buildApp>>
  t.after(async () => {
    try {
      await app?.close()
      for (const partner of await collection(root, 'partners').find({}).toArray()) {
        await partnerDatabase(root, partner._id).db.dropDatabase()
      }
      assert.ok(root.db.databaseName.startsWith('crm_partner_test_'))
      await root.db.dropDatabase()
    } finally { await root.client.close() }
  })
  const config = { ...loadConfig(), mongodbDatabase: databaseName, origin: 'http://localhost:3210',
    production: false, secureCookies: false, encryptionKey: randomBytes(32),
    serviceKeys: { openai: 'fixture-root-key', anthropic: undefined, xai: undefined, 'openai-compatible': undefined },
    mail: { host: 'root-smtp.example.test', port: 465, secure: true, from: 'root@example.test', allowInsecureLocal: false },
  }
  config.security.writeRequestsPerMinute = 180
  config.security.apiRequestsPerMinute = 600 // Many independent accounts share one test client address.
  await migrate(root)
  await assertEncryptionContext(root, config, true)
  app = await buildApp(root, config, false)
  const password = 'Fixture-partner-password-123'
  const passwordHash = await hashPassword(password)
  const rootId = randomUUID()
  await collection(root, 'users').insertOne({ _id: rootId, username: 'legacy-root', password_hash: passwordHash,
    email: 'root@example.test', email_verified_at: new Date(), email_revision: 1 })
  async function actor(userId: string) {
    const user = await collection(root, 'users').findOne({ _id: userId })
    const token = randomBytes(32).toString('base64url')
    const proof = browserProofFixture(config.origin)
    const csrf = randomUUID()
    await collection(root, 'sessions').insertOne({ _id: digest(token), user_id: userId,
      csrf_token: csrf, ...proof.sessionFields(), credential_version: digest(user!.password_hash),
      email_revision: user!.email_revision, expires_at: new Date(Date.now() + 3_600_000) })
    return { token, proof, csrf }
  }
  type Actor = Awaited<ReturnType<typeof actor>>
  async function crm(who: Actor, method: HTTPMethods, path: string, payload?: unknown) {
    const url = '/api/crm' + path
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const actionToken = method === 'PUT' && path.startsWith('/settings') ? randomBytes(32).toString('base64url') : undefined
    if (actionToken) await collection(root, 'crm_action_tokens').insertOne({ _id: digest(actionToken), session_id: digest(who.token),
      method, target: url, body_hash: browserBodyHash(body), expires_at: new Date(Date.now() + 60_000) })
    return app.inject({ method, url, headers: {
      cookie: `${crmSessionCookieName(config)}=${who.token}`, 'x-csrf-token': who.csrf,
      'x-crm-proof': who.proof.proof(method, url, body), ...(actionToken ? { 'x-crm-action-token': actionToken } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    }, ...(body ? { payload: body } : {}) })
  }
  async function ok(who: Actor, method: HTTPMethods, path: string, payload?: unknown, expected = 200) {
    const response = await crm(who, method, path, payload)
    assert.equal(response.statusCode, expected, `${method} ${path}: ${response.body}`)
    return expected === 204 ? undefined : response.json()
  }
  const admin = await actor(rootId)
  const createPartner = async (suffix: string) => ok(admin, 'POST', '/partners', {
    name: `Partner ${suffix}`, username: `partner-${suffix.toLowerCase()}`, email: `${suffix.toLowerCase()}@example.test`, password,
  }, 201)
  const first = await createPartner('A')
  const second = await createPartner('B')
  const dbA = partnerDatabase(root, first.id)
  const dbB = partnerDatabase(root, second.id)
  const userA = await collection(root, 'users').findOne({ partner_id: first.id })
  const userB = await collection(root, 'users').findOne({ partner_id: second.id })
  const a = await actor(userA!._id)
  const b = await actor(userB!._id)
  let customerA: any
  let customerB: any
  let siteA: string
  let siteB: string
  let tokenA: string
  let tokenB: string
  const signingKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = signingKey.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  async function publicApi(token: string, siteId: string, method: HTTPMethods, path: string, payload?: unknown) {
    const body = payload === undefined ? '' : JSON.stringify(payload)
    const created = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const id = randomUUID()
    const message = siteProofMessage({ id: siteId, token_hash: digest(token) }, method, path, '', body, id, '', created, nonce)
    const signature = sign('sha256', Buffer.from(message), signingKey.privateKey).toString('base64url')
    return app.inject({ method, url: path, headers: { authorization: `Bearer ${token}`, 'idempotency-key': id,
      'x-site-proof': `${created}.${nonce}.${signature}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { payload: body } : {}) })
  }
  await t.test('root provisions accounts and providers cannot manage accounts or choose another group', async () => {
    assert.equal((await ok(admin, 'GET', '/session')).role, 'root')
    const identity = await ok(a, 'GET', '/session')
    assert.equal(identity.role, 'provider')
    assert.equal(identity.partner.id, first.id)
    assert.equal((await crm(a, 'GET', '/partners')).statusCode, 403)
    assert.equal((await crm(a, 'POST', '/partners', { name: 'Intruder' })).statusCode, 403)
    assert.equal((await crm(a, 'GET', `/customers?workspace=${second.id}`)).statusCode, 403)
    assert.equal((await crm(a, 'GET', '/customers?workspace=root')).statusCode, 403)
    assert.equal((await crm(admin, 'GET', `/customers?workspace=${first.id}&workspace=${second.id}`)).statusCode, 400)
    assert.ok(await verifyPassword(password, userA!.password_hash))
  })
  await t.test('concurrent CRM writes, reads and statistics stay in the signed workspace', async () => {
    const customers = await Promise.all([
      ok(admin, 'POST', '/customers', { name: 'Root customer', key_mode: 'own' }, 201),
      ok(a, 'POST', '/customers', { name: 'Customer A', key_mode: 'own' }, 201),
      ok(b, 'POST', '/customers', { name: 'Customer B', key_mode: 'own' }, 201),
    ])
    customerA = customers[1]; customerB = customers[2]
    for (const [who, name] of [[admin, 'Root customer'], [a, 'Customer A'], [b, 'Customer B']] as const) {
      assert.deepEqual((await ok(who, 'GET', '/customers')).data.map((row: any) => row.name), [name])
    }
    assert.deepEqual((await ok(admin, 'GET', `/customers?workspace=${first.id}`)).data.map((row: any) => row.name), ['Customer A'])
    assert.equal((await crm(a, 'PATCH', `/customers/${customerB.id}`, { name: 'Overwritten' })).statusCode, 404)
    assert.equal((await crm(a, 'GET', `/customers/${customerB.id}/usage`)).statusCode, 404)
    assert.equal((await crm(a, 'POST', '/customers', { name: 'Injected', partner_id: second.id })).statusCode, 400)
    for (const who of [a, b]) assert.equal((await crm(who, 'GET', '/dashboard')).statusCode, 200)
  })
  await t.test('AI credentials, SMTP, prices and runtime settings do not inherit another group', async () => {
    const providersA = await ok(a, 'GET', '/providers')
    assert.equal(providersA.data.find((row: any) => row.provider === 'openai').api_key_configured, false)
    await ok(a, 'PATCH', '/providers/openai', { api_key: 'fixture-partner-a-key' })
    assert.equal((await ok(b, 'GET', '/providers')).data.find((row: any) => row.provider === 'openai').api_key_configured, false)
    assert.equal((await ok(admin, 'GET', '/providers')).data.find((row: any) => row.provider === 'openai').api_key_configured, true)
    assert.equal((await ok(b, 'GET', '/settings/smtp')).source, 'none')
    await ok(a, 'PUT', '/settings/smtp', { revision: 0, values: { host: 'partner-smtp.example.test', port: 465,
      secure: true, from: 'partner@example.test', user: 'partner', password: 'fixture-smtp-password' } })
    assert.equal((await ok(b, 'GET', '/settings/smtp')).configured, false)
    assert.equal((await ok(admin, 'GET', '/settings/smtp')).values.host, 'root-smtp.example.test')
    for (const [who, rate] of [[a, 27001], [b, 28002]] as const) {
      const settings = await ok(who, 'GET', '/settings')
      await ok(who, 'PUT', '/settings', { revision: settings.revision, values: { ...settings.values,
        usd_to_vnd: rate, writer_concurrency: 1, research_enabled: false } })
    }
    const rates = await Promise.all([dbA, dbB, root].map(async db => (await effectiveConfig(db, db === root ? config : partnerConfig(config))).usdToVnd))
    assert.deepEqual(rates, [27001, 28002, config.usdToVnd])
    assert.equal((await ok(admin, 'GET', `/settings?workspace=${first.id}`)).values.usd_to_vnd, 27001)
    assert.equal((await ok(a, 'GET', '/prices')).data.length, 0)
    const id = randomUUID()
    await collection(dbA, 'model_prices').insertOne({ _id: id, provider: 'openai', model: 'gpt-4.1', effective_at: new Date(), total_vnd: 1000, input_usd: '1', output_usd: '1' })
    assert.equal((await ok(b, 'GET', '/prices')).data.length, 0)
    assert.equal((await collection(root, 'model_prices').countDocuments({})), 0)
  })
  await t.test('website routing, signed API calls, token rotation and widget grants respect the owning partner', async () => {
    siteA = (await ok(a, 'POST', '/websites', { customer_id: customerA.id, name: 'A site', domain: 'a.example.com', webhook_url: 'https://a.example.com/webhook' }, 201)).id
    siteB = (await ok(b, 'POST', '/websites', { customer_id: customerB.id, name: 'B site', domain: 'b.example.com', webhook_url: 'https://b.example.com/webhook' }, 201)).id
    tokenA = (await ok(a, 'POST', `/websites/${siteA}/token`)).token
    tokenB = (await ok(b, 'POST', `/websites/${siteB}/token`)).token
    for (const [who, id] of [[a, siteA], [b, siteB]] as const) await ok(who, 'PUT', `/websites/${id}/signing-key`, { public_key: publicKey, expected_fingerprint: null })
    assert.equal((await publicApi(tokenA, siteA, 'GET', '/v1/usage')).statusCode, 200)
    assert.equal((await publicApi(tokenB, siteA, 'GET', '/v1/usage')).statusCode, 401)
    assert.equal((await crm(a, 'POST', `/websites/${siteB}/token`)).statusCode, 404)
    const oldToken = tokenA
    tokenA = (await ok(a, 'POST', `/websites/${siteA}/token`)).token
    assert.equal((await publicApi(oldToken, siteA, 'GET', '/v1/usage')).statusCode, 401)
    assert.equal((await publicApi(tokenA, siteA, 'GET', '/v1/usage')).statusCode, 200)
    const expires = String(Math.floor(Date.now() / 1000) + 300)
    const origin = 'https://a.example.com'
    const signature = createHmac('sha256', digest(tokenA)).update(`widget\n${siteA}\n${origin}\n${expires}`).digest('hex')
    const headers = { origin, 'x-widget-expires': expires, 'x-widget-signature': signature }
    assert.equal((await app.inject({ url: `/v1/widget/${siteA}/models`, headers })).statusCode, 200)
    assert.equal((await app.inject({ url: `/v1/widget/${siteB}/models`, headers })).statusCode, 403)
  })
  await t.test('the writer processes only its group with that group configuration', async () => {
    const response = await publicApi(tokenA, siteA, 'POST', '/v1/article-jobs', {
      model: 'fixture-model', keyword: 'Nội dung nhóm A', tone: 'rõ ràng', style: 'hướng dẫn', length: 800,
      base_url: 'https://ai.example.com/v1', api_key: 'fixture-personal-key', use_research: false,
    })
    assert.equal(response.statusCode, 202, response.body)
    const jobId = response.json().job_id
    assert.equal((await crm(b, 'GET', `/jobs/${jobId}`)).statusCode, 404)
    assert.equal((await publicApi(tokenB, siteB, 'GET', `/v1/article-jobs/${jobId}`)).statusCode, 404)
    assert.equal(await runWriterOnce(dbB, await effectiveConfig(dbB, partnerConfig(config))), false)
    const article = { Title: 'Nội dung nhóm A', Content: '<p>Bài viết của nhóm A.</p>', Desc: 'Mô tả A', Description: 'Mô tả A', Keywords: ['nhóm A'], Slug: 'noi-dung-nhom-a' }
    let calls = 0
    const handled = await runWriterOnce(dbA, await effectiveConfig(dbA, partnerConfig(config)), {
      async outline() { throw new Error('Fixture outline unavailable') },
      async generate(input) { calls++; assert.equal(input.key, 'fixture-personal-key'); return { article, usage: null, responseId: null, model: input.model } },
      async repair() { throw new Error('Fixture repair unavailable') },
    })
    assert.equal(handled, true)
    assert.equal(calls, 1)
    assert.equal((await collection(dbA, 'jobs').findOne({ _id: jobId }))!.status, 'ready')
    assert.equal(await collection(dbB, 'jobs').countDocuments({}), 0)
    assert.equal(await collection(root, 'jobs').countDocuments({}), 0)
  })
  await t.test('token revocation and website deletion remove public access and routing together', async () => {
    const id = (await ok(a, 'POST', '/websites', { customer_id: customerA.id, name: 'Temporary A site', domain: 'temporary.example.com', webhook_url: 'https://temporary.example.com/webhook' }, 201)).id
    await ok(a, 'PUT', `/websites/${id}/signing-key`, { public_key: publicKey, expected_fingerprint: null })
    const token = (await ok(a, 'POST', `/websites/${id}/token`)).token
    assert.equal((await publicApi(token, id, 'GET', '/v1/usage')).statusCode, 200)
    await ok(a, 'DELETE', `/websites/${id}/token`, undefined, 204)
    assert.equal((await publicApi(token, id, 'GET', '/v1/usage')).statusCode, 401)
    const route = await collection(root, 'partner_sites').findOne({ _id: id })
    assert.equal(route!.partner_id, first.id)
    assert.equal(route!.token_hash, undefined)
    const replacement = (await ok(a, 'POST', `/websites/${id}/token`)).token
    assert.equal((await publicApi(replacement, id, 'GET', '/v1/usage')).statusCode, 200)
    await ok(a, 'DELETE', `/websites/${id}`, undefined, 204)
    assert.equal(await collection(root, 'partner_sites').findOne({ _id: id }), null)
    assert.equal((await publicApi(replacement, id, 'GET', '/v1/usage')).statusCode, 401)
    assert.equal((await publicApi(tokenB, siteB, 'GET', '/v1/usage')).statusCode, 200)
  })
  let personal: Actor
  await t.test('customer login works in its assigned group and cannot manage other sites, users, or accounts', async () => {
    const fields = { name: 'Personal', email: 'personal@example.test', login: { username: 'personal', password },
      key_mode: 'service', allowed_models: ['gpt-4.1'], monthly_limit: 1 }
    const account = await ok(a, 'POST', '/customers', fields, 201)
    assert.deepEqual(account.login, { username: 'personal', enabled: true })
    assert.equal(account.daily_limit, 1)
    assert.equal((await crm(a, 'POST', '/customers', fields)).statusCode, 409)
    assert.equal(await collection(dbA, 'customers').countDocuments({ name: 'Personal' }), 1)
    const user = await collection(root, 'users').findOne({ username: 'personal' })
    assert.ok(await verifyPassword(password, user!.password_hash))
    personal = await actor(user!._id)
    const identity = await ok(personal, 'GET', '/session')
    assert.equal(identity.customer_id, account.id)
    assert.equal(identity.role, 'customer')
    assert.equal(identity.partner.id, first.id)
    for (const path of ['/partners', '/customers', '/providers', '/prices', '/dashboard', '/settings', '/jobs', '/jobs/events',
      '/deliveries', '/websites?workspace=root', '/personal/plan?workspace=' + second.id]) {
      assert.equal((await crm(personal, 'GET', path)).statusCode, 403, path)
    }
    assert.equal((await crm(personal, 'PATCH', '/customers/' + account.id, { monthly_limit: 100 })).statusCode, 403)
    assert.equal((await crm(a, 'GET', '/personal/plan')).statusCode, 403)
    assert.deepEqual((await ok(personal, 'GET', '/websites?id=' + siteA)).data, [])
    for (const [method, suffix] of [['POST', '/token'], ['POST', '/webhook-secret'], ['DELETE', '/token'],
      ['POST', '/content-catalog/check'], ['DELETE', ''], ['PATCH', '']] as const) {
      const response = await crm(personal, method, '/websites/' + siteA + suffix, method === 'PATCH' ? { name: 'Edited' } : undefined)
      assert.equal(response.statusCode, 404)
    }
    assert.equal((await crm(personal, 'PUT', '/websites/' + siteA + '/signing-key', { public_key: publicKey, expected_fingerprint: null })).statusCode, 404)
    const website = { name: 'Personal site', domain: 'personal.example.com', webhook_url: 'https://personal.example.com/webhook' }
    assert.equal((await crm(personal, 'POST', '/websites', { ...website, customer_id: customerA.id })).statusCode, 404)
    const { id } = await ok(personal, 'POST', '/websites', website, 201)
    assert.equal((await crm(personal, 'PATCH', '/websites/' + id, { customer_id: customerA.id })).statusCode, 404)
    const sites = (await ok(personal, 'GET', '/websites')).data
    assert.equal(sites.length, 1)
    assert.equal(sites[0].customer_id, account.id)
    const input = { website_id: id, key_mode: 'service', model: 'gpt-4.1', keyword: 'Hướng dẫn', style: 'SEO', tone: 'Bạn đọc', length: 900, use_research: false }
    assert.equal((await crm(personal, 'POST', '/jobs', { ...input, website_id: siteA })).statusCode, 404)
    const other = await collection(dbA, 'jobs').findOne({ site_id: siteA })
    assert.equal((await crm(personal, 'GET', '/personal/jobs/' + other!._id)).statusCode, 404)
    assert.equal((await crm(personal, 'DELETE', '/personal/schedules/' + other!._id)).statusCode, 404)
    const connection = { api_key: 'saved-fixture-key', base_url: 'https://ai.example.com/v1', model: 'own-model' }
    await ok(personal, 'PUT', '/personal/connection', connection, 204)
    const plan = await ok(personal, 'GET', '/personal/plan')
    assert.equal(plan.month.remaining, 1)
    assert.equal(plan.models[0].model, 'gpt-4.1')
    assert.ok(!JSON.stringify(plan).includes(connection.api_key))
    assert.ok(!JSON.stringify(await collection(dbA, 'customers').findOne({ _id: account.id })).includes(connection.api_key))
    const saved = { ...input, key_mode: 'own', model: connection.model, saved_connection: plan.connection.id }
    assert.equal((await crm(personal, 'POST', '/jobs', { ...saved, base_url: 'https://another.example.com/v1' })).statusCode, 400)
    const when = new Date(Date.now() + 5 * 60_000)
    const scheduled = { ...input, publish: true, scheduled_at: when.toISOString() }
    assert.equal((await crm(personal, 'POST', '/schedules', scheduled)).statusCode, 422)
    await ok(personal, 'POST', '/websites/' + id + '/webhook-secret')
    const concurrent = await Promise.all([crm(personal, 'POST', '/schedules', scheduled), crm(personal, 'POST', '/schedules', scheduled)])
    assert.deepEqual(concurrent.map(response => response.statusCode).sort(), [202, 429])
    const jobId = concurrent.find(response => response.statusCode === 202)!.json().job_id
    const usage = await ok(personal, 'GET', '/personal/plan?at=' + when.toISOString())
    assert.equal(usage.month.reserved, 1)
    assert.equal(usage.month.remaining, 0)
    const nextMonth = new Date(usage.month.resets_at)
    const future = await ok(personal, 'POST', '/schedules', { ...scheduled, scheduled_at: nextMonth.toISOString() }, 202)
    await ok(personal, 'DELETE', '/personal/schedules/' + future.job_id, undefined, 204)
    assert.equal((await ok(personal, 'GET', '/personal/plan?at=' + nextMonth.toISOString())).month.remaining, 1)
    const own = await ok(personal, 'POST', '/jobs', saved, 202)
    await ok(personal, 'DELETE', '/personal/connection', undefined, 204)
    assert.equal((await crm(personal, 'POST', '/jobs', saved)).statusCode, 409)
    assert.equal(await collection(dbA, 'quota_reservations').countDocuments({ job_id: own.job_id }), 0)
    const myJobs = (await ok(personal, 'GET', '/personal/jobs')).data
    assert.equal(myJobs.length, 3)
    assert.ok(myJobs.every((row: any) => row.website_id === id && !row.encrypted_key && !row.cost_usd))
    const runtime = await effectiveConfig(dbA, partnerConfig(config))
    // Several full article fixtures run back-to-back in the same minute.
    runtime.providerLimits['openai-compatible'].tokensPerMinute = 2_000_000
    const usedKeys: string[] = []
    for (let i = 0; i < 2; i++) assert.ok(await runWriterOnce(dbA, runtime, {
      async outline() { throw new Error('Fixture') },
      async generate(input) {
        usedKeys.push(input.key)
        const article = { Title: 'Tiêu đề', Content: '<p>Bài viết</p>', Slug: 'tieu-de', Desc: 'Mô tả', Description: 'Tóm tắt', Keywords: ['hướng dẫn'] }
        return { article, usage: null, responseId: null, model: input.model }
      },
      async repair() { throw new Error('Fixture') },
    }))
    assert.deepEqual(usedKeys.sort(), ['fixture-partner-a-key', connection.api_key])
    assert.equal((await ok(personal, 'GET', '/personal/jobs/' + own.job_id)).article.Title, 'Tiêu đề')
    assert.equal((await ok(personal, 'GET', '/personal/plan?at=' + when.toISOString())).month.used, 1)
    const delivery = await collection(dbA, 'webhook_deliveries').findOne({ job_id: jobId })
    assert.deepEqual(delivery!.next_attempt_at, when)
    assert.equal(await runWebhookOnce(dbA, runtime, { async send() { assert.fail('Too early') } }), false)
    await collection(dbA, 'webhook_deliveries').updateOne({ job_id: jobId }, { $set: { next_attempt_at: new Date(0) } })
    let payload: any
    await runWebhookOnce(dbA, runtime, { async send(request) {
      payload = JSON.parse(request.body)
      return { status: 200, acknowledgement: { success: true, id_post: 77 }, retryAfterMs: 0 }
    } })
    assert.equal(payload[0].PublishAt, when.toISOString())
    assert.equal((await ok(personal, 'GET', '/personal/jobs/' + jobId)).id_post, 77)
    assert.equal((await crm(personal, 'DELETE', '/personal/schedules/' + jobId)).statusCode, 409)
    // Resetting the retry counter must not turn a resend back into a cancelable first delivery.
    await ok(a, 'POST', '/deliveries/' + delivery!._id + '/retry')
    assert.equal((await ok(personal, 'GET', '/personal/jobs/' + jobId)).can_cancel, false)
    assert.equal((await crm(personal, 'DELETE', '/personal/schedules/' + jobId)).statusCode, 409)
    assert.ok(await runWebhookOnce(dbA, runtime, { async send() {
      return { status: 200, acknowledgement: { success: true, id_post: 77 }, retryAfterMs: 0 }
    } }))
    assert.equal(await collection(dbA, 'webhook_attempts').countDocuments({ delivery_id: delivery!._id }), 2)
    await ok(a, 'PATCH', '/customers/' + account.id, { key_mode: 'own', monthly_limit: null, daily_limit: null })
    assert.equal((await crm(personal, 'POST', '/jobs', input)).statusCode, 403)
    for (const cancelAt of ['writing', 'ready']) {
      const next = await ok(personal, 'POST', '/schedules', { ...scheduled, key_mode: 'own', base_url: connection.base_url, keyAI: connection.api_key }, 202)
      const cancel = () => ok(personal, 'DELETE', '/personal/schedules/' + next.job_id, undefined, 204)
      await runWriterOnce(dbA, runtime, {
        async outline() { throw new Error('Fixture') },
        async generate(input) {
          if (cancelAt === 'writing') await cancel()
          const article = { Title: 'Bài đã giữ', Content: '<p>Bài</p>', Slug: 'bai', Desc: 'Tóm tắt', Description: 'Bài', Keywords: ['bài'] }
          return { article, usage: null, responseId: null, model: input.model }
        },
        async repair() { throw new Error('Fixture') },
      })
      if (cancelAt === 'ready') {
        assert.equal((await ok(personal, 'GET', '/personal/jobs/' + next.job_id)).status, 'ready')
        await cancel()
      }
      const detail = await ok(personal, 'GET', '/personal/jobs/' + next.job_id)
      assert.equal(detail.status, 'ready')
      assert.equal(detail.delivery_status, 'canceled')
      assert.equal(await collection(dbA, 'webhook_deliveries').countDocuments({ job_id: next.job_id }), 0)
    }
    const temp = (await ok(personal, 'POST', '/websites', { ...website, domain: 'transfer.example.com' }, 201)).id
    await ok(personal, 'POST', '/websites/' + temp + '/token')
    await ok(personal, 'POST', '/websites/' + temp + '/webhook-secret')
    await ok(a, 'PATCH', '/websites/' + temp, { customer_id: customerA.id })
    const moved = await collection(dbA, 'sites').findOne({ _id: temp })
    assert.equal(moved!.webhook_secret, null)
    assert.equal(moved!.webhook_url, null)
    assert.equal(moved!.token_hash, undefined)
    assert.equal((await crm(personal, 'POST', '/websites/' + temp + '/token')).statusCode, 404)
  })
  await t.test('only the customer can authorize one widget, and changes to the website or connection require new consent', async () => {
    const connection = { api_key: 'widget-private-fixture', base_url: 'https://api.example.com/v1', model: 'own-model' }
    await ok(personal, 'PUT', '/personal/connection', connection, 204)
    const { id } = await ok(personal, 'POST', '/websites', { name: 'Blog', domain: 'blog.example.com' }, 201)
    const website = '/websites/' + id
    const access = '/personal' + website + '/widget-key'
    const settings = async () => (await ok(personal, 'GET', '/websites?id=' + id)).data[0].widget_key
    const enable = async () => ok(personal, 'PUT', access, { enabled: true, revision: (await settings()).revision }, 204)
    const initial = { enabled: true, revision: (await settings()).revision }
    assert.equal((await settings()).enabled, false)
    assert.equal((await crm(personal, 'PUT', access, initial)).statusCode, 409)
    assert.equal((await crm(personal, 'PUT', '/personal/websites/' + siteA + '/widget-key', initial)).statusCode, 404)
    assert.equal((await crm(a, 'PUT', access, initial)).statusCode, 403)
    assert.equal((await ok(a, 'GET', '/websites?id=' + id)).data[0].widget_key, undefined)
    await ok(personal, 'POST', website + '/token')
    await ok(personal, 'PUT', website + '/signing-key', { public_key: publicKey, expected_fingerprint: null })
    assert.equal((await crm(personal, 'PUT', access, initial)).statusCode, 409)
    await enable()
    assert.equal((await settings()).enabled, true)
    await ok(personal, 'POST', website + '/token')
    assert.equal((await settings()).enabled, false)
    await enable()
    await ok(personal, 'PATCH', website, { domain: 'blog2.example.com' })
    assert.equal((await settings()).enabled, false)
    await enable()
    const newKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }).toString()
    await ok(personal, 'PUT', website + '/signing-key', { public_key: newKey, expected_fingerprint: digest(publicKey) })
    assert.equal((await settings()).enabled, false)
    await enable()
    await ok(personal, 'PUT', '/personal/connection', { ...connection, api_key: 'replacement-key' }, 204)
    assert.equal((await settings()).enabled, false)
    await enable()
    await ok(personal, 'DELETE', website + '/token', undefined, 204)
    assert.equal((await settings()).enabled, false)
    await ok(personal, 'DELETE', '/personal/connection', undefined, 204)
    assert.equal(await settings(), null)
    await ok(personal, 'DELETE', website, undefined, 204)
  })
  await t.test('monthly Credits use priced models, settle actual cost once and isolate article allowances', async () => {
    const pkg = { key_mode: 'service', monthly_limit: 50000 }
    const info = { ...pkg, name: 'Credit', email: 'credit@example.test', login: { username: 'credit', password } }
    assert.equal((await crm(admin, 'POST', '/customers', info)).json().error.code, 'package_incomplete')
    const account = await ok(admin, 'POST', '/customers', { ...info, quota_mode: 'credits' }, 201)
    assert.equal(account.credit_value_vnd, 1)
    assert.deepEqual(account.allowed_models, [])
    const path = '/customers/' + account.id
    const writer = await actor((await collection(root, 'users').findOne({ customer_id: account.id }))!._id)
    const plan = () => ok(writer, 'GET', '/personal/plan')
    const site = await ok(writer, 'POST', '/websites', { name: 'Credit', domain: 'credits.example.com',
      webhook_url: 'https://credits.example.com/receive' }, 201)
    await ok(writer, 'POST', '/websites/' + site.id + '/webhook-secret')
    const model = 'gpt-4.1'
    const writing = { website_id: site.id, model, key_mode: 'service', keyword: 'Nội dung', style: 'SEO',
      tone: 'Chuyên nghiệp', length: 800, use_research: false }
    assert.equal((await crm(writer, 'POST', '/jobs', writing)).json().error.code, 'credit_price_unavailable')
    const otherModel = 'other-credit-model'
    await collection(root, 'ai_models').insertOne({ _id: otherModel, provider: 'openai', enabled: true, display_name: 'Other' })
    await collection(root, 'model_prices').insertMany([model, otherModel].map(id => ({
      _id: randomUUID(), model: id, provider: 'openai', effective_at: new Date(0), rates: { total: '1' },
    })))
    const initial = await plan()
    assert.equal(initial.quota_mode, 'credits')
    assert.deepEqual(initial.models.map((m: any) => m.model).sort(), [model, otherModel])
    const primary = initial.models.find((item: any) => item.model === model)
    const hold = creditHoldAt(primary, writing.length)!
    assert.ok(hold > 600)
    assert.ok(hold < creditHoldAt(primary, 2500)!)
    const token = (await ok(writer, 'POST', '/websites/' + site.id + '/token')).token
    await ok(writer, 'PUT', '/websites/' + site.id + '/signing-key', { public_key: publicKey, expected_fingerprint: null })
    const catalog = (await publicApi(token, site.id, 'GET', '/v1/models')).json()
    assert.equal(catalog.quota_mode, 'credits')
    assert.equal(catalog.credit_value_vnd, 1)
    assert.equal(catalog.credits.month, pkg.monthly_limit)
    assert.equal(creditHoldAt(catalog.data.find((item: any) => item.model === model), writing.length), hold)
    await ok(admin, 'PATCH', path, { monthly_limit: 600 })
    assert.equal((await crm(writer, 'POST', '/jobs', writing)).json().error.code, 'quota_exhausted')
    assert.equal((await publicApi(token, site.id, 'POST', '/v1/article-jobs',
      { model, keyword: 'test', length: 800, tone: 'SEO', style: 'SEO', mode: 'preview' })).statusCode, 429)
    assert.equal(await collection(root, 'jobs').countDocuments({ customer_id: account.id }), 0)
    await ok(admin, 'PATCH', path, { monthly_limit: pkg.monthly_limit })
    for (const expected_quota of [{ mode: 'articles' }, { mode: 'credits', credit_value_vnd: 1, credit_hold: hold + 1 }]) {
      assert.equal((await crm(writer, 'POST', '/jobs', { ...writing, expected_quota })).json().error.code, 'quota_changed')
    }
    const scheduled = { ...writing, scheduled_at: '2099-02-01T00:00:00+07:00', publish: true }
    const future = await ok(writer, 'POST', '/schedules', scheduled, 202)
    const futurePlan = () => ok(writer, 'GET', '/personal/plan?at=2099-02-01T00:00:00Z')
    assert.equal((await futurePlan()).month.reserved, hold)
    assert.equal((await plan()).month.reserved, 0)
    await ok(writer, 'DELETE', '/personal/schedules/' + future.job_id, undefined, 204)
    assert.equal((await futurePlan()).month.remaining, pkg.monthly_limit)

    await ok(admin, 'PATCH', path, { monthly_limit: hold })
    const concurrent = await Promise.all([crm(writer, 'POST', '/jobs', writing), crm(writer, 'POST', '/jobs', writing)])
    assert.deepEqual(concurrent.map(r => r.statusCode).sort(), [202, 429])
    const job = concurrent.find(r => r.statusCode === 202)!.json().job_id
    assert.equal((await plan()).month.reserved, hold)
    // Simulated articles run in one burst. Keep provider throttling
    // independent of the customer's daily and monthly limits being tested.
    const runtime = { ...config, providerLimits: { ...config.providerLimits,
      openai: { ...config.providerLimits.openai, tokensPerMinute: 2_000_000 } } }
    const run = async (missing = false, input = 1000) => runWriterOnce(root, runtime, {
      async outline() { return { outline: { title: 'Bài Credit', searchIntent: 'Viết bài', audience: 'Bạn đọc',
        angle: 'Ví dụ', questions: [], sections: [] }, usage: { input: 400, output: 100 }, responseId: null, model } },
      async generate() { return { usage: missing ? null : { input, output: 500 }, responseId: null, model,
        article: { Title: 'Bài Credit', Content: '<p>Bài</p>', Slug: 'bai', Desc: 'Bài', Description: 'Bài', Keywords: ['bài'] } } },
      async repair() { throw new WorkerError('AI_REQUEST', 'No usage for this rejected call', false) },
    })
    // Changing the conversion after booking does not reprice work already accepted.
    await ok(admin, 'PATCH', path, { ...pkg, credit_value_vnd: 2 })
    assert.ok(await run())
    const actual = config.usdToVnd * 2000 / 1_000_000
    const result = await ok(writer, 'GET', '/personal/jobs/' + job)
    assert.equal(result.status, 'ready')
    assert.equal(result.credit_amount, actual)
    assert.equal(result.credit_status, 'used')
    const after = await plan()
    assert.equal(after.month.used, actual)
    assert.equal(after.month.reserved, 0)
    assert.equal(after.month.remaining, pkg.monthly_limit - actual)
    const next = await ok(writer, 'POST', '/jobs', { ...writing, model: otherModel }, 202)
    assert.ok(await run(true))
    assert.equal((await ok(writer, 'GET', '/personal/jobs/' + next.job_id)).credit_status, 'pending')
    const usage = await ok(admin, 'GET', path + '/usage')
    assert.ok(usage.reservations.find((r: any) => r.job_id === next.job_id).pending_cost)
    const settle = path + '/credits/' + next.job_id + '/settle'
    assert.equal((await crm(writer, 'POST', settle, { actual_vnd: 0 })).statusCode, 403)
    assert.equal((await crm(admin, 'DELETE', '/jobs/' + next.job_id)).statusCode, 409)
    await ok(admin, 'POST', settle, { actual_vnd: 81 }, 204)
    assert.equal((await crm(admin, 'POST', settle, { actual_vnd: 81 })).statusCode, 409)
    assert.equal((await plan()).month.used, actual + 40.5)
    assert.equal((await plan()).month.reserved, 0)
    await ok(admin, 'PATCH', path, { quota_mode: 'articles', monthly_limit: 5, allowed_models: [model] })
    const articles = await plan()
    assert.equal(articles.month.remaining, 5)
    assert.deepEqual(articles.models.map((m: any) => m.model), [model])
    assert.equal((await crm(writer, 'POST', '/jobs', { ...writing, model: otherModel })).json().error.code, 'model_not_allowed')
    await ok(admin, 'PATCH', path, { quota_mode: 'credits', monthly_limit: 50000 })
    const restored = await plan()
    assert.deepEqual(restored.allowed_models, [])
    assert.equal(restored.month.used, actual + 40.5)

    // Model prices can change between accepting a job and running it. Stop
    // before the first AI call, including an optional outline.
    const repriced = await ok(writer, 'POST', '/jobs', writing, 202)
    const priceId = randomUUID()
    await collection(root, 'model_prices').insertOne({
      _id: priceId, provider: 'openai', model, effective_at: new Date(), rates: { total: '5' },
    })
    let aiCalls = 0
    assert.ok(await runWriterOnce(root, runtime, {
      async outline() { aiCalls++; throw new Error('must not call AI') },
      async generate() { aiCalls++; throw new Error('must not call AI') },
    }))
    assert.equal(aiCalls, 0)
    assert.equal(await collection(root, 'ai_attempts').countDocuments({ job_id: repriced.job_id }), 0)
    assert.equal((await ok(writer, 'GET', '/personal/jobs/' + repriced.job_id)).credit_status, 'released')
    await collection(root, 'model_prices').deleteOne({ _id: priceId })

    // Unexpected usage reported outside the authorized bound is quarantined
    // for reconciliation. It cannot consume a different article's hold.
    const quote = creditHoldAt(restored.models.find((item: any) => item.model === model), writing.length)!
    const limit = Math.ceil(restored.month.used + 2 * quote) + 10
    await ok(admin, 'PATCH', path, { monthly_limit: limit })
    const over = await ok(writer, 'POST', '/jobs', writing, 202)
    const waiting = await ok(writer, 'POST', '/jobs', writing, 202)
    assert.ok(await run(false, 999000))
    const capped = await ok(admin, 'GET', path + '/usage')
    assert.equal(capped.month.used, restored.month.used)
    assert.equal(capped.month.reserved, quote * 2)
    const excess = capped.reservations.find((r: any) => r.job_id === over.job_id)
    assert.equal(excess.pending_reason, 'over_budget')
    assert.equal(Number(excess.reported_vnd), config.usdToVnd)
    assert.equal(excess.waived_credits, undefined)
    assert.equal(await collection(root, 'ai_attempts').countDocuments({ job_id: over.job_id, stage: 'seo_repair' }), 0)
    const dispute = path + '/credits/' + over.job_id + '/settle'
    assert.equal((await crm(admin, 'POST', dispute, { actual_vnd: config.usdToVnd })).json().error.code, 'credit_settlement_insufficient')
    assert.ok(await runWriterOnce(root, runtime, {
      async outline() { throw new WorkerError('AI_REQUEST', 'Terminal rejection', false) },
      async generate() { throw new WorkerError('AI_REQUEST', 'Terminal rejection', false) },
    }))
    const terminal = await ok(writer, 'GET', '/personal/jobs/' + waiting.job_id)
    assert.equal(terminal.status, 'failed')
    assert.equal(terminal.credit_status, 'released')
    assert.equal((await plan()).month.reserved, quote)
    await ok(admin, 'POST', dispute, { actual_vnd: 120 }, 204)
    assert.equal((await plan()).month.reserved, 0)
    assert.equal((await plan()).month.used, restored.month.used + 120)

    // Four calls priced at 375đ each. A customer with only 600 Credit
    // must be blocked even if the first call alone would fit.
    const charged = (await plan()).month.used
    await collection(root, 'model_prices').insertOne({ _id: randomUUID(), provider: 'openai',
      model: otherModel, effective_at: new Date(), rates: { total: 0, request: '0.015' } })
    const expensive = { ...writing, model: otherModel }
    await ok(admin, 'PATCH', path, { monthly_limit: 50000, daily_limit: 600 })
    const short = await crm(writer, 'POST', '/jobs', expensive)
    assert.equal(short.statusCode, 429)
    assert.match(short.json().error.message, /1\.500 Credit/)
    assert.equal((await crm(writer, 'POST', '/schedules', { ...scheduled, model: otherModel })).statusCode, 429)
    await ok(admin, 'PATCH', path, { daily_limit: 50000 })
    const costly = await ok(writer, 'POST', '/jobs', expensive, 202)
    assert.equal((await plan()).month.reserved, 1500)
    let calls = 0
    const billableFailure = async () => {
      calls++
      throw new WorkerError('AI_ARTICLE', 'Billed incomplete output', true, 0, {
        responseId: null, model: otherModel, usage: { input: 100, output: 50 },
      })
    }
    for (let i = 0; i < 3; i++) {
      await collection(root, 'jobs').updateOne({ _id: costly.job_id }, { $set: { available_at: new Date(0) } })
      assert.ok(await runWriterOnce(root, runtime, { outline: billableFailure, generate: billableFailure }))
      if (i < 2) assert.equal((await plan()).month.reserved, 1500)
    }
    assert.equal(calls, 4, 'neither the fifth call nor a new budget is allowed after a retry')
    const exhausted = await collection(root, 'jobs').findOne({ _id: costly.job_id })
    assert.equal(exhausted?.status, 'failed')
    assert.equal(exhausted?.error_code, 'CREDIT_BUDGET_EXCEEDED')
    assert.equal((await plan()).month.reserved, 0)
    assert.equal((await plan()).month.used, charged + 1500)
    const attempts = await collection(root, 'ai_attempts').find({ job_id: costly.job_id }).toArray()
    assert.ok(attempts.every(a => a.credit_ceiling_usd === '0.015000000000' && a.credit_output_limit > 0))
  })
  await t.test('a retired model cannot block locking an existing personal login or allow new grants', async () => {
    const pkg = { key_mode: 'service', allowed_models: ['gpt-4.1'], monthly_limit: 5 }
    const fields = { ...pkg, name: 'Writer', email: 'writer@example.test', login: { username: 'writer', password } }
    assert.equal((await crm(admin, 'POST', '/customers', { ...fields, max_length: 599 })).json().error.code, 'invalid_package_length')
    const account = await ok(admin, 'POST', '/customers', fields, 201)
    const user = await collection(root, 'users').findOne({ customer_id: account.id })
    const writer = await actor(user!._id)
    const path = '/customers/' + account.id
    const models = collection(root, 'ai_models')
    await models.updateOne({ _id: 'gpt-4.1' }, { $set: { enabled: false } })
    try {
      assert.deepEqual((await ok(writer, 'GET', '/personal/plan')).models, [])
      assert.equal((await crm(admin, 'POST', '/customers', fields)).json().error.code, 'model_unavailable')
      assert.equal((await crm(admin, 'PATCH', path, { monthly_limit: 10 })).json().error.code, 'model_unavailable')
      await ok(admin, 'PATCH', path, { ...pkg, daily_limit: null, login: { enabled: false } })
      assert.equal((await crm(writer, 'GET', '/personal/plan')).statusCode, 401)
      await ok(admin, 'PATCH', path, { login: { password: 'Fixture-another-password' } })
    } finally {
      await models.updateOne({ _id: 'gpt-4.1' }, { $set: { enabled: true } })
      await ok(admin, 'DELETE', path, undefined, 204)
    }
  })
  await t.test('root can grant and revoke a login on an existing customer, and deleting it removes the login', async () => {
    const account = await ok(admin, 'POST', '/customers', { name: 'Editor', email: 'editor@example.test' }, 201)
    const path = '/customers/' + account.id
    await ok(admin, 'PATCH', path, { login: { username: 'editor', password } })
    const user = await collection(root, 'users').findOne({ customer_id: account.id })
    const editor = await actor(user!._id)
    assert.equal((await ok(editor, 'GET', '/session')).partner, null)
    assert.equal((await ok(editor, 'GET', '/personal/plan')).month, null)
    await ok(admin, 'PATCH', path, { login: { enabled: false } })
    assert.equal((await crm(editor, 'GET', '/websites')).statusCode, 401)
    await ok(admin, 'PATCH', path, { login: { enabled: true, password: 'Fixture-another-password' } })
    assert.equal((await crm(editor, 'GET', '/websites')).statusCode, 401)
    await ok(admin, 'DELETE', path, undefined, 204)
    assert.equal(await collection(root, 'users').findOne({ customer_id: account.id }), null)
  })
  await t.test('root can disable and restore a group and reset its account without affecting another', async () => {
    await ok(admin, 'PATCH', `/partners/${first.id}`, { enabled: false })
    assert.equal((await crm(a, 'GET', '/customers')).statusCode, 401)
    assert.equal((await crm(personal, 'GET', '/personal/plan')).statusCode, 401)
    assert.equal((await publicApi(tokenA, siteA, 'GET', '/v1/usage')).statusCode, 403)
    assert.equal((await crm(b, 'GET', '/customers')).statusCode, 200)
    assert.equal((await crm(admin, 'GET', `/customers?workspace=${first.id}`)).statusCode, 200)
    await ok(admin, 'PATCH', `/partners/${first.id}`, { enabled: true })
    assert.equal((await publicApi(tokenA, siteA, 'GET', '/v1/usage')).statusCode, 200)
    const newPassword = 'Another-fixture-password-123'
    await ok(admin, 'POST', `/partners/${second.id}/password`, { password: newPassword }, 204)
    assert.equal((await crm(b, 'GET', '/customers')).statusCode, 401)
    assert.ok(await verifyPassword(newPassword, (await collection(root, 'users').findOne({ _id: userB!._id }))!.password_hash))
  })
})
