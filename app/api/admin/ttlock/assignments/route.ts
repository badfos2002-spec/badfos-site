import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'
import { syncLockerPickups } from '@/lib/locker-sync'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// R48 — the platform default is shorter than the 15 seconds lib/ttlock gives ONE
// request, and this route now sweeps up to SYNC_MAX_LOCKS of them.
export const maxDuration = 60

/** R33 — the owner is loading a page here, so a thorough sweep is worth the wait.
 *  `assign`, where the owner is standing at the locker, passes its own budget. */
export const SWEEP_BUDGET_MS = 20_000

export async function GET(request: NextRequest) {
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
          '[ADMIN_SDK_UNAVAILABLE] ttlock/assignments: the admin token could not be verified because the Firebase ' +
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

    // The page must show reality and not memory: whoever has already collected
    // their parcel is released BEFORE the assignments are read, so a locker the
    // customer emptied does not keep showing an order sitting in it.
    //
    // §5 — a sync failure never blocks the page. The owner still gets what is
    // stored, with a warning token; the mapping to Hebrew belongs to the UI
    // ticket (R35), so nothing here invents text.
    let syncWarning: string | undefined
    try {
      const swept = await syncLockerPickups({ budgetMs: SWEEP_BUDGET_MS, awaitDelete: false })
      // R54/R30 — truncation on its own is the ordinary busy day and says nothing.
      // A read that came back with ZERO pages is the other animal: after a budget
      // timeout reads as truncation, a total TTLock outage looks exactly like
      // "nothing to report". Safe for the release — unknown is never "did not
      // collect" — but it must not be silent on the screen.
      if (swept.unreadable > 0) syncWarning = 'sync_failed'
      // R56 — a history that could not be read to the end, with no pickup found,
      // is UNKNOWN and says so. An outage outranks it: two warnings on one answer
      // would make the owner choose which to believe.
      else if (swept.partial > 0) syncWarning = 'sync_partial'
    } catch (error) {
      // Only the error's name — a TTLock or Firestore message can carry data.
      console.error(
        '[TTLOCK] assignments: the pickup sync failed, answering from storage:',
        error instanceof Error ? error.name : 'unknown error'
      )
      syncWarning = 'sync_failed'
    }

    // A range filter excludes documents that do not carry the field at all, which
    // is exactly "the orders that currently hold a locker".
    const snap = await adminDb.collection('orders').where('locker.lockId', '>', 0).get()

    const assignments = snap.docs.map((doc) => {
      const data = doc.data() as {
        orderNumber?: number
        customer?: { firstName?: string; lastName?: string }
        locker?: { lockId?: number; number?: number }
      }
      return {
        lockId: data.locker?.lockId,
        number: data.locker?.number,
        orderId: doc.id,
        orderNumber: data.orderNumber,
        // Both names can be missing on an old document, so this is '' and not
        // 'undefined undefined'.
        customerName: `${data.customer?.firstName ?? ''} ${data.customer?.lastName ?? ''}`.trim(),
      }
      // No `code` and no `passcodeId`: the lockers page does not need them, and
      // the code must be exposed in as few places as possible.
    })

    // Absent and not `undefined` when the sync worked: lib/firebase-admin does
    // not set ignoreUndefinedProperties, and an explicit undefined would also
    // show up as a key in the JSON (R20's spirit).
    return NextResponse.json(syncWarning ? { assignments, syncWarning } : { assignments })
  } catch (error) {
    // Only the error's class name — a Firestore message can carry document data.
    console.error('[TTLOCK] assignments failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
