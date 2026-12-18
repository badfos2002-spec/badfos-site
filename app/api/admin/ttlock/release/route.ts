import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'
import { releaseLocker } from '@/lib/locker-release'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/**
 * §8.3 — the release now talks to the gateway, and lib/ttlock.ts gives each
 * request a 15-second budget of its own. Without this the route inherits a
 * platform default shorter than that budget and the call is cut off before it
 * can answer in Hebrew.
 */
export const maxDuration = 60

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
          '[ADMIN_SDK_UNAVAILABLE] ttlock/release: the admin token could not be verified because the Firebase ' +
          'Admin SDK is not initialised — this is an outage, not a rejected login. Reason:',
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
    // R1 — the same rule as every other route that takes an orderId.
    if (typeof orderId !== 'string' || orderId.trim() === '') {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }

    // TICKET-046 — the release itself, the debt and the delete at the lock all
    // live in lib/locker-release.ts, because a pickup release (TICKET-046C) must
    // take exactly the same path. The 404 stays here: releaseLocker cannot tell a
    // missing order from one that holds no locker, and both answer released: false.
    const snap = await adminDb.collection('orders').doc(orderId).get()
    if (!snap.exists) {
      return NextResponse.json({ error: 'order_not_found' }, { status: 404 })
    }

    // Idempotent: a double click is not an error and writes nothing the second
    // time — lockerReleasedAt keeps the moment of the real release. The answer
    // now also says whether the code was deleted at the lock, and for how long
    // a stale one still opens it (R15 — the amber line keys on pendingUntil).
    return NextResponse.json(await releaseLocker({ orderId, by: 'admin' }))
  } catch (error) {
    // Only the error's class name — a Firestore message can carry document data.
    console.error('[TTLOCK] release failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
