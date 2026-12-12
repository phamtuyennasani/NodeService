import { createHmac, timingSafeEqual } from 'node:crypto'
import { digest } from './security.js'

export const widgetGrantSeconds = 3600

export interface WidgetKeyGrant { id: string, connection_id: string }
type WidgetOwner = {
  login?: { enabled: boolean }
  personal_ai?: { id: string, model: string }
}

// The editor sees an opaque, per-site authorization and the one approved model.
// The customer's connection ID, endpoint and credentials stay on the server.
export function widgetKeyOption(grant: WidgetKeyGrant | undefined, customer: WidgetOwner) {
  const connection = customer.personal_ai
  if (!customer.login?.enabled || !connection || !grant || grant.connection_id !== connection.id) return
  return { id: grant.id, model: connection.model }
}

// Bind confirmation in the CRM to the exact website, credentials and current
// authorization the owner reviewed, including concurrent changes from other tabs.
export function widgetKeySettings(site: {
  _id: string, customer_id: string, domain: string, token_hash?: string | null,
  signing_public_key?: string | null, widget_key?: WidgetKeyGrant,
}, customer: WidgetOwner) {
  if (!customer.login?.enabled || !customer.personal_ai) return null
  const revision = digest(JSON.stringify([site._id, site.customer_id, site.domain, site.token_hash,
    site.signing_public_key, site.widget_key?.id, customer.personal_ai.id]))
  return { revision, model: customer.personal_ai.model, enabled: Boolean(widgetKeyOption(site.widget_key, customer)) }
}

/** Domains in CRM are canonical host[:port] values, not a list of subdomains. */
export function widgetOrigin(value: string, domain: string, development = false): string | null {
  try {
    const origin = new URL(value)
    const site = new URL(domain.includes('://') ? domain : `https://${domain}`)
    if (origin.origin !== value || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) return null
    if (origin.host !== site.host) return null
    const local = origin.hostname === 'localhost' || origin.hostname === '127.0.0.1' || origin.hostname === '[::1]'
      || origin.hostname.endsWith('.test') || origin.hostname.endsWith('.localhost')
    if (origin.protocol !== 'https:' && !(development && local && origin.protocol === 'http:')) return null
    return origin.origin
  } catch { return null }
}

export function widgetSignature(tokenHash: string, siteId: string, origin: string, expires: string): string {
  return createHmac('sha256', tokenHash).update(`widget\n${siteId}\n${origin}\n${expires}`).digest('hex')
}

export function sameWidgetToken(actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string' || !/^[a-f0-9]{64}$/.test(actual) || !/^[a-f0-9]{64}$/.test(expected)) return false
  return timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
}

export function widgetReadToken(tokenHash: string, siteId: string, customerId: string, origin: string, jobId: string): string {
  return createHmac('sha256', tokenHash).update(`widget-read\n${siteId}\n${customerId}\n${origin}\n${jobId}`).digest('hex')
}
