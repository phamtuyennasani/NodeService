import { Decimal } from 'decimal.js'
import type { Provider } from '../config.js'
import { collection, transaction, type Database } from '../db.js'
import { creditRates, fitRequest, jobCreditLimit, maximumUsd, type RequestBound } from '../credit-budget.js'
import { creditSpend } from '../credit-settlement.js'
import { WorkerError } from './provider.js'

interface CreditJob {
  _id: string
  customer_id: string
  provider: Provider
  model: string
  length: number
}

const insufficient = () => new WorkerError('CREDIT_BUDGET_EXCEEDED',
  'Chi phí tối đa vượt số Credit đã giữ. Hãy chọn model rẻ hơn, giảm độ dài hoặc dùng API key riêng.', false)

// Atomically fence the lease, price the actual prompt and persist a maximum
// charge before dispatch. A worker recovering a lease sees all prior approvals.
export async function authorizeCreditCall(db: Database, job: CreditJob, lease: string,
  attempt: { _id: string, stage: string }, bound: RequestBound, draft?: RequestBound,
  retry?: { pricingId: string, output: number }) {
  return transaction(db, async source => {
    const options = { session: source.session }
    const now = new Date()
    const owned = await collection(source, 'jobs').updateOne({
      _id: job._id, status: 'writing', lease_token: lease, lease_expires_at: { $gt: now },
      customer_id: job.customer_id, key_mode: 'service', quota_mode: 'credits',
    }, { $inc: { credit_authorizations: 1 } }, options)
    if (!owned.matchedCount) throw new WorkerError('AI_LEASE_LOST', 'Quyền xử lý yêu cầu đã hết hạn.', false)
    const hold = await collection(source, 'quota_reservations').findOne({
      customer_id: job.customer_id, job_id: job._id, status: 'reserved', quota_mode: 'credits', pending_cost: { $ne: true },
    }, options)
    if (!hold || ![hold.amount, hold.usd_to_vnd, hold.credit_value_vnd].every(n => Number.isFinite(n) && n > 0)) throw insufficient()
    const pricing = await collection(source, 'model_prices').findOne({
      provider: job.provider, model: job.model, effective_at: { $lte: now },
    }, { ...options, sort: { effective_at: -1, _id: -1 } })
    const rates = creditRates(pricing?.rates)
    if (!pricing || !rates) throw new WorkerError('CREDIT_PRICE_UNAVAILABLE', 'Chưa có đơn giá AI để tính Credit cho model này.', false)

    // This includes schedules booked under a lower tariff or an older hold policy.
    const spend = await creditSpend(source, job._id, retry ? attempt._id : undefined)
    if (spend.unsafe || (spend.billed.isZero() && !spend.incomplete &&
        jobCreditLimit(rates, job.length, hold.usd_to_vnd, hold.credit_value_vnd) > hold.amount)) throw insufficient()
    let available = new Decimal(hold.amount).times(hold.credit_value_vnd).div(hold.usd_to_vnd)
      .minus(spend.billed).minus(spend.pending)
    // Outlines are optional. Protect the remaining funds for the actual draft.
    if (draft) available = available.minus(maximumUsd(rates, draft.input, draft.output))
    const approval = fitRequest(rates, bound, available)
    if (!approval || approval.output < Math.min(bound.output, 512)) throw insufficient()
    const attempts = collection(source, 'ai_attempts')
    if (retry) {
      // A 400 rejecting stream_options generated no tokens. Replace that
      // authorization only once, with the same price and no higher token cap.
      if (pricing._id !== retry.pricingId || approval.output < retry.output) throw insufficient()
      const updated = await attempts.updateOne({
        _id: attempt._id, job_id: job._id, lease_token: lease, status: 'running', compatibility_retry_at: { $exists: false },
      }, { $set: { compatibility_retry_at: now } }, options)
      if (!updated.matchedCount) throw insufficient()
    } else {
      await attempts.insertOne({
        ...attempt, pricing_id: pricing._id, pricing_snapshot: pricing.rates, requested_at: now,
        credit_ceiling_usd: approval.usd.toFixed(12), credit_input_limit: bound.input, credit_output_limit: approval.output,
      }, options)
    }
    return { pricingId: pricing._id, rates: pricing.rates, output: approval.output }
  })
}
