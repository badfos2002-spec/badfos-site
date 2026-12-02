// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// TICKET-035 — the two admin routes. The auth block is copied from
// app/api/admin/retry-upscale/route.ts, so all four of its branches are asserted
// here: 401 (no/empty Bearer), 503 admin_sdk_unavailable (verifyIdToken throws AND
// the SDK is down), 401 (throws while the SDK is up), 403 (wrong/unverified identity).
// Note the mock ADDS adminSdkUnavailable — tests/deals-api.test.ts mocks only
// { adminDb, adminAuth }, and these routes import adminSdkUnavailable as well.

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn<[], string | null>(),
  listLocks: vi.fn(),
  createPasscode: vi.fn(),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
}))

class TTLockError extends Error {
  constructor(public readonly errcode: number, public readonly errmsg: string) {
    super(`TTLock error ${errcode}: ${errmsg}`)
    this.name = 'TTLockError'
  }
}
vi.mock('@/lib/ttlock', () => ({
  listLocks: h.listLocks,
  createPasscode: h.createPasscode,
  TTLockError,
}))

import { GET as getLocks } from '@/app/api/admin/ttlock/locks/route'
import { POST as postPasscode } from '@/app/api/admin/ttlock/passcode/route'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }
const LOCKS = [{ lockId: 532323, name: 'מנעול לוקר 1', battery: 55, mac: 'C5:40:E0:9C:8C:C1' }]
const PASSCODE = { id: 10236, code: '0563456', start: 1_764_000_000_000, end: 1_764_021_600_000 }

function locksReq(authorization?: string) {
  const headers: Record<string, string> = {}
  if (authorization !== undefined) headers.authorization = authorization
  return getLocks(new NextRequest('https://badfos.co.il/api/admin/ttlock/locks', { headers }))
}

function passcodeReq(body: unknown, authorization: string | undefined = 'Bearer good') {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (authorization !== undefined) headers.authorization = authorization
  return postPasscode(
    new NextRequest('https://badfos.co.il/api/admin/ttlock/passcode', { method: 'POST', headers, body: JSON.stringify(body) })
  )
}

const VALID = { lockId: 532323, type: 'period', hours: 72 }

beforeEach(() => {
  vi.restoreAllMocks()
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
})

describe.each([
  ['GET /api/admin/ttlock/locks', (auth?: string) => locksReq(auth)],
  ['POST /api/admin/ttlock/passcode', (auth?: string) => passcodeReq(VALID, auth)],
])('%s — the copied auth block', (_name, call) => {
  it('401 unauthorized with no Authorization header', async () => {
    const res = await call(undefined)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('401 unauthorized when the header lacks the Bearer prefix', async () => {
    expect((await call('good')).status).toBe(401)
  })

  it('401 unauthorized when the token after the prefix is empty', async () => {
    const res = await call('Bearer    ')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('503 admin_sdk_unavailable when verifyIdToken throws and the Admin SDK is down', async () => {
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_PRIVATE_KEY')
    const res = await call('Bearer garbage')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'admin_sdk_unavailable' })
  })

  it('401 unauthorized when the token is bad but the Admin SDK is healthy', async () => {
    const res = await call('Bearer garbage')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('403 forbidden for a non-admin email or an unverified admin email', async () => {
    expect((await call('Bearer other')).status).toBe(403)
    const res = await call('Bearer unverified')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })

  it('never logs the idToken, not even on the 503 branch', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_PRIVATE_KEY')
    await call('Bearer super-secret-id-token')

    const logged = spies.flatMap((s) => s.mock.calls.flat()).map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? '')).join(' | ')
    expect(logged).not.toContain('super-secret-id-token')
  })
})

describe('GET /api/admin/ttlock/locks', () => {
  it('returns the locks from the client', async () => {
    const res = await locksReq('Bearer good')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ locks: LOCKS })
    expect(h.listLocks).toHaveBeenCalledTimes(1)
  })

  it('503 ttlock_not_configured — a distinct body from admin_sdk_unavailable', async () => {
    h.listLocks.mockRejectedValue(new Error('ttlock_not_configured'))
    const res = await locksReq('Bearer good')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'ttlock_not_configured' })
  })

  it('502 passes the TTLockError errcode and errmsg through', async () => {
    h.listLocks.mockRejectedValue(new TTLockError(10004, 'token is invalide or revoked'))
    const res = await locksReq('Bearer good')
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ errcode: 10004, errmsg: 'token is invalide or revoked' })
  })
})

describe('POST /api/admin/ttlock/passcode', () => {
  it('passes lockId, type and hours to the client and returns the code', async () => {
    const res = await passcodeReq(VALID)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(PASSCODE)
    expect(h.createPasscode).toHaveBeenCalledWith(expect.objectContaining({ lockId: 532323, type: 'period', hours: 72 }))
  })

  it('accepts one_time as well', async () => {
    expect((await passcodeReq({ ...VALID, type: 'one_time' })).status).toBe(200)
    expect(h.createPasscode).toHaveBeenCalledWith(expect.objectContaining({ type: 'one_time' }))
  })

  it.each([
    ['hours below the range', { ...VALID, hours: 0 }],
    ['hours above the range', { ...VALID, hours: 169 }],
    ['non-numeric hours', { ...VALID, hours: 'שלוש' }],
    ['missing hours', { lockId: 532323, type: 'period' }],
    ['NaN-ish hours', { ...VALID, hours: null }],
    ['unknown type', { ...VALID, type: 'permanent' }],
    ['missing type', { lockId: 532323, hours: 72 }],
    ['missing lockId', { type: 'period', hours: 72 }],
    ['non-numeric lockId', { ...VALID, lockId: 'abc' }],
  ])('400 bad_params on %s', async (_label, body) => {
    const res = await passcodeReq(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expect(h.createPasscode).not.toHaveBeenCalled()
  })

  it('accepts the range edges 1 and 168', async () => {
    expect((await passcodeReq({ ...VALID, hours: 1 })).status).toBe(200)
    expect((await passcodeReq({ ...VALID, hours: 168 })).status).toBe(200)
  })

  it('400 bad_params on an unparseable body', async () => {
    const res = await postPasscode(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/passcode', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: 'not json',
      })
    )
    expect(res.status).toBe(400)
  })

  it('503 ttlock_not_configured', async () => {
    h.createPasscode.mockRejectedValue(new Error('ttlock_not_configured'))
    const res = await passcodeReq(VALID)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'ttlock_not_configured' })
  })

  it('502 passes the TTLockError errcode and errmsg through', async () => {
    h.createPasscode.mockRejectedValue(new TTLockError(-1003, 'Lock does not exist'))
    const res = await passcodeReq(VALID)
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ errcode: -1003, errmsg: 'Lock does not exist' })
  })

  it('never puts the generated code into a log line', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    await passcodeReq(VALID)

    const logged = spies.flatMap((s) => s.mock.calls.flat()).map((a) => (typeof a === 'string' ? a : JSON.stringify(a) ?? '')).join(' | ')
    expect(logged).not.toContain(PASSCODE.code)
  })
})
