// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'
import { MAX_AUTH_CHAIN_FETCHES, REQUEST_TIMEOUT_MS, TTLockError } from '@/lib/ttlock'

// TICKET-048A — POST /api/admin/ttlock/renew. This suite is about the ROUTE's own
// invariants: who may call it, what a bad request costs, what the owner is told,
// and the budget. What it exists to stop:
//  * A bad request reaching Firestore. `.doc(undefined)` throws, and a plainly
//    malformed body must not come back as a 500 — so every parameter is checked
//    BEFORE any read, and the case proves it by counting collection() calls.
//  * The new code leaking into a response that failed, or the OLD code leaking
//    into one that succeeded (§4).
//  * A dead Admin SDK being reported as a rejected login (503, not 401).
//  * The budget claim drifting away from the code: the floor is derived from
//    IMPORTED constants and a sister case counts the gateway calls that actually
//    happen, so a third call turns the arithmetic red instead of stale (R59).
//
// The REAL renewLockerCode and the REAL locker-release run here, against mocked
// TTLock and the fake Firestore. That is deliberate: the budget's sister
// assertion must count the calls the code really makes, and a mocked library
// would make it count a mock.

// The REAL TTLockError, imported and not re-declared. The assign suite keeps a
// hoisted copy because it replaces `@/lib/ttlock` WHOLESALE and must supply the
// class itself; this file mocks the module PARTIALLY, so `failureReason`'s
// `error instanceof TTLockError` is testing the real class — and a locally
// declared twin is not an instance of it. The errcode then never reaches the
// reason, which falls back to `ttlock_delete_failed`. A pattern copied from
// another file is checked against the file it was copied TO.
const h = vi.hoisted(() => {
  return {
    fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
    verifyIdToken: vi.fn(),
    adminSdkUnavailable: vi.fn(() => null as string | null),
    createPasscode: vi.fn(),
    deletePasscode: vi.fn(),
    notifyLockerCustomer: vi.fn(),
    /** How many times the route touched Firestore at all. */
    collectionCalls: 0,
  }
})

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    // Counting here and not on the fake itself: this is the only place that sees
    // EVERY access, including a read that never becomes a write.
    return {
      collection: (name: string) => {
        h.collectionCalls += 1
        return h.fake.db.collection(name)
      },
      runTransaction: h.fake.db.runTransaction,
    }
  },
}))

// Partial (R73): the module also exports REQUEST_TIMEOUT_MS and
// MAX_AUTH_CHAIN_FETCHES, which this file imports for the budget — a full
// factory would throw the moment the route or the library read one of them.
vi.mock('@/lib/ttlock', async (orig) => ({
  ...(await orig<typeof import('@/lib/ttlock')>()),
  createPasscode: h.createPasscode,
  deletePasscode: h.deletePasscode,
}))

vi.mock('@/lib/locker-notify', async (orig) => ({
  ...(await orig<typeof import('@/lib/locker-notify')>()),
  notifyLockerCustomer: h.notifyLockerCustomer,
}))

import { POST as renew, maxDuration as renewMaxDuration } from '@/app/api/admin/ttlock/renew/route'

const HOUR = 3_600_000
const NOW = Date.now()
const ASSIGNED_AT = NOW - 5 * HOUR
const OLD_END_LIVE = NOW + 2 * HOUR
const NEW_END = NOW + 72 * HOUR
const LOCK_A = 532_323
const OLD_CODE = '27700155'
const NEW_CODE = '81900422'
const OLD_PASSCODE_ID = 10_236
const NEW_PASSCODE_ID = 20_451

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }
const NOTIFY = { whatsapp: { sent: true, at: NOW }, email: { sent: true, at: NOW } }

const VALID = {
  orderId: 'o1',
  expectedPasscodeId: OLD_PASSCODE_ID,
  type: 'period',
  hours: 72,
}

function seed(over: Record<string, unknown> = {}) {
  return {
    orders: {
      o1: {
        orderNumber: 1001,
        status: 'paid',
        shipping: { method: 'pickup', cost: 0 },
        locker: {
          lockId: LOCK_A,
          number: 3,
          code: OLD_CODE,
          passcodeId: OLD_PASSCODE_ID,
          type: 'period' as const,
          start: ASSIGNED_AT,
          end: OLD_END_LIVE,
          assignedAt: ASSIGNED_AT,
        },
        ...over,
      },
    },
  }
}

function renewReq(body: unknown, authorization: string | null = 'Bearer good') {
  // null means «send no Authorization header at all» — it must not be undefined,
  // which a default parameter treats as absent and would re-add the good token.
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (authorization !== null) headers.authorization = authorization
  return renew(
    new NextRequest('https://badfos.co.il/api/admin/ttlock/renew', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  h.fake = createFakeOrdersDb(seed())
  h.collectionCalls = 0
  h.adminSdkUnavailable.mockReturnValue(null)
  h.verifyIdToken.mockImplementation(async (token: string) => {
    if (token === 'good') return ADMIN
    if (token === 'other') return { email: 'someone@example.com', email_verified: true }
    if (token === 'unverified') return { email: ADMIN.email, email_verified: false }
    throw new Error('invalid token')
  })
  h.createPasscode.mockResolvedValue({ id: NEW_PASSCODE_ID, code: NEW_CODE, start: NOW, end: NEW_END })
  h.deletePasscode.mockResolvedValue(undefined)
  h.notifyLockerCustomer.mockResolvedValue(NOTIFY)
})

describe('POST renew — who may call it', () => {
  it('refuses a request with no Authorization header', async () => {
    const res = await renewReq(VALID, null)

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expect(h.collectionCalls).toBe(0)
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('refuses a Bearer header with nothing after it', async () => {
    const res = await renewReq(VALID, 'Bearer    ')

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('refuses a token the Admin SDK rejects', async () => {
    const res = await renewReq(VALID, 'Bearer rubbish')

    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('says 503 and not 401 when the Admin SDK is the thing that is down', async () => {
    h.adminSdkUnavailable.mockReturnValue('FIREBASE_ADMIN_KEY is missing')

    const res = await renewReq(VALID, 'Bearer rubbish')

    // A dead Admin SDK is not a bad token. Telling the owner to log in again
    // while the outage is on our side is the failure this separation prevents.
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'admin_sdk_unavailable' })
  })

  it.each([
    ['another signed-in user', 'Bearer other'],
    ['the admin with an unverified email', 'Bearer unverified'],
  ])('refuses %s', async (_label, token) => {
    const res = await renewReq(VALID, token)

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(h.collectionCalls).toBe(0)
    expect(h.createPasscode).not.toHaveBeenCalled()
  })
})

describe('POST renew — a bad request never reaches Firestore', () => {
  it.each([
    ['no orderId', { ...VALID, orderId: undefined }],
    ['a blank orderId', { ...VALID, orderId: '   ' }],
    ['an orderId that is not a string', { ...VALID, orderId: 7 }],
    ['no expectedPasscodeId', { ...VALID, expectedPasscodeId: undefined }],
    ['an expectedPasscodeId that is not a number', { ...VALID, expectedPasscodeId: '10236' }],
    ['an unknown type', { ...VALID, type: 'forever' }],
    ['no hours', { ...VALID, hours: undefined }],
    ['hours below the range', { ...VALID, hours: 0 }],
    ['hours above the range', { ...VALID, hours: 169 }],
  ])('refuses %s with bad_params, before any read', async (_label, body) => {
    const res = await renewReq(body)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    // The detector for «before»: not merely that nothing was written, but that
    // Firestore was never touched. `.doc(undefined)` throws, and a plainly bad
    // request must not come back as a 500.
    expect(h.collectionCalls).toBe(0)
    expect(h.fake.writes).toEqual([])
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('validates hours for a one_time code too — one rule, one error', async () => {
    const res = await renewReq({ ...VALID, type: 'one_time', hours: 0 })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
  })

  it('treats a body that is not JSON at all as bad_params', async () => {
    const res = await renew(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/renew', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: 'not json',
      })
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expect(h.collectionCalls).toBe(0)
  })
})

describe('POST renew — what the owner gets back', () => {
  it('answers 200 with the new locker and the old code NOWHERE in it (§4)', async () => {
    const res = await renewReq(VALID)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      locker: {
        lockId: LOCK_A,
        number: 3,
        code: NEW_CODE,
        passcodeId: NEW_PASSCODE_ID,
        type: 'period',
        start: NOW,
        end: NEW_END,
        assignedAt: ASSIGNED_AT,
        renewedAt: expect.any(Number),
      },
      notify: NOTIFY,
      oldCode: 'deleted',
    })
    // The fixture keeps OLD_CODE !== NEW_CODE on purpose: identical values would
    // hide a leak behind a coincidence.
    expect(JSON.stringify(body)).not.toContain(OLD_CODE)
  })

  it('answers 200 with oldCode pending and a reason when the gateway refused the delete', async () => {
    h.deletePasscode.mockRejectedValue(new TTLockError(-2012, 'gateway is offline'))

    const res = await renewReq(VALID)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      locker: {
        lockId: LOCK_A,
        number: 3,
        code: NEW_CODE,
        passcodeId: NEW_PASSCODE_ID,
        type: 'period',
        start: NOW,
        end: NEW_END,
        assignedAt: ASSIGNED_AT,
        renewedAt: expect.any(Number),
      },
      notify: NOTIFY,
      oldCode: 'pending',
      reason: '-2012',
    })
    expect(JSON.stringify(body)).not.toContain(OLD_CODE)
  })

  it('omits notify entirely when the sender recorded nothing (R20)', async () => {
    h.notifyLockerCustomer.mockResolvedValue(undefined)

    const res = await renewReq(VALID)
    const body = (await res.json()) as Record<string, unknown>

    expect(res.status).toBe(200)
    expect('notify' in body).toBe(false)
    expect(body.oldCode).toBe('deleted')
  })
})

describe('POST renew — the refusals the library decides, mapped to statuses', () => {
  it('404 for an order that does not exist', async () => {
    const res = await renewReq({ ...VALID, orderId: 'nope' })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'order_not_found' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('409 for an order that holds no locker', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: { orderNumber: 1001 } } })

    const res = await renewReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'order_has_no_locker' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('409 when the admin was looking at a different code', async () => {
    const res = await renewReq({ ...VALID, expectedPasscodeId: 999 })

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'passcode_mismatch' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('409 while an old code still opens the lock, and creates nothing at the lock', async () => {
    h.fake = createFakeOrdersDb(
      seed({
        lockerPendingDeletes: [
          {
            lockId: LOCK_A,
            number: 3,
            passcodeId: 555,
            code: '11223344',
            end: NOW + 3 * HOUR,
            lastTriedAt: NOW - HOUR,
            reason: 'delete_pending',
          },
        ],
        lockerPendingLockIds: [LOCK_A],
      })
    )

    const res = await renewReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_code_pending' })
    // The refusal costs no gateway call: otherwise every press on a blocked lock
    // leaves an orphan passcode behind, on a CERTAIN path.
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('502 when the new code could not be created, and the old code survives', async () => {
    h.createPasscode.mockRejectedValue(new TTLockError(-3003, 'lock is busy'))

    const res = await renewReq(VALID)

    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'create_failed' })
    // Nothing moved: the owner can still hand out the code they have.
    expect(h.fake.writes).toEqual([])
    expect((h.fake.order('o1') as { locker: { code: string } }).locker.code).toBe(OLD_CODE)
  })

  it('500 with no payload when Firestore itself fails', async () => {
    h.fake.db.runTransaction = (() => Promise.reject(new Error('firestore is down'))) as never

    const res = await renewReq(VALID)

    expect(res.status).toBe(500)
    // The killer: the route really did get as far as the write. Without it this
    // case is satisfied by a handler that answers 500 to EVERYTHING — measured,
    // against a stub that did exactly that.
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    // Never a Firestore message, a TTLock payload or the code itself.
    const body = JSON.stringify(await res.json())
    expect(JSON.parse(body)).toEqual({ error: 'server_error' })
    expect(body).not.toContain(NEW_CODE)
    expect(body).not.toContain('firestore is down')
  })
})

describe('POST renew — the budget (R48)', () => {
  it('declares a ceiling, and the gateway floor is ABOVE it — stated, not hidden', () => {
    // Two gateway calls, each capped at REQUEST_TIMEOUT_MS and each able to spend
    // a whole auth chain. Derived from the imported constants so that a change
    // there moves this number instead of leaving a stale comment behind (R59).
    const GATEWAY_CALLS = 2
    const FLOOR_MS = GATEWAY_CALLS * MAX_AUTH_CHAIN_FETCHES * REQUEST_TIMEOUT_MS

    expect(renewMaxDuration).toBe(60)
    expect(FLOOR_MS).toBe(150_000)
    // The honest statement: the worst case does NOT fit, and shrinking a number
    // until the claim is technically true would only move the failure.
    expect(FLOOR_MS).toBeGreaterThan(renewMaxDuration * 1_000)
  })

  it('makes exactly TWO gateway calls on the happy path, so a third turns the floor red', async () => {
    const res = await renewReq(VALID)

    expect(res.status).toBe(200)
    // The sister assertion that keeps the arithmetic in contact with the code:
    // createPasscode + deletePasscode, and nothing else.
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    expect(h.deletePasscode).toHaveBeenCalledTimes(1)
  })
})
