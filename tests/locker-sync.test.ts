// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-046C — syncLockerPickups: for every order holding a locker, read that
// lock's passcode-opens and release the orders whose parcel is gone.
//
// Two deliberate choices about what this suite talks to, because both are the
// difference between measuring the feature and measuring a mock:
//   1. The REAL lib/ttlock, driven by `mockFetch` (the R38 precedent in
//      tests/ttlock-locker-api.test.ts). R24 is a bug about a code coming back
//      from JSON as a *number*; against a mocked `listUnlockRecords` returning
//      strings it cannot happen at all, and the test would be green and empty.
//   2. The REAL releaseLocker on the fake Firestore. Its third branch
//      (`code_expired`, R40) exists precisely for the caller this sync is, and a
//      mocked `{released: true}` would hide it.
// Time values are written relative to NOW (R38) — never copied from the
// precedent, whose RECORD.lockDate is December 2025. Codes are synthetic (R34).

const ENV = {
  TTLOCK_CLIENT_ID: 'cid-123',
  TTLOCK_CLIENT_SECRET: 'super-secret-value',
  TTLOCK_USERNAME: 'badfos2002@gmail.com',
  TTLOCK_PASSWORD: 'PlainAppPassword!42',
}
const MD5 = crypto.createHash('md5').update(ENV.TTLOCK_PASSWORD).digest('hex')
const LOGIN_OK = { access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 7776000 }

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return h.db
  },
  adminSdkUnavailable: () => null,
}))

const HOUR = 3_600_000
const NOW = Date.now()
const ASSIGNED_AT = NOW - 2 * HOUR
const PICKED_AT = NOW - HOUR
const EARLIER_PICKUP = NOW - 90 * 60_000
const LIVE_END = NOW + 4 * HOUR
const LAPSED_END = NOW - 30 * 60_000

/**
 * R56 — `budgetMs` has no default: a caller chooses it, consciously. Wide enough
 * here that the gate is never what a test is measuring; the cases that are ABOUT
 * the budget pass their own.
 */
const WIDE_BUDGET = 120_000

const LOCK_A = 532_323
const LOCK_B = 998_877
// Synthetic eight-digit codes (R34). CODE_ZERO carries the leading zero R24 is
// about; OLD_CODE is the renewed-away code of R37.
const CODE_A = '14418730'
const CODE_ZERO = '04418730'
const OLD_CODE = '27700155'

let calls: Array<{ url: string; method: string; params: URLSearchParams }>
/** Moved by fixtures that model a call which took real time. */
let clockOffset = 0
let fake: ReturnType<typeof createFakeOrdersDb>
let savedEnv: NodeJS.ProcessEnv

function body(init: RequestInit) {
  return new URLSearchParams(String(init.body))
}

function mockFetch(
  queue: Array<(Record<string, unknown> | { reject: unknown }) & { advanceMs?: number }>
) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const next = queue.shift()
    if (!next) throw new Error(`unexpected extra fetch to ${url}`)
    const u = new URL(String(url))
    calls.push({
      url: u.origin + u.pathname,
      method: (init?.method ?? 'GET').toUpperCase(),
      params: init?.body ? body(init) : u.searchParams,
    })
    // A fixture may model a call that took real time; the sweep's deadline is
    // read from the clock, so this is how a request outlives its budget.
    if (next.advanceMs) clockOffset += next.advanceMs
    if ('reject' in next) throw next.reject
    return new Response(JSON.stringify(next), { status: 200 })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

type RecordOver = Partial<{
  recordId: number
  lockId: number
  recordType: number
  success: number
  keyboardPwd: string | number
  lockDate: number
}>

function record(over: RecordOver = {}) {
  return {
    recordId: 905_142_993,
    lockId: LOCK_A,
    recordTypeFromLock: 7,
    recordType: 4,
    success: 1,
    username: 'badfos2002@gmail.com',
    keyboardPwd: CODE_A,
    lockDate: PICKED_AT,
    serverDate: PICKED_AT + 30_000,
    ...over,
  }
}

function page(records: unknown[], over: Record<string, unknown> = {}) {
  return { list: records, pageNo: 1, pageSize: 200, pages: 1, total: records.length, ...over }
}

/** An order holding LOCK_A with a one-time code — the ordinary pickup shape. */
function holder(over: Record<string, unknown> = {}) {
  return {
    orderNumber: 1601,
    shipping: { method: 'pickup' },
    locker: {
      lockId: LOCK_A,
      number: 1,
      code: CODE_A,
      passcodeId: 777,
      type: 'one_time',
      start: ASSIGNED_AT,
      end: LIVE_END,
      assignedAt: ASSIGNED_AT,
    },
    ...over,
  }
}

/** Every patch that wrote the debt array, so "was a debt recorded at all" can be
 *  asked even when a successful delete clears it again a moment later. */
function debtWrites() {
  return fake.writes.filter((w) => 'lockerPendingDeletes' in w.patch)
}

async function load() {
  vi.resetModules()
  return await import('@/lib/locker-sync')
}

beforeEach(() => {
  savedEnv = { ...process.env }
  Object.assign(process.env, ENV)
  calls = []
  clockOffset = 0
  fake = createFakeOrdersDb({ orders: { o1: holder() } })
  h.db = fake.db
})

afterEach(() => {
  process.env = savedEnv
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('syncLockerPickups — what counts as a pickup', () => {
  it('releases the order when its own current code opened the lock', async () => {
    mockFetch([LOGIN_OK, page([record()])])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(out).toMatchObject({ checked: 1, released: 1, failed: 0, truncated: false })
    const order = fake.order('o1')
    expect(order?.locker).toBeUndefined()
    expect(order?.pickedUpAt).toBe(PICKED_AT)
    expect(order?.releasedBy).toBe('pickup')
    // A one-time code that was used is spent, so nothing is owed and the gateway
    // is never called (R5/R14). Only the login and the records read happened.
    // R46, half one: the record carries the CURRENT code, so `codeAlreadyUsed` is
    // true, the one-time code is spent, and no debt is ever written — not merely
    // cleared again afterwards.
    expect(debtWrites()).toEqual([])
    expect(calls).toHaveLength(2)
  })

  // R37 — a successful open says the door was opened and the parcel is gone; by
  // whose code changes nothing physical. The renewed-away codes live in this
  // order's own lockerPendingDeletes, which doubles as "codes that can still open
  // this locker for this customer".
  it('releases when a renewed-away code from its own debts opened the lock', async () => {
    fake.orders().set(
      'o1',
      holder({
        lockerPendingDeletes: [
          { lockId: LOCK_A, passcodeId: 701, code: OLD_CODE, end: LIVE_END, reason: 'delete_pending' },
        ],
        lockerPendingLockIds: [LOCK_A],
      })
    )
    mockFetch([LOGIN_OK, page([record({ keyboardPwd: OLD_CODE })]), { errcode: 0 }])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(out).toMatchObject({ released: 1 })
    expect(fake.order('o1')?.locker).toBeUndefined()
    expect(fake.order('o1')?.pickedUpAt).toBe(PICKED_AT)
    // The CURRENT code was never used, so it is not treated as spent: it is
    // deleted at the lock. Were it skipped, a locker shown as free would still
    // open to a live code.
    expect(calls[2]?.url).toBe('https://euapi.ttlock.com/v3/keyboardPwd/delete')
    expect(calls[2]?.params.get('keyboardPwdId')).toBe('777')
    // R46, half two — the hole itself: a debt WAS recorded for the current
    // passcode before the delete was attempted. Passing `true` here would have
    // skipped both, leaving a locker shown as free that a live one-time code
    // still opens.
    expect(debtWrites().length).toBeGreaterThan(0)
    expect(debtWrites()[0]?.patch.lockerPendingDeletes).toEqual(
      expect.arrayContaining([expect.objectContaining({ passcodeId: 777 })])
    )
  })

  // R24 — the records endpoint can answer with keyboardPwd as a NUMBER, and JSON
  // has already dropped the leading zero by the time any normaliser runs. Strict
  // string equality then never matches and auto-release silently never fires, for
  // one code in ten, with every string fixture green.
  it('releases when a leading-zero code came back from the API as a number', async () => {
    fake.orders().set('o1', holder({ locker: { ...holder().locker, code: CODE_ZERO } }))
    mockFetch([LOGIN_OK, page([record({ keyboardPwd: 4_418_730 })])])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ released: 1 })
    expect(fake.order('o1')?.locker).toBeUndefined()
  })

  it('does not match two different codes that are not numerically equal', async () => {
    mockFetch([LOGIN_OK, page([record({ keyboardPwd: '14418731' })])])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ checked: 1, released: 0 })
    expect(fake.order('o1')?.locker).toBeDefined()
  })

  // R1 — a failed attempt at the keypad carries the typed code too. Releasing on
  // it would empty the admin card while the parcel is still inside.
  it('a record with success: 0 is not a pickup', async () => {
    mockFetch([LOGIN_OK, page([record({ success: 0 })])])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ released: 0 })
    expect(fake.order('o1')?.locker).toBeDefined()
  })

  // R1 — keyboardPwd also holds "card number or fingerprint number", so the code
  // alone can match a different kind of event. The server-side filter is not
  // trusted as the only guard.
  it('a record whose recordType is not 4 is not a pickup', async () => {
    mockFetch([LOGIN_OK, page([record({ recordType: 7 })])])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ released: 0 })
    expect(fake.order('o1')?.locker).toBeDefined()
  })

  it('a record from before assignedAt is a previous tenant, not a pickup', async () => {
    mockFetch([LOGIN_OK, page([record({ lockDate: ASSIGNED_AT - 60_000 })])])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ released: 0 })
    expect(fake.order('o1')?.locker).toBeDefined()
  })

  // R10 — the customer can open the locker twice. The collection happened at the
  // first open, and records[0] depends on a sort order no page documents.
  it('two matching records → the pickup time is the earliest, not the first listed', async () => {
    mockFetch([
      LOGIN_OK,
      page([record({ recordId: 1, lockDate: PICKED_AT }), record({ recordId: 2, lockDate: EARLIER_PICKUP })]),
    ])
    const { syncLockerPickups } = await load()

    await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(fake.order('o1')?.pickedUpAt).toBe(EARLIER_PICKUP)
  })

  // R2 — the match must not be assumed to sit early in the set. listUnlockRecords
  // reads every page, so the sync sees a long flat list and may not stop early.
  it('finds the match when it is the last record of a long multi-page set', async () => {
    const noise = Array.from({ length: 30 }, (_, i) =>
      record({ recordId: 500 + i, keyboardPwd: '90000000', lockDate: PICKED_AT - i })
    )
    mockFetch([
      LOGIN_OK,
      page(noise, { pages: 2 }),
      page([...noise, record({ recordId: 999 })], { pageNo: 2, pages: 2 }),
    ])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: 120_000 })).toMatchObject({ released: 1 })
    expect(fake.order('o1')?.pickedUpAt).toBe(PICKED_AT)
  })

  // R54 — the sweep's own deadline reaches the page walk: with less left than one
  // whole request, the first page is still read (that choice belongs to the walk)
  // and no second page is ever started. The deadline handed down is the sweep's
  // own, not a second budget invented here.
  it('hands its own deadline down, so a second page is not started', async () => {
    const nine = (pageNo: number) =>
      page([record({ recordId: 800 + pageNo, keyboardPwd: '90000000' })], { pageNo, pages: 9 })
    mockFetch([LOGIN_OK, nine(1), nine(2)])
    const { syncLockerPickups } = await load()

    // 5s left, and a whole request needs 15s: page 1 runs, page 2 cannot.
    const out = await syncLockerPickups({ budgetMs: 5_000 })

    expect(calls.filter((c) => c.url.endsWith('/v3/lockRecord/list'))).toHaveLength(1)
    expect(out.checked).toBe(1)
    expect(out.released).toBe(0)
  })

  // R54, the rule that matters more than any number here: "no match + truncated"
  // is UNKNOWN, never "the customer did not collect". The records kept are an
  // arbitrary subset — no documented page fixes a sort order, which is why R2
  // exists — so a truncated walk that found nothing must leave the locker held,
  // write the stamp anyway (R25), and let the next run find it.
  it('a truncated walk with no match means unknown: still held, still stamped, first in line next time', async () => {
    const noise = (pageNo: number) =>
      page([record({ recordId: 700 + pageNo, keyboardPwd: '90000000' })], { pageNo, pages: 9 })
    mockFetch([LOGIN_OK, noise(1), noise(2), noise(3), noise(4), noise(5)])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(out).toMatchObject({ checked: 1, released: 0, failed: 0, unreadable: 0 })
    expect(fake.order('o1')?.locker).toMatchObject({ lockId: LOCK_A, code: CODE_A })
    expect(fake.order('o1')?.pickedUpAt).toBeUndefined()
    // The stamp is written even though nothing was concluded: without it a lock
    // that never answers stays "oldest" for ever and starves the rest (R25).
    expect(fake.order('o1')?.lockerSyncCheckedAt).toBeGreaterThan(0)
  })

  // R30 at its sharpest: once a budget timeout reads as truncation, a total TTLock
  // outage wears the same mask as "unknown" — every request fails, nothing was
  // read. Safe for the release, but it must not vanish from the screen, so zero
  // pages read is counted and the route turns it back into a warning.
  it('counts a read that returned zero pages as unreadable', async () => {
    const start = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => start + clockOffset)
    // The request itself outlives the budget and then times out: by the time it
    // fails, the wait was ours, so it is truncation — with nothing read at all.
    mockFetch([
      LOGIN_OK,
      { reject: Object.assign(new Error('aborted'), { name: 'TimeoutError' }), advanceMs: 20_000 },
    ])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: 5_000 })

    expect(out.unreadable).toBe(1)
    expect(out.released).toBe(0)
    // Not an exception: a swallowed error would have been counted as failed, and
    // the two are different animals.
    expect(fake.order('o1')?.locker).toMatchObject({ lockId: LOCK_A })
  })

  // R51 part 2 — the safety direction of a truncated page walk, asserted and not
  // described. lib/ttlock.ts stops at MAX_RECORD_PAGES = 5 even when the server
  // says there are more, so a pickup sitting on page 6 is simply never seen. The
  // only possible consequence is that the locker STAYS occupied and the owner
  // releases it by hand — never a release on partial evidence. That asymmetry is
  // what makes a truncated walk acceptable rather than dangerous.
  it('a truncated page walk can only fail to find a pickup, never invent one', async () => {
    const noise = (pageNo: number) =>
      page([record({ recordId: 600 + pageNo, keyboardPwd: '90000000' })], { pageNo, pages: 9 })
    // Five pages are read; the matching record would be on the sixth.
    mockFetch([LOGIN_OK, noise(1), noise(2), noise(3), noise(4), noise(5)])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: 120_000 })

    expect(out).toMatchObject({ checked: 1, released: 0, failed: 0 })
    // Still held, still showing the order — the safe side.
    expect(fake.order('o1')?.locker).toMatchObject({ lockId: LOCK_A, code: CODE_A })
    expect(fake.order('o1')?.pickedUpAt).toBeUndefined()
    // Exactly the documented cap: no sixth page was requested.
    expect(calls.filter((c) => c.url.endsWith('/v3/lockRecord/list'))).toHaveLength(5)
  })

  // R40 — releaseLocker's third branch. An old assignment whose code lapsed, and
  // then a pickup record is read: the release must still happen, with no debt and
  // no pendingUntil. A caller shaped as "either deleted or owing" misses this.
  it('a pickup on a locker whose code already lapsed still releases, and owes nothing', async () => {
    fake.orders().set('o1', holder({ locker: { ...holder().locker, end: LAPSED_END } }))
    mockFetch([LOGIN_OK, page([record()])])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ released: 1 })
    const order = fake.order('o1')
    expect(order?.locker).toBeUndefined()
    expect(order?.pickedUpAt).toBe(PICKED_AT)
    expect(order?.lockerPendingDeletes ?? []).toEqual([])
    // No gateway call: a code that no longer opens anything is not deleted.
    expect(calls).toHaveLength(2)
  })

  it('the order status is never changed — the owner moves it to «הושלם» themself', async () => {
    fake.orders().set('o1', holder({ status: 'paid' }))
    mockFetch([LOGIN_OK, page([record()])])
    const { syncLockerPickups } = await load()

    await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(fake.order('o1')?.status).toBe('paid')
  })
})

describe('syncLockerPickups — bounds and fairness', () => {
  it('makes no cloud call at all when no order holds a locker', async () => {
    fake = createFakeOrdersDb({ orders: { o1: { orderNumber: 1601, shipping: { method: 'pickup' } } } })
    h.db = fake.db
    const fn = mockFetch([])
    const { syncLockerPickups } = await load()

    expect(await syncLockerPickups({ budgetMs: WIDE_BUDGET })).toMatchObject({ checked: 0, released: 0 })
    expect(fn).not.toHaveBeenCalled()
  })

  // R25 — with locks 2…8 arriving, a truncated run that always walks the same
  // order would sync the first locks on every request and the last ones never.
  it('syncs the least-recently-checked order first, and stamps what it touched', async () => {
    fake = createFakeOrdersDb({
      orders: {
        fresh: holder({ orderNumber: 1, lockerSyncCheckedAt: NOW - 60_000 }),
        stale: holder({ orderNumber: 2, lockerSyncCheckedAt: NOW - 10 * HOUR, locker: { ...holder().locker, lockId: LOCK_B } }),
        never: holder({ orderNumber: 3, locker: { ...holder().locker, lockId: 7_001 } }),
      },
    })
    h.db = fake.db
    mockFetch([LOGIN_OK, page([]), page([]), page([])])
    const { syncLockerPickups } = await load()

    await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    // A missing stamp sorts oldest, so `never` goes first, then `stale`, then `fresh`.
    const lockIds = calls.slice(1).map((c) => c.params.get('lockId'))
    expect(lockIds).toEqual(['7001', String(LOCK_B), String(LOCK_A)])
    for (const id of ['never', 'stale', 'fresh']) {
      expect(fake.order(id)?.lockerSyncCheckedAt).toEqual(expect.any(Number))
    }
  })

  // Without this, one unreachable lock stays "oldest" for ever, is picked first on
  // every run and eats the whole 5-second budget in assign: starvation, not fairness.
  it('stamps an order whose read failed, so a dead lock cannot starve the rest', async () => {
    fake = createFakeOrdersDb({
      orders: {
        dead: holder({ orderNumber: 1, locker: { ...holder().locker, lockId: LOCK_B } }),
        live: holder({ orderNumber: 2, lockerSyncCheckedAt: NOW - 60_000 }),
      },
    })
    h.db = fake.db
    // Two more empty pages for the second run below; the access token is cached
    // in the module, so no second login.
    mockFetch([LOGIN_OK, { reject: new Error('network down') }, page([record()]), page([]), page([])])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(out).toMatchObject({ checked: 2, released: 1, failed: 1 })
    expect(fake.order('dead')?.lockerSyncCheckedAt).toEqual(expect.any(Number))
    // The run continued: the second order was still synced and released.
    expect(fake.order('live')?.locker).toBeUndefined()
  })

  it('stops at the deadline and reports a truncated run', async () => {
    fake = createFakeOrdersDb({
      orders: {
        a: holder({ orderNumber: 1 }),
        b: holder({ orderNumber: 2, locker: { ...holder().locker, lockId: LOCK_B } }),
      },
    })
    h.db = fake.db
    mockFetch([LOGIN_OK, page([])])
    const { syncLockerPickups } = await load()

    // A budget of 0 is already spent when the first remote call is due.
    const out = await syncLockerPickups({ budgetMs: 0 })

    expect(out).toMatchObject({ checked: 0, released: 0, truncated: true })
    expect(calls).toHaveLength(0)
  })

  it('checks at most SYNC_MAX_LOCKS orders in one run', async () => {
    const orders: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < 13; i++) {
      orders[`o${i}`] = holder({ orderNumber: i, locker: { ...holder().locker, lockId: 1_000 + i } })
    }
    fake = createFakeOrdersDb({ orders })
    h.db = fake.db
    mockFetch([LOGIN_OK, ...Array.from({ length: 12 }, () => page([]))])
    const { syncLockerPickups, SYNC_MAX_LOCKS } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(SYNC_MAX_LOCKS).toBe(10)
    expect(out.checked).toBe(SYNC_MAX_LOCKS)
    expect(calls).toHaveLength(SYNC_MAX_LOCKS + 1)
  })

  // R56 — the default is GONE, and that is the assertion. 8 seconds was smaller
  // than one request (15s), so it silently read page 1 and nothing else; with the
  // sweep removed from assign there was no production caller left to notice. A
  // required argument makes the next caller choose instead of inherit.
  it('exports no default budget: the caller must choose one', async () => {
    const mod = await load()

    expect('SYNC_BUDGET_MS' in mod).toBe(false)
  })

  // R56 — a truncated walk that matched nothing is "unknown", and it has its own
  // token: without it a busy locker simply never releases, in silence (R30).
  // `sync_failed` is the other animal — nothing read at all.
  it('counts a truncated read that found no pickup as partial', async () => {
    const noise = (pageNo: number) =>
      page([record({ recordId: 900 + pageNo, keyboardPwd: '90000000' })], { pageNo, pages: 9 })
    mockFetch([LOGIN_OK, noise(1), noise(2), noise(3), noise(4), noise(5)])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(out.partial).toBe(1)
    expect(out.unreadable).toBe(0)
    expect(out.released).toBe(0)
  })

  // And the boundary from the other side: a walk that READ everything and found
  // nothing is a fact, not a doubt. Counting it as partial would cry wolf on every
  // quiet sweep and train the owner to ignore the warning.
  it('a complete read with no pickup is not partial', async () => {
    mockFetch([LOGIN_OK, page([record({ keyboardPwd: '90000000' })])])
    const { syncLockerPickups } = await load()

    const out = await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    expect(out.partial).toBe(0)
    expect(out.released).toBe(0)
  })

  it('never logs the code, the token or the password', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockFetch([LOGIN_OK, { reject: new Error('network down') }])
    const { syncLockerPickups } = await load()

    await syncLockerPickups({ budgetMs: WIDE_BUDGET })

    const logged = spy.mock.calls.flat().map(String).join(' ')
    expect(logged).not.toContain(CODE_A)
    expect(logged).not.toContain(MD5)
    expect(logged).not.toContain('tok-1')
  })
})
