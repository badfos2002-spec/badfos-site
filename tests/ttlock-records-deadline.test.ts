// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// TICKET-046C / R51–R53 — the records reader gets an optional deadline, and a
// walk that stopped early must SAY so.
//
// Two shapes, chosen by the parameter (R53), and designed around the trap rather
// than discovered in a red: tests/ttlock-locker-api.test.ts asserts
// `expect(await listUnlockRecords(...)).toEqual([…])`, so the bare array is part
// of the merged contract and may not change — that file is TICKET-046A's and is
// not edited here. Without `deadlineAt` the answer is byte-for-byte today's
// array; with it, the pair that carries the truncation.
//
// R52 — truncation must be visible: a walk that stopped early otherwise looks
// exactly like "nobody has collected the parcel yet", which is the one place
// where silence is read as a fact (R30).
//
// R53c (as corrected) — NO shortening anywhere. `timedFetch` is the single place
// that sets a request timeout and the auth retry lives inside `callV3`, so
// "recompute the cut per fetch" and "do not thread a signal into timedFetch"
// could not both hold. The budget is therefore enforced in this loop alone:
//   · between pages — another page is started only if a whole REQUEST_TIMEOUT_MS
//     still fits before the deadline;
//   · a TTLockError whose message is `timeout` becomes TRUNCATION when the
//     deadline has already passed, and stays a real error when it has not.
// The price, stated rather than hidden: the 45-second auth-retry tail inside one
// page is not cut short. It is bounded by stopping AFTER it, not by cancelling it.
//
// R54 — `truncated` means UNKNOWN. The records kept are an arbitrary subset, not
// "the latest": no documented page fixes a sort order, which is why R2 exists at
// all. "No match + truncated" must never be read as "the customer did not
// collect" — that would silence the automatic release on exactly the busy locker
// R2 was written for.
//
// `pagesRead` separates two different animals: truncation after three pages is a
// partial read, truncation after ZERO is an outage wearing the same mask, and the
// route turns that one back into a visible warning (R30).

const ENV = {
  TTLOCK_CLIENT_ID: 'cid-123',
  TTLOCK_CLIENT_SECRET: 'super-secret-value',
  TTLOCK_USERNAME: 'badfos2002@gmail.com',
  TTLOCK_PASSWORD: 'PlainAppPassword!42',
}
const LOGIN_OK = { access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 7776000 }

const LOCK_ID = 532_323
const NOW = Date.now()
const SINCE = NOW - 2 * 3_600_000

let calls: Array<{ url: string; params: URLSearchParams }>
let savedEnv: NodeJS.ProcessEnv
/** Moved by fixtures that model a slow call; see the auth-tail test. */
let clockOffset = 0

type Reply = (Record<string, unknown> & { advanceMs?: number }) | { timeout: true; advanceMs?: number }

function mockFetch(queue: Reply[], onServed?: (path: string) => void) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const next = queue.shift()
    if (!next) throw new Error(`unexpected extra fetch to ${url}`)
    const u = new URL(String(url))
    calls.push({
      url: u.origin + u.pathname,
      params: init?.body ? new URLSearchParams(String(init.body)) : u.searchParams,
    })
    if (next?.advanceMs) clockOffset += next.advanceMs
    if (next && 'timeout' in next) {
      // What the runtime raises when timedFetch's own AbortSignal.timeout fires;
      // the client turns it into TTLockError(0, 'timeout'). Raised immediately so
      // the suite never waits 15 real seconds for it.
      throw Object.assign(new Error('aborted'), { name: 'TimeoutError' })
    }
    onServed?.(u.origin + u.pathname)
    return new Response(JSON.stringify(next), { status: 200 })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function record(recordId: number) {
  return {
    recordId,
    lockId: LOCK_ID,
    recordTypeFromLock: 7,
    recordType: 4,
    success: 1,
    username: 'badfos2002@gmail.com',
    keyboardPwd: '14418730',
    lockDate: NOW - 3_600_000,
    serverDate: NOW - 3_599_000,
  }
}

const page = (pageNo: number, pages: number, recordId: number) => ({
  list: [record(recordId)],
  pageNo,
  pageSize: 200,
  pages,
  total: pages,
})

async function load() {
  vi.resetModules()
  return await import('@/lib/ttlock')
}

const recordCalls = () => calls.filter((c) => c.url.endsWith('/v3/lockRecord/list'))

beforeEach(() => {
  savedEnv = { ...process.env }
  Object.assign(process.env, ENV)
  calls = []
  clockOffset = 0
})

afterEach(() => {
  process.env = savedEnv
  vi.unstubAllGlobals()
})

describe('listUnlockRecords — no deadline: today, bit for bit', () => {
  it('returns a bare array and walks every page', async () => {
    mockFetch([LOGIN_OK, page(1, 2, 101), page(2, 2, 102)])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })

    expect(Array.isArray(records)).toBe(true)
    expect(records.map((r) => r.recordId)).toEqual([101, 102])
    // No extra own keys: a pair returned here would break 046A's suite.
    expect(Object.keys(records)).toEqual(['0', '1'])
  })
})

describe('readUnlockRecords — the sibling that carries a budget', () => {
  it('truncated: false when the whole set was read in time', async () => {
    mockFetch([LOGIN_OK, page(1, 2, 101), page(2, 2, 102)])
    const { readUnlockRecords } = await load()

    const out = await readUnlockRecords({
      lockId: LOCK_ID,
      since: SINCE,
      deadlineAt: Date.now() + 60_000,
    })

    expect(out.records.map((r) => r.recordId)).toEqual([101, 102])
    expect(out.truncated).toBe(false)
    expect(out.pagesRead).toBe(2)
  })

  it('truncated: true when the page cap stopped it short of what the server reports', async () => {
    mockFetch([LOGIN_OK, ...Array.from({ length: 5 }, (_, i) => page(i + 1, 9, 100 + i))])
    const { readUnlockRecords, MAX_RECORD_PAGES } = await load()

    const out = await readUnlockRecords({
      lockId: LOCK_ID,
      since: SINCE,
      deadlineAt: Date.now() + 600_000,
    })

    expect(MAX_RECORD_PAGES).toBe(5)
    expect(recordCalls()).toHaveLength(5)
    expect(out.truncated).toBe(true)
    expect(out.pagesRead).toBe(5)
  })

  // The first page is always fetched: a caller with no budget left would
  // otherwise get an empty answer indistinguishable from "no records". Whether to
  // skip the work altogether belongs to the route, not to this function.
  it('still reads the first page when the deadline is already past, and reports truncation', async () => {
    mockFetch([LOGIN_OK, page(1, 3, 101)])
    const { readUnlockRecords } = await load()

    const out = await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: Date.now() - 1 })

    expect(out.records.map((r) => r.recordId)).toEqual([101])
    expect(out.truncated).toBe(true)
    expect(out.pagesRead).toBe(1)
    expect(recordCalls()).toHaveLength(1)
  })

  // R54's third semantic, and the one that can only fail in the SAFE direction:
  // a deadline that passes after the last page truncated nothing. Completion is
  // checked first, the deadline second. Swap that order and complete reads get
  // marked truncated, the sweep reads a complete "no match" as UNKNOWN, and the
  // automatic release quietly stops — which is exactly why nothing would go red.
  it('a deadline that passes after the last page truncated nothing', async () => {
    const start = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => start + clockOffset)
    // The second page is the last one, and answering it takes the clock past the
    // deadline: finished before out of time.
    mockFetch([LOGIN_OK, page(1, 2, 101), { ...page(2, 2, 102), advanceMs: 40_000 }])
    const { readUnlockRecords } = await load()

    const out = await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: start + 30_000 })

    expect(out.records.map((r) => r.recordId)).toEqual([101, 102])
    expect(out.truncated).toBe(false)
    expect(out.pagesRead).toBe(2)
  })

  // The gate is "does a WHOLE request still fit", because a page that starts is
  // never cut off: 15 seconds of it may still be ahead.
  it('starts another page only while a full request still fits before the deadline', async () => {
    let served = 0
    const start = Date.now()
    // Only a record page moves the clock — the login is not what a budget is
    // spent on, and counting it would make this test measure the wrong call.
    vi.spyOn(Date, 'now').mockImplementation(() => start + served * 10_000)
    mockFetch([LOGIN_OK, page(1, 4, 101), page(2, 4, 102)], (path) => {
      if (path.endsWith('/v3/lockRecord/list')) served += 1
    })
    const { readUnlockRecords } = await load()

    // After page 1: 10s gone, 15s still fits inside 25s. After page 2: 20s gone,
    // and 20 + 15 > 25, so the third page is never started.
    const out = await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: start + 25_000 })

    expect(out.records.map((r) => r.recordId)).toEqual([101, 102])
    expect(out.truncated).toBe(true)
    expect(out.pagesRead).toBe(2)
    expect(recordCalls()).toHaveLength(2)
  })

  // A timeout caused by our own budget must not reach the screen as a 502: a
  // tight budget would turn a healthy sync into an error. The case this exists
  // for is the in-page auth tail — page 2 starts with a whole request's room to
  // spare, then errcode 10003 makes it login and resend, and THAT is what runs
  // past the deadline. Each leg below takes its full 15 seconds, which is the
  // 45-second tail the ruling accepts rather than cuts.
  it('a timeout past the deadline becomes truncation, not an error', async () => {
    const start = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => start + clockOffset)
    mockFetch([
      LOGIN_OK,
      page(1, 4, 101),
      { errcode: 10003, errmsg: 'invalid token', advanceMs: 15_000 },
      { ...LOGIN_OK, advanceMs: 15_000 },
      { timeout: true, advanceMs: 15_000 },
    ])
    const { readUnlockRecords } = await load()

    // 40s of budget: page 2 is allowed to start (0 + 15 ≤ 40), and the tail ends
    // at 45s — past the deadline, so the wait was ours.
    const out = await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: start + 40_000 })

    expect(out.truncated).toBe(true)
    expect(out.records.map((r) => r.recordId)).toEqual([101])
    expect(out.pagesRead).toBe(1)
  })

  // The other half of the same rule, and the one that keeps R30 intact: with
  // budget to spare, a timeout is TTLock failing and must stay an error.
  it('a timeout with budget left is still an error', async () => {
    mockFetch([LOGIN_OK, { timeout: true }])
    const { readUnlockRecords } = await load()

    await expect(
      readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: Date.now() + 600_000 })
    ).rejects.toMatchObject({ errmsg: 'timeout' })
  })

  // R30 at the sharpest point: once a budget timeout reads as truncation, a total
  // outage looks exactly like "unknown" — every request fails, the deadline is
  // past, and nothing was read. Safe for the release (unknown is never "did not
  // collect"), but it must not vanish from the screen. pagesRead is what tells
  // the two apart, and the route turns this one back into a warning.
  it('a total outage truncates with pagesRead 0 — a different animal', async () => {
    const start = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => start + 60_000)
    mockFetch([LOGIN_OK, { timeout: true }])
    const { readUnlockRecords } = await load()

    const out = await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: start + 1 })

    expect(out.truncated).toBe(true)
    expect(out.pagesRead).toBe(0)
    expect(out.records).toEqual([])
  })

  // R38/R54 — the default path does no deadline arithmetic at all, which is also
  // what keeps TICKET-046A's 46 assertions free of a clock.
  it('without a deadline the walk ignores the clock entirely', async () => {
    const start = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => start + 10 * 60_000)
    mockFetch([LOGIN_OK, page(1, 2, 101), page(2, 2, 102)])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })

    expect(records.map((r) => r.recordId)).toEqual([101, 102])
  })

  // R53c — the auth chain's LENGTH, counted against the real client rather than
  // asserted from a comment. It is five because accessTokenFor tries refresh and
  // its catch falls through to a full login, and callV3 then logs in and resends
  // on an auth errcode: refresh → login → send → login → send.
  //
  // This 5 is NOT MAX_RECORD_PAGES. The two are equal today by coincidence, which
  // is exactly why the chain has its own name: a reader who "fixes" one to the
  // other would make every budget follow the page cap instead of the auth chain,
  // and nothing would go red.
  it('one call is MAX_AUTH_CHAIN_FETCHES requests in the worst case', async () => {
    const { readUnlockRecords, MAX_AUTH_CHAIN_FETCHES, MAX_RECORD_PAGES } = await load()
    // A short-lived token, so the next call takes the refresh path.
    mockFetch([
      { ...LOGIN_OK, expires_in: 3600 },
      page(1, 1, 101),
      // The chain under test, in order:
      { errcode: 10011, errmsg: 'invalid refresh token' }, // refresh fails
      { ...LOGIN_OK, expires_in: 3600 }, //                   full login
      { errcode: 10003, errmsg: 'invalid token' }, //          send, answered with an auth errcode
      { ...LOGIN_OK, expires_in: 3600 }, //                    login again
      page(1, 1, 102), //                                      resend
    ])

    await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: Date.now() + 600_000 })
    calls.length = 0
    await readUnlockRecords({ lockId: LOCK_ID, since: SINCE, deadlineAt: Date.now() + 600_000 })

    expect(calls).toHaveLength(MAX_AUTH_CHAIN_FETCHES)
    // Stated as a fact, so the coincidence is on the record and not relied upon.
    expect(MAX_AUTH_CHAIN_FETCHES).toBe(MAX_RECORD_PAGES)
  })

  it('exports the two constants a caller needs to size its own budget (R52)', async () => {
    const { REQUEST_TIMEOUT_MS, MAX_RECORD_PAGES } = await load()
    expect(REQUEST_TIMEOUT_MS).toBe(15_000)
    expect(MAX_RECORD_PAGES).toBe(5)
  })
})
