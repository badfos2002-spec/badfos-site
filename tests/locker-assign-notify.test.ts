// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'
// R52/R59 — the budget arithmetic IMPORTS its constants instead of retyping
// them. The ttlock mock below is PARTIAL, so these two are the real values and
// the derivation moves with the client it describes. A retyped constant can
// never go red, because it has no contact with the code it claims to measure.
import { MAX_AUTH_CHAIN_FETCHES, REQUEST_TIMEOUT_MS } from '@/lib/ttlock'
// Same rule for the debt-page cap: imported, so the "exactly full" fixture below
// follows the limit the route actually queries with.
import { MAX_DEBTORS } from '@/lib/locker-release'
import type { LockerNotify, OrderLocker } from '@/lib/types'

// TICKET-047B — the assign route tells the customer. What these cases exist to
// stop:
//  * A healthy-looking 200 that never told anybody. notifyLockerCustomer not
//    being called at all is the failure a green screen actively conceals: the
//    owner sees a locker and a code, and the customer simply never gets it. Every
//    case that claims a send HAPPENED therefore asserts the call count, so it
//    fails when the call is MISSING and not only when its arguments are wrong
//    (R68). The cases that claim a send must NOT happen — the refusals — and the
//    three budget cases are green on a tree with no implementation by their
//    nature; they guard forward, and each names its mutant where it sits.
//  * The §6 zombie. expectedPasscodeId is THIS allocation's `passcode.id` and
//    never a re-read of the document: after a parallel re-assign a re-read
//    carries the NEW code, and the record would then claim a send that never
//    happened. The case below pins that by changing the document the instant the
//    transaction commits — the only construction in which the two readings differ.
//  * A send that runs before the assignment is saved. If notify goes first, a
//    transaction that then refuses leaves a customer holding a code for a locker
//    the order does not hold.
//  * A failed send undoing a saved assignment (047 §3). The assignment is kept
//    and answered either way; the only price of a broken notify contract is a
//    missing field in the response.
//  * A refused assign messaging the customer about a locker they never got.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
  listLocks: vi.fn(),
  createPasscode: vi.fn(),
  notifyLockerCustomer: vi.fn(),
}))

// A FULL factory here, deliberately and by necessity: lib/firebase-admin.ts
// initialises the SDK at module load and, with no .env.local, leaves `adminDb`
// undefined. importOriginal would hand the route a real but dead module. Every
// other route suite in the repo does the same, for the same reason.
vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return h.fake.db
  },
}))

// PARTIAL: only the two gateway calls are stubbed. A full factory throws the
// moment the route — or anything it imports — reads a constant the factory did
// not enumerate; this route has no inner swallow (R55 removed the sync, so there
// is no syncWarning here), so such a throw reaches the outer catch and answers
// 500 — loud, not silent. The partial mock is what keeps REQUEST_TIMEOUT_MS and
// MAX_AUTH_CHAIN_FETCHES real for the budget case below, and the real TTLockError
// class for the route's `instanceof` branch, instead of a listed-by-hand copy
// that drifts.
vi.mock('@/lib/ttlock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ttlock')>()),
  listLocks: h.listLocks,
  createPasscode: h.createPasscode,
}))

// PARTIAL, same rule. What notifyLockerCustomer DOES is measured against the
// fake Firestore in tests/locker-notify.test.ts and tests/locker-notify-api.test.ts
// (047A); what this suite measures is the wiring — that the route calls it, once,
// after the commit, with the right arguments, and survives it failing.
vi.mock('@/lib/locker-notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/locker-notify')>()),
  notifyLockerCustomer: h.notifyLockerCustomer,
}))

import {
  POST as assign,
  maxDuration as assignMaxDuration,
} from '@/app/api/admin/ttlock/assign/route'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }

const LOCK_A = 532323
const LOCK_B = 532324
const LOCKS = [
  { lockId: LOCK_A, name: '1', battery: 55, mac: 'C5:40:E0:9C:8C:C1' },
  { lockId: LOCK_B, name: ' 2 ', battery: 80, mac: 'C5:40:E0:9C:8C:C2' },
]

/** Eight digits like the real codes; the value itself is synthetic (R34). */
const PASSCODE = { id: 10236, code: '80000001', start: 1_764_000_000_000, end: 1_764_021_600_000 }

/** What a send that reached the customer looks like on the way back. */
const NOTIFY_SENT: LockerNotify = {
  whatsapp: { sent: true, at: 1_764_000_000_001 },
  email: { sent: true, at: 1_764_000_000_001 },
}

/** Today's live shape: the template is unapproved and Resend is unset locally,
 *  so both legs report a reason and nothing was sent. A 200 still answers. */
const NOTIFY_BOTH_FAILED: LockerNotify = {
  whatsapp: { sent: false, reason: 'missing MANYCHAT_API_TOKEN', at: 1_764_000_000_001 },
  email: { sent: false, reason: 'resend_not_configured', at: 1_764_000_000_001 },
}

/** The locker this assignment stores, as the response carries it back. */
const ASSIGNED = {
  lockId: LOCK_A,
  number: 1,
  code: PASSCODE.code,
  passcodeId: PASSCODE.id,
  type: 'period',
  start: PASSCODE.start,
  end: PASSCODE.end,
  assignedAt: expect.any(Number),
}

/** A live debt owed by ANOTHER order on the lock being assigned: an old code the
 *  release could not delete, which still opens the lock until `end`. Relative to
 *  the clock (R38/R40) — a fixed past `end` would be pruned and block nothing. */
const LIVE_DEBT = {
  lockId: LOCK_A,
  number: 1,
  passcodeId: 701,
  code: '80000701',
  end: Date.now() + 4 * 3_600_000,
  lastTriedAt: Date.now() - 1_000,
  reason: '-3003',
}

/** A locker already held by somebody, for the refusal cases. `end` is live and
 *  relative to the clock (R38/R40): a lapsed code no longer blocks. */
const HELD = {
  lockId: LOCK_A,
  number: 1,
  code: '80000777',
  passcodeId: 777,
  type: 'period' as const,
  start: Date.now() - 1_000,
  end: Date.now() + 6 * 3_600_000,
  assignedAt: Date.now() - 1_000,
}

function seed() {
  return {
    orders: {
      o1: {
        orderNumber: 1001,
        status: 'paid',
        customer: { firstName: 'דני', lastName: 'כהן', email: 'd@example.com', phone: '0500000001' },
        shipping: { method: 'pickup', cost: 0 },
      },
      o2: {
        orderNumber: 1002,
        status: 'paid',
        customer: { firstName: 'רות', lastName: 'לוי', email: 'r@example.com', phone: '0500000002' },
        shipping: { method: 'pickup', cost: 0 },
      },
      o3: {
        orderNumber: 1003,
        status: 'paid',
        customer: { firstName: 'אבי', lastName: 'מזרחי', email: 'a@example.com', phone: '0500000003' },
        shipping: { method: 'delivery', cost: 35 },
      },
    },
  }
}

const VALID = { orderId: 'o1', lockId: LOCK_A, type: 'period', hours: 72 }

function assignReq(body: unknown, authorization: string | null = 'Bearer good') {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  // null means "send no Authorization header at all" — it must not be undefined,
  // which a default parameter treats as absent and would re-add the good token.
  if (authorization !== null) headers.authorization = authorization
  return assign(
    new NextRequest('https://badfos.co.il/api/admin/ttlock/assign', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  )
}

/** Patch a seeded order in place, WITHOUT going through update() — so the change
 *  does not show up in `writes` and "the route wrote nothing" stays true. */
function patchOrder(id: string, patch: Record<string, unknown>) {
  h.fake.orders().set(id, { ...(h.fake.order(id) ?? {}), ...patch })
}

beforeEach(() => {
  vi.restoreAllMocks()
  h.fake = createFakeOrdersDb(seed())
  h.verifyIdToken.mockReset()
  h.verifyIdToken.mockImplementation(async (t: string) => {
    if (t === 'good') return ADMIN
    if (t === 'other') return { email: 'someone@example.com', email_verified: true }
    throw new Error('bad token')
  })
  h.adminSdkUnavailable.mockReset()
  h.adminSdkUnavailable.mockReturnValue(null)
  h.listLocks.mockReset()
  h.listLocks.mockResolvedValue(LOCKS)
  h.createPasscode.mockReset()
  h.createPasscode.mockResolvedValue(PASSCODE)
  h.notifyLockerCustomer.mockReset()
  h.notifyLockerCustomer.mockResolvedValue(NOTIFY_SENT)
})

describe('POST assign — the assignment itself tells the customer', () => {
  it('calls notifyLockerCustomer exactly once, and answers { locker, notify }', async () => {
    const res = await assignReq(VALID)

    // R68 — the detector is the CALL, not the shape of a response that can look
    // perfectly healthy while nobody was ever told.
    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(h.notifyLockerCustomer).toHaveBeenCalledWith({
      orderId: 'o1',
      expectedPasscodeId: PASSCODE.id,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ locker: ASSIGNED, notify: NOTIFY_SENT })
  })

  it('calls it only after the transaction has committed', async () => {
    let lockerAtCallTime: OrderLocker | null = null
    let txStartsAtCallTime = -1
    h.notifyLockerCustomer.mockImplementation(async () => {
      // The fake applies a transaction's writes at COMMIT, so a locker readable
      // here is a locker that was already committed. Before the transaction, or
      // inside its body, this reads undefined.
      lockerAtCallTime = (h.fake.order('o1')?.locker as OrderLocker | undefined) ?? null
      txStartsAtCallTime = h.fake.txStarts()
      return NOTIFY_SENT
    })

    const res = await assignReq(VALID)

    expect(res.status).toBe(200)
    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(lockerAtCallTime).not.toBeNull()
    expect(lockerAtCallTime!.passcodeId).toBe(PASSCODE.id)
    expect(txStartsAtCallTime).toBe(1)
  })

  // §6 / decision 3. This is the ONLY construction in which `passcode.id` and a
  // re-read of the document differ: the order is re-assigned the instant our
  // transaction commits, exactly as a parallel re-assign would. A route that
  // re-read the document would hand notify the NEW code and record a send that
  // never happened for it; passing this allocation's id makes the mismatch
  // visible to notifyLockerCustomer's own guard, which then records nothing.
  it('passes THIS allocation’s passcodeId, never a re-read of the document', async () => {
    const realRunTransaction = h.fake.db.runTransaction
    ;(h.fake.db as { runTransaction: unknown }).runTransaction = async (
      fn: (t: unknown) => Promise<unknown>
    ) => {
      const out = await realRunTransaction(fn)
      const stored = h.fake.order('o1')?.locker as OrderLocker
      patchOrder('o1', { locker: { ...stored, passcodeId: 999_999, code: '80009999' } })
      return out
    }

    await assignReq(VALID)

    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(h.notifyLockerCustomer).toHaveBeenCalledWith({
      orderId: 'o1',
      expectedPasscodeId: PASSCODE.id,
    })
  })
})

describe('POST assign — a failed send never undoes a saved assignment (047 §3)', () => {
  // notifyLockerCustomer does not throw by its own contract. The try/catch is
  // there for the day somebody breaks that contract: the price is then a missing
  // field in the response, never an order holding a locker its owner cannot see.
  it('a notify that rejects still answers 200 with the locker, and without notify', async () => {
    h.notifyLockerCustomer.mockRejectedValue(new Error('contract broken'))

    const res = await assignReq(VALID)

    // Red when the call is missing, not only when it is wrong: without it the
    // route answers a healthy 200 and this case would testify to nothing.
    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ locker: ASSIGNED })
    // The assignment is saved and stays saved.
    expect(h.fake.order('o1')?.locker).toMatchObject({
      lockId: LOCK_A,
      passcodeId: PASSCODE.id,
      code: PASSCODE.code,
    })
  })

  it('both legs reported failure: still 200, and notify carries the reasons', async () => {
    h.notifyLockerCustomer.mockResolvedValue(NOTIFY_BOTH_FAILED)

    const res = await assignReq(VALID)

    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ locker: ASSIGNED, notify: NOTIFY_BOTH_FAILED })
    expect(h.fake.order('o1')?.locker).toMatchObject({ passcodeId: PASSCODE.id })
  })

  // The mutant this one exists for: `error.name` → `error.message` in the notify
  // catch. A sender's error message can carry the code itself — a provider's
  // response body, a URL with parameters — so the log says the class and nothing
  // else (R34). The call count is asserted too: without it the case passes on a
  // route that never calls notify at all, which is a green that testifies to
  // nothing.
  it('a rejected notify is logged by class name only — never the code', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.notifyLockerCustomer.mockRejectedValue(new Error(`boom ${PASSCODE.code}`))

    await assignReq(VALID)

    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    const logged = spy.mock.calls.flat().map((a) => String(a)).join(' | ')
    expect(logged).not.toContain(PASSCODE.code)
  })
})

describe('POST assign — a refused assign never messages the customer', () => {
  // Green by construction on a tree with no implementation, and kept for what it
  // stops later: a notify moved above the refusals, or into a finally, would tell
  // a customer about a locker their order never received. The named mutant is
  // "hoist the call above the pre-check".
  it.each([
    ['bad_params', { orderId: 'o1', lockId: LOCK_A, type: 'period', hours: 0 }, 'Bearer good', 400],
    ['no token', VALID, null, 401],
    ['a bad token', VALID, 'Bearer nope', 401],
    ['a non-admin', VALID, 'Bearer other', 403],
    ['not_pickup', { ...VALID, orderId: 'o3' }, 'Bearer good', 400],
    ['an unknown lock', { ...VALID, lockId: 999_999 }, 'Bearer good', 400],
  ])('never calls notify when the assign is refused: %s', async (_label, body, auth, status) => {
    const res = await assignReq(body, auth)

    expect(res.status).toBe(status)
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
  })

  it('never calls notify when the order already holds a locker', async () => {
    patchOrder('o1', { locker: { ...HELD, lockId: LOCK_B, number: 2 } })

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'order_has_locker' })
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
  })

  it('never calls notify when the locker is taken by another order', async () => {
    patchOrder('o2', { locker: HELD })

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_taken', orderNumber: 1002 })
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
  })

  // The third member of the blocking family (§3): an old code of a previous
  // order still opens this lock, so the locker is not free even though no order
  // holds it.
  it('never calls notify when an old code still blocks the lock', async () => {
    h.fake.orders().set('debtor', {
      orderNumber: 1009,
      status: 'paid',
      shipping: { method: 'pickup', cost: 0 },
      lockerPendingDeletes: [LIVE_DEBT],
      lockerPendingLockIds: [LIVE_DEBT.lockId],
    })

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'locker_code_pending', orderNumber: 1009 })
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
  })

  // R36 — a debt page that came back exactly full is not evidence that no
  // blocker exists. The reachable shape is a skew between the parallel id list
  // and the entries (the R23 trap): the list says "owes on LOCK_A", the entries
  // do not show it.
  it('never calls notify when the debt page was full and the blocker unverifiable', async () => {
    for (let i = 0; i < MAX_DEBTORS; i++) {
      h.fake.orders().set(`d${i}`, {
        orderNumber: 2000 + i,
        status: 'paid',
        shipping: { method: 'pickup', cost: 0 },
        lockerPendingDeletes: [{ ...LIVE_DEBT, lockId: LOCK_B }],
        lockerPendingLockIds: [LOCK_A],
      })
    }

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_code_pending_unverified' })
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
  })

  // The refusal that matters most here: the pre-check PASSED and a real passcode
  // now exists at the lock, so only the in-transaction re-check refuses. The code
  // was created and nobody may be told about it — the accepted price of the
  // create-then-claim order, and the customer must not hear about a locker the
  // order does not hold.
  it('never calls notify when the transaction refuses after the code was created', async () => {
    h.createPasscode.mockImplementation(async () => {
      patchOrder('o2', { locker: HELD })
      return PASSCODE
    })

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_taken', orderNumber: 1002 })
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
    expect(h.fake.order('o1')?.locker).toBeUndefined()
  })
})

describe('POST assign — the request budget after the send was added', () => {
  // A derived FLOOR, and a tail this code does not bound — stated, not hidden.
  //
  // `listLocks` and `createPasscode` both go through `callV3`, whose worst case
  // is MAX_AUTH_CHAIN_FETCHES requests (refresh → login → send → login → send),
  // each capped separately at REQUEST_TIMEOUT_MS and none of them cancellable.
  // So the TTLock part alone already exceeds maxDuration, before the send.
  //
  // The send legs have NO timeout at all: mcFetch is a bare fetch with no
  // AbortSignal and the email goes through Resend's SDK, so there is no constant
  // of ours to derive an upper bound from. The tail is therefore UNBOUNDED BY OUR
  // CODE, deliberately — the only killer is the platform's maxDuration. Waiting
  // is still right: an awaited tail cut at 60 lands as a loud 504 with no false
  // record, and «שלח שוב ללקוח» exists; a DETACHED tail cut at the same instant
  // lands as a quiet 200 and a customer with no code. A timeout on the send would
  // not close this — cutting after ManyChat has already sent leaves a false
  // record — and lib/manychat.ts is not this ticket's file.
  it('the TTLock part alone is a floor already over maxDuration; the send tail is unbounded', () => {
    const TTLOCK_CALLS = 2 // listLocks + createPasscode
    const TTLOCK_FLOOR_MS = TTLOCK_CALLS * MAX_AUTH_CHAIN_FETCHES * REQUEST_TIMEOUT_MS

    expect(TTLOCK_FLOOR_MS).toBe(150_000)
    expect(TTLOCK_FLOOR_MS).toBeGreaterThan(assignMaxDuration * 1_000)
  })

  // What keeps the arithmetic above in contact with the route instead of being a
  // true sum about nothing (R59): the count of TTLock calls is asserted against
  // the route, so a third gateway call added here turns this red.
  it('makes exactly those two TTLock calls, so the floor describes this route', async () => {
    await assignReq(VALID)

    expect(h.listLocks).toHaveBeenCalledTimes(1)
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
  })

  it('still exports maxDuration = 60', () => {
    expect(assignMaxDuration).toBe(60)
  })
})
