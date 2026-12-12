import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { collection, type TransactionContext } from '../db.js'
import { hashPassword } from '../security.js'
import { ApiError, notFound } from './errors.js'
import { revokeUserSessions } from './crm-partners.js'

export const loginFields = z.object({
  username: z.string().trim().toLowerCase().regex(/^[\w.@-]{3,100}$/).optional(),
  password: z.string().min(12).max(256).optional(),
  enabled: z.boolean().optional(),
}).strict()

export interface CustomerLogin {
  user_id: string
  username: string
  enabled: boolean
}

export function loginSummary(login?: CustomerLogin) {
  return login ? { username: login.username, enabled: login.enabled } : undefined
}

// Users live in the control database even when the customer belongs to a partner.
// Always use the same session as the customer write, including for revocation.
function accounts(source: TransactionContext) {
  return { ...source, db: source.root?.db ?? source.db }
}

export async function prepareLogin(fields?: z.infer<typeof loginFields>) {
  if (!fields) return
  return {
    username: fields.username, enabled: fields.enabled,
    password_hash: fields.password ? await hashPassword(fields.password) : undefined,
  }
}

export async function saveLogin(source: TransactionContext, customerId: string,
  contact: { name: string, email: string | null }, fields: Awaited<ReturnType<typeof prepareLogin>>, current?: CustomerLogin) {
  if (!fields) return current
  const root = accounts(source)
  const users = collection(root, 'users')
  const options = { session: source.session }
  const now = new Date()
  if (current) {
    if (fields.username && fields.username !== current.username) {
      throw new ApiError(400, 'username_locked', 'Không thể đổi tên đăng nhập của khách hàng.')
    }
    const enabled = fields.enabled ?? current.enabled
    if (enabled !== current.enabled || fields.password_hash) {
      const saved = await users.updateOne({
        _id: current.user_id, role: 'customer', customer_id: customerId, partner_id: source.partnerId ?? null,
      }, {
        $set: { enabled, updated_at: now, ...(fields.password_hash ? { password_hash: fields.password_hash } : {}) },
        $inc: { auth_revision: 1 },
      }, options)
      if (!saved.matchedCount) throw notFound()
      await revokeUserSessions(root, current.user_id)
    }
    return { ...current, enabled }
  }
  if (!fields.username || !fields.password_hash) {
    throw new ApiError(400, 'login_required', 'Nhập tên đăng nhập và mật khẩu ban đầu.')
  }
  const email = z.email().max(254).parse(contact.email?.trim().toLowerCase())
  if (await users.findOne({ $or: [{ username: fields.username }, { email }] }, options)) {
    throw new ApiError(409, 'account_exists', 'Tên đăng nhập hoặc email đã được sử dụng.')
  }
  const login = { user_id: randomUUID(), username: fields.username, enabled: fields.enabled ?? true }
  await users.insertOne({
    _id: login.user_id, role: 'customer', customer_id: customerId, partner_id: source.partnerId ?? null,
    username: login.username, enabled: login.enabled, display_name: contact.name.slice(0, 120),
    email, email_verified_at: now, email_revision: 1, password_hash: fields.password_hash, created_at: now,
  }, options)
  return login
}

export async function removeLogin(source: TransactionContext, customerId: string, login: CustomerLogin) {
  const root = accounts(source)
  const removed = await collection(root, 'users').deleteOne({
    _id: login.user_id, role: 'customer', customer_id: customerId, partner_id: source.partnerId ?? null,
  }, { session: source.session })
  if (!removed.deletedCount) throw notFound()
  await revokeUserSessions(root, login.user_id)
}
