// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-046 — lib/locker-release.ts. What these cases exist to stop:
//  * A locker that reads as free in the admin while the previous customer's code
//    still opens it. R9: the debt is written IN THE SAME transaction as the
//    release and cleared only after a delete that succeeded — never the other way
//    round, because a function that "never throws" and writes the debt afterwards
//    is fail-open at exactly the point that must be fail-safe.
//  * A release that fails because a gateway is offline (R7 — we do not yet know
//    that deleteType=2 works on this lock at all): every case below is also run
//    with a delete that always throws.
//  * The code leaking: it reaches the pending entry, which the admin reads, and
//    never a log line.
//  * deletePasscode being called INSIDE a transaction — a 15s gateway call would
//    hold document locks and the library retries a contended body.

const h = vi.hoisted(() => {
  class TTLockError extends Error {
    errcode: number
    errmsg: string
    constructor(errcode: number, errmsg: string) {
      super(`TTLock error ${errcode}: ${errmsg}`)
      this.name = 'TTLockError'
      this.errcode = errcode
      this.errmsg = errmsg
    }
  }
  return {
    fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
    deletePasscode: vi.fn(),
    TTLockError,
  }
})

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: vi.fn() },
  adminSdkUnavailable: vi.fn(() => null),
  get adminDb() {
    return h.fake.db
  },
}))

vi.mock('@/lib/ttlock', () => ({
  deletePasscode: h.deletePasscode,
  TTLockError: h.TTLockError,
}))

import {
  releaseLocker,
  retryPendingDelete,
  clearExpiredDebts,
  pendingDebtQuery,
  blockingPendingDelete,
  MAX_DEBTORS,
} from '@/lib/locker-release'

const LOCK_A = 532323
const LOCK_B = 532324

/**
 * The fixtures are relative to the real clock on purpose. Under R28 and R29 the
 * code compares a debt's `end` to Date.now() to decide whether the code can still
 * open the lock, so a hard-coded epoch would quietly turn into a lapsed debt the
 * day the file aged past it, and the "live debt" cases would stop testing
 * anything. Only blockingPendingDelete takes `now` as an argument and is
 * therefore independent of the clock.
 */
const NOW = Date.now()
const SIX_HOURS = 6 * 3600 * 1000
/** A code that still opens the lock — the whole subject of this ticket. */
const LIVE_END = NOW + SIX_HOURS
/** A code whose window has passed: it opens nothing, so it blocks nothing (R12). */
const LAPSED_END = NOW - SIX_HOURS

/**
 * The locker o1 holds in most cases. R34 — every code here is synthetic and
 * patterned on purpose: no passcode that was ever generated at a real lock may
 * enter a fixture, however convenient an example it makes.
 */
const HELD = {
  lockId: LOCK_A,
  number: 1,
  code: '1234567',
  passcodeId: 777,
  type: 'period' as const,
  start: NOW - 1_000,
  end: LIVE_END,
  assignedAt: NOW - 1_000,
}

/** A debt already on the order, for the OTHER locker — R3's "an order can owe two". */
const OLD_DEBT = {
  lockId: LOCK_B,
  number: 2,
  code: '1112223',
  passcodeId: 701,
  end: LIVE_END,
  lastTriedAt: NOW - 1_000,
  reason: 'delete_pending',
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
    },
  }
}

/** Patch a seeded order WITHOUT going through update(), so the change does not
 *  show up in `writes` and "the function wrote nothing" stays a real assertion. */
function patchOrder(id: string, patch: Record<string, unknown>) {
  h.fake.orders().set(id, { ...(h.fake.order(id) ?? {}), ...patch })
}

type TxFn = (t: unknown) => Promise<unknown>

/** Replaces runTransaction, keeping the real one reachable. */
function wrapTransactions(impl: (real: (fn: TxFn) => Promise<unknown>, fn: TxFn) => Promise<unknown>) {
  const target = h.fake.db as unknown as { runTransaction: (fn: TxFn) => Promise<unknown> }
  const real = target.runTransaction
  vi.spyOn(target, 'runTransaction').mockImplementation((fn: TxFn) => impl(real, fn))
}

/** Makes the debt QUERY fail, as a dead Firestore would — not the transactions. */
function failTheDebtQuery() {
  const db = h.fake.db as unknown as { collection: (name: string) => Record<string, unknown> }
  const realCollection = db.collection
  vi.spyOn(db, 'collection').mockImplementation((name: string) => ({
    ...realCollection(name),
    where: () => ({
      __query: true,
      limit: () => ({
        async get(): Promise<never> {
          throw new Error('firestore unavailable')
        },
      }),
    }),
  }))
}

function docOf(id: string) {
  return {
    id,
    data: () => h.fake.order(id),
  } as unknown as QueryDocumentSnapshot
}

beforeEach(() => {
  vi.restoreAllMocks()
  h.fake = createFakeOrdersDb(seed())
  h.deletePasscode.mockReset()
  h.deletePasscode.mockResolvedValue(undefined)
})

// --- 1. the happy path: released, deleted, and no debt left behind ---------

describe('releaseLocker — the delete succeeds', () => {
  it('frees the locker and leaves no debt behind', async () => {
    patchOrder('o1', { locker: HELD })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: true, codeDeleted: true })
    const order = h.fake.order('o1')
    expect(order?.locker).toBeUndefined()
    expect(order?.lockerReleasedAt).toEqual(expect.any(Number))
    expect(order?.releasedBy).toBe('admin')
    expect(order?.lockerPendingDeletes).toEqual([])
    expect(order?.lockerPendingLockIds).toEqual([])
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: 777 })
  })

  // R9 — the invariant. The debt is not "never written"; it is written in the
  // release transaction and cleared afterwards. If the process dies here, the
  // document already says the locker owes a live code.
  it('has already written the debt before the delete is attempted', async () => {
    patchOrder('o1', { locker: HELD })
    let atDeleteTime: Record<string, unknown> | undefined
    h.deletePasscode.mockImplementation(async () => {
      atDeleteTime = h.fake.order('o1')
    })

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(atDeleteTime?.locker).toBeUndefined()
    expect(atDeleteTime?.lockerPendingDeletes).toEqual([
      {
        lockId: LOCK_A,
        number: 1,
        code: '1234567',
        passcodeId: 777,
        end: HELD.end,
        lastTriedAt: expect.any(Number),
        reason: 'delete_pending',
      },
    ])
    expect(atDeleteTime?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  it('calls the lock outside the transaction, never inside one', async () => {
    patchOrder('o1', { locker: HELD })
    let txDepth = 0
    let calledInsideATransaction = false
    wrapTransactions(async (real, fn) => {
      txDepth++
      try {
        return await real(fn)
      } finally {
        txDepth--
      }
    })
    h.deletePasscode.mockImplementation(async () => {
      if (txDepth > 0) calledInsideATransaction = true
    })

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(calledInsideATransaction).toBe(false)
  })
})

// --- 2. R7: the release must work when the delete cannot ------------------

// R39 — errcode 0 is TTLock's own "succeeded", and lib/ttlock.ts throws it on
// purpose for the failures WE detect: a timeout, an answer whose envelope is not
// there (R21). Storing '0' on the debt would record the opposite of what
// happened, in the one field that is our only evidence about whether
// deleteType=2 works on this lock at all — and would make a timeout and a
// malformed answer indistinguishable. The errmsg at those sites is already a
// token, not prose.
describe.each([
  ['a TTLockError', new h.TTLockError(-3003, 'lock is busy'), '-3003'],
  ['a gateway timeout (errcode 0)', new h.TTLockError(0, 'timeout'), 'timeout'],
  [
    'an answer with no envelope (errcode 0)',
    new h.TTLockError(0, 'malformed_delete_response'),
    'malformed_delete_response',
  ],
  // R39 — `unwrap` puts the HTTP STATUS in the errcode slot here, and this throw
  // is not conditioned on the status: ליאור's comment is "a CDN challenge page or
  // an empty 200". A dead API answering 200 with HTML would be stored as '200',
  // which a future reader takes for a healthy request. Same family as '0'.
  ['a challenge page with a 200', new h.TTLockError(200, 'non_json_response'), 'non_json_response'],
  ['a missing env', new Error('ttlock_not_configured'), 'ttlock_not_configured'],
  ['a plain Error', new Error('socket hang up'), 'ttlock_delete_failed'],
  ['a thrown string', 'kaboom', 'ttlock_delete_failed'],
])('releaseLocker — the delete fails with %s', (_label, thrown, reason) => {
  beforeEach(() => {
    h.deletePasscode.mockRejectedValue(thrown)
  })

  it('still releases the locker', async () => {
    patchOrder('o1', { locker: HELD })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({
      released: true,
      codeDeleted: false,
      reason,
      pendingUntil: HELD.end,
    })
    expect(h.fake.order('o1')?.locker).toBeUndefined()
    expect(h.fake.order('o1')?.lockerReleasedAt).toEqual(expect.any(Number))
  })

  // §4 step 5 — the debt is already stored; the failure only overwrites the
  // placeholder reason with the real one. That errcode is the evidence that
  // decides whether deleteType=2 works on this lock at all (R7).
  it('keeps the debt and records the real reason on it', async () => {
    patchOrder('o1', { locker: HELD })

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    const order = h.fake.order('o1')
    expect(order?.lockerPendingDeletes).toEqual([
      {
        lockId: LOCK_A,
        number: 1,
        code: '1234567',
        passcodeId: 777,
        end: HELD.end,
        lastTriedAt: expect.any(Number),
        reason,
      },
    ])
    expect(order?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  // Best-effort: the debt's EXISTENCE does not depend on this write (R9), so a
  // failure here costs the diagnosis and nothing else.
  it('still owes the debt when recording the reason fails', async () => {
    patchOrder('o1', { locker: HELD })
    let calls = 0
    wrapTransactions(async (real, fn) => {
      calls++
      if (calls === 1) return real(fn)
      throw new Error('firestore unavailable')
    })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: true, codeDeleted: false, reason, pendingUntil: HELD.end })
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      expect.objectContaining({ lockId: LOCK_A, passcodeId: 777, reason: 'delete_pending' }),
    ])
  })
})

// --- 3. R5: the one exception to the debt ---------------------------------

// R48 — a release that comes from `assign` cannot wait for the gateway: four
// serial 15-second cloud calls do not fit in one request. Only the gateway TAIL
// is detached; the release transaction is still awaited, because the occupancy
// decision depends on its result and because R16 has it propagate.
// Nothing here asserts the tail COMPLETED — a frozen debt after the answer is the
// normal state, not a fault, and R9 is what makes it safe: the debt is already
// written, so the locker blocks correctly even if the delete never ran.
describe('releaseLocker — awaitDelete: false (R48)', () => {
  it('answers while the gateway call is still in flight, with the debt standing', async () => {
    patchOrder('o1', { locker: HELD })
    // A delete that never settles: if the answer waited for the tail, this test
    // would hang instead of failing.
    h.deletePasscode.mockImplementation(() => new Promise(() => {}))

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin', awaitDelete: false })

    expect(outcome).toEqual({
      released: true,
      codeDeleted: false,
      reason: 'delete_pending',
      pendingUntil: HELD.end,
    })
    // The release itself happened and the debt is on the document already, which
    // is what keeps the locker blocked until somebody deletes the code.
    const order = h.fake.order('o1')
    expect(order?.locker).toBeUndefined()
    expect(order?.lockerPendingDeletes).toEqual([
      expect.objectContaining({ passcodeId: HELD.passcodeId, reason: 'delete_pending' }),
    ])
  })

  it('still awaits the gateway by default', async () => {
    patchOrder('o1', { locker: HELD })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: true, codeDeleted: true })
  })
})

describe('releaseLocker — codeAlreadyUsed', () => {
  it('a spent one-time code owes nothing and is not deleted', async () => {
    patchOrder('o1', { locker: { ...HELD, type: 'one_time' } })

    const outcome = await releaseLocker({
      orderId: 'o1',
      by: 'pickup',
      pickedUpAt: 1_764_010_000_000,
      codeAlreadyUsed: true,
    })

    expect(outcome).toEqual({ released: true, codeDeleted: false, reason: 'code_already_used' })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    const order = h.fake.order('o1')
    expect(order?.locker).toBeUndefined()
    expect(order?.lockerPendingDeletes ?? []).toEqual([])
    expect(order?.lockerPendingLockIds ?? []).toEqual([])
  })

  // R40 — `end` is the source of truth (R12). A code whose window has passed
  // opens nothing, so there is nothing to block and nothing to delete: a debt
  // here would block a free locker, and a pendingUntil would point into the past.
  it('a locker whose code already lapsed owes nothing and is not deleted', async () => {
    patchOrder('o1', { locker: { ...HELD, end: LAPSED_END } })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: true, codeDeleted: false, reason: 'code_expired' })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    const order = h.fake.order('o1')
    expect(order?.locker).toBeUndefined()
    expect(order?.lockerReleasedAt).toEqual(expect.any(Number))
    expect(order?.releasedBy).toBe('admin')
    expect(order?.lockerPendingDeletes ?? []).toEqual([])
    expect(order?.lockerPendingLockIds ?? []).toEqual([])
  })

  // The boundary: `end` exactly at now is lapsed, the same way
  // blockingPendingDelete stops blocking at `end`, so the two never disagree.
  it('still owes a debt while the code has a second left to run', async () => {
    patchOrder('o1', { locker: { ...HELD, end: Date.now() + 10_000 } })
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome.codeDeleted).toBe(false)
    expect(outcome.pendingUntil).toEqual(expect.any(Number))
    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
  })

  // A used PERIOD code still opens the lock until `end` — "it was used" is only
  // evidence for a one-time code, which is spent by being used (R5).
  it('a used period code still owes a debt and is still deleted', async () => {
    patchOrder('o1', { locker: HELD })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'pickup', codeAlreadyUsed: true })

    expect(outcome).toEqual({ released: true, codeDeleted: true })
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: 777 })
  })
})

// --- 4. what a pickup release stamps, and what it must not touch ----------

describe('releaseLocker — a pickup', () => {
  it('stamps pickedUpAt and releasedBy, and does not touch status', async () => {
    patchOrder('o1', { locker: HELD })

    await releaseLocker({ orderId: 'o1', by: 'pickup', pickedUpAt: 1_764_010_000_000 })

    const order = h.fake.order('o1')
    expect(order?.pickedUpAt).toBe(1_764_010_000_000)
    expect(order?.releasedBy).toBe('pickup')
    // TICKET-046 §4 — the owner moves the order to «הושלם» himself.
    expect(order?.status).toBe('paid')
    expect(h.fake.writes.every((w) => !('status' in w.patch))).toBe(true)
  })

  it('an admin release stamps no pickedUpAt', async () => {
    patchOrder('o1', { locker: HELD })

    await releaseLocker({ orderId: 'o1', by: 'admin', pickedUpAt: 1_764_010_000_000 })

    expect(h.fake.order('o1')?.pickedUpAt).toBeUndefined()
  })
})

// --- 5. nothing to release, and the passcode guard ------------------------

describe('releaseLocker — nothing is written', () => {
  it('an order that holds no locker writes nothing and is not an error', async () => {
    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: false, codeDeleted: false })
    expect(h.fake.writes).toEqual([])
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })

  it('an unknown order writes nothing and is not an error', async () => {
    const outcome = await releaseLocker({ orderId: 'nope', by: 'admin' })

    expect(outcome).toEqual({ released: false, codeDeleted: false })
    expect(h.fake.writes).toEqual([])
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })

  // The locker was released and re-assigned while this call was in flight: the
  // passcode we were about to delete is a DIFFERENT customer's live code.
  it('aborts when the locker changed between the read and the transaction', async () => {
    patchOrder('o1', { locker: HELD })
    // ONLY passcodeId changes: a guard keyed on `code`, or on the locker merely
    // existing, must not be able to satisfy this case.
    wrapTransactions(async (real, fn) => {
      patchOrder('o1', { locker: { ...HELD, passcodeId: 999 } })
      return real(fn)
    })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: false, codeDeleted: false })
    expect(h.fake.writes).toEqual([])
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.order('o1')?.locker).toEqual({ ...HELD, passcodeId: 999 })
  })

  // R16 — "never throws" covers the DELETE path only. A Firestore failure in the
  // release transaction itself reaches the route, which answers 500. Returning
  // `released: false` here would tell the owner the order never held a locker,
  // which is a lie about the one fact they are looking at — and an implementation
  // that caught everything would otherwise satisfy every other case in this file.
  it('propagates a failure of the release transaction itself', async () => {
    patchOrder('o1', { locker: HELD })
    wrapTransactions(async () => {
      throw new Error('firestore unavailable')
    })

    await expect(releaseLocker({ orderId: 'o1', by: 'admin' })).rejects.toThrow(
      'firestore unavailable'
    )
    expect(h.fake.writes).toEqual([])
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.order('o1')?.locker).toEqual(HELD)
  })
})

// --- 6. R3: a second debt appends, it does not overwrite -------------------

describe('releaseLocker — a second debt', () => {
  it('appends to the debt the order already owes on another locker', async () => {
    patchOrder('o1', { locker: HELD, lockerPendingDeletes: [OLD_DEBT], lockerPendingLockIds: [LOCK_B] })
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    const order = h.fake.order('o1')
    expect(order?.lockerPendingDeletes).toEqual([
      OLD_DEBT,
      expect.objectContaining({ lockId: LOCK_A, passcodeId: 777 }),
    ])
    expect(order?.lockerPendingLockIds).toEqual([LOCK_B, LOCK_A])
  })

  // R23, structurally — the two arrays are never written apart. A patch that
  // rewrites lockerPendingDeletes without re-deriving lockerPendingLockIds
  // leaves the parallel list describing an array it no longer matches, and that
  // list is the ONLY way «who owes a code on this lock» can be asked.
  it('never writes the debts array without re-deriving the ids', async () => {
    patchOrder('o1', { locker: HELD })
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    const debtWrites = h.fake.writes.filter((w) => 'lockerPendingDeletes' in w.patch)
    // The release transaction and the reason update (§4 step 5) both rewrite it.
    expect(debtWrites.length).toBe(2)
    for (const write of debtWrites) {
      expect(Object.keys(write.patch)).toContain('lockerPendingLockIds')
    }
  })

  it('clears only its own entry when the delete succeeds', async () => {
    patchOrder('o1', { locker: HELD, lockerPendingDeletes: [OLD_DEBT], lockerPendingLockIds: [LOCK_B] })

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([OLD_DEBT])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_B])
  })
})

// --- 7. the accepted cost of R9: a cleanup that fails ---------------------

describe('releaseLocker — the cleanup fails after a successful delete', () => {
  it('retries the cleanup three times, then keeps the debt and still reports the delete', async () => {
    patchOrder('o1', { locker: HELD })
    let calls = 0
    wrapTransactions(async (real, fn) => {
      calls++
      if (calls === 1) return real(fn)
      throw new Error('firestore unavailable')
    })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    // The delete really did succeed — the answer does not lie about it — and
    // there is no pendingUntil, because no live code opens this locker any more
    // (R15). 'cleanup_failed' is what later tells «נסה שוב» it may clear this
    // debt without calling the lock at all (R29).
    expect(outcome).toEqual({ released: true, codeDeleted: true, reason: 'cleanup_failed' })
    // 1 release + 3 cleanup attempts + 1 attempt to mark the debt cleanup_failed.
    // Here even the marking fails, so the debt keeps the reason the release wrote
    // — which costs the local clear, and nothing else.
    expect(calls).toBe(5)
    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      expect.objectContaining({ lockId: LOCK_A, passcodeId: 777 }),
    ])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  // Our OWN record that the code is gone from the lock. R6 forbids inventing a
  // meaning for an undocumented errcode; it says nothing about evidence we wrote
  // ourselves, and this mark is what frees a stuck locker before its `end`.
  it('marks the debt cleanup_failed, so a retry can clear it without the lock', async () => {
    patchOrder('o1', { locker: HELD })
    let calls = 0
    wrapTransactions(async (real, fn) => {
      calls++
      // 1 = the release, 2..4 = the three cleanup attempts, 5 = the marking.
      if (calls >= 2 && calls <= 4) throw new Error('contention')
      return real(fn)
    })

    await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(calls).toBe(5)
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      expect.objectContaining({ passcodeId: 777, reason: 'cleanup_failed' }),
    ])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  it('a cleanup that succeeds on the second attempt leaves no debt', async () => {
    patchOrder('o1', { locker: HELD })
    let calls = 0
    wrapTransactions(async (real, fn) => {
      calls++
      if (calls === 2) throw new Error('contention')
      return real(fn)
    })

    const outcome = await releaseLocker({ orderId: 'o1', by: 'admin' })

    expect(outcome).toEqual({ released: true, codeDeleted: true })
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([])
  })
})

// --- 8. blockingPendingDelete — one decision, used in two places -----------

describe('blockingPendingDelete', () => {
  /** Passed in, so these cases never depend on the wall clock. */
  const AT = 1_764_020_000_000

  it('blocks while the stale code still opens the lock', () => {
    patchOrder('o1', { lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, end: AT + 1 }] })

    const blocking = blockingPendingDelete([docOf('o1')], LOCK_A, AT)

    expect(blocking?.pending.lockId).toBe(LOCK_A)
    expect(blocking?.orderNumber).toBe(1001)
  })

  // The block lifts by itself: past `end` the code no longer opens the lock.
  it('returns null once end has passed', () => {
    patchOrder('o1', { lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, end: AT }] })

    expect(blockingPendingDelete([docOf('o1')], LOCK_A, AT)).toBeNull()
  })

  it('ignores an entry for another lock', () => {
    patchOrder('o1', { lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_B, end: AT + 1 }] })

    expect(blockingPendingDelete([docOf('o1')], LOCK_A, AT)).toBeNull()
  })

  it('picks the entry that blocks longest when an order owes the lock twice', () => {
    patchOrder('o1', {
      lockerPendingDeletes: [
        { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 701, end: AT + 1 },
        { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 702, end: AT + 5_000 },
      ],
    })

    expect(blockingPendingDelete([docOf('o1')], LOCK_A, AT)?.pending.passcodeId).toBe(702)
  })

  it('no documents and no entries mean no block', () => {
    expect(blockingPendingDelete([], LOCK_A, AT)).toBeNull()
    expect(blockingPendingDelete([docOf('o1')], LOCK_A, AT)).toBeNull()
  })
})

// --- 9. pendingDebtQuery — array-contains, because R3 ----------------------

describe('pendingDebtQuery', () => {
  it('finds exactly the orders that owe a code on that lock', async () => {
    patchOrder('o1', { lockerPendingDeletes: [OLD_DEBT], lockerPendingLockIds: [LOCK_B] })
    patchOrder('o2', { lockerPendingLockIds: [LOCK_A, LOCK_B] })

    const forA = await pendingDebtQuery(LOCK_A).get()
    const forB = await pendingDebtQuery(LOCK_B).get()

    expect(forA.docs.map((d) => d.id)).toEqual(['o2'])
    expect(forB.docs.map((d) => d.id).sort()).toEqual(['o1', 'o2'])
  })

  // R28 — the cap is 20, not 5. With seven more locks coming and a «בינוני»
  // gateway signal on lock «1», debtors accumulate; a cap of 5 would stop being a
  // guard and become a promise to miss the blocking debt behind lapsed ones.
  // clearExpiredDebts is what keeps the set small enough for this cap to hold.
  it('reads at most MAX_DEBTORS orders', async () => {
    for (let i = 0; i < MAX_DEBTORS + 5; i++) {
      h.fake.orders().set(`debtor${i}`, {
        orderNumber: 2000 + i,
        lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 900 + i }],
        lockerPendingLockIds: [LOCK_A],
      })
    }

    const docs = (await pendingDebtQuery(LOCK_A).get()).docs
    expect(docs).toHaveLength(MAX_DEBTORS)
  })

  // R36 — the cap is exported because assign has to be able to RECOGNISE it:
  // Firestore cannot sort by a field inside an array element, so a lock owing
  // more live debts than one page holds could leave the blocking one off the
  // page entirely. A full page therefore counts as blocked over there, and that
  // test cannot be written against a number nobody can import.
  it('publishes the cap, so a full page is recognisable', () => {
    expect(MAX_DEBTORS).toBe(20)
  })
})

// --- 10. retryPendingDelete — «נסה שוב למחוק», R29 ------------------------

describe('retryPendingDelete', () => {
  // R29 case 1 — `end` is the source of truth (R12): a lapsed code opens nothing,
  // so spending a gateway call on it buys nothing and only risks R6's dead end.
  it('clears a lapsed debt locally, without calling the lock at all', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 701, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_A],
    })

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: true })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([])
  })

  // R29 case 2 — evidence WE wrote: the delete succeeded and only the bookkeeping
  // write failed. This is what releases the locker R9 accepted as stuck.
  it('clears a cleanup_failed debt locally, without calling the lock at all', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [
        { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END, reason: 'cleanup_failed' },
      ],
      lockerPendingLockIds: [LOCK_A],
    })

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: true })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([])
  })

  // R29 case 3 — one gateway call, and for the entry blockingPendingDelete would
  // name, so "which debt matters" has exactly one definition in the file.
  it('spends its one gateway call on the blocking debt, not on a lapsed one', async () => {
    const lapsed = { ...OLD_DEBT, lockId: LOCK_A, number: 1, passcodeId: 701, end: LAPSED_END }
    const blocking = { ...OLD_DEBT, lockId: LOCK_A, number: 1, passcodeId: 777, code: '1234567', end: LIVE_END }
    patchOrder('o1', { lockerPendingDeletes: [lapsed, blocking], lockerPendingLockIds: [LOCK_A, LOCK_A] })

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: true })
    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: 777 })
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([])
  })

  it('picks the furthest end when two live debts owe the same lock', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [
        { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 701, end: NOW + 1_000 },
        { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END },
      ],
      lockerPendingLockIds: [LOCK_A, LOCK_A],
    })

    await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: 777 })
  })

  // R23 — the clear is keyed on passcodeId and the ids are re-derived from the
  // survivors. Clearing by lockId, or FieldValue.arrayRemove(lockId), would strip
  // the id while a live debt still owes it and re-let a locker whose code opens.
  it('keeps the blocking debt when the lock refuses, having pruned the lapsed one', async () => {
    const lapsed = { ...OLD_DEBT, lockId: LOCK_A, number: 1, passcodeId: 701, end: LAPSED_END }
    const blocking = { ...OLD_DEBT, lockId: LOCK_A, number: 1, passcodeId: 777, code: '1234567', end: LIVE_END }
    patchOrder('o1', { lockerPendingDeletes: [lapsed, blocking], lockerPendingLockIds: [LOCK_A, LOCK_A] })
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: false, reason: '-3003' })
    // The survivor is the blocking entry, now carrying the errcode of this
    // attempt (R41) — same passcodeId and code, so R23's point still stands.
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      { ...blocking, reason: '-3003', lastTriedAt: expect.any(Number) },
    ])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
    expect(blockingPendingDelete([docOf('o1')], LOCK_A, NOW)?.pending.passcodeId).toBe(777)
  })

  // Nothing blocks any more — somebody else got there first. The card refreshes
  // as free, which is the truth, instead of showing the owner an error.
  // R41 — the same write-back releaseLocker does. Without it a cleanup that
  // failed leaves the debt saying 'delete_pending', and the NEXT press burns a
  // gateway call on a code that is already gone while the locker stays blocked
  // until `end` — the stuck locker R29 case 2 exists to free. (Found by תמר from
  // the path, and by me from comparing the two functions.)
  it('marks the debt cleanup_failed when the delete worked but the cleanup did not', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END }],
      lockerPendingLockIds: [LOCK_A],
    })
    let calls = 0
    wrapTransactions(async (real, fn) => {
      calls++
      // 1..3 = the three cleanup attempts, 4 = the marking.
      if (calls <= 3) throw new Error('firestore unavailable')
      return real(fn)
    })

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: false, reason: 'cleanup_failed' })
    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      expect.objectContaining({ passcodeId: 777, reason: 'cleanup_failed' }),
    ])
  })

  // R39 + R41 — the errcode is the evidence, and losing it in the very path whose
  // job is to try again would be the worst place to lose it.
  it('records the real errcode on the debt when the lock refuses', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [
        { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END, reason: 'delete_pending' },
      ],
      lockerPendingLockIds: [LOCK_A],
    })
    h.deletePasscode.mockRejectedValue(new h.TTLockError(0, 'timeout'))

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: false, reason: 'timeout' })
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      expect.objectContaining({ passcodeId: 777, reason: 'timeout', lastTriedAt: expect.any(Number) }),
    ])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  it('answers cleared: true without touching the lock when nothing blocks', async () => {
    patchOrder('o1', { lockerPendingDeletes: [OLD_DEBT], lockerPendingLockIds: [LOCK_B] })

    const result = await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(result).toEqual({ cleared: true })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it('an unknown order is not an error and writes nothing', async () => {
    const result = await retryPendingDelete({ orderId: 'nope', lockId: LOCK_A })

    expect(result).toEqual({ cleared: true })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it('leaves a debt for another lock completely alone', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [OLD_DEBT, { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END }],
      lockerPendingLockIds: [LOCK_B, LOCK_A],
    })

    await retryPendingDelete({ orderId: 'o1', lockId: LOCK_A })

    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([OLD_DEBT])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_B])
  })
})

// --- 11. clearExpiredDebts — R28 ------------------------------------------

// Seven more locks are coming (names 2–8) and lock «1»'s gateway signal is
// «בינוני», so a failed delete is ordinary and debts pile up. Nothing writes to an
// order when its debt merely lapses, so lockerPendingLockIds would keep matching
// it forever — and then the query's limit stops being a guard and becomes a
// promise to miss the blocking debt behind a wall of dead ones.
describe('clearExpiredDebts', () => {
  it('prunes the lapsed debts and leaves the live one, re-deriving the ids', async () => {
    const live = { ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END }
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 701, end: LAPSED_END }, live],
      lockerPendingLockIds: [LOCK_A, LOCK_A],
    })

    const result = await clearExpiredDebts(LOCK_A)

    expect(result).toEqual({ cleared: 1 })
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([live])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })

  it('writes nothing when every debt on the lock is still live', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 777, end: LIVE_END }],
      lockerPendingLockIds: [LOCK_A],
    })

    expect(await clearExpiredDebts(LOCK_A)).toEqual({ cleared: 0 })
    expect(h.fake.writes).toEqual([])
  })

  it('prunes across every order that owes the lock', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 701, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_A],
    })
    patchOrder('o2', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 702, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_A],
    })

    expect(await clearExpiredDebts(LOCK_A)).toEqual({ cleared: 2 })
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([])
    expect(h.fake.order('o2')?.lockerPendingLockIds).toEqual([])
  })

  // R42 — the docstring says «לא זורק», and 046C calls this from INSIDE assign.
  // A query that threw would fail an assignment that could have gone ahead on
  // what is already stored: fail-closed where the design is fail-safe. A pruning
  // that did not happen changes no decision — a lapsed debt blocks nothing.
  it('answers cleared: 0 instead of throwing when the query itself fails', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_A, passcodeId: 701, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_A],
    })
    failTheDebtQuery()

    await expect(clearExpiredDebts(LOCK_A)).resolves.toEqual({ cleared: 0 })
  })

  it('does not touch an order that owes only another lock', async () => {
    patchOrder('o1', {
      lockerPendingDeletes: [{ ...OLD_DEBT, lockId: LOCK_B, passcodeId: 701, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_B],
    })

    expect(await clearExpiredDebts(LOCK_A)).toEqual({ cleared: 0 })
    expect(h.fake.writes).toEqual([])
  })
})
