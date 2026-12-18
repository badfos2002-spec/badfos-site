import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'
import { clearExpiredDebts, retryPendingDelete } from '@/lib/locker-release'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/**
 * §8.3 — one gateway command, and lib/ttlock.ts gives each request a 15-second
 * budget of its own. Without this the route inherits a platform default that is
 * shorter than that budget and the call is cut off before it can answer.
 */
export const maxDuration = 60

/**
 * TICKET-046 — «נסה שוב למחוק»: the owner's retry for a code that a release
 * could not delete at the lock. A refusal is not an error — the debt simply
 * stands and expires by itself at the code's `end`. Since R29 it also clears
 * debts WITHOUT calling the lock, and that is the point: a lapsed code, and one
 * we have our own record of deleting, both open nothing, so a gateway call on
 * either buys a blocked locker and no information.
 */
export async function POST(request: NextRequest) {
  try {
    // --- Auth: Bearer <idToken> + admin identity check (matches lib/auth.ts isAdmin) ---
    const authHeader = request.headers.get('authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    const idToken = authHeader.slice('Bearer '.length).trim()
    if (!idToken) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    let decoded
    try {
      decoded = await adminAuth.verifyIdToken(idToken)
    } catch {
      // A dead Admin SDK is not a bad token — fail closed either way, but say
      // which failure it is instead of telling the owner to log in again.
      const unavailable = adminSdkUnavailable()
      if (unavailable) {
        console.error(
          '[ADMIN_SDK_UNAVAILABLE] ttlock/locker-delete-retry: the admin token could not be verified because the ' +
          'Firebase Admin SDK is not initialised — this is an outage, not a rejected login. Reason:',
          unavailable
        )
        return NextResponse.json({ error: 'admin_sdk_unavailable' }, { status: 503 })
      }
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    if (decoded.email !== 'badfos2002@gmail.com' || decoded.email_verified !== true) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    const body = await request.json().catch(() => ({}))
    const orderId = body?.orderId
    const lockId = body?.lockId
    // The same rules as assign, and BEFORE any Firestore call: .doc(undefined)
    // throws, and a plainly bad request must not come back as a 500.
    if (typeof orderId !== 'string' || orderId.trim() === '') {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    if (typeof lockId !== 'number' || !Number.isFinite(lockId) || lockId <= 0) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }

    // The 404 is the route's own: retryPendingDelete cannot tell a missing order
    // from an order that owes nothing, and both would read as 'no_pending_delete'.
    const snap = await adminDb.collection('orders').doc(orderId).get()
    if (!snap.exists) {
      return NextResponse.json({ error: 'order_not_found' }, { status: 404 })
    }

    // R28 — one of the two events that prune lapsed debts (assign is the other).
    // It sweeps every debtor on this lock, not just this order: lapsed debts on
    // other orders are what would eventually fill the query's cap and hide the
    // blocking one. Its result is deliberately ignored — a pruning that failed
    // changes no decision, and R42 makes it answer instead of throwing.
    await clearExpiredDebts(lockId)

    return NextResponse.json(await retryPendingDelete({ orderId, lockId }))
  } catch (error) {
    // Only the error's class name — never the stale code or a Firestore message.
    console.error(
      '[TTLOCK] locker-delete-retry failed:',
      error instanceof Error ? error.name : 'unknown error'
    )
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
