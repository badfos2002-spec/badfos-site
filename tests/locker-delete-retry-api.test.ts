// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-046 — POST /api/admin/ttlock/locker-delete-retry, «נסה שוב למחוק».
// The button the owner presses when a release could not delete the code at the
// lock. What these cases exist to stop:
//  * The copied auth block drifting: a retry is a write to the lock, so the same
//    401 / 503 / 401 / 403 ladder as every other locker route, and nothing is
//    read or written before it passes.
//  * A bad request coming back as a 500 — .doc(undefined) throws.
//  * maxDuration going missing: the platform default is SHORTER than the
//    15-second budget lib/ttlock.ts gives one request (§8.3), so a slow gateway
//    would be cut off before the route could answer in Hebrew at all.
//  * The passcode reaching the response or a log line.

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
    verifyIdToken: vi.fn(),
    adminSdkUnavailable: vi.fn(() => null as string | null),
    deletePasscode: vi.fn(),
    TTLockError,
  }
})

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return h.fake.db
  },
}))

vi.mock('@/lib/ttlock', () => ({
  deletePasscode: h.deletePasscode,
  TTLockError: h.TTLockError,
}))

import { POST as retry, maxDuration } from '@/app/api/admin/ttlock/locker-delete-retry/route'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }
const LOCK_A = 532323
const LOCK_B = 532324

/** Relative to the real clock: R29 decides what this button does by comparing
 *  `end` to Date.now(), so a hard-coded epoch would quietly become a lapsed debt
 *  that is cleared locally, and the gateway path would stop being tested. */
const NOW = Date.now()
const LIVE_END = NOW + 6 * 3600 * 1000
const LAPSED_END = NOW - 6 * 3600 * 1000

/** A debt whose code still opens the lock — the only case that calls the lock. */
const DEBT = {
  lockId: LOCK_A,
  number: 1,
  passcodeId: 777,
  code: '1234567',
  end: LIVE_END,
  lastTriedAt: NOW - 1_000,
  reason: '-3003',
}

function seed() {
  return {
    orders: {
      o1: {
        orderNumber: 1001,
        status: 'paid',
        customer: { firstName: 'דני', lastName: 'כהן', email: 'd@example.com', phone: '0500000001' },
        shipping: { method: 'pickup', cost: 0 },
        lockerPendingDeletes: [DEBT],
        lockerPendingLockIds: [LOCK_A],
      },
    },
  }
}

function retryReq(body: unknown, authorization: string | null = 'Bearer good') {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (authorization !== null) headers.authorization = authorization
  return retry(
    new NextRequest('https://badfos.co.il/api/admin/ttlock/locker-delete-retry', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  )
}

const VALID = { orderId: 'o1', lockId: LOCK_A }

type Spy = { mock: { calls: unknown[][] } }

/** Everything the route handed to console.*, flattened. An Error is unwrapped
 *  explicitly: JSON.stringify(new Error('secret')) is '{}'. */
function loggedText(spies: Spy[]): string {
  return spies
    .flatMap((s) => s.mock.calls.flat())
    .map((a) =>
      a instanceof Error
        ? `${a.message} ${a.stack ?? ''}`
        : typeof a === 'string'
          ? a
          : (JSON.stringify(a) ?? '')
    )
    .join(' | ')
}

function spyOnConsole(): Spy[] {
  return (['log', 'info', 'warn', 'error', 'debug'] as const).map(
    (m) => vi.spyOn(console, m).mockImplementation(() => {}) as unknown as Spy
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
  h.fake = createFakeOrdersDb(seed())
  h.verifyIdToken.mockReset()
  h.verifyIdToken.mockImplementation(async (t: string) => {
    if (t === 'good') return ADMIN
    if (t === 'other') return { email: 'someone@example.com', email_verified: true }
    if (t === 'unverified') return { email: ADMIN.email, email_verified: false }
    throw new Error('bad token')
  })
  h.adminSdkUnavailable.mockReset()
  h.adminSdkUnavailable.mockReturnValue(null)
  h.deletePasscode.mockReset()
  h.deletePasscode.mockResolvedValue(undefined)
})

// --- the copied auth block ------------------------------------------------

describe('POST /api/admin/ttlock/locker-delete-retry — the copied auth block', () => {
  function expectNothingHappened() {
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  }

  it('401 unauthorized with no Authorization header', async () => {
    const res = await retryReq(VALID, null)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('401 unauthorized when the scheme is not Bearer', async () => {
    const res = await retryReq(VALID, 'Basic good')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('401 unauthorized for an empty Bearer token', async () => {
    const res = await retryReq(VALID, 'Bearer   ')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('401 unauthorized for a token the Admin SDK rejects', async () => {
    const res = await retryReq(VALID, 'Bearer rubbish')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  // A dead Admin SDK is an outage, not a rejected login — and it must not tell
  // the owner to log in again.
  it('503 admin_sdk_unavailable when the Admin SDK is not initialised', async () => {
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_KEY')
    const res = await retryReq(VALID, 'Bearer rubbish')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'admin_sdk_unavailable' })
    expectNothingHappened()
  })

  it('403 forbidden for a verified non-owner', async () => {
    const res = await retryReq(VALID, 'Bearer other')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expectNothingHappened()
  })

  it('403 forbidden for the owner address with an unverified email', async () => {
    const res = await retryReq(VALID, 'Bearer unverified')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expectNothingHappened()
  })
})

// --- params ---------------------------------------------------------------

describe('POST /api/admin/ttlock/locker-delete-retry — bad_params', () => {
  it.each([
    ['a missing orderId', { lockId: LOCK_A }],
    ['an empty orderId', { orderId: '', lockId: LOCK_A }],
    ['a blank orderId', { orderId: '   ', lockId: LOCK_A }],
    ['a non-string orderId', { orderId: 7, lockId: LOCK_A }],
    ['a missing lockId', { orderId: 'o1' }],
    ['a non-numeric lockId', { orderId: 'o1', lockId: '532323' }],
    ['a zero lockId', { orderId: 'o1', lockId: 0 }],
    ['a NaN lockId', { orderId: 'o1', lockId: Number.NaN }],
  ])('400 bad_params for %s — never a 500 and never a 404', async (_label, body) => {
    const res = await retryReq(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it('400 bad_params on an unparseable body', async () => {
    const res = await retry(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/locker-delete-retry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: 'not json',
      })
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
  })

  it('404 order_not_found for an unknown order', async () => {
    const res = await retryReq({ orderId: 'nope', lockId: LOCK_A })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'order_not_found' })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })
})

// --- what the button actually does ----------------------------------------

describe('POST /api/admin/ttlock/locker-delete-retry', () => {
  it('deletes the stale code and clears the debt', async () => {
    const res = await retryReq(VALID)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ cleared: true })
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: 777 })
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([])
  })

  it('keeps the debt and answers with the errcode when the lock refuses', async () => {
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    const res = await retryReq(VALID)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ cleared: false, reason: '-3003' })
    // The debt stands, with this attempt's own moment stamped on it (R41).
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([
      { ...DEBT, lastTriedAt: expect.any(Number) },
    ])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  // R29 — nothing blocks this lock, so there is nothing to clear and the card
  // refreshes as free. Answering an error about a locker that is actually fine
  // would make the button look broken.
  it('answers cleared: true without touching the lock when nothing blocks', async () => {
    const res = await retryReq({ orderId: 'o1', lockId: LOCK_B })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ cleared: true })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  // R29 case 1 — the owner presses retry on a code whose window has passed. It
  // opens nothing, so the debt goes without a single gateway call.
  it('clears a lapsed debt without calling the lock', async () => {
    h.fake.orders().set('o1', {
      ...(h.fake.order('o1') ?? {}),
      lockerPendingDeletes: [{ ...DEBT, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_A],
    })

    const res = await retryReq(VALID)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ cleared: true })
    expect(h.deletePasscode).not.toHaveBeenCalled()
    expect(h.fake.order('o1')?.lockerPendingDeletes).toEqual([])
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([])
  })

  // R28 — the pruning is event-driven, and this button is one of its two events
  // (assign is the other). It sweeps the whole lock, not just this order: the
  // query's cap is what the accumulation would otherwise defeat, and lapsed
  // debtors on OTHER orders are exactly what fills it.
  it('prunes lapsed debts of every other order owing that lock', async () => {
    h.fake.orders().set('o2', {
      orderNumber: 1002,
      lockerPendingDeletes: [{ ...DEBT, passcodeId: 701, end: LAPSED_END }],
      lockerPendingLockIds: [LOCK_A],
    })

    const res = await retryReq(VALID)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ cleared: true })
    // o1's live code was deleted at the lock; o2's lapsed debt went without one.
    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
    expect(h.fake.order('o2')?.lockerPendingDeletes).toEqual([])
    expect(h.fake.order('o2')?.lockerPendingLockIds).toEqual([])
  })

  it('never puts the passcode in the answer or in a log line', async () => {
    const spies = spyOnConsole()
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    const res = await retryReq(VALID)
    const text = await res.text()

    expect(text).not.toContain('1234567')
    expect(loggedText(spies)).not.toContain('1234567')
  })

  // §8.3 — the route inherits a platform default shorter than the 15-second
  // budget lib/ttlock.ts gives one request.
  it('declares maxDuration = 60', () => {
    expect(maxDuration).toBe(60)
  })
})
