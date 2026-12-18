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

describe('listUnlockRecords', () => {
  const LOCK_ID = 532323
  // A distinctive ms value: sending seconds instead would make this '1765900000'.
  const SINCE = 1_765_900_000_000

  /** One record with every field the page documents, including recordTypeFromLock. */
  const RECORD = {
    recordId: 905_142_993,
    lockId: LOCK_ID,
    recordTypeFromLock: 7,
    recordType: 4,
    success: 1,
    username: 'badfos2002@gmail.com',
    keyboardPwd: '0563456',
    lockDate: 1_766_000_000_000,
    serverDate: 1_766_000_030_000,
  }

  /**
   * The filter must be identical on every page. A paging bug that drops
   * recordType or startDate on page 2 returns more records, not fewer, so it
   * cannot be caught by looking at the result alone.
   */
  function expectRecordQuery(call: Call, pageNo: number) {
    expect(call.url).toBe('https://euapi.ttlock.com/v3/lockRecord/list')
    expect(call.method).toBe('GET')
    expect(call.params.get('lockId')).toBe(String(LOCK_ID))
    expect(call.params.get('startDate')).toBe(String(SINCE))
    expect(call.params.get('recordType')).toBe('4')
    expect(call.params.get('pageNo')).toBe(String(pageNo))
    expect(call.params.get('pageSize')).toBe('200')
    // endDate is optional: an upper bound buys nothing and a clock skew could
    // hide the very record we are looking for.
    expect(call.params.has('endDate')).toBe(false)
  }

  it('GETs /v3/lockRecord/list with startDate in ms, recordType=4, pageNo=1, pageSize=200 and no endDate', async () => {
    mockFetch([LOGIN_OK, { list: [RECORD], pageNo: 1, pageSize: 200, pages: 1, total: 1 }])
    const { listUnlockRecords } = await load()

    await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })

    expect(calls).toHaveLength(2)
    expectRecordQuery(calls[1], 1)
    // "timestamp in millisecond" — not seconds.
    expect(calls[1].params.get('startDate')).toBe('1765900000000')
    expect(calls[1].params.get('clientId')).toBe(ENV.TTLOCK_CLIENT_ID)
    expect(calls[1].params.get('accessToken')).toBe('tok-1')
  })

  it('parses every documented field of a one-page answer, lockDate and serverDate included', async () => {
    mockFetch([LOGIN_OK, { list: [RECORD], pageNo: 1, pageSize: 200, pages: 1, total: 1 }])
    const { listUnlockRecords } = await load()

    // toEqual, not toMatchObject: recordTypeFromLock is not part of UnlockRecord
    // and must not be passed through.
    expect(await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })).toEqual([
      {
        recordId: 905_142_993,
        lockId: LOCK_ID,
        recordType: 4,
        success: 1,
        username: 'badfos2002@gmail.com',
        keyboardPwd: '0563456',
        lockDate: 1_766_000_000_000,
        serverDate: 1_766_000_030_000,
      },
    ])
  })

  it('returns [] for a lock with no passcode-opens since `since`', async () => {
    mockFetch([LOGIN_OK, { list: [], pageNo: 1, pageSize: 200, pages: 0, total: 0 }])
    const { listUnlockRecords } = await load()

    expect(await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })).toEqual([])
    expect(calls).toHaveLength(2)
  })

  // R2 — the sort order of the list is documented nowhere, so stopping at page 1
  // would silently hide the newest record and only ever fail once a locker is busy.
  it('reads every page: pages=3 → three requests, pageNo 1-2-3, and all the records', async () => {
    const page = (pageNo: number, recordId: number) => ({
      list: [{ ...RECORD, recordId }],
      pageNo,
      pageSize: 200,
      pages: 3,
      total: 3,
    })
    mockFetch([LOGIN_OK, page(1, 101), page(2, 102), page(3, 103)])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })

    expect(records.map((r) => r.recordId)).toEqual([101, 102, 103])
    expect(calls).toHaveLength(4)
    expectRecordQuery(calls[1], 1)
    expectRecordQuery(calls[2], 2)
    expectRecordQuery(calls[3], 3)
  })

  it('a body with no `pages` at all is one page — no second request', async () => {
    mockFetch([LOGIN_OK, { list: [RECORD] }])
    const { listUnlockRecords } = await load()

    expect(await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })).toHaveLength(1)
    expect(calls).toHaveLength(2)
  })

  it('stops at the five-page cap without throwing when the server claims pages=99', async () => {
    const page = (pageNo: number) => ({
      list: [{ ...RECORD, recordId: 900 + pageNo }],
      pageNo,
      pageSize: 200,
      pages: 99,
      total: 19_800,
    })
    // Exactly five pages are queued: a sixth request would hit mockFetch's
    // "unexpected extra fetch" and fail this test rather than pass it quietly.
    mockFetch([LOGIN_OK, page(1), page(2), page(3), page(4), page(5)])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })

    expect(records.map((r) => r.recordId)).toEqual([901, 902, 903, 904, 905])
    expect(calls).toHaveLength(6)
    expectRecordQuery(calls[5], 5)
  })

  // Dropped exactly as listLocks drops a lock it cannot address: a record we
  // cannot key or time is not a pickup we can act on.
  it.each([
    ['recordId is missing', { recordId: undefined }],
    ['recordId is not a number', { recordId: 'x' }],
    ['recordId is null — which Number() would turn into 0', { recordId: null }],
    ['lockId is missing', { lockId: undefined }],
    ['lockId is not a number', { lockId: 'abc' }],
    ['lockDate is missing', { lockDate: undefined }],
    ['lockDate is not a number', { lockDate: '' }],
  ])('drops a record whose %s', async (_label, broken) => {
    mockFetch([LOGIN_OK, { list: [{ ...RECORD, ...broken }, { ...RECORD, recordId: 777 }], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records.map((r) => r.recordId)).toEqual([777])
  })

  it('keeps a numeric-string recordId / lockId / lockDate — a string is not a missing value', async () => {
    mockFetch([
      LOGIN_OK,
      { list: [{ ...RECORD, recordId: '905142993', lockId: '532323', lockDate: '1766000000000' }], pages: 1 },
    ])
    const { listUnlockRecords } = await load()

    expect(await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })).toMatchObject([
      { recordId: 905_142_993, lockId: 532_323, lockDate: 1_766_000_000_000 },
    ])
  })

  // -1 and never 0/1: a missing field must not be able to read as a successful
  // passcode open. success is documented "0 = No, 1 = Yes", so 0 is a real
  // failed attempt and cannot stand in for "we do not know".
  it.each([
    ['recordType', 'recordType'],
    ['success', 'success'],
  ])('keeps -1 when %s is missing — never a value that reads as a successful open', async (_l, field) => {
    const record: Record<string, unknown> = { ...RECORD }
    delete record[field]
    mockFetch([LOGIN_OK, { list: [record], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records).toHaveLength(1)
    expect(records[0][field as 'recordType' | 'success']).toBe(-1)
  })

  it('keeps recordType 4 with success 0 — a failed keypad attempt is a record, not a drop', async () => {
    mockFetch([LOGIN_OK, { list: [{ ...RECORD, success: 0 }], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records).toHaveLength(1)
    expect(records[0].success).toBe(0)
  })

  // §2 (as reworded after Q2): listUnlockRecords does NOT filter. recordType=4 is
  // a server-side filter only; the three-way match of R1 lives in §5.
  it('does not filter by recordType — a record of another type is returned as it came', async () => {
    mockFetch([LOGIN_OK, { list: [{ ...RECORD, recordType: 7 }], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records).toHaveLength(1)
    expect(records[0].recordType).toBe(7)
  })

  // R11 — the strict comparison keyboardPwd === locker.code can only ever match
  // like with like. A digits-only code delivered as a JSON number would make the
  // automatic release go silent without ever failing.
  it.each([
    ['a number, as JSON may deliver a digits-only code', 563456, '563456'],
    ['a numeric string with surrounding whitespace', '  563456  ', '563456'],
    ['missing', undefined, ''],
    ['null', null, ''],
  ])('normalises keyboardPwd to a trimmed string when it is %s', async (_label, raw, expected) => {
    mockFetch([LOGIN_OK, { list: [{ ...RECORD, keyboardPwd: raw }], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records).toHaveLength(1)
    expect(records[0].keyboardPwd).toBe(expected)
    expect(typeof records[0].keyboardPwd).toBe('string')
  })

  it('normalises a missing username to an empty string, never the text "undefined"', async () => {
    const record: Record<string, unknown> = { ...RECORD }
    delete record.username
    mockFetch([LOGIN_OK, { list: [record], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records[0].username).toBe('')
  })

  it('normalises a missing serverDate to 0 — the pickup time is lockDate, never this one', async () => {
    const record: Record<string, unknown> = { ...RECORD }
    delete record.serverDate
    mockFetch([LOGIN_OK, { list: [record], pages: 1 }])
    const { listUnlockRecords } = await load()

    const records = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    expect(records[0].serverDate).toBe(0)
  })

  // Same spirit as TICKET-036 F1: a body that does not carry the documented list
  // is a failure, not an empty answer. Reading it as [] would make a broken API
  // look exactly like "nobody has collected the parcel yet", and the automatic
  // release would stay silent forever.
  it.each([
    ['list is missing entirely', { errcode: 0 }],
    ['list is null', { list: null }],
    ['list is an object keyed by index', { list: { 0: RECORD } }],
    ['list is a JSON string', { list: '[]' }],
  ])('throws malformed_records_response when %s', async (_label, payload) => {
    mockFetch([LOGIN_OK, payload])
    const { listUnlockRecords, TTLockError } = await load()

    const err = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(0)
    expect(err.errmsg).toBe('malformed_records_response')
  })

  it('a non-zero errcode becomes TTLockError carrying that errcode', async () => {
    mockFetch([LOGIN_OK, { errcode: -1003, errmsg: 'Lock does not exist' }])
    const { listUnlockRecords, TTLockError } = await load()

    const err = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(-1003)
  })

  it('a timeout on a later page becomes TTLockError(0, timeout)', async () => {
    mockFetch([
      LOGIN_OK,
      { list: [RECORD], pageNo: 1, pages: 2 },
      { reject: abortLike('TimeoutError') },
    ])
    const { listUnlockRecords, TTLockError } = await load()

    const err = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(0)
    expect(err.errmsg).toBe('timeout')
  })

  it('never logs the passcode it just read, and never puts it in a thrown message', async () => {
    const spies = spyOnConsole()
    // The queue is held by reference so the test can prove it was drained. Without
    // that, a fixture with one answer too many silently exercises a different path:
    // every entry after the one that throws is simply never fetched, and an
    // assertion about the thrown message becomes vacuous.
    const queue = [
      LOGIN_OK,
      // The happy path: a record carrying the passcode is read and returned.
      { list: [RECORD], pages: 1 },
      // The failing path, on the token still cached from the first call: a `list`
      // that is not an array, and whose text CARRIES the passcode. An
      // implementation that echoed the body into the thrown message would fail the
      // assertion below rather than pass it on a body with no code in it.
      { list: `[{"keyboardPwd":"${RECORD.keyboardPwd}"}]` },
    ]
    mockFetch(queue)
    const { listUnlockRecords } = await load()

    await listUnlockRecords({ lockId: LOCK_ID, since: SINCE })
    const err = await listUnlockRecords({ lockId: LOCK_ID, since: SINCE }).then(
      () => null,
      (e) => e
    )

    const logged = loggedText(spies)
    for (const secret of [RECORD.keyboardPwd, ENV.TTLOCK_CLIENT_SECRET, ENV.TTLOCK_PASSWORD, MD5, 'tok-1']) {
      expect(logged).not.toContain(secret)
    }
    expect(logged).toBe('')
    expect(String(err?.message)).not.toContain(RECORD.keyboardPwd)
    // Every queued answer was consumed — so the failing path really was the one
    // whose body carries the passcode.
    expect(queue).toHaveLength(0)
  })
})

/**
 * R21 — a delete that reads as a success wipes a real debt, which is the exact
 * fail-open R9 exists to prevent, reached through another door. `unwrap` treats a
 * JSON body with no `errcode` as success (`Number(body?.errcode ?? 0)`), so an
 * intermediary's page or a truncated answer with HTTP 200 would answer "deleted"
 * while the customer's code still opens the locker. The check lives inside
 * deletePasscode and `unwrap` is left alone, so the pilot's 61 tests are untouched.
 * The precedent is createPasscode, which already refuses an errcode-0 answer that
 * carries no usable code (malformed_passcode_response).
 */
describe('deletePasscode — R21: the documented success envelope must actually be there', () => {
  const LOCK_ID = 532323
  const PASSCODE_ID = 10236

  it.each([
    ['the body is an empty object', {}],
    ['the body carries other keys but no errcode', { x: 1 }],
    ['the body is a truncated answer with only errmsg', { errmsg: 'none' }],
    // Number(null ?? 0) is 0, so unwrap waves this through as a success.
    ['errcode is null', { errcode: null }],
  ])('throws malformed_delete_response when %s', async (_label, payload) => {
    mockFetch([LOGIN_OK, payload])
    const { deletePasscode, TTLockError } = await load()

    const err = await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBe(0)
    expect(err.errmsg).toBe('malformed_delete_response')
  })

  /**
   * A non-numeric errcode never reaches the R21 check: the pilot's `unwrap`
   * already refuses it, because Number('ok') is NaN and NaN !== 0. Asserted here
   * so the two guards are not confused for one — what matters either way is that
   * the call does not resolve.
   */
  it('a non-numeric errcode is already refused by the pilot — it throws, it does not resolve', async () => {
    mockFetch([LOGIN_OK, { errcode: 'ok', errmsg: 'none' }])
    const { deletePasscode, TTLockError } = await load()

    const err = await deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID }).then(
      () => null,
      (e) => e
    )
    expect(err).toBeInstanceOf(TTLockError)
    expect(err.errcode).toBeNaN()
  })

  /**
   * Decision, stated because R21 asks for it: a numeric STRING "0" counts as the
   * envelope. R21 requires the documented envelope to be present, not to arrive in
   * a particular JSON type — and this is the pilot's own rule, not a new one:
   * finiteNumber is documented "A number or a numeric string", and createPasscode
   * already accepts a numeric-string keyboardPwdId. Rejecting "0" would turn a
   * delete that really happened into a false pending debt, blocking that locker
   * until the code's `end` (R6's accepted cost) for nothing but a quoted zero.
   */
  it('accepts a numeric-string errcode "0" — R21 is about presence, not JSON type', async () => {
    mockFetch([LOGIN_OK, { errcode: '0', errmsg: 'none' }])
    const { deletePasscode } = await load()

    await expect(
      deletePasscode({ lockId: LOCK_ID, passcodeId: PASSCODE_ID })
    ).resolves.toBeUndefined()
  })

  it('a real errcode still wins — the R21 check never masks a reported failure', async () => {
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

  it('listUnlockRecords is not affected — its answer carries list, not an errcode', async () => {
    // The lockRecord/list example in the doc has no errcode at all (CONTRACT §0),
    // so requiring one there would break every real read.
    mockFetch([LOGIN_OK, { list: [], pages: 1 }])
    const { listUnlockRecords } = await load()

    await expect(listUnlockRecords({ lockId: LOCK_ID, since: 1 })).resolves.toEqual([])
  })
})
