import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'
import { syncLockerPickups, SWEEP_BUDGET_MS } from '@/lib/locker-sync'
import { MAX_DEBT_ROWS } from '@/lib/locker-release'
import type { LockerPendingDelete } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// R48 — the platform default is shorter than the 15 seconds lib/ttlock gives ONE
// request, and this route now sweeps up to SYNC_MAX_LOCKS of them.
export const maxDuration = 60
/** R63 — Firestore rejects an `array-contains-any` list longer than this. */
const MAX_LOCKS_PER_DEBT_QUERY = 30

/** R33 — the owner is loading a page here, so a thorough sweep is worth the wait.
 *  `assign`, where the owner is standing at the locker, passes its own budget. */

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
        locker?: { lockId?: number; number?: number; end?: number }
      }
      return {
        lockId: data.locker?.lockId,
        number: data.locker?.number,
        orderId: doc.id,
        orderNumber: data.orderNumber,
        // Both names can be missing on an old document, so this is '' and not
        // 'undefined undefined'.
        customerName: `${data.customer?.firstName ?? ''} ${data.customer?.lastName ?? ''}`.trim(),
        // TICKET-048B — the holder's window, so the lockers page can say «הקוד פג».
        // It cannot be derived on the page from either of its two fetches: the locks
        // list carries no order, and the debts carry only locks whose code is OWED.
        // A timestamp and not the code, so the rule below survives the addition.
        end: data.locker?.end,
      }
      // No `code` and no `passcodeId`: the lockers page does not need them, and
      // the code must be exposed in as few places as possible.
    })

    // TICKET-046D — the debts, for the locks the page is showing. A second read,
    // keyed by lock and not by assignment, because the debt belongs to the LOCK.
    //
    // TICKET-048B — this used to say a locker owing a code is by definition NOT in
    // `assignments`, because releaseLocker deleted the whole `locker` field in the
    // very patch that recorded the debt. That was true until 048A and is now false:
    // `renewLockerCode` appends a debt for the old code while the order KEEPS the
    // locker, so one lock can appear in both lists at once. Keying by lock is what
    // makes that case work; do not "optimize" it back into one pass over this
    // snapshot, and do not treat membership in one list as excluding the other.
    //
    // R67 — with no lockIds there is no query at all: `array-contains-any` rejects
    // an empty list, and a placeholder like [0] would be a question about a lock
    // that does not exist, dressed up as defensive code.
    const askedRaw = (request.nextUrl.searchParams.get('lockIds') ?? '')
      .split(',')
      .map((raw) => Number(raw))
      .filter((lockId) => Number.isFinite(lockId) && lockId > 0)
    // R69/R69(d) — measured on the RAW list, BEFORE the slice: after slicing the
    // length is always 30 and this could never fire. Both things have to hold at
    // once — the answer is honest about being partial, and the request stays legal
    // (Firestore rejects more than 30). A silent slice would instead arrange for
    // the wall R63 built in the fake never to be reached from production: a guard
    // that disables the very case it exists to catch.
    if (askedRaw.length > MAX_LOCKS_PER_DEBT_QUERY) syncWarning = 'sync_failed'
    const asked = askedRaw.slice(0, MAX_LOCKS_PER_DEBT_QUERY)
    const now = Date.now()
    const pendingDeletes: { lockId: number; end: number; reason: string; orderId: string }[] = []
    if (asked.length > 0) {
      const debtors = await adminDb
        .collection('orders')
        .where('lockerPendingLockIds', 'array-contains-any', asked)
        // R62b — the page's own cap, not the single-lock blocking one.
        .limit(MAX_DEBT_ROWS)
        .get()
      // The READ hit its ceiling, so debts past it were never read. Keyed on the
      // documents and NOT on `pendingDeletes.length`: `end > now` and `asked` cut
      // the rows down afterwards, so the row count reports "all well" precisely
      // when debtors went unread. It outranks the sweep's `sync_partial` — a debt
      // list we could not read whole beats a history we could not read whole.
      if (debtors.docs.length === MAX_DEBT_ROWS) syncWarning = 'sync_failed'
      for (const doc of debtors.docs) {
        const debts = (doc.data() as { lockerPendingDeletes?: LockerPendingDelete[] })
          .lockerPendingDeletes
        if (!Array.isArray(debts)) continue
        for (const debt of debts) {
          // R12/R15 — `end` is the truth about validity and a lapsed code opens
          // nothing, so it never reaches the screen. `reason` DOES: `cleanup_failed`
          // means the delete succeeded and only our bookkeeping write failed, and
          // only the screen can decide what to claim about that (R62).
          if (!asked.includes(debt.lockId) || !(debt.end > now)) continue
          // No code and no passcodeId, exactly as the assignment rows above (§4).
          pendingDeletes.push({
            lockId: debt.lockId,
            end: debt.end,
            reason: debt.reason,
            orderId: doc.id,
          })
        }
      }
    }

    // Absent and not `undefined` when the sync worked: lib/firebase-admin does
    // not set ignoreUndefinedProperties, and an explicit undefined would also
    // show up as a key in the JSON (R20's spirit). The same for `pendingDeletes`:
    // absent, never an empty array.
    return NextResponse.json({
      assignments,
      ...(syncWarning ? { syncWarning } : {}),
      ...(pendingDeletes.length > 0 ? { pendingDeletes } : {}),
    })
  } catch (error) {
    // Only the error's class name — a Firestore message can carry document data.
    console.error('[TTLOCK] assignments failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
