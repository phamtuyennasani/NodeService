import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import { build } from 'esbuild'
import type { HTTPMethods } from 'fastify'
import nodemailer from 'nodemailer'
import { chromium, type Page } from 'playwright'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { collection, connect } from '../src/db.js'
import { migrate } from '../src/migrate.js'
import { hashPassword } from '../src/security.js'

test('customer CRM: provision, OTP login, own website, saved key, credits and scheduled publication', {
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
  const app = await buildApp(db, { ...loadConfig(), origin, production: false, secureCookies: false, mongodbDatabase: name,
    encryptionKey: randomBytes(32), serviceKeys: { openai: 'test-service', anthropic: undefined, xai: undefined, 'openai-compatible': undefined },
    mail: { host: 'test.example.test', secure: true, port: 465, from: 'sender@example.test', allowInsecureLocal: false },
  }, false)
  t.after(() => app.close())
  const { outputFiles } = await build({
    entryPoints: ['web/src/main.tsx'], bundle: true, format: 'iife', platform: 'browser', jsx: 'automatic',
    write: false, loader: { '.woff': 'empty', '.woff2': 'empty' }, outdir: '/tmp/crm-personal-ui',
    define: { 'process.env.NODE_ENV': '"test"' },
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const errors: string[] = []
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
      const cookie = response.headers['set-cookie']
      return route.fulfill({
        status: response.statusCode, contentType: 'application/json', body: response.body,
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
  await select(admin, 'Gói viết bài', 'Cấp tín dụng tháng')
  await admin.getByLabel('Tín dụng (số bài/tháng)', { exact: true }).fill('5')
  await select(admin, 'Model được phép', 'GPT-4.1')
  await admin.keyboard.press('Escape')
  if (process.env.CRM_PERSONAL_SCREENSHOTS) await admin.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/admin.png' })
  await admin.getByRole('button', { name: 'Lưu khách hàng' }).click()
  await admin.getByText('Đã thêm khách hàng.', { exact: true }).waitFor()
  await admin.close()

  const page = await login('editor', 'settings')
  await page.getByText('5 / 5 bài còn lại').waitFor()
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
  await page.getByRole('button', { name: 'Về bài viết' }).click()
  await page.getByRole('button', { name: 'Viết bài ngay' }).click()
  await select(page, 'Website', 'Góc bếp')
  await modal.getByText('Key đã lưu', { exact: true }).click()
  await modal.getByLabel('Từ khóa', { exact: true }).fill('Cách nấu cơm')
  await modal.getByRole('button', { name: 'Viết bài ngay' }).click()
  await page.getByText('Cách nấu cơm', { exact: true }).waitFor()
  assert.equal(await collection(db, 'quota_reservations').countDocuments({}), 0)
  await page.reload()
  await page.getByText('5 / 5 bài còn lại').waitFor()
  if (process.env.CRM_PERSONAL_SCREENSHOTS) await page.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/personal.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Lên lịch đăng' }).click()
  await select(page, 'Website', 'Góc bếp')
  await modal.getByLabel('Giờ đăng (giờ Việt Nam)', { exact: true }).fill('2035-02-01T00:00:00')
  await modal.getByText(/02\/2035 · Còn 5 bài/).waitFor()
  await modal.getByLabel('Từ khóa', { exact: true }).fill('Món ăn mùa xuân')
  if (process.env.CRM_PERSONAL_SCREENSHOTS) await page.screenshot({ path: process.env.CRM_PERSONAL_SCREENSHOTS + '/modal.png', fullPage: true })
  await modal.getByRole('button', { name: 'Tạo lịch đăng' }).click()
  await page.getByText('Món ăn mùa xuân', { exact: true }).click()
  assert.equal((await collection(db, 'quota_reservations').findOne({ status: 'reserved' }))?.quota_month, '2035-02')
  await page.getByRole('button', { name: 'Hủy lịch', exact: true }).click()
  await page.locator('.ant-popconfirm').getByRole('button', { name: 'Hủy lịch' }).click()
  await page.getByText('Đã hủy lịch.').waitFor()
  await page.getByRole('button', { name: 'Viết bài ngay' }).click()
  await select(page, 'Website', 'Góc bếp')
  await modal.getByLabel('Từ khóa', { exact: true }).fill('Bài dùng tín dụng')
  await modal.getByRole('button', { name: 'Viết bài ngay' }).click()
  await page.getByText('4 / 5 bài còn lại').waitFor()
  assert.equal(await collection(db, 'quota_reservations').countDocuments({ status: 'reserved' }), 1)
  assert.equal(await collection(db, 'quota_reservations').countDocuments({ status: 'released' }), 1)
  assert.deepEqual(errors, [])
})
