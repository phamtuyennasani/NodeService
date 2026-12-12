import assert from 'node:assert/strict'
import test from 'node:test'
import { Decimal } from 'decimal.js'
import { priceUsage, syncXaiPrices } from '../src/worker/pricing.js'
import type { Database } from '../src/db.js'
import { creditRates, fitRequest, jobCreditLimit, lengthTier, maximumUsd } from '../src/credit-budget.js'
import { creditRequestBound, generateArticle, generateOutline, repairArticle, WorkerError, type GenerateInput } from '../src/worker/provider.js'

test('credit authorization prices context, cache writes and per-request fees conservatively', () => {
  const rates = creditRates({
    input: '0.15', cachedInput: '0.01', output: 1, cacheWrite1h: 2, request: '0.000005',
    longContext: { threshold: 100, input: '0.85', output: 3 },
  })!
  assert.equal(maximumUsd(rates, 1000, 2000).toString(), '0.008005')
  assert.equal(creditRates({}), null)
  assert.equal(creditRates({ total: 0 }), null)
  assert.equal(creditRates({ output: 1 }), null)
  assert.equal(fitRequest(rates, { input: 1000, output: 2000 }, new Decimal('0.002004')), null)
  const cap = fitRequest(rates, { input: 1000, output: 2000 }, new Decimal('0.00500799'))!
  assert.equal(cap.output, 1000)
  assert.ok(cap.usd.lte('0.00500799'))
  assert.ok(maximumUsd(rates, 1000, cap.output + 1).gt('0.00500799'))
  assert.equal(lengthTier(701), 800)
  assert.equal(lengthTier(701, 725), 725)
  assert.ok(jobCreditLimit(rates, 2500, 25000, 1) > jobCreditLimit(rates, 600, 25000, 1))
  const fixed = creditRates({ total: 0, request: '0.015' })!
  assert.equal(jobCreditLimit(fixed, 800, 25000, 1), 1500)
  assert.equal(fitRequest(fixed, { input: 1, output: 1 }, new Decimal('0.014999')), null)
})

test('xAI authorization uses both tariffs and long context even when the CRM shows a blended price', async () => {
  const prices: any[] = []
  const db = { db: { collection: () => ({
    findOne: async () => null, insertOne: async (price: unknown) => { prices.push(price) },
  }) } } as unknown as Database
  await syncXaiPrices(db, 'fixture-key', async () => Response.json({ models: [{
    id: 'test', prompt_text_token_price: 10_000, completion_text_token_price: 40_000,
    long_context_threshold: 1000, prompt_text_token_price_long_context: 30_000,
    completion_text_token_price_long_context: 90_000,
  }] }))
  const raw = prices[0].rates
  assert.equal(raw.total, 2.5)
  const rates = creditRates(raw)!
  assert.equal(maximumUsd(rates, 1000, 1000).toString(), '0.012')
  assert.equal(priceUsage('xai', raw, { input: 100, output: 200 }).amount, '0.000900000000')
  assert.equal(priceUsage('xai', raw, { input: 2000, output: 1000 }).amount, '0.015000000000')
})

for (const provider of ['openai', 'xai', 'anthropic', 'openai-compatible'] as const) {
  test(`Credit output caps survive reasoning and retry growth for ${provider}`, async () => {
    const input: GenerateInput = {
      provider, key: 'dummy-secret', model: 'test', baseUrl: 'https://example.test/v1',
      keyword: 'Chủ đề', length: 800, tone: 'Rõ ràng', style: 'SEO', source: null, instructions: null,
      tokenBudget: { reasoningTokens: 10000, minimumOutputTokens: { article: 32768, outline: 32768, repair: 32768 } },
      signal: new AbortController().signal,
    }
    const rates = creditRates({ total: 1 })!
    const more = creditRequestBound({ ...input, instructions: 'x'.repeat(4000) }, 'draft')
    assert.ok(more.input >= creditRequestBound(input, 'draft').input + 4000)
    const repair = { ...input, draft: { Title: 'Bài', SeoTitle: 'SEO', Content: '<p>Bài</p>',
      Slug: 'bai', Desc: 'A', Description: 'B', Keywords: ['bài'] }, issues: [{ key: 'headingStructure' as const, message: 'Thiếu đề mục' }] }
    for (const stage of ['outline', 'draft', 'seo_repair'] as const) {
      const bound = creditRequestBound(stage === 'seo_repair' ? repair : input, stage)
      assert.equal(bound.output, 32768)
      const approval = fitRequest(rates, bound, maximumUsd(rates, bound.input, 900))!
      assert.equal(approval.output, 900)
      const observed: number[] = []
      const fake: typeof fetch = async (_, options) => {
        const text = String(options?.body)
        assert.ok(Buffer.byteLength(text) <= bound.input)
        const body = JSON.parse(text)
        observed.push(body.max_tokens ?? body.max_output_tokens)
        if (body.stream_options) return new Response('unsupported stream_options', { status: 400 })
        return new Response('', { status: 401 })
      }
      let retries = 0
      const params = { creditOutputLimit: approval.output, beforeCompatibilityRetry: async () => { retries++ } }
      await assert.rejects(async () => {
        if (stage === 'draft') await generateArticle({ ...input, ...params }, fake)
        else if (stage === 'outline') await generateOutline({ ...input, ...params }, fake)
        else await repairArticle({ ...repair, ...params }, fake)
      }, (error: unknown) => error instanceof WorkerError && error.code === 'AI_AUTH')
      assert.equal(retries, provider === 'openai-compatible' ? 1 : 0)
      assert.deepEqual(observed, retries ? [900, 900] : [900])
    }
  })
}
