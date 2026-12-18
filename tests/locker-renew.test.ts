// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createFakeOrdersDb } from './helpers/fake-orders-db'
import { NOT_YET_TRIED, CLEANUP_FAILED, MAX_DEBTORS, CLEANUP_ATTEMPTS } from '@/lib/locker-release'
import { TTLockError } from '@/lib/ttlock'
import type { UnlockRecord } from '@/lib/ttlock'

// TICKET-048A — renewLockerCode: a new passcode for the SAME lock. What these
// cases exist to stop, each one a failure that is SILENT towards the customer or
// the owner:
//
//  * F1, the blocking one. `lib/locker-sync.ts` reads `since: locker.assignedAt`
//    (:168) and skips every record with `lockDate < locker.assignedAt` (:104,
//    «a record from before the assignment is a previous tenant»). A renewal that
//    re-stamped `assignedAt` would make every pickup that happened BEFORE the
//    renewal invisible — the locker stays held while the parcel is gone, which is
//    the exact failure 046 was built to prevent, arriving through an omission.
//    The §5 case at the bottom is what measures it, and only because its
//    `lockDate` sits strictly inside the OLD window.
//  * F2. A kept `locker.notify` carries «the code was sent» — testimony about the
//    OLD code — onto the new one. The written locker therefore carries no
//    `notify` KEY at all (R20: absence, never `undefined`).
//  * F4. The debt is APPENDED, never assigned. An order can hold a live debt on
//    lock A while being renewed on lock B; an assignment would blind
//    `pendingDebtQuery(A)` and assign would hand out lock A while the old code
//    still opens it.
//  * An orphan passcode on every click. The refusals are decided BEFORE
//    `createPasscode`, so a blocked lock never pays a gateway call. This is NOT
//    covered by assign's accepted-cost note («the loser of a race leaves an
//    unused passcode»): that note is about a rare race, not a certain path.
//  * §6's zombie. An order released while the gateway was answering must take no
//    write at all.
//
// Codes are synthetic (R34) and every time is relative to NOW (R38). The REAL
// lib/locker-release is used — the debt rows, the append and the gateway tail
// are the behaviour under test, and a mocked tail would measure nothing.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  createPasscode: vi.fn(),
  deletePasscode: vi.fn(),
  readUnlockRecords: vi.fn(),
  notifyLockerCustomer: vi.fn(),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: vi.fn() },
  adminSdkUnavailable: () => null,
  get adminDb() {
    return h.fake.db
  },
}))

// Partial (R73/item 13): the module also exports REQUEST_TIMEOUT_MS,
// MAX_AUTH_CHAIN_FETCHES, TTLockError and the record readers, and a full factory
// would throw the moment any of them is imported.
vi.mock('@/lib/ttlock', async (orig) => ({
  ...(await orig<typeof import('@/lib/ttlock')>()),
  createPasscode: h.createPasscode,
  deletePasscode: h.deletePasscode,
  readUnlockRecords: h.readUnlockRecords,
}))

// R73 — this mock may assume exactly what tests/locker-notify.test.ts asserts and
// nothing more: the return is pinned at :250-251 (`whatsapp` and `email` each
// `{ sent: true, at: expect.any(Number) }`) and the record written on the
// document carries that same content at :254-259. It never throws, by contract.
vi.mock('@/lib/locker-notify', async (orig) => ({
  ...(await orig<typeof import('@/lib/locker-notify')>()),
  notifyLockerCustomer: h.notifyLockerCustomer,
}))

import { renewLockerCode } from '@/lib/locker-renew'
import { syncLockerPickups } from '@/lib/locker-sync'

const HOUR = 3_600_000
const NOW = Date.now()
/** The ORIGINAL assignment — five hours ago. Nothing may re-stamp it (F1). */
const ASSIGNED_AT = NOW - 5 * HOUR
const OLD_END_LIVE = NOW + 2 * HOUR
const OLD_END_LAPSED = NOW - 30 * 60_000
const NEW_END = NOW + 72 * HOUR

const LOCK_A = 532_323
const LOCK_B = 998_877
const LOCKER_NUMBER = 3

// Eight digits like the real codes; the values are synthetic (R34). They differ
// from each other on purpose: identical fixtures would hide a leak of the old
// code into the response behind a value that is correct by coincidence.
const OLD_CODE = '27700155'
const NEW_CODE = '81900422'
const OTHER_CODE = '44120098'
const OLD_PASSCODE_ID = 10_236
const NEW_PASSCODE_ID = 20_451

const NOTIFY = { whatsapp: { sent: true, at: NOW - HOUR }, email: { sent: true, at: NOW - HOUR } }

type LockerSeed = {
  lockId?: number
  code?: string
  passcodeId?: number
  type?: 'one_time' | 'period'
  end?: number
  assignedAt?: number
  notify?: unknown
}

function locker(over: LockerSeed = {}) {
  return {
    lockId: LOCK_A,
    number: LOCKER_NUMBER,
    code: OLD_CODE,
    passcodeId: OLD_PASSCODE_ID,
    type: 'period' as const,
    start: ASSIGNED_AT,
    end: OLD_END_LIVE,
    assignedAt: ASSIGNED_AT,
    notify: NOTIFY,
    ...over,
  }
}

function debtRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    lockId: LOCK_B,
    number: 7,
    passcodeId: 777,
    code: OTHER_CODE,
    end: NOW + 4 * HOUR,
    lastTriedAt: NOW - HOUR,
    reason: NOT_YET_TRIED,
    ...over,
  }
}

function seed(over: Record<string, unknown> = {}) {
  return {
    orders: {
      o1: {
        orderNumber: 1001,
        status: 'paid',
        customer: { firstName: 'דנה', lastName: 'כהן', email: 'dana@example.com', phone: '0501234567' },
        shipping: { method: 'pickup', cost: 0 },
        locker: locker(),
        ...over,
      },
    },
  }
}

const INPUT = {
  orderId: 'o1',
  expectedPasscodeId: OLD_PASSCODE_ID,
  type: 'period' as const,
  hours: 72,
}

/** What the gateway hands back for the NEW code. */
function newPasscode() {
  return { id: NEW_PASSCODE_ID, code: NEW_CODE, start: NOW, end: NEW_END }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.fake = createFakeOrdersDb(seed())
  h.createPasscode.mockResolvedValue(newPasscode())
  h.deletePasscode.mockResolvedValue(undefined)
  h.notifyLockerCustomer.mockResolvedValue({
    whatsapp: { sent: true, at: NOW },
    email: { sent: true, at: NOW },
  })
  h.readUnlockRecords.mockResolvedValue({ records: [], truncated: false, pagesRead: 1 })
})

const savedLocker = () => (h.fake.order('o1') as { locker: Record<string, unknown> }).locker
const debts = () =>
  ((h.fake.order('o1') as { lockerPendingDeletes?: unknown[] }).lockerPendingDeletes ?? []) as Record<
    string,
    unknown
  >[]
const debtIds = () => (h.fake.order('o1') as { lockerPendingLockIds?: number[] }).lockerPendingLockIds ?? []

describe('renewLockerCode — the order of operations', () => {
  it('creates the new code BEFORE anything is written, and a failed creation changes nothing', async () => {
    h.createPasscode.mockRejectedValue(new TTLockError(-3003, 'lock is busy'))

    const out = await renewLockerCode(INPUT)

    // Not just ok:false — that passes on EVERY internal throw. The token and the
    // empty write set are what say «the creation is what failed, and nothing moved».
    expect(out).toStrictEqual({ ok: false, error: 'create_failed' })
    // The killer, without which this case is satisfied by a module that refuses
    // before ever reaching the gateway: the creation was ATTEMPTED, and it is the
    // creation that failed. (Measured — against a do-nothing stub every other
    // case in this file went red and this one alone passed.)
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    expect(h.fake.writes).toEqual([])
    // The old code is still the order's code: the owner can still hand it out.
    expect(savedLocker().code).toBe(OLD_CODE)
    expect(savedLocker().passcodeId).toBe(OLD_PASSCODE_ID)
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
  })

  it('logs the gateway errcode and NEVER the gateway text', async () => {
    // The errcode is a number and is safe to log. `errmsg` is free text from the
    // gateway: it can carry the code itself, which is why 047B's rule was «the
    // class name only» — this case widens it by exactly one number and pins the
    // rest shut. The fixture's errmsg is distinctive so the absence is provable.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.createPasscode.mockRejectedValue(new TTLockError(-3003, 'lock-is-busy-80000001'))

    const out = await renewLockerCode(INPUT)

    expect(out).toStrictEqual({ ok: false, error: 'create_failed' })
    // The count is the detector: a claim about what a log SAYS is not a claim
    // that anything was logged at all.
    expect(spy).toHaveBeenCalledTimes(1)
    const line = spy.mock.calls.flat().join(' ')
    expect(line).toContain('-3003')
    expect(line).toContain('TTLockError')
    expect(line).not.toContain('lock-is-busy-80000001')
    spy.mockRestore()
  })

  it('writes the locker as a WHOLE object: the new code, the original assignedAt, a fresh renewedAt and NO notify key', async () => {
    const out = await renewLockerCode(INPUT)

    expect(out.ok).toBe(true)
    const saved = savedLocker()
    // toStrictEqual and not toEqual: toEqual treats `notify: undefined` as equal
    // to an absent key, which is the very distinction R20 is about.
    expect(saved).toStrictEqual({
      lockId: LOCK_A,
      number: LOCKER_NUMBER,
      code: NEW_CODE,
      passcodeId: NEW_PASSCODE_ID,
      type: 'period',
      start: NOW,
      end: NEW_END,
      assignedAt: ASSIGNED_AT,
      renewedAt: expect.any(Number),
    })
    // The full key assertion the ticket asks for, stated as keys so a future
    // optional field cannot slip in unnoticed.
    expect(Object.keys(saved).sort()).toEqual([
      'assignedAt',
      'code',
      'end',
      'lockId',
      'number',
      'passcodeId',
      'renewedAt',
      'start',
      'type',
    ])
    expect('notify' in saved).toBe(false)
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
  })

  it('does NOT re-stamp assignedAt — F1, stated on its own because §5 dies silently without it', async () => {
    await renewLockerCode(INPUT)

    expect(savedLocker().assignedAt).toBe(ASSIGNED_AT)
    // And the renewal really did happen, so the assertion above is not passing
    // on an untouched document.
    expect(savedLocker().code).toBe(NEW_CODE)
    expect(savedLocker().renewedAt).not.toBe(ASSIGNED_AT)
  })

  it('passes the order number to the gateway as the passcode name, and renews the SAME lock', async () => {
    await renewLockerCode(INPUT)

    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    expect(h.createPasscode).toHaveBeenCalledWith({
      lockId: LOCK_A,
      type: 'period',
      hours: 72,
      name: '#1001',
    })
  })
})

describe('renewLockerCode — the old code becomes a debt in the same write', () => {
  it('writes the old code into lockerPendingDeletes in the SAME write as the new locker', async () => {
    await renewLockerCode(INPUT)

    // Asserted on the WRITE and not on the surviving document, because the claim
    // is «in the same write»: with a delete that succeeds, the tail CLEARS this
    // row again a moment later, and a case that read the final document would be
    // measuring the tail rather than the write. `clearExpiredDebts` makes no
    // write here (no debtors), so the transaction's patch is writes[0].
    const tx = h.fake.writes[0]
    expect(tx.patch).toHaveProperty('locker')
    expect(tx.patch.lockerPendingLockIds).toEqual([LOCK_A])
    const rows = tx.patch.lockerPendingDeletes as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toStrictEqual({
      lockId: LOCK_A,
      number: LOCKER_NUMBER,
      passcodeId: OLD_PASSCODE_ID,
      code: OLD_CODE,
      end: OLD_END_LIVE,
      lastTriedAt: expect.any(Number),
      reason: NOT_YET_TRIED,
    })
  })

  it('APPENDS and never assigns: a live debt on another lock survives the renewal (F4)', async () => {
    h.fake = createFakeOrdersDb(
      seed({ lockerPendingDeletes: [debtRow()], lockerPendingLockIds: [LOCK_B] })
    )
    // The delete of the old code is made to FAIL on purpose. With a successful
    // delete the new row is cleared again by the tail, and the case would prove
    // only half the claim; failing keeps BOTH rows observable at once.
    h.deletePasscode.mockRejectedValue(new TTLockError(-2012, 'gateway is offline'))

    const out = await renewLockerCode(INPUT)

    expect(out.ok).toBe(true)
    expect(debts().map((d) => d.lockId).sort()).toEqual([LOCK_A, LOCK_B].sort())
    expect(debtIds().slice().sort()).toEqual([LOCK_A, LOCK_B].sort())
    // An assignment would have erased lock B's row, and pendingDebtQuery(B) would
    // then report lock B free while the old code still opens it.
    expect(debts().find((d) => d.lockId === LOCK_B)).toStrictEqual(debtRow())
  })

  it('drops the notify record in the SAME write as the new code (F2)', async () => {
    expect((h.fake.order('o1') as { locker: { notify?: unknown } }).locker.notify).toStrictEqual(NOTIFY)

    await renewLockerCode(INPUT)

    expect('notify' in savedLocker()).toBe(false)
    // One write, so «the record was dropped» cannot be a later cleanup that a
    // reader of the document would see as a window with stale testimony.
    const lockerWrites = h.fake.writes.filter((w) => 'locker' in w.patch)
    expect(lockerWrites).toHaveLength(1)
  })
})

describe('renewLockerCode — the old code at the gateway', () => {
  it('deletes the old code and reports it gone', async () => {
    const out = await renewLockerCode(INPUT)

    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: OLD_PASSCODE_ID })
    // §4 — strict equality on the WHOLE outcome, which is what proves the old
    // code leaks nowhere into it; the fixture keeps OLD_CODE !== NEW_CODE so the
    // claim cannot pass on identical values.
    expect(out).toStrictEqual({
      ok: true,
      oldCode: 'deleted',
      locker: {
        lockId: LOCK_A,
        number: LOCKER_NUMBER,
        code: NEW_CODE,
        passcodeId: NEW_PASSCODE_ID,
        type: 'period',
        start: NOW,
        end: NEW_END,
        assignedAt: ASSIGNED_AT,
        renewedAt: expect.any(Number),
      },
      notify: { whatsapp: { sent: true, at: NOW }, email: { sent: true, at: NOW } },
    })
    expect(JSON.stringify(out)).not.toContain(OLD_CODE)
    // Deleted means settled: no row is left behind to block the next assign.
    expect(debts()).toHaveLength(0)
    expect(debtIds()).toEqual([])
  })

  it('a LAPSED old code still gets its debt row, and no gateway delete is called', async () => {
    h.fake = createFakeOrdersDb(seed({ locker: locker({ end: OLD_END_LAPSED }) }))

    const out = await renewLockerCode(INPUT)

    // The positive first (item 4's pair): the renewal really did happen here.
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    expect(savedLocker().code).toBe(NEW_CODE)
    expect(out).toMatchObject({ ok: true, oldCode: 'lapsed' })
    // The row is the evidence `openableCodes` was built to read — it is NOT
    // filtered by `end`, on purpose: a lapsed code opens nothing today but it
    // certainly opened yesterday, and that is the whole proof the parcel is gone.
    expect(debts()).toHaveLength(1)
    expect(debts()[0]).toMatchObject({ code: OLD_CODE, end: OLD_END_LAPSED })
    // Only THEN the absence: a lapsed code is already gone from the lock.
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })

  it('a failed delete leaves the renewal standing and the debt standing', async () => {
    h.deletePasscode.mockRejectedValue(new TTLockError(-2012, 'gateway is offline'))

    const out = await renewLockerCode(INPUT)

    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(out).toMatchObject({ ok: true, oldCode: 'pending', reason: '-2012' })
    // The new code is the order's code regardless: the customer has it.
    expect(savedLocker().code).toBe(NEW_CODE)
    expect(debts()).toHaveLength(1)
    expect(debts()[0]).toMatchObject({ code: OLD_CODE, reason: '-2012' })
  })

  it('a delete that succeeded while the bookkeeping write failed is pending with cleanup_failed (R62)', async () => {
    // The delete succeeds and only the CLEARING write fails. The step-2 write
    // and the MARKING write must both get through, or the case cannot say «the
    // row is marked» at all — and that is the half of R62 that matters to the
    // screen. The attempt count is IMPORTED and never typed (R52/R59): a constant
    // that changes must move this case with it, not fail it for an unrelated
    // reason.
    const realRunTransaction = h.fake.db.runTransaction
    let seen = 0
    let refused = 0
    h.fake.db.runTransaction = ((fn: (t: unknown) => Promise<unknown>) => {
      seen += 1
      // 1 = step 2, then clearDebt's attempts, then recordAttempt, which marks.
      if (seen > 1 && refused < CLEANUP_ATTEMPTS) {
        refused += 1
        return Promise.reject(new Error('the clearing write is refused'))
      }
      return realRunTransaction(fn)
    }) as typeof realRunTransaction

    const out = await renewLockerCode(INPUT)

    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(out).toMatchObject({ ok: true, oldCode: 'pending', reason: CLEANUP_FAILED })
    // R62 — the row stays, carrying its original future `end`, and it is marked
    // with our own evidence so «נסה שוב» can clear it without the lock.
    expect(refused).toBe(CLEANUP_ATTEMPTS)
    expect(debts()).toHaveLength(1)
    expect(debts()[0]).toMatchObject({ code: OLD_CODE, reason: CLEANUP_FAILED })
  })
})

describe('renewLockerCode — telling the customer', () => {
  it('calls the sender once with the NEW passcodeId, before the delete', async () => {
    const order: string[] = []
    h.notifyLockerCustomer.mockImplementation(async () => {
      order.push('notify')
      return { whatsapp: { sent: true, at: NOW }, email: { sent: true, at: NOW } }
    })
    h.deletePasscode.mockImplementation(async () => {
      order.push('delete')
    })

    const out = await renewLockerCode(INPUT)

    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(h.notifyLockerCustomer).toHaveBeenCalledWith({
      orderId: 'o1',
      expectedPasscodeId: NEW_PASSCODE_ID,
    })
    // The send is the leg that must not die under the 60s ceiling: the delete is
    // safe to lose because the debt is already written, while a customer without
    // the code is this ticket's own named worst case, and it is the silent one.
    expect(order).toEqual(['notify', 'delete'])
    expect(out.ok).toBe(true)
  })

  it('a refused send leaves the renewal standing', async () => {
    h.notifyLockerCustomer.mockResolvedValue(undefined)

    const out = await renewLockerCode(INPUT)

    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(out.ok).toBe(true)
    expect(savedLocker().code).toBe(NEW_CODE)
    // The sender records nothing when the contract is broken, so the document
    // carries no notify — and the renewal is still a renewal.
    expect('notify' in savedLocker()).toBe(false)
  })
})

describe('renewLockerCode — the refusals, all of them before the gateway', () => {
  it('refuses an order that holds no locker', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: { orderNumber: 1001, shipping: { method: 'pickup' } } } })

    const out = await renewLockerCode(INPUT)

    expect(out).toStrictEqual({ ok: false, error: 'order_has_no_locker' })
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it('refuses an order that does not exist', async () => {
    const out = await renewLockerCode({ ...INPUT, orderId: 'nope' })

    expect(out).toStrictEqual({ ok: false, error: 'order_not_found' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('refuses when the admin was looking at a different code (§6 on the screen)', async () => {
    const out = await renewLockerCode({ ...INPUT, expectedPasscodeId: 999 })

    expect(out).toStrictEqual({ ok: false, error: 'passcode_mismatch' })
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it('refuses a live debt on the SAME lock, WITHOUT creating an orphan code', async () => {
    h.fake = createFakeOrdersDb(
      seed({
        lockerPendingDeletes: [debtRow({ lockId: LOCK_A, passcodeId: 555, end: NOW + 3 * HOUR })],
        lockerPendingLockIds: [LOCK_A],
      })
    )

    const out = await renewLockerCode(INPUT)

    expect(out).toStrictEqual({ ok: false, error: 'locker_code_pending' })
    // The negative that makes the refusal worth asserting: without it this case
    // passes on an implementation that creates a passcode at the lock on EVERY
    // click and only then refuses — a certain path, not a rare race, and three
    // layers of codes stacking up while «נסה שוב» clears one per press.
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })

  it('refuses a debt page that came back exactly full, because the blocker may not be in it', async () => {
    // The precedent fixture, tests/locker-assign-api.test.ts:424-430: the id list
    // says «owes something on LOCK_A», so the document matches the query, while
    // the entries themselves are on another lock — so no blocker is VISIBLE in
    // the page. Live `end`s on purpose: R28's prune (which runs before this read)
    // clears lapsed rows, and a fixture built from lapsed debts would empty the
    // page and measure nothing. This is the state R36 is about — a full page is
    // not evidence that no blocker exists.
    const rows = Array.from({ length: MAX_DEBTORS }, (_, i) => ({
      orderNumber: 2000 + i,
      lockerPendingDeletes: [debtRow({ passcodeId: 600 + i })],
      lockerPendingLockIds: [LOCK_A],
    }))
    h.fake = createFakeOrdersDb({
      orders: {
        o1: seed().orders.o1,
        ...Object.fromEntries(rows.map((r, i) => [`filler${i}`, r])),
      },
    })

    const out = await renewLockerCode(INPUT)

    expect(out).toStrictEqual({ ok: false, error: 'locker_code_pending_unverified' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('writes NOTHING when the order was released while the gateway was answering (§6)', async () => {
    h.createPasscode.mockImplementation(async () => {
      // The release lands between the pre-check and the transaction — the window
      // the in-transaction re-read exists for.
      const orders = h.fake.orders()
      const cur = orders.get('o1')!
      delete (cur as { locker?: unknown }).locker
      orders.set('o1', cur)
      return newPasscode()
    })

    const out = await renewLockerCode(INPUT)

    expect(out).toStrictEqual({ ok: false, error: 'order_has_no_locker' })
    // No dotted write may recreate `locker` holding only part of itself: that is
    // §6's zombie — truthy forever (order_has_locker on every future assign) and
    // invisible to the occupancy query, which reads locker.lockId.
    expect(h.fake.writes).toEqual([])
    expect(h.fake.order('o1')).not.toHaveProperty('locker')
    // And the two tails never ran: a customer must not be told a code for a
    // locker their order no longer holds, and nothing may be deleted on its
    // behalf. The orphan passcode this leaves at the lock IS the accepted cost
    // of create-first, and assign's note says so in the merged code: «the loser
    // of a race leaves an unused passcode at the lock. Nobody ever receives it
    // and it expires on its own.»
    expect(h.notifyLockerCustomer).not.toHaveBeenCalled()
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })
})

describe('renewLockerCode — a RETRIED transaction', () => {
  it('does not let a refusal from the first attempt outlive it', async () => {
    // Firestore re-runs a transaction callback after a commit that failed on
    // contention — the very fact this file's implementation cites as the reason
    // `createPasscode` sits OUTSIDE the transaction. One level down, a refusal
    // captured by attempt 1 and never reset would survive into attempt 2.
    //
    // The interleaving, which is this ticket's own named worst case: attempt 1
    // refuses (a live debt landed while TTLock was answering) and writes nothing,
    // its empty commit is interrupted, attempt 2 runs against a state where the
    // debt has been cleaned up and DOES write and DOES commit — and a stale
    // `refusal` then answers ok:false on a renewal that committed. The order
    // holds the new code, step 3 never ran, the customer has nothing, and the
    // owner is told it failed.
    //
    // `assign` is immune only because its refusal is a THROW, which takes the
    // transaction down with it; a return-a-value style has to reset.
    h.createPasscode.mockImplementation(async () => {
      // A release elsewhere writes a blocking debt on this lock while the
      // gateway answers — after the pre-check, before the transaction.
      const orders = h.fake.orders()
      const cur = orders.get('o1')!
      Object.assign(cur, {
        lockerPendingDeletes: [debtRow({ lockId: LOCK_A, passcodeId: 555, end: NOW + 3 * HOUR })],
        lockerPendingLockIds: [LOCK_A],
      })
      orders.set('o1', cur)
      return newPasscode()
    })

    const realRunTransaction = h.fake.db.runTransaction
    let bodyRuns = 0
    let doubled = false
    h.fake.db.runTransaction = (async (fn: (t: unknown) => Promise<unknown>) => {
      // ONLY step 2's transaction is retried here. The tail runs transactions of
      // its own (clearDebt, recordAttempt) and double-running those would count
      // four body runs and measure something else entirely.
      if (doubled) return realRunTransaction(fn)
      doubled = true
      // Attempt 1, exactly as Firestore runs it before the commit is lost:
      // the body executes against the blocked state and commits nothing.
      bodyRuns += 1
      await fn({
        get: async (ref: { __query?: boolean; get?: () => Promise<unknown> }) =>
          ref?.__query
            ? await ref.get!()
            : { exists: true, data: () => h.fake.order('o1'), ref },
        update: () => {},
      })
      // Between the attempts the blocker is cleaned up — which is precisely why
      // the retry is able to succeed, and why a stale refusal is a lie about it.
      const orders = h.fake.orders()
      const cur = orders.get('o1')!
      delete (cur as { lockerPendingDeletes?: unknown }).lockerPendingDeletes
      delete (cur as { lockerPendingLockIds?: unknown }).lockerPendingLockIds
      orders.set('o1', cur)
      bodyRuns += 1
      return realRunTransaction(fn)
    }) as typeof realRunTransaction

    const out = await renewLockerCode(INPUT)

    expect(bodyRuns).toBe(2)
    // The claim: the attempt that COMMITTED is the one that is answered for.
    expect(out).toMatchObject({ ok: true })
    expect(savedLocker().code).toBe(NEW_CODE)
    // And the consequence that makes this worth catching — step 3 really ran, so
    // the customer has the code the order now holds.
    expect(h.notifyLockerCustomer).toHaveBeenCalledTimes(1)
    expect(h.notifyLockerCustomer).toHaveBeenCalledWith({
      orderId: 'o1',
      expectedPasscodeId: NEW_PASSCODE_ID,
    })
  })
})

describe('§5 — a pickup with the renewed-away code still releases (R72: a test, not a feature)', () => {
  it('releases a renewed order whose OLD code opened the lock, with codeAlreadyUsed false', async () => {
    // one_time, so that `codeAlreadyUsed` is OBSERVABLE: releaseLocker treats a
    // spent one-time code as needing no delete and no debt, so a `true` here
    // would skip both. With a period code the flag changes nothing and the case
    // would discriminate nothing.
    // The old code is LAPSED, which is the Lead's own named scenario and the
    // reason option A exists: «a pickup on Monday with code X, no sync, X
    // lapses, a renewal on Friday». It also happens to be the ONLY state in
    // which this case can measure anything — with a delete that SUCCEEDS the
    // tail clears the debt row, the old code leaves `openableCodes` entirely,
    // and no sync could ever match Monday's pickup. The evidence surviving is
    // the whole point of writing the row even for a code that lapsed.
    h.fake = createFakeOrdersDb(
      seed({ locker: locker({ type: 'one_time', end: OLD_END_LAPSED }) })
    )
    const renewed = await renewLockerCode({ ...INPUT, type: 'one_time' })
    expect(renewed).toMatchObject({ ok: true, oldCode: 'lapsed' })
    // The row that carries the old code into the sweep's reading.
    expect(debts()[0]).toMatchObject({ code: OLD_CODE, lockId: LOCK_A })
    h.deletePasscode.mockClear()

    // The pickup happened BEFORE the renewal and AFTER the original assignment.
    // That placement is the whole case: with a re-stamped `assignedAt` this
    // record is dropped at locker-sync.ts:104 and the locker is never released.
    const pickedAt = ASSIGNED_AT + HOUR
    expect(pickedAt).toBeGreaterThan(ASSIGNED_AT)
    expect(pickedAt).toBeLessThan(savedLocker().renewedAt as number)
    // and inside the old code's own window, so the record describes a pickup
    // that code could really have performed.
    expect(pickedAt).toBeLessThan(OLD_END_LAPSED)
    // The whole type, not a convenient subset: `recordType` and `success` carry
    // weight (keyboardPwd also holds a card or fingerprint number, and a FAILED
    // attempt carries the code that was typed), so a fixture that omits the
    // fields the reader checks would be testing a shape the API never returns.
    const record: UnlockRecord = {
      recordId: 9001,
      lockId: LOCK_A,
      recordType: 4,
      success: 1,
      username: 'badfos2002@gmail.com',
      keyboardPwd: OLD_CODE,
      lockDate: pickedAt,
      serverDate: pickedAt + 2_000,
    }
    h.readUnlockRecords.mockResolvedValue({ records: [record], truncated: false, pagesRead: 1 })

    const out = await syncLockerPickups({ budgetMs: 120_000 })

    expect(out.released).toBe(1)
    expect(h.readUnlockRecords).toHaveBeenCalledWith(
      expect.objectContaining({ lockId: LOCK_A, since: ASSIGNED_AT })
    )
    expect(h.fake.order('o1')).not.toHaveProperty('locker')
    // codeAlreadyUsed false, measured where it can be false: the NEW code is
    // still live at the lock, so its delete is attempted rather than skipped.
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: NEW_PASSCODE_ID })
  })
})
