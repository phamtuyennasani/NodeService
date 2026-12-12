import type { MongoSource } from '../db.js'
import { collection, sessionOf } from '../db.js'
import { ApiError } from './errors.js'
import type { CreditHold, CreditTerms } from './credits.js'

export interface Package extends CreditTerms {
  id: string
  key_mode: 'own' | 'service'
  daily_limit: number | null
  monthly_limit: number | null
  starts_at: Date | null
  ends_at: Date | null
  allowed_models: string[]
  max_length: number | null
}

export function packageOf(row: Omit<Package, 'id'> & { _id: string }): Package {
  return {
    id: row._id, key_mode: row.key_mode, quota_mode: row.quota_mode ?? 'articles',
    credit_value_vnd: row.quota_mode === 'credits' ? row.credit_value_vnd ?? 1 : null,
    daily_limit: row.daily_limit, monthly_limit: row.monthly_limit, allowed_models: row.allowed_models ?? [],
    max_length: row.max_length, starts_at: row.starts_at, ends_at: row.ends_at,
  }
}

interface QuotaDay {
  quota_day: string
  quota_month: string
  next_day: Date
  next_month: Date
  day_used: number
  day_reserved: number
  month_used: number
  month_reserved: number
}

const vietnamDate = (value: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(value)
const addDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00+07:00`)
  value.setUTCDate(value.getUTCDate() + days)
  return value
}
const addMonth = (month: string) => {
  const value = new Date(`${month}-01T00:00:00Z`)
  value.setUTCMonth(value.getUTCMonth() + 1)
  return new Date(`${value.toISOString().slice(0, 10)}T00:00:00+07:00`)
}

export function assertPackage(pkg: Package, when: Date, model: string, length: number) {
  if (pkg.key_mode === 'own') return
  if ((pkg.starts_at && when < pkg.starts_at) || (pkg.ends_at && when >= pkg.ends_at)) {
    throw new ApiError(403, 'package_inactive', 'Ngày viết nằm ngoài thời hạn gói.')
  }
  if (pkg.quota_mode !== 'credits' && !pkg.allowed_models.includes(model)) throw new ApiError(403, 'model_not_allowed', 'Gói hiện tại chưa cấp quyền dùng model này.')
  if (pkg.max_length !== null && length > pkg.max_length) throw new ApiError(400, 'length_limit', 'Độ dài bài vượt giới hạn của gói.', { max_length: pkg.max_length })
}

export async function quotaAt(source: MongoSource, customerId: string, when: Date, skipJobId?: string, mode: CreditTerms['quota_mode'] = 'articles'): Promise<QuotaDay> {
  const day = vietnamDate(when)
  const month = day.slice(0, 7)
  const filter = { customer_id: customerId, quota_month: month, status: { $in: ['used', 'reserved'] }, ...(skipJobId ? { job_id: { $ne: skipJobId } } : {}) }
  const rows = await collection<{ quota_day: string, status: string, quota_mode?: string, amount?: number }>(source, 'quota_reservations')
    .find(filter, { session: sessionOf(source), projection: { quota_day: 1, status: 1, quota_mode: 1, amount: 1 } }).toArray()
  // Legacy reservations count as one article. Keep the two units independent
  // when an administrator changes the package during a billing period.
  const sums = { day_used: 0, day_reserved: 0, month_used: 0, month_reserved: 0 }
  for (const row of rows) {
    if ((row.quota_mode ?? 'articles') !== mode) continue
    const amount = mode === 'credits' ? Math.round(row.amount! * 100) : 100
    const status = row.status === 'used' ? 'used' : 'reserved'
    sums[`month_${status}`] += amount
    if (row.quota_day === day) sums[`day_${status}`] += amount
  }
  return {
    quota_day: day, quota_month: month, next_day: addDays(day, 1), next_month: addMonth(month),
    day_used: sums.day_used / 100, day_reserved: sums.day_reserved / 100,
    month_used: sums.month_used / 100, month_reserved: sums.month_reserved / 100,
  }
}

export async function usage(source: MongoSource, customer: Package, when: Date) {
  const result = {
    ...(customer.quota_mode === 'credits' ? { quota_mode: 'credits', credit_value_vnd: customer.credit_value_vnd ?? 1 } : {}),
    key_mode: customer.key_mode, allowed_models: customer.allowed_models, max_length: customer.max_length,
    active_from: customer.starts_at, active_until: customer.ends_at,
    active: customer.key_mode === 'own' || ((!customer.starts_at || when >= customer.starts_at) && (!customer.ends_at || when < customer.ends_at)),
  }
  if (customer.key_mode === 'own') return { ...result, day: null, month: null }
  const quota = await quotaAt(source, customer.id, when, undefined, customer.quota_mode)
  const period = (limit: number | null, used: number, reserved: number, resets_at: Date) => ({ limit, used, reserved, remaining: remaining(limit, used, reserved), resets_at })
  return { ...result, day: period(customer.daily_limit, quota.day_used, quota.day_reserved, quota.next_day), month: period(customer.monthly_limit, quota.month_used, quota.month_reserved, quota.next_month) }
}

export function remaining(limit: number | null, used: number, reserved: number) {
  return Math.max(0, (limit ?? 0) * 100 - Math.round(used * 100) - Math.round(reserved * 100)) / 100
}

// Direct embeds and same-origin adapters share the same balance and units.
// Keep the historical catalog response for sites outside a personal plan.
export async function widgetQuota(source: MongoSource, customer: Package, personal = false) {
  if (customer.key_mode !== 'service' || (!personal && customer.quota_mode !== 'credits')) return {}
  const quota = await usage(source, customer, new Date())
  return {
    quota_mode: customer.quota_mode ?? 'articles',
    ...(customer.quota_mode === 'credits' ? { credit_value_vnd: customer.credit_value_vnd } : {}),
    credits: { active: quota.active, today: quota.day?.remaining, month: quota.month?.remaining, max_length: quota.max_length },
  }
}

export async function reserveQuota(source: MongoSource, customer: Package, jobId: string, when: Date,
  current?: { quota_day: string, quota_month: string }, hold?: CreditHold) {
  if (customer.key_mode === 'own') return
  if (customer.quota_mode === 'credits' && !hold) {
    throw new ApiError(422, 'credit_price_unavailable', 'Model chưa có đơn giá để quy đổi Credit. Chọn model khác hoặc dùng key riêng.')
  }
  const quota = await quotaAt(source, customer.id, when, current ? jobId : undefined, customer.quota_mode)
  const amount = hold?.amount ?? 1
  const full: string[] = []
  if ((hold || current?.quota_day !== quota.quota_day) && amount > remaining(customer.daily_limit, quota.day_used, quota.day_reserved)) full.push('day')
  if ((hold || current?.quota_month !== quota.quota_month) && amount > remaining(customer.monthly_limit, quota.month_used, quota.month_reserved)) full.push('month')
  if (full.length) throw new ApiError(429, 'quota_exhausted', hold
    ? `Không đủ Credit trong kỳ đã chọn. Model này cần tạm giữ ${amount.toLocaleString('vi-VN')} Credit.`
    : 'Đã hết lượt viết trong kỳ đã chọn.', { periods: full, date: quota.quota_day, day_resets_at: quota.next_day, month_resets_at: quota.next_month })
  await collection(source, 'quota_reservations').updateOne({ job_id: jobId }, { $set: {
    job_id: jobId, customer_id: customer.id, quota_day: quota.quota_day, quota_month: quota.quota_month,
    status: 'reserved', ...hold, ...(hold ? { daily_limit: customer.daily_limit, monthly_limit: customer.monthly_limit } : {}),
  } }, { upsert: true, session: sessionOf(source) })
}
