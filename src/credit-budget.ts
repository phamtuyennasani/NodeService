import { Decimal } from 'decimal.js'
import { pricingRatesSchema } from './worker/pricing.js'
import { outlineTokenLimit, outputTokenLimit } from './worker/provider.js'

export interface CreditRates {
  input: Decimal
  output: Decimal
  request: Decimal
}

// Use the highest applicable rate for authorization, regardless of cache hits
// or context length. Settlement still uses the provider's actual breakdown.
export function creditRates(raw: unknown): CreditRates | null {
  const parsed = pricingRatesSchema.safeParse(raw)
  if (!parsed.success) return null
  const r = parsed.data
  if (r.total == null && (r.input == null || r.output == null)) return null
  const rates = {
    input: Decimal.max(r.total ?? 0, r.input ?? 0, r.cachedInput ?? 0, r.cacheWrite5m ?? 0, r.cacheWrite1h ?? 0,
      r.longContext?.input ?? 0, r.longContext?.cachedInput ?? 0).div(1_000_000),
    output: Decimal.max(r.total ?? 0, r.output ?? 0, r.longContext?.output ?? 0).div(1_000_000),
    request: new Decimal(r.request ?? 0),
  }
  return rates.input.plus(rates.output).plus(rates.request).gt(0) ? rates : null
}

export function maximumUsd(rates: CreditRates, input: number, output: number) {
  return rates.input.times(input).plus(rates.output.times(output)).plus(rates.request)
    .toDecimalPlaces(12, Decimal.ROUND_CEIL)
}

// An envelope for the whole job, not a new allowance on each retry. The prompt
// sizes below allocate room for instructions, metadata and preceding outputs.
// Each real request is independently bounded against the remaining envelope.
export const seoPasses = 2
export function jobCreditLimit(rates: CreditRates, words: number, exchange: number, value: number) {
  const output = outputTokenLimit(words)
  const prompt = 20 * 1024
  const outline = maximumUsd(rates, prompt, outlineTokenLimit)
  const article = maximumUsd(rates, prompt + 4 * outlineTokenLimit, output)
  const repair = maximumUsd(rates, prompt + 4 * output, output)
  const credits = outline.plus(article).plus(repair.times(seoPasses)).times(exchange).div(value).ceil()
  return Math.max(1, credits.toNumber())
}

export function lengthTier(words: number, maxLength?: number | null) {
  return Math.min(2500, maxLength ?? 2500, Math.ceil(Math.max(600, words) / 100) * 100)
}

export interface RequestBound {
  input: number
  output: number
}

export function fitRequest(rates: CreditRates, bound: RequestBound, availableUsd: Decimal) {
  const available = availableUsd.toDecimalPlaces(12, Decimal.ROUND_FLOOR)
  const left = available.minus(rates.request).minus(rates.input.times(bound.input))
  if (left.lt(0)) return null
  const output = rates.output.isZero() ? bound.output : Math.min(bound.output, left.div(rates.output).floor().toNumber())
  if (output < 1) return null
  const usd = maximumUsd(rates, bound.input, output)
  return usd.lte(available) ? { output, usd } : null
}
