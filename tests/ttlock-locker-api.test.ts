// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'

// TICKET-046A — the locker half of lib/ttlock.ts: deletePasscode and
// listUnlockRecords. Every shape asserted here was read on the document-pages
// rendering (https://euopen.ttlock.com/document-pages/en/cloud/...), which names
// https://euapi.ttlock.com — the host we actually call — and NOT on the
// /doc/api/v3 rendering, which names api.sciener.com and which the pilot already
// rejected (CONTRACT §0, lib/ttlock.ts header):
//   POST /v3/keyboardPwd/delete — "ContentType: application/x-www-form-urlencoded";
//     clientId, accessToken, lockId, keyboardPwdId (Int), deleteType (Int, marked
//     required on the EU page), date. deleteType 1 = "App via Bluetooth" and is the
//     default; 2 = via WiFi gateway, "callable directly for a WiFi lock or a lock
//     connected to a gateway" — ours.
//   GET  /v3/lockRecord/list — query string; lockId, startDate/endDate (Long,
//     "timestamp in millisecond"), pageNo (from 1), pageSize (max 200), recordType
//     (filter; 4 = "unlock by passcode"). A record carries recordId (Long), lockId,
//     recordTypeFromLock, recordType, success (0 = No, 1 = Yes), username,
//     keyboardPwd ("Passcode, card number or fingerprint number"), lockDate
//     ("Operate time on the lock, timestamp in millisecond") and serverDate
//     (upload time, ms).
// The helpers below — mockFetch, load, abortLike, loggedText, spyOnConsole — are
// copied from tests/ttlock-client.test.ts, the pilot's own suite, so that file
// stays untouched by this ticket.

const ENV = {
  TTLOCK_CLIENT_ID: 'cid-123',
  TTLOCK_CLIENT_SECRET: 'super-secret-value',
  TTLOCK_USERNAME: 'badfos2002@gmail.com',
  TTLOCK_PASSWORD: 'PlainAppPassword!42',
}
const MD5 = crypto.createHash('md5').update(ENV.TTLOCK_PASSWORD).digest('hex')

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

describe('deletePasscode', () => {
  // Deliberately different numbers: a swapped argument or a lockId sent as the
  // passcode id would still pass if both were the same value.
  const LOCK_ID = 532323
  const PASSCODE_ID = 10236

  it('POSTs form-encoded to /v3/keyboardPwd/delete with lockId and keyboardPwdId', async () => {
    const fn = mockFetch([LOGIN_OK, { errcode: 0, errmsg: 'none' }])
    const { deletePasscode } = await load()

    await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID })

    expect(calls).toHaveLength(2)
    expect(calls[1].url).toBe('https://euapi.ttlock.com/v3/keyboardPwd/delete')
    expect(calls[1].method).toBe('POST')
    expect(calls[1].params.get('clientId')).toBe(ENV.TTLOCK_CLIENT_ID)
    expect(calls[1].params.get('accessToken')).toBe('tok-1')
    expect(calls[1].params.get('lockId')).toBe(String(LOCK_ID))
    // The doc's name for the passcode is keyboardPwdId; our own parameter name
    // must not leak into the wire format.
    expect(calls[1].params.get('keyboardPwdId')).toBe(String(PASSCODE_ID))
    expect(calls[1].params.has('passcodeId')).toBe(false)
    expect(Number(calls[1].params.get('date'))).toBeGreaterThan(1_700_000_000_000)

    // "ContentType: application/x-www-form-urlencoded" — stated on the page.
    const headers = new Headers((fn.mock.calls[1][1] as RequestInit).headers)
    expect(headers.get('content-type')).toContain('application/x-www-form-urlencoded')
  })

  // The whole difference between deleting at the lock and doing nothing: the
  // page's default is 1 (delete via Bluetooth first), which for a gateway lock
  // would answer errcode 0 and leave the code alive.
  it('always sends deleteType=2 — via the gateway, never the Bluetooth default', async () => {
    mockFetch([LOGIN_OK, { errcode: 0, errmsg: 'none' }])
    const { deletePasscode } = await load()

    await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID })

    expect(calls[1].params.get('deleteType')).toBe('2')
  })

  it('resolves to undefined on an errcode-0 answer — that is the whole success signal', async () => {
    mockFetch([LOGIN_OK, { errcode: 0, errmsg: 'none' }])
    const { deletePasscode } = await load()

    await expect(deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID })).resolves.toBeUndefined()
  })

  it('a non-zero errcode becomes TTLockError carrying that errcode', async () => {
    // -3 / -1003 and not 10003/10004/10011: an auth errcode would send callV3
    // down its re-login path and this test would be counting a different story.
    mockFetch([LOGIN_OK, { errcode: -3, errmsg: 'Invalid Parameter' }])
    const { deletePasscode, TTLockError } = await load()

    const err = await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(-3)
    expect(err.errmsg).toBe('Invalid Parameter')
  })

  it('a non-JSON 200 becomes TTLockError(200, non_json_response), not a silent success', async () => {
    // TICKET-036 F1: a CDN challenge page used to parse into {} → errcode 0, so a
    // dead API looked exactly like a deleted code.
    mockFetch([LOGIN_OK, { raw: '<html><body>Just a moment…</body></html>' }])
    const { deletePasscode, TTLockError } = await load()

    const err = await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(200)
    expect(err.errmsg).toBe('non_json_response')
  })

  it('a timeout becomes TTLockError(0, timeout)', async () => {
    mockFetch([LOGIN_OK, { reject: abortLike('TimeoutError') }])
    const { deletePasscode, TTLockError } = await load()

    const err = await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(0)
    expect(err.errmsg).toBe('timeout')
  })

  it('logs nothing — not the secrets, not the token, not the passcode id', async () => {
    const spies = spyOnConsole()
    mockFetch([LOGIN_OK, { errcode: 0, errmsg: 'none' }])
    const { deletePasscode } = await load()

    await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID })

    const logged = loggedText(spies)
    for (const secret of [ENV.TTLOCK_CLIENT_SECRET, ENV.TTLOCK_PASSWORD, MD5, 'tok-1', 'ref-1']) {
      expect(logged).not.toContain(secret)
    }
    expect(logged).toBe('')
  })
})
