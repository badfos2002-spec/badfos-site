// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-045 — the three locker routes. What these cases exist to stop:
//  * createPasscode() being called INSIDE runTransaction. The Firestore server
//    client libraries use pessimistic locking and serializable isolation and the
//    library RETRIES a contended transaction on its own, so a passcode created in
//    the body is created again on every retry, while a 15-second TTLock call holds
//    document locks. The order is therefore: pre-check → createPasscode → one
//    transaction that re-checks and writes.
//  * Two orders holding one locker. The occupancy check is a QUERY READ INSIDE the
//    transaction; the fake serialises transaction bodies and applies writes at
//    commit, which is what makes the race test below bite.
//  * The generated code leaking. It may never reach a response that failed, a log
//    line or an error body — a refused assign carries no code at all.
//  * A field from the request body reaching Firestore: the locker number is
//    resolved on the server from listLocks(), never taken from the browser.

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
    listLocks: vi.fn(),
    createPasscode: vi.fn(),
    // TICKET-046 — the release route now deletes the code at the lock through
    // lib/locker-release.ts, so this module needs the whole surface it uses.
    deletePasscode: vi.fn(),
    syncLockerPickups: vi.fn(),
    clearExpiredDebts: vi.fn(),
    /** The real prune, kept so the recorder can wrap it instead of replacing it. */
    actualClearExpiredDebts: (async () => ({ cleared: 0 })) as (
      lockId: number
    ) => Promise<{ cleared: number }>,
    /** The order in which assign's stages ran, for the ordering rule. */
    stages: [] as string[],
    // TICKET-047B — assign now tells the customer. Mocked here, by R73: this
    // suite's job is 045's invariants, and the real notifyLockerCustomer runs a
    // transaction of its own, which would turn the exact-equality counters below
    // (txStarts, writes, the stored key list) into observations instead of
    // detectors — `txStarts === 1` stops detecting a locker written with a plain
    // update() the moment a second transaction is allowed into the number.
    notifyLockerCustomer: vi.fn(),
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
  listLocks: h.listLocks,
  createPasscode: h.createPasscode,
  deletePasscode: h.deletePasscode,
  TTLockError: h.TTLockError,
}))

// The ttlock mock in this file has no `listUnlockRecords`, so a REAL sync here
// would throw inside assign's own swallow and this suite would stay green while
// the sync did nothing at all — the empty green this ticket keeps meeting. The
// sync is therefore mocked and its arguments asserted; what it does is measured
// in tests/locker-sync.test.ts against the real client.
vi.mock('@/lib/locker-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/locker-sync')>()
  // PARTIAL: only the sweep is stubbed and every constant comes from the real
  // module. A full factory threw as soon as the route imported a constant it did
  // not list — "No SWEEP_BUDGET_MS export is defined on the mock" — which the
  // route then swallowed into syncWarning, so two 045 tests failed with a warning
  // nobody asked for. Listing constants by hand invites that again.
  return {
    ...actual,
    syncLockerPickups: h.syncLockerPickups,
  }
})

// A PARTIAL mock: clearExpiredDebts keeps doing the real pruning — the recorder
// WRAPS it — and only records that it ran, so the prune → check ordering is
// observable without replacing behaviour other cases here depend on. The wrap is
// the point: a recorder that merely returned { cleared: 0 } would make this
// comment false, and a later test that depended on entries actually being removed
// would pass while measuring nothing.
vi.mock('@/lib/locker-release', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/locker-release')>()
  h.actualClearExpiredDebts = actual.clearExpiredDebts
  return {
    ...actual,
    clearExpiredDebts: h.clearExpiredDebts,
  }
})

// PARTIAL, for the same reason as the two mocks above: a full factory throws the
// moment the route reads a constant it did not enumerate, and assign swallows the
// throw. What the send DOES is measured against the fake Firestore in
// tests/locker-notify.test.ts and tests/locker-notify-api.test.ts; what the assign
// route passes it is pinned in tests/locker-assign-notify.test.ts. Both sides of
// the seam are therefore held (R73) — a mock with no pinning opposite it is an
// untested seam, which is the case that rule forbids.
vi.mock('@/lib/locker-notify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/locker-notify')>()
  return {
    ...actual,
    notifyLockerCustomer: h.notifyLockerCustomer,
  }
})

import { POST as assign, maxDuration as assignMaxDuration } from '@/app/api/admin/ttlock/assign/route'
import { POST as release, maxDuration as releaseMaxDuration } from '@/app/api/admin/ttlock/release/route'
import { GET as assignments } from '@/app/api/admin/ttlock/assignments/route'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }

const LOCK_A = 532323
const LOCK_B = 532324
const LOCK_UNNAMED = 532325
/** Lock names ARE the locker numbers. LOCK_UNNAMED carries today's real name,
 *  which is not a number and therefore cannot be assigned to an order. */
const LOCKS = [
  { lockId: LOCK_A, name: '1', battery: 55, mac: 'C5:40:E0:9C:8C:C1' },
  { lockId: LOCK_B, name: ' 2 ', battery: 80, mac: 'C5:40:E0:9C:8C:C2' },
  { lockId: LOCK_UNNAMED, name: 'מנעול לוקר 3', battery: 90, mac: 'C5:40:E0:9C:8C:C3' },
]

const PASSCODE = { id: 10236, code: '1234567', start: 1_764_000_000_000, end: 1_764_021_600_000 }

/** TICKET-047B — what the mocked send reports back, so the response assertion
 *  below pins an exact shape without depending on whether MANYCHAT_API_TOKEN
 *  happens to be set in the environment running the suite. */
const NOTIFY = {
  whatsapp: { sent: true, at: 1_764_000_000_001 },
  email: { sent: true, at: 1_764_000_000_001 },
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
      o4: {
        orderNumber: 1004,
        status: 'paid',
        customer: { firstName: '', lastName: '', email: 'x@example.com', phone: '0500000004' },
        shipping: { method: 'pickup', cost: 0 },
      },
    },
  }
}

const VALID = { orderId: 'o1', lockId: LOCK_A, type: 'period', hours: 72 }

function jsonReq(
  path: string,
  handler: (r: NextRequest) => Promise<Response>,
  body: unknown,
  authorization: string | null
) {
  // null means "send no Authorization header at all" — it must not be undefined,
  // which a default parameter treats as absent and would re-add the good token.
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (authorization !== null) headers.authorization = authorization
  return handler(
    new NextRequest(`https://badfos.co.il${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  )
}

function assignReq(body: unknown, authorization: string | null = 'Bearer good') {
  return jsonReq('/api/admin/ttlock/assign', assign, body, authorization)
}

function releaseReq(body: unknown, authorization: string | null = 'Bearer good') {
  return jsonReq('/api/admin/ttlock/release', release, body, authorization)
}

function assignmentsReq(authorization: string | null = 'Bearer good') {
  const headers: Record<string, string> = {}
  if (authorization !== null) headers.authorization = authorization
  return assignments(new NextRequest('https://badfos.co.il/api/admin/ttlock/assignments', { headers }))
}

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

/** Patch a seeded order in place, WITHOUT going through update() — so the
 *  change does not show up in `writes` and "the route wrote nothing" stays true. */
function patchOrder(id: string, patch: Record<string, unknown>) {
  h.fake.orders().set(id, { ...(h.fake.order(id) ?? {}), ...patch })
}

/** TICKET-046 (R38/R40) — `end` must be LIVE and relative to the clock. With the
 *  old `end: 2` the release path now reads this locker as lapsed (R40), and the
 *  debt assertion below would pin «הקוד תקף עד 1.1.1970». */
const HELD_END = Date.now() + 6 * 3600 * 1000
const HELD = {
  lockId: LOCK_A,
  number: 1,
  code: 'OLDCODE',
  passcodeId: 777,
  type: 'period',
  start: Date.now() - 1_000,
  end: HELD_END,
  assignedAt: Date.now() - 1_000,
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
  h.listLocks.mockReset()
  h.listLocks.mockResolvedValue(LOCKS)
  h.createPasscode.mockReset()
  h.createPasscode.mockResolvedValue(PASSCODE)
  h.deletePasscode.mockReset()
  h.deletePasscode.mockResolvedValue(undefined)
  h.stages = []
  h.syncLockerPickups.mockReset()
  h.syncLockerPickups.mockImplementation(async () => {
    h.stages.push('sync')
    return { checked: 1, released: 0, failed: 0, truncated: false }
  })
  h.notifyLockerCustomer.mockReset()
  h.notifyLockerCustomer.mockResolvedValue(NOTIFY)
  h.clearExpiredDebts.mockReset()
  h.clearExpiredDebts.mockImplementation(async (lockId: number) => {
    h.stages.push('prune')
    // Wraps the real prune rather than standing in for it: the comment on the
    // partial mock says the pruning still happens, and a recorder that returned a
    // bare { cleared: 0 } made that claim false. A future test that depends on
    // entries actually being removed would then have gone green measuring nothing.
    return await h.actualClearExpiredDebts(lockId)
  })
})

// --- TICKET-046C: the pickup sync and the stale-code block -----------------

/** A live debt owed by ANOTHER order on the lock being assigned. */
const NOW_C = Date.now()
const LIVE_DEBT = {
  lockId: LOCK_A,
  number: 1,
  passcodeId: 701,
  code: '27700155',
  end: NOW_C + 4 * 3600 * 1000,
  lastTriedAt: NOW_C - 1_000,
  reason: '-3003',
}

function owes(debt: Record<string, unknown>, orderNumber = 1009) {
  return {
    orderNumber,
    status: 'paid',
    shipping: { method: 'pickup', cost: 0 },
    lockerPendingDeletes: [debt],
    lockerPendingLockIds: [debt.lockId],
  }
}

describe('POST assign — no sweep here at all (R55)', () => {
  // The arithmetic, loaded as an assertion rather than described in a comment.
  // Every remote call is capped at REQUEST_TIMEOUT_MS and an in-flight request is
  // never cancelled, so assign's own code path — token, listLocks, createPasscode
  // — is already three serial requests. One sync page is the smallest sweep there
  // is, and it brings the total to exactly maxDuration with nothing to spare;
  // a single auth retry inside any one call (login + resend) pushes it past.
  //
  // So there is no budget B for which assign can sweep and still answer in time.
  // The resolution is not to shrink B until the claim is technically true: assign
  // does not sweep, and the whole sweep lives in `assignments`, where nobody is
  // standing at the locker waiting for a code. The price is one locker shown as
  // taken until the next load of that page; the price of keeping the convenience
  // is a 504 while the owner waits for a code that may already exist on the lock.
  it('cannot afford a sweep: the code path alone fills the request budget', async () => {
    // R52 — the number is imported, never retyped: if the client's timeout moves,
    // this arithmetic moves with it. importActual because this suite mocks ttlock.
    const { REQUEST_TIMEOUT_MS } = await vi.importActual<typeof import('@/lib/ttlock')>(
      '@/lib/ttlock'
    )
    const CODE_PATH_MS = REQUEST_TIMEOUT_MS * 3 // token + listLocks + createPasscode
    const ONE_SYNC_PAGE_MS = REQUEST_TIMEOUT_MS
    const AUTH_RETRY_MS = REQUEST_TIMEOUT_MS * 2 // login + resend, inside one call

    expect(CODE_PATH_MS).toBe(45_000)
    expect(CODE_PATH_MS + ONE_SYNC_PAGE_MS).toBe(assignMaxDuration * 1_000)
    expect(CODE_PATH_MS + ONE_SYNC_PAGE_MS + AUTH_RETRY_MS).toBeGreaterThan(
      assignMaxDuration * 1_000
    )
  })

  // §8.3 — without it the route inherits a platform default shorter than the
  // 15 seconds lib/ttlock.ts gives one request. It lives here because this is
  // where the request budget is reasoned about now.
  it('exports maxDuration = 60', () => {
    expect(assignMaxDuration).toBe(60)
  })

  it('never calls the sweep', async () => {
    await assignReq(VALID)

    expect(h.syncLockerPickups).not.toHaveBeenCalled()
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
  })

  // The blocking itself does not depend on the sweep: R9 writes the debt in the
  // same transaction as the release, so what assign reads from Firestore is
  // already correct without any gateway call. A skipped sweep costs freshness,
  // never correctness — and that is why skipping is safe.
  it('still blocks correctly with no sweep: the stored state is enough', async () => {
    patchOrder('o2', { locker: HELD })

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_taken', orderNumber: 1002 })
    expect(h.syncLockerPickups).not.toHaveBeenCalled()
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  // Pruning stays: it is a Firestore write with no gateway call in it, and it is
  // what keeps a lapsed debt from blocking a locker for ever.
  it('still prunes lapsed debts before deciding', async () => {
    await assignReq(VALID)

    expect(h.stages).toEqual(['prune'])
    expect(h.clearExpiredDebts).toHaveBeenCalledWith(LOCK_A)
  })
})

describe('POST assign — a stale code still blocks the locker (§3)', () => {
  it('refuses with locker_code_pending, carrying when the old code dies and whose it is', async () => {
    h.fake.orders().set('debtor', owes(LIVE_DEBT, 1009))

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'locker_code_pending',
      pendingUntil: LIVE_DEBT.end,
      orderNumber: 1009,
    })
    // No passcode is created for a refused assign, and the OLD code never
    // reaches the response — `pending` carries it and must not be spread.
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('a debt on a different lock does not block this one', async () => {
    h.fake.orders().set('debtor', owes({ ...LIVE_DEBT, lockId: LOCK_B }))

    expect((await assignReq(VALID)).status).toBe(200)
  })

  it('a lapsed debt does not block: past `end` the code opens nothing', async () => {
    h.fake.orders().set('debtor', owes({ ...LIVE_DEBT, end: NOW_C - 60_000 }))

    expect((await assignReq(VALID)).status).toBe(200)
  })

  // R36 — Firestore cannot order by a field inside an array element, so a full
  // page is not evidence that the blocker is absent: it may simply not be in it.
  // The reachable shape of that is a skew between the parallel id list and the
  // entries (the R23 trap), which is exactly why the invariant must not depend
  // on the page size.
  it('a debt query that returns exactly its limit counts as blocked', async () => {
    for (let i = 0; i < 20; i++) {
      h.fake.orders().set(`d${i}`, {
        orderNumber: 2000 + i,
        status: 'paid',
        shipping: { method: 'pickup', cost: 0 },
        // The id list says "owes something on LOCK_A"; the entries do not show it.
        lockerPendingDeletes: [{ ...LIVE_DEBT, lockId: LOCK_B }],
        lockerPendingLockIds: [LOCK_A],
      })
    }

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_code_pending_unverified' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('the block is re-checked inside the transaction, not only before it', async () => {
    // The debt appears while TTLock is answering — the same race the occupancy
    // check is doubled for.
    h.createPasscode.mockImplementation(async () => {
      h.fake.orders().set('debtor', owes(LIVE_DEBT, 1009))
      return PASSCODE
    })

    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'locker_code_pending' })
    // The order did not get the locker: the loser of a race leaves an unused
    // passcode at the lock, which is the accepted cost stated in the route.
    expect(h.fake.order('o1')?.locker).toBeUndefined()
  })
})

// --- 9. the copied auth block, on all three routes -------------------------

describe.each([
  ['POST /api/admin/ttlock/assign', (auth: string | null) => assignReq(VALID, auth)],
  ['POST /api/admin/ttlock/release', (auth: string | null) => releaseReq({ orderId: 'o1' }, auth)],
  ['GET /api/admin/ttlock/assignments', (auth: string | null) => assignmentsReq(auth)],
])('%s — the copied auth block', (_name, call) => {
  function expectNothingHappened() {
    expect(h.listLocks).not.toHaveBeenCalled()
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  }

  it('401 unauthorized with no Authorization header', async () => {
    const res = await call(null)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('401 unauthorized when the header lacks the Bearer prefix', async () => {
    expect((await call('good')).status).toBe(401)
    expectNothingHappened()
  })

  it('401 unauthorized when the token after the prefix is empty', async () => {
    const res = await call('Bearer    ')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('503 admin_sdk_unavailable when verifyIdToken throws and the Admin SDK is down', async () => {
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_PRIVATE_KEY')
    const res = await call('Bearer garbage')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'admin_sdk_unavailable' })
    expectNothingHappened()
  })

  it('401 unauthorized when the token is bad but the Admin SDK is healthy', async () => {
    const res = await call('Bearer garbage')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('403 forbidden for a non-admin email or an unverified admin email', async () => {
    expect((await call('Bearer other')).status).toBe(403)
    const res = await call('Bearer unverified')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expectNothingHappened()
  })

  it('never logs the idToken, not even on the 503 branch', async () => {
    const spies = spyOnConsole()
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_PRIVATE_KEY')
    await call('Bearer super-secret-id-token')

    expect(loggedText(spies)).not.toContain('super-secret-id-token')
  })
})

// --- R1: orderId on every route that takes one ----------------------------

describe('R1 — orderId is validated before any Firestore or TTLock call', () => {
  // Built without orderId instead of spread over VALID: spreading `{}` over VALID
  // leaves orderId: 'o1' in place, so the "missing" row was not missing at all.
  const NO_ORDER_ID = { lockId: LOCK_A, type: 'period', hours: 72 }

  it.each([
    ['missing', NO_ORDER_ID],
    ['not a string', { ...NO_ORDER_ID, orderId: 17 }],
    ['null', { ...NO_ORDER_ID, orderId: null }],
    ['empty', { ...NO_ORDER_ID, orderId: '' }],
    ['whitespace only', { ...NO_ORDER_ID, orderId: '   ' }],
  ])('assign 400 bad_params when orderId is %s', async (_label, body) => {
    const res = await assignReq(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expect(h.listLocks).not.toHaveBeenCalled()
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it.each([
    ['missing', {}],
    ['not a string', { orderId: 17 }],
    ['null', { orderId: null }],
    ['empty', { orderId: '' }],
    ['whitespace only', { orderId: '   ' }],
  ])('release 400 bad_params when orderId is %s — not 404', async (_label, body) => {
    const res = await releaseReq(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expect(h.fake.writes).toEqual([])
  })
})

// --- 1 + 12. the happy path and body hygiene ------------------------------

describe('POST /api/admin/ttlock/assign — the happy path', () => {
  it('stores the locker on the order and returns it', async () => {
    const res = await assignReq(VALID)

    expect(res.status).toBe(200)
    // TICKET-047B — the assignment now tells the customer, so the response
    // carries the send's outcome beside the locker. Still an exact match: a
    // regression that dropped a locker field has to stay caught.
    expect(await res.json()).toEqual({
      locker: {
        lockId: LOCK_A,
        number: 1,
        code: PASSCODE.code,
        passcodeId: PASSCODE.id,
        type: 'period',
        start: PASSCODE.start,
        end: PASSCODE.end,
        assignedAt: expect.any(Number),
      },
      notify: NOTIFY,
    })
    expect(h.fake.order('o1')?.locker).toEqual({
      lockId: LOCK_A,
      number: 1,
      code: PASSCODE.code,
      passcodeId: PASSCODE.id,
      type: 'period',
      start: PASSCODE.start,
      end: PASSCODE.end,
      assignedAt: expect.any(Number),
    })
  })

  it('names the passcode after the order number, so the TTLock app shows it', async () => {
    await assignReq(VALID)
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
    expect(h.createPasscode).toHaveBeenCalledWith({ lockId: LOCK_A, type: 'period', hours: 72, name: '#1001' })
  })

  it('writes exactly one order document, and only the locker field', async () => {
    await assignReq(VALID)
    expect(h.fake.writes).toHaveLength(1)
    expect(h.fake.writes[0].collection).toBe('orders')
    expect(h.fake.writes[0].id).toBe('o1')
    expect(Object.keys(h.fake.writes[0].patch)).toEqual(['locker'])
  })

  it('accepts one_time as well, and the trimmed lock name « 2 » is locker 2', async () => {
    const res = await assignReq({ orderId: 'o1', lockId: LOCK_B, type: 'one_time', hours: 6 })
    expect(res.status).toBe(200)
    expect(h.fake.order('o1')?.locker).toMatchObject({ lockId: LOCK_B, number: 2, type: 'one_time' })
  })

  it('never puts the generated code into a log line', async () => {
    const spies = spyOnConsole()
    await assignReq(VALID)
    expect(loggedText(spies)).not.toContain(PASSCODE.code)
  })

  it('ignores a locker number, code or locker object sent by the browser', async () => {
    const res = await assignReq({ ...VALID, number: 99, code: 'HACKED', passcodeId: 1, locker: { number: 99 } })

    expect(res.status).toBe(200)
    const stored = h.fake.order('o1')?.locker as Record<string, unknown>
    expect(stored.number).toBe(1)
    expect(stored.code).toBe(PASSCODE.code)
    expect(JSON.stringify(h.fake.order('o1'))).not.toContain('HACKED')
    expect(Object.keys(stored).sort()).toEqual([
      'assignedAt', 'code', 'end', 'lockId', 'number', 'passcodeId', 'start', 'type',
    ])
    expect(Object.keys(h.fake.order('o1') ?? {})).not.toContain('number')
  })
})

// --- 2-5. the pre-check, which must never create a passcode ----------------

describe('POST /api/admin/ttlock/assign — a refused request creates no passcode', () => {
  function expectRefused() {
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  }

  it('409 locker_taken, with the order number of the order holding it', async () => {
    patchOrder('o2', { locker: HELD })
    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_taken', orderNumber: 1002 })
    expectRefused()
  })

  it('409 order_has_locker when the order already holds a different locker', async () => {
    patchOrder('o1', { locker: { ...HELD, lockId: LOCK_B, number: 2 } })
    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'order_has_locker' })
    expectRefused()
  })

  it('400 not_pickup for a delivery order', async () => {
    const res = await assignReq({ ...VALID, orderId: 'o3' })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'not_pickup' })
    expectRefused()
  })

  it('404 order_not_found for an order id that does not exist', async () => {
    const res = await assignReq({ ...VALID, orderId: 'nope' })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'order_not_found' })
    expectRefused()
  })

  it('400 unknown_lock for a lockId the account does not have', async () => {
    const res = await assignReq({ ...VALID, lockId: 999999 })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'unknown_lock' })
    expectRefused()
  })

  it('400 lock_not_numeric for a lock whose TTLock name is not a number', async () => {
    const res = await assignReq({ ...VALID, lockId: LOCK_UNNAMED })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'lock_not_numeric' })
    expectRefused()
  })

  it.each([
    ['missing lockId', { orderId: 'o1', type: 'period', hours: 72 }],
    ['non-numeric lockId', { ...VALID, lockId: 'abc' }],
    ['lockId 0', { ...VALID, lockId: 0 }],
    ['unknown type', { ...VALID, type: 'permanent' }],
    ['missing type', { orderId: 'o1', lockId: LOCK_A, hours: 72 }],
    ['hours below the range', { ...VALID, hours: 0 }],
    ['hours above the range', { ...VALID, hours: 169 }],
    ['missing hours', { orderId: 'o1', lockId: LOCK_A, type: 'period' }],
    ['non-numeric hours', { ...VALID, hours: 'שלוש' }],
  ])('400 bad_params on %s', async (_label, body) => {
    const res = await assignReq(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expect(h.listLocks).not.toHaveBeenCalled()
    expectRefused()
  })

  it('400 bad_params on an unparseable body', async () => {
    const res = await assign(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/assign', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: 'not json',
      })
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expectRefused()
  })

  it('accepts the hours range edges 1 and 168', async () => {
    expect((await assignReq({ ...VALID, hours: 1 })).status).toBe(200)
    h.fake = createFakeOrdersDb(seed())
    expect((await assignReq({ ...VALID, hours: 168 })).status).toBe(200)
  })
})

// --- 6. TTLock failures write nothing -------------------------------------

describe('POST /api/admin/ttlock/assign — a TTLock failure assigns nothing', () => {
  it('502 ttlock_error when createPasscode fails, and the order is unchanged', async () => {
    h.createPasscode.mockRejectedValue(new h.TTLockError(-1003, 'Lock does not exist'))
    const res = await assignReq(VALID)

    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'ttlock_error', errcode: -1003, errmsg: 'Lock does not exist' })
    expect(h.fake.writes).toEqual([])
    expect(h.fake.order('o1')?.locker).toBeUndefined()
  })

  it('502 ttlock_error when listLocks fails, before anything is read or created', async () => {
    h.listLocks.mockRejectedValue(new h.TTLockError(0, 'timeout'))
    const res = await assignReq(VALID)

    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'ttlock_error', errcode: 0, errmsg: 'timeout' })
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it.each([
    ['listLocks', h.listLocks],
    ['createPasscode', h.createPasscode],
  ])('503 ttlock_not_configured when %s has no credentials', async (_label, fn) => {
    fn.mockRejectedValue(new Error('ttlock_not_configured'))
    const res = await assignReq(VALID)

    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'ttlock_not_configured' })
    expect(h.fake.writes).toEqual([])
  })

  it('logs nothing from the failure — a TTLock body can echo our credentials', async () => {
    const spies = spyOnConsole()
    h.createPasscode.mockRejectedValue(new h.TTLockError(0, 'non_json_response'))
    await assignReq(VALID)

    expect(loggedText(spies)).not.toContain('non_json_response')
  })

  it('500 server_error when Firestore fails after the passcode exists, with the code nowhere', async () => {
    const spies = spyOnConsole()
    h.fake.db.runTransaction = (async () => {
      throw new Error('firestore exploded while holding secret-value')
    }) as typeof h.fake.db.runTransaction
    const res = await assignReq(VALID)
    const text = await res.text()

    expect(res.status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'server_error' })
    expect(text).not.toContain(PASSCODE.code)
    expect(loggedText(spies)).not.toContain(PASSCODE.code)
    expect(loggedText(spies)).not.toContain('secret-value')
  })
})

// --- 8. the passcode is created BEFORE the transaction --------------------

describe('POST /api/admin/ttlock/assign — createPasscode runs outside the transaction', () => {
  it('creates the passcode before any transaction body starts', async () => {
    let txStartsWhenCreated = -1
    h.createPasscode.mockImplementation(async () => {
      txStartsWhenCreated = h.fake.txStarts()
      return PASSCODE
    })

    const res = await assignReq(VALID)

    expect(res.status).toBe(200)
    // A retried transaction body would create a second passcode at the lock and
    // hold document locks across a 15-second TTLock call.
    expect(txStartsWhenCreated).toBe(0)
    expect(h.fake.txStarts()).toBe(1)
    expect(h.createPasscode).toHaveBeenCalledTimes(1)
  })
})

// --- the transaction re-checks everything the pre-check checked ------------

describe('POST /api/admin/ttlock/assign — the state changed while TTLock was answering', () => {
  /** Mutate the store between the pre-check and the transaction: the pre-check
   *  passed, so only the in-transaction re-check can refuse. */
  function changeDuringPasscode(change: () => void) {
    h.createPasscode.mockImplementation(async () => {
      change()
      return PASSCODE
    })
  }

  it('409 locker_taken when another order took the locker meanwhile', async () => {
    changeDuringPasscode(() => patchOrder('o2', { locker: HELD }))
    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'locker_taken', orderNumber: 1002 })
    expect(h.fake.order('o1')?.locker).toBeUndefined()
    expect(h.fake.writes).toEqual([])
  })

  it('409 order_has_locker when the order got a locker meanwhile', async () => {
    changeDuringPasscode(() => patchOrder('o1', { locker: { ...HELD, lockId: LOCK_B, number: 2 } }))
    const res = await assignReq(VALID)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'order_has_locker' })
    expect((h.fake.order('o1')?.locker as Record<string, unknown>)?.lockId).toBe(LOCK_B)
    expect(h.fake.writes).toEqual([])
  })

  it('404 order_not_found when the order was deleted meanwhile', async () => {
    changeDuringPasscode(() => h.fake.orders().delete('o1'))
    const res = await assignReq(VALID)

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'order_not_found' })
    expect(h.fake.writes).toEqual([])
  })

  it('400 not_pickup when the order switched to delivery meanwhile', async () => {
    changeDuringPasscode(() => patchOrder('o1', { shipping: { method: 'delivery', cost: 35 } }))
    const res = await assignReq(VALID)

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'not_pickup' })
    expect(h.fake.writes).toEqual([])
  })

  it('a refusal inside the transaction returns no code, in the body or the logs', async () => {
    const spies = spyOnConsole()
    changeDuringPasscode(() => patchOrder('o2', { locker: HELD }))
    const res = await assignReq(VALID)
    const text = await res.text()

    expect(JSON.parse(text)).toEqual({ error: 'locker_taken', orderNumber: 1002 })
    expect(text).not.toContain(PASSCODE.code)
    expect(loggedText(spies)).not.toContain(PASSCODE.code)
  })
})

// --- 7. the race ----------------------------------------------------------

describe('POST /api/admin/ttlock/assign — two assigns for one locker', () => {
  it('exactly one wins; the loser gets 409 and no code anywhere', async () => {
    const spies = spyOnConsole()
    // Both requests are held inside createPasscode until both have arrived, so
    // neither pre-check can be what refuses the loser — only the query read
    // inside the transaction can.
    let arrived = 0
    let release2: () => void = () => {}
    const bothArrived = new Promise<void>((r) => {
      release2 = r
    })
    const codes: string[] = []
    h.createPasscode.mockImplementation(async () => {
      const code = `CODE${++arrived}`
      codes.push(code)
      if (arrived === 2) release2()
      await bothArrived
      return { ...PASSCODE, id: 10_000 + arrived, code }
    })

    const [a, b] = await Promise.all([
      assignReq({ ...VALID, orderId: 'o1' }),
      assignReq({ ...VALID, orderId: 'o2' }),
    ])
    const bodies = [JSON.parse(await a.text()), JSON.parse(await b.text())]
    const statuses = [a.status, b.status].sort()

    expect(h.createPasscode).toHaveBeenCalledTimes(2)
    // Both requests really reached a transaction. Implied by the gating above,
    // and stated outright so the claim is self-documenting: an implementation
    // that wrote the locker with a plain update() would start no transaction.
    expect(h.fake.txStarts()).toBe(2)
    expect(statuses).toEqual([200, 409])

    const holders = ['o1', 'o2'].filter((id) => h.fake.order(id)?.locker !== undefined)
    expect(holders).toHaveLength(1)

    const winner = bodies.find((x) => x.locker) as { locker: { code: string } }
    const loser = bodies.find((x) => x.error) as { error: string; orderNumber: number }
    expect(loser.error).toBe('locker_taken')
    expect(loser).not.toHaveProperty('locker')
    expect(loser).not.toHaveProperty('code')

    // The loser's passcode is stranded at the lock by design; it must not appear
    // in any response or log line, because nobody may ever receive it.
    const stranded = codes.find((c) => c !== winner.locker.code)
    expect(stranded).toBeDefined()
    expect(JSON.stringify(bodies)).not.toContain(stranded)
    expect(loggedText(spies)).not.toContain(stranded)
    expect(JSON.stringify([...h.fake.orders().values()])).not.toContain(stranded)
  })
})

// --- 10. release ----------------------------------------------------------

describe('POST /api/admin/ttlock/release', () => {
  // TICKET-046 (R17) — the response shape changed under this suite: the route
  // now deletes the code at the lock and says whether it managed to. The exact
  // shape is asserted, not a subset: a regression in `codeDeleted` must bite.
  it('clears the locker field, records lockerReleasedAt, and deletes the code', async () => {
    patchOrder('o1', { locker: HELD })
    const res = await releaseReq({ orderId: 'o1' })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ released: true, codeDeleted: true })
    expect(h.fake.order('o1')?.locker).toBeUndefined()
    expect(h.fake.order('o1')?.lockerReleasedAt).toEqual(expect.any(Number))
    expect(h.fake.order('o1')?.releasedBy).toBe('admin')
    expect(h.deletePasscode).toHaveBeenCalledWith({ lockId: LOCK_A, passcodeId: 777 })
    expect(h.createPasscode).not.toHaveBeenCalled()
    expect(h.listLocks).not.toHaveBeenCalled()
  })

  // R7 — the release must work when the delete cannot, and the answer must carry
  // enough for the amber line: `pendingUntil` is what says a live code still
  // opens this locker (R15).
  it('still releases, and reports the debt, when the lock refuses the delete', async () => {
    patchOrder('o1', { locker: HELD })
    h.deletePasscode.mockRejectedValue(new h.TTLockError(-3003, 'lock is busy'))

    const res = await releaseReq({ orderId: 'o1' })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      released: true,
      codeDeleted: false,
      reason: '-3003',
      pendingUntil: HELD.end,
    })
    expect(h.fake.order('o1')?.locker).toBeUndefined()
    expect(h.fake.order('o1')?.lockerPendingLockIds).toEqual([LOCK_A])
  })

  it('a second release is not an error and writes nothing more', async () => {
    patchOrder('o1', { locker: HELD })
    await releaseReq({ orderId: 'o1' })
    const writesAfterFirst = h.fake.writes.length

    const res = await releaseReq({ orderId: 'o1' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ released: false, codeDeleted: false })
    expect(h.fake.writes).toHaveLength(writesAfterFirst)
  })

  it('released: false for an order that never had a locker', async () => {
    const res = await releaseReq({ orderId: 'o1' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ released: false, codeDeleted: false })
    expect(h.fake.writes).toEqual([])
    expect(h.deletePasscode).not.toHaveBeenCalled()
  })

  // §8.3 — without it the route inherits a platform default shorter than the
  // 15-second budget lib/ttlock.ts gives one request.
  it('declares maxDuration = 60', () => {
    expect(releaseMaxDuration).toBe(60)
  })

  it('404 order_not_found for an unknown order', async () => {
    const res = await releaseReq({ orderId: 'nope' })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'order_not_found' })
    expect(h.fake.writes).toEqual([])
  })

  it('frees the locker for the next order', async () => {
    patchOrder('o2', { locker: HELD })
    expect((await assignReq(VALID)).status).toBe(409)

    await releaseReq({ orderId: 'o2' })
    expect((await assignReq(VALID)).status).toBe(200)
  })

  it('400 bad_params on an unparseable body', async () => {
    const res = await release(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/release', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: 'not json',
      })
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
  })
})

// --- 11. assignments ------------------------------------------------------

describe('GET /api/admin/ttlock/assignments', () => {
  it('returns only the orders that hold a locker, without the code', async () => {
    patchOrder('o1', { locker: HELD })
    patchOrder('o4', { locker: { ...HELD, lockId: LOCK_B, number: 2, code: 'OTHERCODE', passcodeId: 778 } })

    const res = await assignmentsReq()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { assignments: Record<string, unknown>[] }
    const rows = [...body.assignments].sort((x, y) => Number(x.lockId) - Number(y.lockId))

    // TICKET-048B — `end` joined the row so the lockers page can say «הקוד פג»; both
    // rows spread HELD and so share HELD_END. Still `toEqual`: R17 names this very
    // assertion, and `toMatchObject` here would stop witnessing what the row must NOT
    // carry.
    expect(rows).toEqual([
      { lockId: LOCK_A, number: 1, orderId: 'o1', orderNumber: 1001, customerName: 'דני כהן', end: HELD_END },
      // o4 has no first or last name — the contract allows an empty string
      { lockId: LOCK_B, number: 2, orderId: 'o4', orderNumber: 1004, customerName: '', end: HELD_END },
    ])
    // One Firestore query and nothing else: a stray listLocks() would hang a
    // 15-second TTLock call off every load of the lockers page.
    expect(h.listLocks).not.toHaveBeenCalled()
  })

  it('never exposes the code or the passcodeId', async () => {
    patchOrder('o1', { locker: HELD })
    const text = await (await assignmentsReq()).text()

    expect(text).not.toContain('OLDCODE')
    expect(text).not.toContain('777')
    expect(text).not.toContain('passcodeId')
  })

  it('an empty list when nothing is assigned', async () => {
    const res = await assignmentsReq()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ assignments: [] })
  })

  it('a released order is gone from the list', async () => {
    patchOrder('o1', { locker: HELD })
    await releaseReq({ orderId: 'o1' })

    expect(await (await assignmentsReq()).json()).toEqual({ assignments: [] })
  })

  it('500 server_error when Firestore fails, with nothing from the error in the body', async () => {
    const spies = spyOnConsole()
    h.fake.db.collection = (() => {
      throw new Error('firestore exploded with secret-value')
    }) as typeof h.fake.db.collection
    const res = await assignmentsReq()

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server_error' })
    expect(loggedText(spies)).not.toContain('secret-value')
  })
})
