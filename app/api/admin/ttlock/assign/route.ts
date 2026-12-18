import { NextRequest, NextResponse } from 'next/server'
import type { DocumentSnapshot, QuerySnapshot } from 'firebase-admin/firestore'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'
import { createPasscode, listLocks, TTLockError, type PasscodeType } from '@/lib/ttlock'
import { lockerNumberFromName } from '@/lib/lockers'
import { blockingPendingDelete, clearExpiredDebts, pendingDebtQuery, MAX_DEBTORS } from '@/lib/locker-release'
import { notifyLockerCustomer } from '@/lib/locker-notify'
import type { LockerNotify, OrderLocker } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// R48 — not exported before TICKET-046C. The platform default is shorter than the
// 15 seconds lib/ttlock gives ONE request, and this route makes several.
export const maxDuration = 60

const TYPES: PasscodeType[] = ['one_time', 'period']

/**
 * TICKET-045 — a refused assign. The same refusals are produced twice: once in
 * the pre-check, before any passcode exists, and once inside the transaction,
 * because the state can change while TTLock is answering. It carries the error
 * token and, for a taken locker, the holding order's number — never the
 * generated code, which must not reach a response that failed.
 */
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>
  ) {
    super('locker_refusal')
    this.name = 'Refusal'
  }
}

/**
 * Throws a Refusal unless this order may take this locker, and returns its order
 * number (the passcode's name in the TTLock app). The order of the checks is the
 * contract's: missing → not pickup → already holds a locker → locker taken →
 * an old code still live on the lock (§3).
 */
function orderNumberOrRefuse(
  order: DocumentSnapshot,
  holders: QuerySnapshot,
  debtors: QuerySnapshot,
  lockId: number
): number {
  if (!order.exists) {
    throw new Refusal(404, { error: 'order_not_found' })
  }
  const data = order.data() as
    | { orderNumber?: number; shipping?: { method?: string }; locker?: unknown }
    | undefined
  if (data?.shipping?.method !== 'pickup') {
    throw new Refusal(400, { error: 'not_pickup' })
  }
  if (data.locker) {
    throw new Refusal(409, { error: 'order_has_locker' })
  }
  // The order itself cannot be the holder — it has no locker, checked just above.
  const holder = holders.docs[0]
  if (holder) {
    const held = holder.data() as { orderNumber?: number } | undefined
    throw new Refusal(409, { error: 'locker_taken', orderNumber: held?.orderNumber })
  }
  // §3 — a lock is also unavailable while an old code of a previous order can
  // still open it. Past `end` the entry stops blocking even before anybody
  // cleans it up, which is what blockingPendingDelete decides.
  const blocking = blockingPendingDelete(debtors.docs, lockId, Date.now())
  if (blocking) {
    // Only when it dies and whose it is. `blocking.pending` also carries the old
    // CODE, so it is never spread into a response.
    throw new Refusal(409, {
      error: 'locker_code_pending',
      pendingUntil: blocking.pending.end,
      orderNumber: blocking.orderNumber,
    })
  }
  // R36 — Firestore cannot order by a field inside an array element, so a page
  // that came back exactly full is not evidence that no blocker exists: the
  // blocking entry may simply not be in it. Treating that as "free" would hand
  // out a locker a live code still opens, so the invariant is not allowed to
  // depend on the page size. Pruning (R28, above) is what keeps this unseen.
  if (debtors.docs.length >= MAX_DEBTORS) {
    throw new Refusal(409, { error: 'locker_code_pending_unverified' })
  }
  return Number(data.orderNumber)
}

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
          '[ADMIN_SDK_UNAVAILABLE] ttlock/assign: the admin token could not be verified because the Firebase ' +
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

    // --- Validate params (same rules as ttlock/passcode, plus orderId) ---
    const body = await request.json().catch(() => ({}))
    const orderId = body?.orderId
    const lockId = body?.lockId
    const type = body?.type
    const hours = body?.hours
    // R1 — orderId is checked like any other parameter and BEFORE any Firestore
    // or TTLock call: .doc(undefined) throws, and a plainly bad request must not
    // come back as a 500. An empty or blank id is bad_params, not order_not_found.
    if (typeof orderId !== 'string' || orderId.trim() === '') {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    if (typeof lockId !== 'number' || !Number.isFinite(lockId) || lockId <= 0) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    if (!TYPES.includes(type)) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    // hours is validated for both types, even though a one-time code ignores it
    // (its window is fixed by the doc) — one rule, one error.
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 1 || hours > 168) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }

    // --- The locker number comes from TTLock, never from the browser ---
    const locks = await listLocks()
    const lock = locks.find((l) => l.lockId === lockId)
    if (!lock) {
      return NextResponse.json({ error: 'unknown_lock' }, { status: 400 })
    }
    const lockerNumber = lockerNumberFromName(lock.name)
    if (lockerNumber === null) {
      return NextResponse.json({ error: 'lock_not_numeric' }, { status: 400 })
    }

    // R55 — there is NO pickup sweep in this route, and the arithmetic is why.
    // Every remote call is capped at REQUEST_TIMEOUT_MS and a request already in
    // flight is never cancelled, so this handler's own code path — token,
    // listLocks, createPasscode — is three serial requests, 45 seconds. One sync
    // page is the smallest sweep there is and brings the total to exactly
    // maxDuration with nothing to spare; one auth retry inside any single call
    // (login + resend) puts it past. There is no budget that fits, and shrinking
    // one until the claim is technically true would only move the failure.
    //
    // So the sweep lives entirely in GET assignments, where nobody is standing at
    // the locker waiting. The cost is a locker still shown as taken until that
    // page is next loaded; the cost of keeping the convenience here would be a 504
    // while the owner waits for a code. The occupancy decision does not depend on
    // the sweep: R9 writes the debt in the same transaction as the release, so
    // what the checks below read from Firestore is already correct.
    //
    // TICKET-047B — and an AWAITED send now follows the transaction, with no
    // timeout of ours on either leg (mcFetch is a bare fetch; the email goes
    // through Resend's SDK). That tail is unbounded by our code, by choice — the
    // note on the notify call below says why. It only widens the gap this
    // arithmetic describes; it never narrows it.
    //
    // R28 — prune lapsed debts before reading them, so a lock with many old
    // debtors cannot fill the query's page and hide the blocking one. This is a
    // Firestore write with no gateway call in it, which is why it stays.
    await clearExpiredDebts(lockId)

    const orderRef = adminDb.collection('orders').doc(orderId)
    // A locker is occupied iff some order document holds its lockId. There is no
    // claim document and no second collection, so an order deleted in the admin
    // frees its locker by itself. `end` plays no part: an expired code still
    // means the locker physically holds a customer's parcel.
    const occupancy = adminDb.collection('orders').where('locker.lockId', '==', lockId).limit(1)

    // --- Pre-check, before any passcode is created ---
    const debts = pendingDebtQuery(lockId)
    const orderNumber = orderNumberOrRefuse(
      await orderRef.get(),
      await occupancy.get(),
      await debts.get(),
      lockId
    )

    // createPasscode is deliberately OUTSIDE the transaction. The Firestore server
    // client libraries retry a contended transaction on their own, so a passcode
    // created in the body would be created a second time at the lock on every
    // retry, and a 15-second TTLock call would hold document locks while it waits.
    const passcode = await createPasscode({ lockId, type, hours, name: `#${orderNumber}` })

    const locker: OrderLocker = {
      lockId,
      number: lockerNumber,
      code: passcode.code,
      passcodeId: passcode.id,
      type,
      start: passcode.start,
      end: passcode.end,
      assignedAt: Date.now(),
    }

    // One transaction, with no non-Firestore await in its body. The accepted cost
    // of this order, stated so nobody reverses it: the loser of a race leaves an
    // unused passcode at the lock. Nobody ever receives it and it expires on its
    // own. The reverse order — claim first, then create — strands the owner at
    // the locker holding an "occupied" locker with no code whenever TTLock fails,
    // which is worse.
    await adminDb.runTransaction(async (t) => {
      const fresh = await t.get(orderRef)
      // R2 — the occupancy check is a query read INSIDE the transaction, and for
      // a free locker it reads zero documents; "two orders never hold one locker"
      // therefore rests on the serializable isolation the server client libraries
      // guarantee for transactions, and not on an explicit range-lock promise in
      // the documentation. The claim-document alternative was weighed and
      // refused: it adds a second source of truth that can drift from the order,
      // and it leaves a locker claimed when an order is deleted while holding one.
      const holders = await t.get(occupancy)
      // The debt is re-read inside the transaction for the same reason the
      // occupancy is: a release elsewhere can write one while TTLock answers.
      const debtors = await t.get(debts)
      orderNumberOrRefuse(fresh, holders, debtors, lockId)
      t.update(orderRef, { locker })
    })

    // TICKET-047B — the assignment tells the customer itself, and only after the
    // transaction has COMMITTED: a send that ran first would, on a refusal, leave
    // a customer holding the code for a locker their order does not hold.
    //
    // Awaited, and deliberately NOT detached — this is the explicit decision
    // against R50's detached-tail sub-precedent. There the detached work was a
    // gateway delete whose failure is recorded as a debt either way. Here a
    // detached tail killed mid-flight by the platform means the customer never
    // receives the code, in silence, which is the single failure this path exists
    // to prevent. An awaited tail killed at that same instant lands as a loud 504
    // with no false record — the owner sees it, and «שלח שוב ללקוח» exists. The
    // tail has no upper bound derivable from our code and no timeout is added
    // here to «close» it: cutting after ManyChat has already sent would leave a
    // false record, and lib/manychat.ts is not this ticket's file.
    //
    // §6 — expectedPasscodeId is THIS allocation's id and never a re-read of the
    // document. After a parallel re-assign a re-read carries the NEW code, and
    // the record would then claim a send that never happened for it;
    // notifyLockerCustomer compares the two itself and records nothing when they
    // differ. The whole write of `notify` is its own, inside its own guarded
    // transaction: a dotted `t.update(ref, { 'locker.notify': … })` here is what
    // creates the zombie — an order whose `locker` holds only `notify`,
    // order_has_locker for ever and invisible to the occupancy query.
    let notify: LockerNotify | undefined
    try {
      notify = await notifyLockerCustomer({ orderId, expectedPasscodeId: passcode.id })
    } catch (error) {
      // By its contract it does not throw. If that contract is ever broken the
      // price is a missing field in this response — never an assignment that was
      // saved and then reported as a failure (047 §3). Class name only: a
      // Firestore or ManyChat message can carry the code.
      console.error(
        '[TTLOCK] assign: the locker was saved but notify failed:',
        error instanceof Error ? error.name : 'unknown error'
      )
    }

    return NextResponse.json({ locker, ...(notify ? { notify } : {}) })
  } catch (error) {
    if (error instanceof Refusal) {
      return NextResponse.json(error.body, { status: error.status })
    }
    if (error instanceof TTLockError) {
      return NextResponse.json(
        { error: 'ttlock_error', errcode: error.errcode, errmsg: error.errmsg },
        { status: 502 }
      )
    }
    if (error instanceof Error && error.message === 'ttlock_not_configured') {
      return NextResponse.json({ error: 'ttlock_not_configured' }, { status: 503 })
    }
    // Only the error's class name — never the generated code, a TTLock payload
    // or a Firestore message.
    console.error('[TTLOCK] assign failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
