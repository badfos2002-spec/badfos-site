/**
 * Server-only Purchase reporting to Meta's Conversions API (TICKET-040).
 *
 * Why this exists: the only Purchase signal the pixel ever produced is
 * browser-side and consent-gated (components/common/TrackingScripts.tsx), so a
 * customer who never accepted cookies — or never came back to /payment/success
 * — was invisible to Meta. The dataset had received zero Purchase events.
 * Google already gets orders independently of the browser (gclid on the order);
 * this is Meta's equivalent.
 *
 * Config (server env, never committed, never logged):
 *   META_CAPI_ACCESS_TOKEN     — Events Manager → Settings → Generate access token.
 *                                No token  ⇒  silent no-op, no network, no log line.
 *   META_CAPI_TEST_EVENT_CODE  — optional; when set it is sent as test_event_code
 *                                so the event shows up in Events Manager → Test events.
 *   NEXT_PUBLIC_META_PIXEL_ID  — same id the browser pixel inits with.
 *
 * The token travels in the request BODY as a multipart form field, never in
 * the URL: a URL ends up in logs, proxies and error bodies, which is how the
 * previous implementation (lib/server-tracking.ts, now Meta-free) leaked it.
 * Multipart is also the ONLY in-body transport Meta documents — both the
 * "Using the API" and the offline-events pages show
 * `-F 'data=[...]' -F 'access_token=...'`. A top-level access_token inside a
 * JSON body is not documented anywhere, so we do not send one: on this path the
 * first real purchase is the first test, and an undocumented shape would fail
 * as a 400 per order with no Purchases at all.
 */

/**
 * Pinned Graph API version. Source: Meta's Marketing API changelog, whose
 * header line reads "The latest Graph API version is: v27.0" (v27.0 introduced
 * 4.11.2026). Checked 9.12.2026.
 *
 * DO NOT "fix" this down to v26.0. The curl example on Meta's own "Using the
 * API" page is still written against v26.0, and the versioning page lagged too
 * — the EXAMPLE is stale, not the changelog. Both versions are live today.
 * Re-check the changelog before bumping.
 */
const GRAPH_API_VERSION = 'v27.0'

const PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID || '877576361459806'

/** Website events must carry an event_source_url (Meta: required for action_source 'website'). */
const EVENT_SOURCE_URL = 'https://badfos.co.il/payment/success'

/** A stuck Meta call must never hold a payment confirmation open. */
export const META_CAPI_TIMEOUT_MS = 8000

export interface MetaPurchaseInput {
  orderId: string
  /** The real paid sum, in ILS. */
  value: number
  /** Payment time in unix SECONDS. Defaults to now. */
  eventTime?: number
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  /** _fbp cookie, sent raw. */
  fbp?: string
  /** _fbc cookie (or one built from fbclid), sent raw. */
  fbc?: string
  /** The browser's own navigator.userAgent, sent UNHASHED. */
  userAgent?: string
}

export type MetaCapiResult = 'sent' | 'skipped' | 'failed'

/** SHA-256 of the trimmed, lower-cased value — Meta's normalisation for em/ph/fn/ln. */
async function hash(value: string): Promise<string> {
  const { createHash } = await import('crypto')
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex')
}

/**
 * Israeli phone → digits with the country code, no '+' (Meta's ph normalisation):
 * 050-1234567 → 972501234567, and +972-50-123-4567 → the same.
 */
function normalisePhone(raw: string): string | undefined {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return undefined
  if (digits.startsWith('972')) return digits
  if (digits.startsWith('0')) return '972' + digits.slice(1)
  return '972' + digits
}

/**
 * fbp / fbc are re-validated HERE and not only where they were stored: the
 * browser writes the order doc, so anything could be in those fields.
 *
 * Charset, length AND shape. Charset alone is not enough: 'notarealfbp' is
 * charset-clean and is not an fbp. Meta's format is
 * `fb.<version>.<creationTime ms>.<id>`, so the prefix is required too.
 */
function validClickId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(value)) return undefined
  return /^fb\.\d+\.\d+\..+$/.test(value) ? value : undefined
}

/** Only a real string is hashable — see the non-string guard note below. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** Printable ASCII only — drops control chars and anything over the cap. */
function validUserAgent(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\x20-\x7e]{1,512}$/.test(value) ? value : undefined
}

/**
 * POSTs one Purchase event. Never throws and never rejects: a Meta failure must
 * not fail or delay a payment confirmation. Returns what actually happened so
 * the caller can stamp the order only on a real send.
 */
/**
 * Whether the server can report to Meta at all. The ONLY place this env var is
 * read besides sendMetaPurchase — lib/meta-purchase.ts asks here instead of
 * re-reading process.env, so the configuration knowledge stays in one file.
 */
export function isMetaCapiConfigured(): boolean {
  return !!process.env.META_CAPI_ACCESS_TOKEN
}

export async function sendMetaPurchase(input: MetaPurchaseInput): Promise<MetaCapiResult> {
  const token = process.env.META_CAPI_ACCESS_TOKEN
  // No token (local dev, previews, tests, and production until the user sets
  // it): no network and NO log line — the old module logged once per confirm.
  if (!token) return 'skipped'

  // Every identity field goes through text(): the BROWSER writes the order
  // document and firestore.rules validates no field on it, so email can arrive
  // as a number. `input.email?.trim()` passed the `?.` guard and then threw —
  // outside the try, which broke the never-rejects contract and left the
  // caller's claim unreleased for every malformed order.
  const user_data: Record<string, string> = {}
  const email = text(input.email)
  if (email) user_data.em = await hash(email)
  const rawPhone = text(input.phone)
  const phone = rawPhone ? normalisePhone(rawPhone) : undefined
  if (phone) user_data.ph = await hash(phone)
  const firstName = text(input.firstName)
  if (firstName) user_data.fn = await hash(firstName)
  const lastName = text(input.lastName)
  if (lastName) user_data.ln = await hash(lastName)

  const fbp = validClickId(input.fbp)
  if (fbp) user_data.fbp = fbp
  const fbc = validClickId(input.fbc)
  if (fbc) user_data.fbc = fbc
  const ua = validUserAgent(input.userAgent)
  if (ua) user_data.client_user_agent = ua

  const event = {
    event_name: 'Purchase',
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
    event_id: `purchase_${input.orderId}`,
    action_source: 'website',
    event_source_url: EVENT_SOURCE_URL,
    user_data,
    custom_data: { currency: 'ILS', value: input.value, order_id: input.orderId },
  }

  const form = new FormData()
  form.set('data', JSON.stringify([event]))
  form.set('access_token', token)
  // Optional: makes the event visible in Events Manager → Test events. It rides
  // the same transport as everything else, so what we verify there is the path
  // production actually uses.
  const testEventCode = process.env.META_CAPI_TEST_EVENT_CODE
  if (testEventCode) form.set('test_event_code', testEventCode)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), META_CAPI_TIMEOUT_MS)
  try {
    // No Content-Type header: fetch must set it, because only fetch knows the
    // multipart boundary it generated.
    const res = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${PIXEL_ID}/events`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    })
    if (!res.ok) {
      // Status only. NEVER the response body or statusText — a Meta error body
      // echoes the token back, and this line goes to the Vercel logs.
      console.error(`[META_CAPI_FAILED] ${input.orderId} ${res.status}`)
      return 'failed'
    }
    return 'sent'
  } catch {
    // Fixed word, never the error message: a fetch error message carries the
    // request (and with it anything in it).
    console.error(`[META_CAPI_FAILED] ${input.orderId} ${controller.signal.aborted ? 'timeout' : 'network_error'}`)
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}
