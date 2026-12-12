import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import test from 'node:test'
import { build } from 'esbuild'
import type { HTTPMethods } from 'fastify'
import nodemailer from 'nodemailer'
import { chromium, type Page } from 'playwright'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { collection, connect } from '../src/db.js'
import { migrate } from '../src/migrate.js'
import { digest, hashPassword } from '../src/security.js'
import { widgetSignature } from '../src/widget-access.js'
import { siteProofMessage } from '../src/site-proof.js'
import { effectiveConfig } from '../src/runtime-settings.js'
import { WorkerError } from '../src/worker/provider.js'
import { runWriterOnce } from '../src/worker/writer.js'

for (const credits of [false, true]) test(`customer CRM (${credits ? 'actual-cost Credits' : 'article quota'}): provision, OTP, own website, widget without a CRM session and scheduled publication`, {
  skip: !process.env.CRM_TEST_MONGODB_URI, timeout: 120_000,
}, async t => {
  const name = 'crm_personal_test_' + randomBytes(10).toString('hex')
  const db = connect(process.env.CRM_TEST_MONGODB_URI!, name)
  t.after(async () => {
    try {
      assert.ok(db.db.databaseName.startsWith('crm_personal_test_'))
      await db.db.dropDatabase()
    } finally { await db.client.close() }
  })
  await migrate(db)
  if (credits) await collection(db, 'model_prices').insertOne({ _id: randomUUID(), provider: 'openai',
    model: 'gpt-4.1', effective_at: new Date(0), rates: { total: '1' } })
  const password = 'Test-only-password-42'
  await collection(db, 'users').insertOne({ _id: randomUUID(), role: 'root', username: 'admin',
    password_hash: await hashPassword(password), email: 'admin@example.test', email_revision: 1, email_verified_at: new Date() })
  const otp = new Map<string, string>()
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail({ to, text }) {
      otp.set(to.address, text.match(/\b\d{8}\b/)[0])
      return { accepted: [to.address] }
    }, close() {},
  }))
  const origin = 'http://localhost:3280'
  const config = { ...loadConfig(), origin, usdToVnd: 25_000, production: false, secureCookies: false, mongodbDatabase: name,
    encryptionKey: randomBytes(32), serviceKeys: { openai: 'test-service', anthropic: undefined, xai: undefined, 'openai-compatible': undefined },
    mail: { host: 'test.example.test', secure: true, port: 465, from: 'sender@example.test', allowInsecureLocal: false },
  }
  const app = await buildApp(db, config, false)
  t.after(() => app.close())
  const { outputFiles } = await build({
    entryPoints: ['web/src/main.tsx'], bundle: true, format: 'iife', platform: 'browser', jsx: 'automatic',
    write: false, loader: { '.woff': 'empty', '.woff2': 'empty' }, outdir: '/tmp/crm-personal-ui',
    define: { 'process.env.NODE_ENV': '"test"' },
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const errors: string[] = []
  const creditAttempts: string[] = []
  const scheduleAttempts: string[] = []
  async function login(username: string, hash: string) {
    const page = await browser.newPage({ viewport: { width: 1370, height: 970 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(15_000)
    page.on('pageerror', err => errors.push(err.message))
    await page.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      assert.equal(url.origin, origin)
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script src="/main.js"></script></body></html>' })
      if (url.pathname === '/main.js' || url.pathname === '/main.css') return route.fulfill({
        contentType: url.pathname.endsWith('js') ? 'text/javascript' : 'text/css',
        body: outputFiles.find(file => file.path.endsWith(url.pathname))!.text,
      })
      if (!url.pathname.startsWith('/api/')) return route.fulfill({ status: 204 })
      const response = await app.inject({ method: req.method() as HTTPMethods, url: url.pathname + url.search,
        headers: await req.allHeaders(), payload: req.postData() ?? undefined })
      if (response.statusCode >= 400 && url.pathname !== '/api/crm/session/bootstrap') errors.push(url.pathname + ' ' + response.statusCode)
      if (response.statusCode === 202 && req.method() === 'POST' && (
        url.pathname === '/api/crm/schedules' || url.pathname === '/api/crm/jobs' && req.postDataJSON()?.keyword === 'Bài dùng tín dụng'
      )) {
        const attempts = url.pathname === '/api/crm/schedules' ? scheduleAttempts : creditAttempts
        attempts.push(response.json().job_id)
        // The first write commits but the browser never receives the confirmation.
        if (attempts.length === 1) return route.abort('failed')
      }
      const cookie = response.headers['set-cookie']
      return route.fulfill({
        status: response.statusCode, contentType: String(response.headers['content-type'] ?? 'application/json'), body: response.rawPayload,
        headers: cookie ? { 'set-cookie': String(cookie) } : {},
      })
    })
    await page.goto(origin + '/#' + hash)
    await page.getByLabel('Tên đăng nhập', { exact: true }).fill(username)
    await page.getByLabel('Mật khẩu', { exact: true }).fill(password)
    await page.getByRole('button', { name: /Đăng nhập/ }).click()
    const input = page.getByLabel('Mã OTP', { exact: true })
    await input.waitFor()
    await input.fill(otp.get(username + '@example.test')!)
    await page.getByRole('button', { name: 'Xác minh và đăng nhập' }).click()
    await page.locator('.crm-sidebar').waitFor()
    return page
  }
  async function select(page: Page, label: string, option: string) {
    await page.locator('.ant-modal').getByLabel(label, { exact: true }).click()
    await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content').filter({ hasText: option }).first().click()
  }
  const admin = await login('admin', 'customers')
  await admin.getByRole('button', { name: 'Thêm khách hàng' }).click()
  await admin.getByLabel('Tên khách hàng', { exact: true }).fill('Minh Anh')
  await admin.getByLabel('Email', { exact: true }).fill('editor@example.test')
  await admin.getByText('Cấp tài khoản CRM cá nhân').click()
  await admin.getByLabel('Tên đăng nhập', { exact: true }).fill('editor')
  await admin.getByLabel('Mật khẩu ban đầu', { exact: true }).fill(password)
  if (credits) {
    await select(admin, 'Gói viết bài', 'Cấp Credit theo chi phí')
    await admin.getByLabel('Credit/tháng', { exact: true }).fill('5000')
    await admin.getByLabel('Credit/ngày', { exact: true }).fill('4900')
    assert.equal(await admin.getByLabel('Chi phí AI cho 1 Credit (đồng)', { exact: true }).inputValue(), '1')
    assert.equal(await admin.locator('.ant-modal').getByText('Model được phép').count(), 0)
  } else {
    await select(admin, 'Gói viết bài', 'Cấp tín dụng tháng')
    await admin.getByLabel('Tín dụng (số bài/tháng)', { exact: true }).fill('5')
    await admin.getByLabel('Số bài/ngày', { exact: true }).fill('2')
    await select(admin, 'Model được phép', 'GPT-4.1')
    await admin.keyboard.press('Escape')
  }
  await admin.getByLabel('Độ dài tối đa (từ)', { exact: true }).fill('700')
  if (process.env.CRM_PERSONAL_SCREENSHOTS) await admin.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/admin.png' })
  await admin.getByRole('button', { name: 'Lưu khách hàng' }).click()
  await admin.getByText('Đã thêm khách hàng.', { exact: true }).waitFor()
  await admin.close()

  const page = await login('editor', 'settings')
  await page.getByText(credits ? '5.000 / 5.000 Credit còn lại' : '5 / 5 bài còn lại').waitFor()
  assert.equal(await page.locator('.crm-sidebar').getByText('Cài đặt').count(), 0)
  await page.locator('.crm-sidebar').getByRole('link', { name: 'Website', exact: true }).click()
  await page.getByRole('button', { name: 'Thêm website' }).click()
  const modal = page.locator('.ant-modal')
  assert.equal(await modal.getByLabel('Khách hàng').count(), 0)
  await modal.getByLabel('Tên hiển thị', { exact: true }).fill('Góc bếp')
  await modal.getByLabel('Tên miền', { exact: true }).fill('bep.example.com')
  await modal.getByLabel('URL webhook nhận bài', { exact: true }).fill('https://bep.example.com/articles')
  await modal.getByRole('button', { name: 'Lưu website' }).click()
  await page.getByText('Đã thêm website.').waitFor()
  await page.getByRole('button', { name: 'Cấp khóa webhook', exact: true }).click()
  await page.getByRole('button', { name: 'Cấp khóa ký webhook', exact: true }).click()
  await modal.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng', exact: true }).click()
  await page.locator('.ant-drawer-close').click()
  await page.locator('.crm-sidebar').getByRole('link', { name: 'API key riêng' }).click()
  await page.getByLabel('Base URL', { exact: true }).fill('https://ai.example.com/v1')
  await page.getByLabel('API key riêng', { exact: true }).fill('browser-fixture-key')
  await page.getByLabel('Model mặc định', { exact: true }).fill('test-1')
  await page.getByRole('button', { name: 'Lưu API key' }).click()
  await page.getByText('Đang dùng test-1').waitFor()
  await checkWidgetOnWebsite()
  await page.locator('.crm-sidebar').getByRole('link', { name: 'Bài viết & lịch đăng' }).click()
  await page.getByRole('button', { name: 'Viết bài ngay' }).click()
  await select(page, 'Website', 'Góc bếp')
  await modal.getByText('Key đã lưu', { exact: true }).click()
  await modal.getByLabel('Độ dài (600–2500 từ)', { exact: true }).fill('900')
  await modal.getByLabel('Từ khóa', { exact: true }).fill('Cách nấu cơm')
  await modal.getByRole('button', { name: 'Viết bài ngay' }).click()
  await page.getByText('Cách nấu cơm', { exact: true }).waitFor()
  assert.equal(await collection(db, 'quota_reservations').countDocuments({ status: 'used' }), 1)
  assert.equal(await collection(db, 'quota_reservations').countDocuments({ status: 'reserved' }), 0)
  await page.reload()
  await page.getByText(credits ? '4.975 / 5.000 Credit còn lại' : '4 / 5 bài còn lại').waitFor()
  if (process.env.CRM_PERSONAL_SCREENSHOTS) await page.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/personal.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Lên lịch đăng' }).click()
  await select(page, 'Website', 'Góc bếp')
  await modal.getByLabel('Giờ đăng (giờ Việt Nam)', { exact: true }).fill('2035-02-01T00:00:00')
  await modal.getByText(credits ? /02\/2035 · Còn 5.000 Credit/ : /02\/2035 · Còn 5 bài/).waitFor()
  if (credits) {
    const hint = modal.getByText(/Tạm giữ .+ Credit/).last()
    await hint.waitFor()
    const initial = await hint.textContent()
    await modal.getByLabel('Độ dài (600–700 từ)', { exact: true }).fill('600')
    assert.notEqual(await hint.textContent(), initial)
    await modal.getByLabel('Độ dài (600–700 từ)', { exact: true }).fill('700')
    assert.equal(await hint.textContent(), initial)
  }
  assert.equal(await modal.getByLabel('Độ dài (600–700 từ)', { exact: true }).inputValue(), '700')
  await modal.getByLabel('Từ khóa', { exact: true }).fill('Món ăn mùa xuân')
  // Returning from the widget rechecks usage. A transient failure must not discard the draft.
  await page.route('**/api/crm/personal/plan', route => route.fulfill({
    status: 503, json: { error: { message: 'Tạm mất kết nối thử nghiệm' } },
  }), { times: 1 })
  const focus = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await focus()
  const offline = page.getByText('Tạm mất kết nối thử nghiệm')
  await offline.waitFor()
  assert.equal(await modal.getByLabel('Từ khóa', { exact: true }).inputValue(), 'Món ăn mùa xuân')
  await focus()
  await offline.waitFor({ state: 'hidden' })
  if (process.env.CRM_PERSONAL_SCREENSHOTS) await page.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/modal.png', fullPage: true })
  await modal.getByRole('button', { name: 'Tạo lịch đăng' }).click()
  await modal.locator('.ant-alert-error').waitFor()
  await modal.getByRole('button', { name: 'Tạo lịch đăng' }).click()
  await page.getByText('Món ăn mùa xuân', { exact: true }).click()
  assert.equal(scheduleAttempts.length, 2)
  assert.equal(scheduleAttempts[0], scheduleAttempts[1])
  assert.equal((await collection(db, 'quota_reservations').findOne({ status: 'reserved' }))?.quota_month, '2035-02')
  await page.getByRole('button', { name: 'Hủy lịch', exact: true }).click()
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Hủy lịch' }).click()
  await page.getByText('Đã hủy lịch.').waitFor()
  await page.getByRole('button', { name: 'Viết bài ngay' }).click()
  await select(page, 'Website', 'Góc bếp')
  await modal.getByLabel('Từ khóa', { exact: true }).fill('Bài dùng tín dụng')
  await modal.getByRole('button', { name: 'Viết bài ngay' }).click()
  await modal.locator('.ant-alert-error').waitFor()
  await modal.getByRole('button', { name: 'Viết bài ngay' }).click()
  await modal.waitFor({ state: 'hidden' })
  assert.equal(creditAttempts.length, 2)
  assert.equal(creditAttempts[0], creditAttempts[1])
  const reservation = await collection(db, 'quota_reservations').findOne({ status: 'reserved' })
  const expected = (4975 - Number(reservation?.amount)).toLocaleString('vi-VN')
  await page.getByText(credits ? expected + ' / 5.000 Credit còn lại' : '3 / 5 bài còn lại').waitFor()
  assert.equal(await collection(db, 'quota_reservations').countDocuments({ status: 'reserved' }), 1)
  assert.equal(await collection(db, 'quota_reservations').countDocuments({ status: 'released' }), 1)
  assert.deepEqual(errors, [])

  // The editor is a different browser context with no CRM session or bearer credentials.
  async function checkWidgetOnWebsite() {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    await page.locator('.crm-sidebar').getByRole('link', { name: 'Website', exact: true }).click()
    await page.getByRole('button', { name: /^Góc bếp/ }).click()
    const drawer = page.locator('.ant-drawer')
    await drawer.getByRole('button', { name: /Cấp token/ }).click()
    await page.getByRole('button', { name: 'Cấp token website', exact: true }).click()
    const token = await modal.locator('input[readonly]').last().inputValue()
    await modal.locator('.ant-modal-footer').getByRole('button', { name: 'Đóng', exact: true }).click()
    await drawer.getByRole('button', { name: 'Đăng ký khóa ký' }).click()
    await page.getByLabel('Khóa công khai máy chủ').fill(publicKey)
    await page.getByRole('button', { name: 'Xác nhận khóa ký' }).click()
    await drawer.getByText('Đã đăng ký khóa ký').waitFor()
    await drawer.getByRole('tab', { name: 'Widget viết bài' }).click()
    for (const name of ['Laravel', 'PHP thuần']) {
      await drawer.getByRole('tab', { name, exact: true }).click()
      const download = page.waitForEvent('download')
      await drawer.getByRole('button', { name: 'Tải ZIP ' + name }).click()
      const zip = await download
      assert.match(zip.suggestedFilename(), /\.zip$/)
      const stream = await zip.createReadStream()
      const chunks: Buffer[] = []
      for await (const chunk of stream) chunks.push(chunk)
      assert.equal(Buffer.concat(chunks).subarray(0, 4).toString('hex'), '504b0304')
    }
    await drawer.getByRole('button', { name: 'Cho widget dùng key CRM' }).click()
    await page.getByRole('button', { name: 'Cho phép', exact: true }).click()
    await drawer.getByRole('button', { name: 'Tắt quyền dùng key CRM' }).waitFor()
    if (process.env.CRM_PERSONAL_SCREENSHOTS) await page.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/permission.png' })

    const site = await collection(db, 'sites').findOne({ domain: 'bep.example.com' })
    assert.equal(digest(token), site!.token_hash)
    const siteId = site!._id
    const editorOrigin = 'https://bep.example.com'
    const crm = 'https://crm.example.com'
    const path = `/v1/widget/${siteId}/previews`
    const expires = String(Math.floor(Date.now() / 1000) + 600)
    const signature = widgetSignature(digest(token), siteId, editorOrigin, expires)
    const editor = await browser.newPage({ reducedMotion: 'reduce' })
    editor.setDefaultTimeout(12_000)
    const runtime = await effectiveConfig(db, config)
    const usedKeys: string[] = []
    editor.on('pageerror', error => errors.push(error.message))
    await editor.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin === editorOrigin && url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
        <meta charset="utf-8"><form id="article"><input name="title"><textarea name="body"></textarea><span id="tools"></span></form>
        <script src="${crm}/widget/v1/ai-writer.js?site=${siteId}&expires=${expires}&signature=${signature}" data-csrf-token="editor-csrf" data-authorize-url="/authorize"></script>
        <script>AIWriter.mount({ mount: '#tools', form: '#article', fields: {Title: '[name=title]', Content: '[name=body]'} })</script>` })
      const headers = await req.allHeaders()
      if (url.origin === editorOrigin && url.pathname === '/authorize') {
        assert.equal(headers['x-csrf-token'], 'editor-csrf')
        const { id, body } = req.postDataJSON()
        assert.doesNotMatch(body, /api_key|base_url|browser-fixture-key|ai\.example\.com/)
        const nonce = randomBytes(16).toString('hex')
        const time = String(Math.floor(Date.now() / 1000))
        const data = siteProofMessage({ id: siteId, token_hash: digest(token) }, 'POST', path, editorOrigin, body, id, '', time, nonce)
        return route.fulfill({ json: { proof: time + '.' + nonce + '.' + sign('sha256', Buffer.from(data), keys.privateKey).toString('base64url') } })
      }
      assert.equal(url.origin, crm)
      assert.equal(headers.cookie, undefined)
      assert.equal(headers.authorization, undefined)
      const response = await app.inject({ method: req.method() as HTTPMethods, url: url.pathname + url.search,
        headers, payload: req.postData() ?? undefined })
      assert.ok(response.statusCode < 400, url.pathname + ' ' + response.statusCode)
      assert.doesNotMatch(response.body, /browser-fixture-key|ai\.example\.com|encrypted_key/)
      if (req.method() === 'POST') {
        assert.equal(url.pathname, path)
        assert.ok(await runWriterOnce(db, runtime, {
          async outline() { throw new WorkerError('AI_REQUEST', 'Rejected with no usage', false) },
          async generate(input) {
            usedKeys.push(input.key)
            return { model: input.model, usage: { input: 800, output: 200 }, responseId: null, article: {
              Title: 'Món ngon', Slug: 'mon-ngon', Content: '<p>Công thức</p>', Desc: 'Bếp', Description: 'Món ngon', Keywords: ['bếp'],
            } }
          },
          async repair() { throw new WorkerError('AI_REQUEST', 'Rejected with no usage', false) },
        }))
      }
      return route.fulfill({ status: response.statusCode, body: response.rawPayload, headers: Object.fromEntries(
        Object.entries(response.headers).filter(([key]) => key.startsWith('access-control') || key === 'content-type').map(([k, v]) => [k, String(v)])) })
    })
    await editor.goto(editorOrigin)
    const dialog = editor.getByRole('dialog')
    for (const useKey of [true, false]) {
      await editor.getByRole('button', { name: 'Viết bài AI' }).click()
      await dialog.getByText(credits ? /Còn 5.000 Credit tháng này.+Tạm giữ/ : /Tín dụng CRM · Còn 5 bài/).waitFor()
      const length = dialog.locator('[name="length"]')
      assert.equal(await length.inputValue(), '700')
      assert.equal(await length.getAttribute('max'), '700')
      if (credits && !useKey) {
        const hint = dialog.locator('.form-intro small')
        const longer = await hint.textContent()
        await length.fill('600')
        assert.notEqual(await hint.textContent(), longer)
        await length.fill('700')
        assert.equal(await hint.textContent(), longer)
      }
      if (useKey) {
        await dialog.getByRole('checkbox', { name: 'Dùng key riêng' }).check()
        await dialog.getByText(/Key đã lưu trong CRM · test-1/).waitFor()
        assert.equal(await length.inputValue(), '800')
        assert.equal(await length.getAttribute('max'), '2500')
      }
      await dialog.getByLabel('Từ khóa', { exact: true }).fill(useKey ? 'Bếp gia đình' : 'Nấu ăn')
      await dialog.getByRole('checkbox', { name: /dữ liệu tìm kiếm/ }).uncheck()
      if (useKey !== credits && process.env.CRM_PERSONAL_SCREENSHOTS) await editor.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/editor.png' })
      await dialog.getByRole('button', { name: 'Viết ngay' }).click()
      await dialog.getByRole('button', { name: 'Áp dụng' }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await editor.locator('[name=title]').inputValue(), 'Món ngon')
      assert.match(await editor.locator('[name=body]').inputValue(), /Công thức/)
      assert.equal(await collection(db, 'quota_reservations').countDocuments({}), useKey ? 0 : 1)
    }
    assert.deepEqual(usedKeys, ['browser-fixture-key', 'test-service'])
    await drawer.getByRole('button', { name: 'Tắt quyền dùng key CRM' }).click()
    await page.getByRole('button', { name: 'Tắt quyền', exact: true }).click()
    await drawer.getByRole('button', { name: 'Cho widget dùng key CRM' }).waitFor()
    await editor.getByRole('button', { name: 'Viết bài AI' }).click()
    await dialog.getByText(credits ? /Còn 4.975 Credit tháng này/ : /Tín dụng CRM · Còn 4 bài/).waitFor()
    assert.equal(await dialog.getByRole('checkbox', { name: 'Dùng key riêng' }).isVisible(), false)
    await editor.close()
    await page.locator('.ant-drawer-close').click()
  }
})
