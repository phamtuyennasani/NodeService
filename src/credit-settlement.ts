import { Decimal } from 'decimal.js'
import { creditsForVnd, type CreditHold } from './api/credits.js'
import { ApiError } from './api/errors.js'
import { quotaAt, remaining, type Package } from './api/quota.js'
import { collection, type TransactionContext } from './db.js'

interface Reservation extends CreditHold {
  job_id: string
  customer_id: string
  quota_day: string
  daily_limit: number
  monthly_limit: number
  pending_cost?: boolean
}

// In-flight, interrupted and unpriced calls consume their entire authorization
// until we know what they cost. Only explicit provider rejections are free.
export async function creditSpend(source: TransactionContext, jobId: string, exceptId?: string) {
  const rows = await collection(source, 'ai_attempts').find({
    job_id: jobId, ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  }, { session: source.session, projection: {
    status: 1, error_code: 1, usage: 1, cost_usd: 1, credit_ceiling_usd: 1, cost_source: 1,
  } }).toArray()
  let billed = new Decimal(0)
  let pending = new Decimal(0)
  let incomplete = false
  let unsafe = false
  for (const row of rows) {
    const ceiling = row.credit_ceiling_usd != null ? new Decimal(row.credit_ceiling_usd) : null
    const partial = row.cost_source === 'estimated' && (row.usage?.input == null || row.usage?.output == null)
    if (row.cost_usd != null && row.cost_usd !== '' && !partial) {
      const actual = new Decimal(row.cost_usd)
      billed = billed.plus(actual)
      if (ceiling && actual.gt(ceiling)) unsafe = true
    } else if (!(row.status === 'failed' && row.usage == null &&
        ['AI_AUTH', 'AI_REQUEST', 'AI_RATE_LIMIT', 'CREDIT_RETRY_REJECTED'].includes(row.error_code))) {
      incomplete = true
      if (!ceiling) unsafe = true
      else pending = pending.plus(ceiling)
    }
  }
  return { billed, pending, incomplete, unsafe, succeeded: rows.some(row => row.status === 'succeeded') }
}

// Settle once in the terminal job transaction, including any billable attempts
// before failure or cancellation. A rejection before the first spend is free.
export async function settleCredits(source: TransactionContext, customerId: string, jobId: string,
  options: { failed?: boolean, confirmedVnd?: string } = {}) {
  const { failed, confirmedVnd } = options
  const session = { session: source.session }
  const reservations = collection<Reservation>(source, 'quota_reservations')
  const filter = { customer_id: customerId, job_id: jobId, status: 'reserved', quota_mode: 'credits' as const }
  const hold = await reservations.findOne(filter, session)
  if (!hold && failed) return
  if (!hold || Boolean(hold.pending_cost) !== (confirmedVnd !== undefined)) {
    throw new ApiError(409, 'credit_already_settled', 'Không còn khoản Credit cần đối soát cho bài này.')
  }
  const spend = confirmedVnd === undefined ? await creditSpend(source, jobId) : null
  const vnd = spend ? spend.billed.times(hold.usd_to_vnd) : new Decimal(confirmedVnd!)
  const amount = creditsForVnd(vnd, hold.credit_value_vnd)
  const incomplete = spend && (spend.incomplete || (!failed && !spend.succeeded))
  if (incomplete || (spend && amount > hold.amount)) {
    // An upstream billing discrepancy must be visible. Never auto-forgive it
    // or withdraw extra funds beyond the agreed hold.
    await reservations.updateOne(filter, { $set: {
      pending_cost: true, pending_reason: incomplete ? 'missing_usage' : 'over_budget',
      reported_vnd: vnd.toFixed(),
    } }, session)
    return
  }
  if (amount > hold.amount) {
    // Only explicit administrative reconciliation can draw extra credit, and
    // even then other reservations and both period limits are protected.
    const customer = await collection<Package>(source, 'customers').findOneAndUpdate(
      { _id: customerId }, { $inc: { relation_version: 1 } }, { ...session, returnDocument: 'after' })
    const limits = customer?.quota_mode === 'credits' ? customer : hold
    const quota = await quotaAt(source, customerId, new Date(hold.quota_day + 'T00:00:00+07:00'), jobId, 'credits')
    const available = Math.min(remaining(limits.daily_limit, quota.day_used, quota.day_reserved),
      remaining(limits.monthly_limit, quota.month_used, quota.month_reserved))
    if (amount > available) throw new ApiError(409, 'credit_settlement_insufficient',
      'Hạn mức của kỳ này chưa đủ để đối soát. Kiểm tra chi phí và bổ sung Credit đã thỏa thuận trước khi chốt.')
  }
  await reservations.updateOne(filter, { $set: {
    status: amount > 0 ? 'used' : 'released', amount, held_amount: hold.amount, actual_vnd: vnd.toFixed(),
    reconciled: confirmedVnd !== undefined, settled_at: new Date(),
  }, $unset: { pending_cost: '', pending_reason: '' } }, session)
}
