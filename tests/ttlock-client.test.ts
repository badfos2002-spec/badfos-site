// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'

// TICKET-035 — TTLock pilot client (lib/ttlock.ts). Every API shape asserted here
// was verified against the EU portal docs (https://euopen.ttlock.com/document-pages/en/cloud/...)
// before this file was written:
//   POST https://euapi.ttlock.com/oauth2/token — form-urlencoded; password is
//     "32 chars, low case, md5 encrypted"; response access_token/refresh_token/uid/expires_in.
//   refresh: same endpoint with grant_type=refresh_token (+clientId/clientSecret/refresh_token),
//     no username/password.
//   GET  https://euapi.ttlock.com/v3/lock/list — clientId/accessToken/pageNo/pageSize/date;
//     list[] carries lockId, lockName, lockAlias, lockMac, electricQuantity ("Lock battery percentage").
//   POST https://euapi.ttlock.com/v3/keyboardPwd/get — "can be obtained without having a gateway";
//     startDate required, endDate optional. Types: 1 = One-time ("only valid for once within
//     6 hours from the Start Time"), 3 = Period ("must be used at least once within 24 Hours
//     after the Start Time, Or it will be invalidated").
// keyboardPwdVersion is deliberately NOT sent: the EU portal's parameter table omits it
// (only the non-portal /doc/api/v3 rendering lists it).
// The {errcode,errmsg} envelope is NOT stated in any doc page we could reach, so the client
// treats a non-zero errcode in the body OR a non-ok HTTP status as an error.

const ENV = {
  TTLOCK_CLIENT_ID: 'cid-123',
  TTLOCK_CLIENT_SECRET: 'super-secret-value',
  TTLOCK_USERNAME: 'badfos2002@gmail.com',
  TTLOCK_PASSWORD: 'PlainAppPassword!42',
}
const MD5 = crypto.createHash('md5').update(ENV.TTLOCK_PASSWORD).digest('hex')
const HOUR = 3600 * 1000

let savedEnv: NodeJS.ProcessEnv

/** Every fetch the client made: { url, method, params } with the body/query already parsed. */
type Call = { url: string; method: string; params: URLSearchParams }
let calls: Call[]

function body(init: RequestInit | undefined): URLSearchParams {
  const b = init?.body
  if (!b) return new URLSearchParams()
  return new URLSearchParams(typeof b === 'string' ? b : String(b))
}

/**
 * Queue of responses; each fetch shifts one. A response may be a plain object
 * (HTTP 200), {status,json}, {status,raw} — a body that is NOT JSON, which is how
 * a CDN challenge page or an empty 200 is reproduced — or {reject}, a fetch that
 * fails at the network level (an abort).
 */
function mockFetch(
  queue: Array<
    | Record<string, unknown>
    | { status: number; json: unknown }
    | { status?: number; raw: string }
    | { reject: unknown }
  >
) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const next = queue.shift()
    if (!next) throw new Error(`unexpected extra fetch to ${url}`)
    const u = new URL(String(url))
    calls.push({
      url: u.origin + u.pathname,
      method: (init?.method ?? 'GET').toUpperCase(),
      // GET carries its params in the query string, POST in the form body.
      params: init?.body ? body(init) : u.searchParams,
    })
    if ('reject' in next) throw next.reject
    const status = typeof next.status === 'number' ? next.status : 200
    if ('raw' in next) return new Response(String(next.raw), { status })
    const payload = 'json' in next ? next.json : next
    return new Response(JSON.stringify(payload), { status })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

/** An abort as the runtime delivers it: a named error, not a subclass we can import. */
function abortLike(name: 'AbortError' | 'TimeoutError'): Error {
  const err = new Error('The operation was aborted')
  err.name = name
  return err
}

const LOGIN_OK = { access_token: 'tok-1', refresh_token: 'ref-1', uid: 2340, expires_in: 7776000 }

type Spy = { mock: { calls: unknown[][] } }

/**
 * Everything the code handed to console.*, flattened to one string.
 * An Error must be unwrapped explicitly: JSON.stringify(new Error('secret')) is
 * '{}', so a console.error(err) carrying a secret in its message would slip past
 * a stringify-only joiner and the leak test would pass while leaking.
 */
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

async function load() {
  vi.resetModules()
  return await import('@/lib/ttlock')
}

beforeEach(() => {
  savedEnv = { ...process.env }
  Object.assign(process.env, ENV)
  delete process.env.TTLOCK_API_BASE
  calls = []
})
afterEach(() => {
  process.env = savedEnv
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('getAccessToken — token request', () => {
  it('posts form-encoded to /oauth2/token with the four fields and a lowercase 32-char md5 password', async () => {
    mockFetch([LOGIN_OK])
    const { getAccessToken } = await load()

    expect(await getAccessToken()).toBe('tok-1')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://euapi.ttlock.com/oauth2/token')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].params.get('clientId')).toBe(ENV.TTLOCK_CLIENT_ID)
    expect(calls[0].params.get('clientSecret')).toBe(ENV.TTLOCK_CLIENT_SECRET)
    expect(calls[0].params.get('username')).toBe(ENV.TTLOCK_USERNAME)
    // The doc: "32 chars, low case, md5 encrypted" — never the plain password.
    expect(calls[0].params.get('password')).toBe(MD5)
    expect(calls[0].params.get('password')).toMatch(/^[0-9a-f]{32}$/)
    expect(calls[0].params.get('password')).not.toBe(ENV.TTLOCK_PASSWORD)
  })

  it('sends the request form-encoded (content-type), not as JSON', async () => {
    const fn = mockFetch([LOGIN_OK])
    const { getAccessToken } = await load()
    await getAccessToken()

    const init = fn.mock.calls[0][1] as RequestInit
    const headers = new Headers(init.headers)
    expect(headers.get('content-type')).toContain('application/x-www-form-urlencoded')
  })

  it('caches the token: two calls, one fetch', async () => {
    mockFetch([LOGIN_OK])
    const { getAccessToken } = await load()

    expect(await getAccessToken()).toBe('tok-1')
    expect(await getAccessToken()).toBe('tok-1')
    expect(calls).toHaveLength(1)
  })

  it('refreshes with grant_type=refresh_token and no username/password when under a day remains', async () => {
    // expires_in = 1 hour → the next call is inside the "less than a day left" window.
    mockFetch([
      { ...LOGIN_OK, expires_in: 3600 },
      { access_token: 'tok-2', refresh_token: 'ref-2', expires_in: 7776000 },
    ])
    const { getAccessToken } = await load()

    expect(await getAccessToken()).toBe('tok-1')
    expect(await getAccessToken()).toBe('tok-2')

    expect(calls).toHaveLength(2)
    expect(calls[1].url).toBe('https://euapi.ttlock.com/oauth2/token')
    expect(calls[1].method).toBe('POST')
    expect(calls[1].params.get('grant_type')).toBe('refresh_token')
    expect(calls[1].params.get('refresh_token')).toBe('ref-1')
    expect(calls[1].params.get('clientId')).toBe(ENV.TTLOCK_CLIENT_ID)
    expect(calls[1].params.get('clientSecret')).toBe(ENV.TTLOCK_CLIENT_SECRET)
    expect(calls[1].params.has('username')).toBe(false)
    expect(calls[1].params.has('password')).toBe(false)
  })

  it('stores the new refresh_token returned by the refresh call', async () => {
    mockFetch([
      { ...LOGIN_OK, expires_in: 3600 },
      { access_token: 'tok-2', refresh_token: 'ref-2', expires_in: 3600 },
      { access_token: 'tok-3', refresh_token: 'ref-3', expires_in: 7776000 },
    ])
    const { getAccessToken } = await load()

    await getAccessToken()
    await getAccessToken()
    expect(await getAccessToken()).toBe('tok-3')
    expect(calls[2].params.get('refresh_token')).toBe('ref-2')
  })

  it('falls back to one full password login when the refresh call itself fails', async () => {
    // A dead refresh token must not strand a warm instance: it would keep
    // retrying the same doomed refresh while the owner stands at the locker.
    mockFetch([
      { ...LOGIN_OK, expires_in: 3600 },
      { errcode: 10011, errmsg: 'invalid refresh_token' },
      { ...LOGIN_OK, access_token: 'tok-fresh' },
    ])
    const { getAccessToken } = await load()

    await getAccessToken()
    expect(await getAccessToken()).toBe('tok-fresh')

    expect(calls).toHaveLength(3)
    expect(calls[1].params.get('grant_type')).toBe('refresh_token')
    expect(calls[2].params.get('password')).toBe(MD5)
    expect(calls[2].params.has('grant_type')).toBe(false)
  })

  it('throws without looping when the fallback login also fails', async () => {
    mockFetch([
      { ...LOGIN_OK, expires_in: 3600 },
      { errcode: 10011, errmsg: 'invalid refresh_token' },
      { errcode: 10001, errmsg: 'invalid client, wrong client_id or client_secret' },
    ])
    const { getAccessToken, TTLockError } = await load()

    await getAccessToken()
    const err = await getAccessToken().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(10001)
    expect(calls).toHaveLength(3)
  })

  it('honours the TTLOCK_API_BASE override', async () => {
    process.env.TTLOCK_API_BASE = 'https://api.sciener.com'
    mockFetch([LOGIN_OK])
    const { getAccessToken } = await load()
    await getAccessToken()
    expect(calls[0].url).toBe('https://api.sciener.com/oauth2/token')
  })
})

describe('env is read at call time', () => {
  it.each(Object.keys(ENV))('throws ttlock_not_configured when %s is missing', async (key) => {
    delete process.env[key]
    mockFetch([LOGIN_OK])
    const { getAccessToken } = await load()
    await expect(getAccessToken()).rejects.toThrow('ttlock_not_configured')
    expect(calls).toHaveLength(0)
  })

  it('works when the env arrives after import (call time, not import time)', async () => {
    for (const key of Object.keys(ENV)) delete process.env[key]
    mockFetch([LOGIN_OK])
    const { getAccessToken } = await load()

    await expect(getAccessToken()).rejects.toThrow('ttlock_not_configured')
    Object.assign(process.env, ENV)
    expect(await getAccessToken()).toBe('tok-1')
  })
})

describe('listLocks', () => {
  const LIST = {
    list: [
      {
        lockId: 532323,
        lockName: 'YS1003_c18c9c',
        lockAlias: 'מנעול לוקר 1',
        lockMac: 'C5:40:E0:9C:8C:C1',
        electricQuantity: 55,
        featureValue: '3F0421C4F5F3',
        hasGateway: 0,
      },
    ],
    pageNo: 1,
    pageSize: 100,
    pages: 1,
    total: 1,
  }

  it('GETs /v3/lock/list with clientId, accessToken, pageNo, pageSize and date', async () => {
    mockFetch([LOGIN_OK, LIST])
    const { listLocks } = await load()
    await listLocks()

    expect(calls[1].url).toBe('https://euapi.ttlock.com/v3/lock/list')
    expect(calls[1].method).toBe('GET')
    expect(calls[1].params.get('clientId')).toBe(ENV.TTLOCK_CLIENT_ID)
    expect(calls[1].params.get('accessToken')).toBe('tok-1')
    expect(calls[1].params.get('pageNo')).toBe('1')
    expect(calls[1].params.get('pageSize')).toBe('100')
    expect(Number(calls[1].params.get('date'))).toBeGreaterThan(1_700_000_000_000)
  })

  it('maps lockAlias/electricQuantity/lockMac onto name/battery/mac', async () => {
    mockFetch([LOGIN_OK, LIST])
    const { listLocks } = await load()

    expect(await listLocks()).toEqual([
      { lockId: 532323, name: 'מנעול לוקר 1', battery: 55, mac: 'C5:40:E0:9C:8C:C1' },
    ])
  })

  it('falls back to lockName when the lock has no alias', async () => {
    mockFetch([LOGIN_OK, { list: [{ lockId: 7, lockName: 'YS1003_c18c9c', lockAlias: '', electricQuantity: 90, lockMac: 'AA' }] }])
    const { listLocks } = await load()

    expect((await listLocks())[0].name).toBe('YS1003_c18c9c')
  })

  it('returns an empty array when the account has no locks yet', async () => {
    mockFetch([LOGIN_OK, { list: [], total: 0 }])
    const { listLocks } = await load()
    expect(await listLocks()).toEqual([])
  })

  // TICKET-036 F3 and the lockId guard.
  it('a valid errcode-0 body with no list at all still returns [] (unchanged)', async () => {
    mockFetch([LOGIN_OK, { errcode: 0 }])
    const { listLocks } = await load()
    expect(await listLocks()).toEqual([])
  })

  it('drops a lock whose lockId is not a finite number, and keeps a numeric string id', async () => {
    mockFetch([
      LOGIN_OK,
      {
        list: [
          { lockId: 'abc', lockAlias: 'לא מספר', electricQuantity: 50, lockMac: 'A' },
          { lockAlias: 'בלי מזהה', electricQuantity: 50, lockMac: 'B' },
          // null and '' coerce to 0 through Number() — a lock keyed 0 would render a
          // card the owner could click, so these must be dropped, not turned into 0.
          { lockId: null, lockAlias: 'מזהה null', electricQuantity: 50, lockMac: 'C' },
          { lockId: '', lockAlias: 'מזהה ריק', electricQuantity: 50, lockMac: 'D' },
          { lockId: '11', lockAlias: 'מזהה כמחרוזת', electricQuantity: '90', lockMac: 'AA' },
        ],
      },
    ])
    const { listLocks } = await load()

    expect(await listLocks()).toEqual([
      { lockId: 11, name: 'מזהה כמחרוזת', battery: 90, mac: 'AA' },
    ])
  })

  it('battery is null — never NaN and never a fake 0 — when electricQuantity is missing or not numeric', async () => {
    mockFetch([
      LOGIN_OK,
      {
        list: [
          { lockId: 1, lockAlias: 'חסר', lockMac: 'A' },
          { lockId: 2, lockAlias: 'null', electricQuantity: null, lockMac: 'B' },
          { lockId: 3, lockAlias: 'ריק', electricQuantity: '', lockMac: 'C' },
          { lockId: 4, lockAlias: 'טקסט', electricQuantity: 'full', lockMac: 'D' },
          { lockId: 5, lockAlias: 'אפס', electricQuantity: 0, lockMac: 'E' },
        ],
      },
    ])
    const { listLocks } = await load()

    expect((await listLocks()).map((lock) => lock.battery)).toEqual([null, null, null, null, 0])
  })
})

describe('createPasscode', () => {
  const PASSCODE_OK = { keyboardPwd: '0563456', keyboardPwdId: 10236 }

  it('period: keyboardPwdType=3 and endDate − startDate = hours·3600·1000', async () => {
    mockFetch([LOGIN_OK, PASSCODE_OK])
    const { createPasscode } = await load()

    const res = await createPasscode({ lockId: 532323, type: 'period', hours: 72, name: 'order-1600' })

    expect(calls[1].url).toBe('https://euapi.ttlock.com/v3/keyboardPwd/get')
    expect(calls[1].method).toBe('POST')
    expect(calls[1].params.get('keyboardPwdType')).toBe('3')
    expect(calls[1].params.get('lockId')).toBe('532323')
    expect(calls[1].params.get('keyboardPwdName')).toBe('order-1600')
    expect(calls[1].params.get('accessToken')).toBe('tok-1')
    expect(calls[1].params.get('clientId')).toBe(ENV.TTLOCK_CLIENT_ID)

    const startDate = Number(calls[1].params.get('startDate'))
    const endDate = Number(calls[1].params.get('endDate'))
    // Anchor the start to now as well — a difference alone would accept startDate=0.
    expect(startDate).toBeGreaterThan(1_700_000_000_000)
    expect(endDate - startDate).toBe(72 * HOUR)
    expect(res).toEqual({ id: 10236, code: '0563456', start: startDate, end: endDate })
  })

  it('never sends keyboardPwdVersion — the EU portal parameter table omits it', async () => {
    mockFetch([LOGIN_OK, PASSCODE_OK])
    const { createPasscode } = await load()
    await createPasscode({ lockId: 1, type: 'period', hours: 1 })

    expect(calls[1].params.has('keyboardPwdVersion')).toBe(false)
  })

  it('one_time: keyboardPwdType=1, startDate sent, endDate key absent from the body', async () => {
    mockFetch([LOGIN_OK, PASSCODE_OK])
    const { createPasscode } = await load()

    const res = await createPasscode({ lockId: 532323, type: 'one_time', hours: 72 })

    expect(calls[1].params.get('keyboardPwdType')).toBe('1')
    expect(Number(calls[1].params.get('startDate'))).toBeGreaterThan(1_700_000_000_000)
    // The doc fixes the window for type 1 ("valid for once within 6 hours from the
    // Start Time"), so we must not invent an endDate — the key is absent, not empty.
    expect(calls[1].params.has('endDate')).toBe(false)
    // ...but the returned window is uniform, using the doc's 6 hours.
    expect(res.end - res.start).toBe(6 * HOUR)
    expect(res).toMatchObject({ id: 10236, code: '0563456' })
  })

  it('one_time ignores the hours argument entirely', async () => {
    mockFetch([LOGIN_OK, PASSCODE_OK])
    const { createPasscode } = await load()

    const res = await createPasscode({ lockId: 1, type: 'one_time', hours: 168 })
    expect(res.end - res.start).toBe(6 * HOUR)
    expect(calls[1].params.has('endDate')).toBe(false)
  })

  it('sends a date param and omits keyboardPwdName when no name was given', async () => {
    mockFetch([LOGIN_OK, PASSCODE_OK])
    const { createPasscode } = await load()
    await createPasscode({ lockId: 1, type: 'period', hours: 1 })

    expect(Number(calls[1].params.get('date'))).toBeGreaterThan(1_700_000_000_000)
    expect(calls[1].params.has('keyboardPwdName')).toBe(false)
  })

  // TICKET-036 F2 — an errcode-0 answer without a usable code must not become
  // { id: NaN, code: '' }: the page would print an empty code box with a window.
  it.each([
    ['keyboardPwd is missing entirely', { errcode: 0 }],
    ['keyboardPwd is an empty string', { keyboardPwd: '', keyboardPwdId: 10236 }],
    // A blank code renders as a visually empty box with «תקף 72 שעות» — the exact
    // F2 screenshot this ticket exists to kill. A space is not a digit.
    ['keyboardPwd is only whitespace', { keyboardPwd: '   ', keyboardPwdId: 10236 }],
    ['keyboardPwd is a newline', { keyboardPwd: '\n', keyboardPwdId: 10236 }],
    // A JSON number has already lost any leading zero: stringifying 563456 would
    // show a code that does not open the lock — a false success, worse than none.
    // To reverse: String(body.keyboardPwd) here and drop this row.
    ['keyboardPwd is not a string', { keyboardPwd: 563456, keyboardPwdId: 10236 }],
    ['keyboardPwdId is missing', { keyboardPwd: '0563456' }],
    ['keyboardPwdId is not a number', { keyboardPwd: '0563456', keyboardPwdId: 'x' }],
    ['keyboardPwdId is null (which Number() would turn into 0)', { keyboardPwd: '0563456', keyboardPwdId: null }],
  ])('rejects with malformed_passcode_response when %s', async (_label, payload) => {
    mockFetch([LOGIN_OK, payload])
    const { createPasscode, TTLockError } = await load()

    const err = await createPasscode({ lockId: 1, type: 'period', hours: 2 }).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(0)
    expect(err.errmsg).toBe('malformed_passcode_response')
  })

  it('accepts a numeric-string keyboardPwdId and keeps the code exactly as sent', async () => {
    mockFetch([LOGIN_OK, { keyboardPwd: '0563456', keyboardPwdId: '10236' }])
    const { createPasscode } = await load()

    const res = await createPasscode({ lockId: 1, type: 'period', hours: 2 })
    expect(res).toMatchObject({ id: 10236, code: '0563456' })
  })
})

describe('TICKET-036 F1 — a body that is not JSON is a failure, whatever the status', () => {
  const CHALLENGE = '<html><body>Just a moment…</body></html>'

  it.each([
    ['an HTML challenge page on a 200', { status: 200, raw: CHALLENGE }],
    ['an empty 200 body', { status: 200, raw: '' }],
    ['a bare null body on a 200', { status: 200, raw: 'null' }],
  ])('listLocks rejects on %s instead of reporting "no locks"', async (_label, response) => {
    mockFetch([LOGIN_OK, response])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(200)
    expect(err.errmsg).toBe('non_json_response')
  })

  it.each([
    ['an HTML challenge page on a 200', { status: 200, raw: CHALLENGE }],
    ['an empty 200 body', { status: 200, raw: '' }],
  ])('createPasscode rejects on %s', async (_label, response) => {
    mockFetch([LOGIN_OK, response])
    const { createPasscode, TTLockError } = await load()

    const err = await createPasscode({ lockId: 1, type: 'period', hours: 2 }).then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errmsg).toBe('non_json_response')
  })

  it('reports non_json_response on a non-ok status too, with the status as the errcode', async () => {
    mockFetch([LOGIN_OK, { status: 502, raw: 'bad gateway' }])
    const { listLocks } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err.errcode).toBe(502)
    expect(err.errmsg).toBe('non_json_response')
  })

  it('a non-JSON token response is not a successful login', async () => {
    mockFetch([{ status: 200, raw: CHALLENGE }])
    const { getAccessToken, TTLockError } = await load()

    const err = await getAccessToken().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errmsg).toBe('non_json_response')
  })

  it('puts no body text into the thrown message or a log line', async () => {
    const spies = spyOnConsole()
    mockFetch([LOGIN_OK, { status: 200, raw: `<html>${ENV.TTLOCK_CLIENT_SECRET} ${MD5}</html>` }])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    // Without this the test passes on err === null — a call that never threw has
    // an empty message, which is "clean" for all the wrong reasons.
    expect(err).toBeInstanceOf(TTLockError)
    const text = `${err?.message ?? ''} ${err?.stack ?? ''} ${loggedText(spies)}`
    expect(text).not.toContain(ENV.TTLOCK_CLIENT_SECRET)
    expect(text).not.toContain(MD5)
    expect(text).not.toContain('<html>')
  })
})

describe('TICKET-036 — a request that never answers becomes a timeout', () => {
  it.each(['AbortError', 'TimeoutError'] as const)(
    'maps a fetch rejected with %s to TTLockError(0, "timeout")',
    async (name) => {
      mockFetch([LOGIN_OK, { reject: abortLike(name) }])
      const { listLocks, TTLockError } = await load()

      const err = await listLocks().then(() => null, (e) => e)
      expect(err).toBeInstanceOf(TTLockError)
      expect(err.errcode).toBe(0)
      expect(err.errmsg).toBe('timeout')
    }
  )

  it('maps a timeout on the token request itself, not just on the v3 call', async () => {
    mockFetch([{ reject: abortLike('TimeoutError') }])
    const { getAccessToken, TTLockError } = await load()

    const err = await getAccessToken().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errmsg).toBe('timeout')
  })

  it('maps a timeout on the POST passcode call', async () => {
    mockFetch([LOGIN_OK, { reject: abortLike('TimeoutError') }])
    const { createPasscode } = await load()

    const err = await createPasscode({ lockId: 1, type: 'period', hours: 2 }).then(() => null, (e) => e)
    expect(err.errmsg).toBe('timeout')
  })

  it('attaches an AbortSignal to every fetch — the token POST and the GET', async () => {
    const fn = mockFetch([LOGIN_OK, { list: [] }])
    const { listLocks } = await load()
    await listLocks()

    expect(fn.mock.calls).toHaveLength(2)
    for (const [, init] of fn.mock.calls) {
      expect((init as RequestInit | undefined)?.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it('attaches an AbortSignal to the passcode POST as well', async () => {
    const fn = mockFetch([LOGIN_OK, { keyboardPwd: '0563456', keyboardPwdId: 1 }])
    const { createPasscode } = await load()
    await createPasscode({ lockId: 1, type: 'period', hours: 2 })

    expect((fn.mock.calls[1][1] as RequestInit).signal).toBeInstanceOf(AbortSignal)
  })

  it('leaves a non-abort network failure as it is — a 500, not a false timeout', async () => {
    mockFetch([LOGIN_OK, { reject: new TypeError('fetch failed') }])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err).not.toBeInstanceOf(TTLockError)
    expect(err).toBeInstanceOf(TypeError)
  })
})

describe('errors', () => {
  it('a non-zero errcode in a 200 body becomes TTLockError with code and message', async () => {
    mockFetch([LOGIN_OK, { errcode: -1003, errmsg: 'Lock does not exist' }])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(-1003)
    expect(err.errmsg).toBe('Lock does not exist')
    expect(err.message).toContain('Lock does not exist')
  })

  it('an errcode in a NON-ok body wins over the HTTP status', async () => {
    // Checking res.ok first would throw "HTTP 400" and lose the real reason.
    mockFetch([LOGIN_OK, { status: 400, json: { errcode: -3, errmsg: 'Invalid Parameter' } }])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(-3)
    expect(err.errmsg).toBe('Invalid Parameter')
    expect(err.message).not.toContain('HTTP 400')
  })

  it('an auth errcode in a NON-ok body still triggers the single re-login', async () => {
    mockFetch([
      LOGIN_OK,
      { status: 400, json: { errcode: 10003, errmsg: 'token does not exist' } },
      { ...LOGIN_OK, access_token: 'tok-fresh' },
      { list: [] },
    ])
    const { listLocks } = await load()

    expect(await listLocks()).toEqual([])
    expect(calls).toHaveLength(4)
    expect(calls[2].params.get('password')).toBe(MD5)
  })

  it('a non-ok HTTP status with no errcode becomes TTLockError without echoing the body', async () => {
    mockFetch([LOGIN_OK, { status: 500, json: { oops: 'secret-ish body text' } }])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(500)
    expect(err.message).toContain('500')
    expect(err.message).not.toContain('secret-ish')
  })

  it('a failed login reports the errcode as TTLockError', async () => {
    mockFetch([{ errcode: 10001, errmsg: 'invalid client, wrong client_id or client_secret' }])
    const { getAccessToken, TTLockError } = await load()

    const err = await getAccessToken().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(10001)
  })

  it.each([10003, 10004, 10011])('re-logs in once and retries the call after auth errcode %i', async (code) => {
    mockFetch([
      LOGIN_OK,
      { errcode: code, errmsg: 'token is invalide or revoked' },
      { ...LOGIN_OK, access_token: 'tok-fresh' },
      { list: [{ lockId: 9, lockAlias: 'L', lockName: 'L', electricQuantity: 10, lockMac: 'AA' }] },
    ])
    const { listLocks } = await load()

    expect(await listLocks()).toEqual([{ lockId: 9, name: 'L', battery: 10, mac: 'AA' }])
    expect(calls).toHaveLength(4)
    expect(calls[2].url).toBe('https://euapi.ttlock.com/oauth2/token')
    // A full password re-login, not a refresh.
    expect(calls[2].params.get('password')).toBe(MD5)
    expect(calls[2].params.has('grant_type')).toBe(false)
    expect(calls[3].params.get('accessToken')).toBe('tok-fresh')
  })

  it('re-logs in at most once — a second auth error throws instead of looping', async () => {
    mockFetch([
      LOGIN_OK,
      { errcode: 10004, errmsg: 'token is invalide or revoked' },
      { ...LOGIN_OK, access_token: 'tok-fresh' },
      { errcode: 10004, errmsg: 'token is invalide or revoked' },
    ])
    const { listLocks, TTLockError } = await load()

    const err = await listLocks().then(() => null, (e) => e)
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(10004)
    expect(calls).toHaveLength(4)
  })
})

describe('nothing secret or code-like reaches console.* or a thrown message', () => {
  const SECRETS = [ENV.TTLOCK_CLIENT_SECRET, ENV.TTLOCK_PASSWORD, MD5, 'tok-1', 'ref-1', '0563456']

  it('stays silent about secrets, tokens and the generated code on the happy path', async () => {
    const spies = spyOnConsole()
    mockFetch([LOGIN_OK, { keyboardPwd: '0563456', keyboardPwdId: 10236 }])
    const { createPasscode } = await load()

    await createPasscode({ lockId: 1, type: 'period', hours: 24 })

    const logged = loggedText(spies)
    for (const secret of SECRETS) expect(logged).not.toContain(secret)
  })

  it('keeps secrets out of the thrown error on a failing call', async () => {
    const spies = spyOnConsole()
    mockFetch([LOGIN_OK, { errcode: -2018, errmsg: 'Permission Denied' }])
    const { createPasscode } = await load()

    const err = await createPasscode({ lockId: 1, type: 'period', hours: 24 }).then(() => null, (e) => e)
    const text = `${err?.message ?? ''} ${err?.stack ?? ''}`
    for (const secret of SECRETS) expect(text).not.toContain(secret)

    const logged = loggedText(spies)
    for (const secret of SECRETS) expect(logged).not.toContain(secret)
  })

  it('the joiner itself catches a secret hidden inside an Error object', () => {
    // Guard for the guard: JSON.stringify(new Error(x)) is '{}', so a
    // stringify-only joiner would report a clean log for console.error(err).
    const spies = spyOnConsole()
    console.error(new Error(`leaked ${ENV.TTLOCK_CLIENT_SECRET}`))
    expect(loggedText(spies)).toContain(ENV.TTLOCK_CLIENT_SECRET)
  })
})
