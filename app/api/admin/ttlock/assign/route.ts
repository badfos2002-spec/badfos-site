import { NextRequest, NextResponse } from 'next/server'
import type { DocumentSnapshot, QuerySnapshot } from 'firebase-admin/firestore'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'
import { createPasscode, listLocks, TTLockError, type PasscodeType } from '@/lib/ttlock'
import { lockerNumberFromName } from '@/lib/lockers'
import type { OrderLocker } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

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
 * contract's: missing → not pickup → already holds a locker → locker taken.
 */
function orderNumberOrRefuse(order: DocumentSnapshot, holders: QuerySnapshot): number {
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

    const orderRef = adminDb.collection('orders').doc(orderId)
    // A locker is occupied iff some order document holds its lockId. There is no
    // claim document and no second collection, so an order deleted in the admin
    // frees its locker by itself. `end` plays no part: an expired code still
    // means the locker physically holds a customer's parcel.
    const occupancy = adminDb.collection('orders').where('locker.lockId', '==', lockId).limit(1)

    // --- Pre-check, before any passcode is created ---
    const orderNumber = orderNumberOrRefuse(await orderRef.get(), await occupancy.get())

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
      orderNumberOrRefuse(fresh, holders)
      t.update(orderRef, { locker })
    })

    return NextResponse.json({ locker })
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
