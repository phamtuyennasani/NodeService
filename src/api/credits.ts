import { Decimal } from 'decimal.js'
import type { Config, Provider } from '../config.js'
import { collection, sessionOf, type MongoSource } from '../db.js'
import { creditRates, jobCreditLimit, lengthTier } from '../credit-budget.js'
import type { CreditQuote } from '../credit-quote.js'

export interface CreditTerms {
  quota_mode?: 'articles' | 'credits'
  credit_value_vnd?: number | null
}

export interface CreditHold {
  quota_mode: 'credits'
  amount: number
  credit_value_vnd: number
  usd_to_vnd: number
}

export function creditsForVnd(vnd: Decimal, value: number) {
  if (vnd.isZero()) return 0
  return Decimal.max('0.01', vnd.div(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)).toNumber()
}

export async function creditHolds(source: MongoSource, config: Config, terms: CreditTerms & { max_length?: number | null },
  models: { provider: Provider, model: string }[], words?: number) {
  const holds = new Map<string, CreditHold & CreditQuote>()
  if (!models.length) return holds
  const session = sessionOf(source)
  const settings = await collection<{ values: { usd_to_vnd: number } }>(source, 'runtime_settings')
    .findOne({ _id: 'crm' }, { session, projection: { 'values.usd_to_vnd': 1 } })
  const exchangeRate = settings?.values.usd_to_vnd ?? config.usdToVnd
  const value = terms.credit_value_vnd ?? 1
  // A model may have years of historical prices. Read just the latest
  // effective row for each model/provider pair, including a zero-price row.
  const prices = await collection(source, 'model_prices').aggregate<{
    _id: { provider: Provider, model: string }, rates: unknown
  }>([
    { $match: { $or: models.map(({ provider, model }) => ({ provider, model })), effective_at: { $lte: new Date() } } },
    { $sort: { provider: 1, model: 1, effective_at: -1, _id: -1 } },
    { $group: { _id: { provider: '$provider', model: '$model' }, rates: { $first: '$rates' } } },
  ], { session }).toArray()
  for (const { _id: { provider, model }, rates } of prices) {
    const ratesForCredit = creditRates(rates)
    if (!ratesForCredit) continue
    const quote = (length: number) => jobCreditLimit(ratesForCredit, lengthTier(length, terms.max_length), exchangeRate, value)
    const amount = quote(words ?? 1200)
    if (!Number.isSafeInteger(amount)) continue
    const hold: CreditHold & CreditQuote = { quota_mode: 'credits', amount, credit_value_vnd: value, usd_to_vnd: exchangeRate }
    // Only send the table to the model picker. Jobs store one approved amount.
    if (words == null) {
      hold.credit_holds = []
      const max = Math.min(terms.max_length ?? 2500, 2500)
      for (let words = 600; words < max; words += 100) hold.credit_holds.push({ through: words, amount: quote(words) })
      hold.credit_holds.push({ through: max, amount: quote(max) })
    }
    holds.set(model, hold)
  }
  return holds
}
