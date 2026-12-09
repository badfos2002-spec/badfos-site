/**
 * Once-per-order Meta Purchase report (TICKET-040).
 *
 * Split from lib/meta-capi.ts on purpose: meta-capi stays Firestore-free and
 * pure (its tests stub only fetch), and everything that touches the order
 * document — the claim, the paid sum, the payment time, the manual-order skip —
 * lives here.
 *
 * Safe to call from EVERY payment-verified path, normal and alreadyProcessed:
 * the claim dedupes. Never throws; a Meta failure must not fail or delay a
 * payment confirmation.
 */
import { FieldValue, Timestamp } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase-admin'
import { isManualOrder } from '@/lib/manual-order'
import { isMetaCapiConfigured, sendMetaPurchase } from '@/lib/meta-capi'

/**
 * The NAME is the ticket's (`metaPurchaseSentAt`); the SHAPE is the one
 * lib/order-emails.ts uses for emailsSent.<type> — `{ claimedAt, sentAt? }`,
 * not a bare timestamp. One field therefore holds both the claim and the stamp,
 * and the stale-claim reclaim below is the same logic as claimOnce.
 */
const CLAIM_FIELD = 'metaPurchaseSentAt'

/** Same 10 minutes as order-emails' CLAIM_STALE_MS — a sender that crashed mid-send is retried. */
const CLAIM_STALE_MS = 10 * 60_000

/** The real paid sum: what Grow actually charged, else the order total. */
function paidValue(data: FirebaseFirestore.DocumentData): number {
  const sum = Number(data.paymentSum)
  if (Number.isFinite(sum) && sum > 0) return sum
  return Number(data.total) || 0
}

/** Payment time in unix SECONDS. `paidAt` is a Timestamp from the webhook and a Date from the routes. */
function eventTime(paidAt: unknown): number | undefined {
  const ms =
    typeof (paidAt as Timestamp)?.toMillis === 'function'
      ? (paidAt as Timestamp).toMillis()
      : paidAt instanceof Date
        ? paidAt.getTime()
        : NaN
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined
}

/**
 * Reports the order's Purchase to Meta at most once.
 *
 * Order of operations matters and is the point of this function: the fresh
 * document is read and the claim is written INSIDE one transaction, BEFORE any
 * network call. Claiming after the send would let two concurrent confirmations
 * (Grow webhook + the success page's client-confirm, which race in production)
 * both send, and Meta would count the purchase twice in a live ad account.
 */
export async function reportPurchaseOnce(ref: FirebaseFirestore.DocumentReference): Promise<void> {
  // No token: return before the transaction. Claiming here would stamp every
  // order paid before the token exists in Vercel as "sent" — they could then
  // never be reported. The env lives in meta-capi only.
  if (!isMetaCapiConfigured()) return

  let data: FirebaseFirestore.DocumentData | null = null
  try {
    data = await adminDb.runTransaction(async t => {
      const fresh = await t.get(ref)
      if (!fresh.exists) return null
      const d = fresh.data()!
      // Manual orders were sold outside the site and never came from an ad —
      // skip WITHOUT claiming, so the field stays absent (same rule as the
      // gclid route).
      if (isManualOrder(d)) return null
      const rec = fresh.get(CLAIM_FIELD) as { claimedAt?: Timestamp; sentAt?: Timestamp } | undefined
      if (rec?.sentAt) return null
      const claimedMs = rec?.claimedAt?.toMillis?.()
      if (claimedMs && Date.now() - claimedMs < CLAIM_STALE_MS) return null
      t.update(ref, { [CLAIM_FIELD]: { claimedAt: Timestamp.now() } })
      return d
    })
  } catch (e) {
    console.error(`[META_CAPI_FAILED] ${ref.id} claim_failed`, e)
    return
  }
  if (!data) return

  // The invariant: THE CLAIM IS RELEASED UNLESS THE SEND ACTUALLY SUCCEEDED.
  // sendMetaPurchase promises never to reject, and this does not rely on that
  // promise being kept — it was once broken by a non-string field on a
  // browser-written document, and a held claim means the order is never
  // reported and retries every CLAIM_STALE_MS forever.
  let result: Awaited<ReturnType<typeof sendMetaPurchase>> | 'threw' = 'threw'
  try {
    result = await sendMetaPurchase({
      orderId: ref.id,
      value: paidValue(data),
      eventTime: eventTime(data.paidAt),
      email: data.customer?.email,
      phone: data.customer?.phone,
      firstName: data.customer?.firstName,
      lastName: data.customer?.lastName,
      fbp: data.fbp,
      fbc: data.fbc,
      userAgent: data.userAgent,
    })
  } catch (e) {
    console.error(`[META_CAPI_FAILED] ${ref.id} sender_threw`, e)
  }

  if (result === 'sent') {
    await ref
      .update({ [`${CLAIM_FIELD}.sentAt`]: Timestamp.now() })
      .catch(e => console.error(`[META_CAPI_FAILED] ${ref.id} sent_but_not_stamped`, e))
    return
  }
  // Anything else — 'failed', 'skipped', a throw, or an outcome we do not know —
  // releases the claim so a later confirmation path retries. sendMetaPurchase
  // already logged the reason (status only).
  await ref.update({ [CLAIM_FIELD]: FieldValue.delete() }).catch(() => {})
}
