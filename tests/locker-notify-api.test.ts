// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-047A — «שלח שוב ללקוח» (POST /api/admin/ttlock/notify) and the
// pickup-ready switch. What these cases exist to stop:
//  * An unauthenticated trigger of a customer message. Anyone can create an order
//    document (firestore.rules allows create), so the resend route is admin-only.
//  * The §6 zombie reaching production through the resend path: the record is
//    written by the same guarded transaction, and a release mid-send drops it.
//  * R18 — a locker order losing its working WhatsApp. While
//    MANYCHAT_PICKUP_LOCKER_FLOW_NS is unset the locker leg cannot send at all, so
//    a CONFIGURATION gap falls back to the generic pickup-ready sender. A real
//    ManyChat outage must NOT fall back: an outage is not a different message.
//  * Two messages for one order. pickupReadySentAt is stamped as soon as one leg
//    reached the customer — including the email-only case, which is today's live
//    path — because the alternative re-emails the customer on every «הושלם» click.
//
// notifyLockerCustomer itself is NOT mocked here: the two leaf senders are, and
// the real function runs against the fake Firestore, so the route tests see the
// record that actually lands on the order.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
  sendLockerReadyWhatsApp: vi.fn(),
  sendPickupReadyWhatsApp: vi.fn(),
  sendEmail: vi.fn(),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return h.fake.db
  },
}))

vi.mock('@/lib/manychat', async (orig) => ({
  ...(await orig<typeof import('@/lib/manychat')>()),
  sendLockerReadyWhatsApp: h.sendLockerReadyWhatsApp,
  sendPickupReadyWhatsApp: h.sendPickupReadyWhatsApp,
}))

vi.mock('@/lib/order-emails', async (orig) => ({
  ...(await orig<typeof import('@/lib/order-emails')>()),
  sendEmail: h.sendEmail,
}))

import { POST as notify, maxDuration } from '@/app/api/admin/ttlock/notify/route'
import { POST as pickupReady } from '@/app/api/pickup-ready/route'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }

/** שמונה ספרות כמו הקודים בפועל; הערך עצמו סינתטי (R34). */
const CODE = '80000001'
const PASSCODE_ID = 10236
// זמן יחסי: הפיקסצ'רה מתארת קוד חי. ראי ההערה ב-manychat-locker-ready.test.ts.
const NOW = Date.now()
const START = NOW

const LOCKER = {
  lockId: 532323,
  number: 3,
  code: CODE,
  passcodeId: PASSCODE_ID,
  type: 'period' as const,
  start: START,
  end: START + 72 * 3_600_000,
  assignedAt: START,
}

/** A record left by an earlier send, which a resend has to replace. */
const OLD_NOTIFY = {
  whatsapp: { sent: false, reason: 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set', at: NOW - 3_600_000 },
  email: { sent: true, at: NOW - 3_600_000 },
}

function seed() {
  return {
    orders: {
      // holds a locker
      o1: {
        orderNumber: 1001,
        status: 'paid',
        customer: { firstName: 'דנה', lastName: 'כהן', email: 'dana@example.com', phone: '0501234567' },
        shipping: { method: 'pickup', cost: 0 },
        locker: { ...LOCKER },
      },
      // pickup order with no locker — the generic path
      o2: {
        orderNumber: 1002,
        status: 'paid',
        customer: { firstName: 'רון', lastName: 'לוי', email: 'ron@example.com', phone: '0501234568' },
        shipping: { method: 'pickup', cost: 0 },
      },
      // delivery order
      o3: {
        orderNumber: 1003,
        status: 'paid',
        customer: { firstName: 'אבי', lastName: 'מזרחי', email: 'avi@example.com', phone: '0501234569' },
        shipping: { method: 'delivery', cost: 35 },
      },
      // already told, holding a locker
      o4: {
        orderNumber: 1004,
        status: 'paid',
        customer: { firstName: 'שרה', lastName: 'דוד', email: 'sara@example.com', phone: '0501234570' },
        shipping: { method: 'pickup', cost: 0 },
        locker: { ...LOCKER },
        pickupReadySentAt: { toMillis: () => NOW - 3_600_000 },
      },
    },
  }
}

function patchOrder(id: string, patch: Record<string, unknown>) {
  h.fake.orders().set(id, { ...(h.fake.order(id) ?? {}), ...patch })
}

function jsonReq(
  path: string,
  handler: (r: NextRequest) => Promise<Response>,
  body: unknown,
  authorization: string | null
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (authorization !== null) headers.authorization = authorization
  return handler(
    new NextRequest(`https://badfos.co.il${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  )
}

function notifyReq(body: unknown, authorization: string | null = 'Bearer good') {
  return jsonReq('/api/admin/ttlock/notify', notify, body, authorization)
}

function pickupReadyReq(body: unknown, authorization: string | null = 'Bearer good') {
  return jsonReq('/api/pickup-ready', pickupReady, body, authorization)
}

type Spy = { mock: { calls: unknown[][] } }

function spyOnConsole(): Spy[] {
  return (['log', 'info', 'warn', 'error', 'debug'] as const).map(
    (m) => vi.spyOn(console, m).mockImplementation(() => {}) as unknown as Spy
  )
}

function loggedText(spies: Spy[]): string {
  return spies
    .flatMap((s) => s.mock.calls.flat())
    .map((a) =>
      a instanceof Error ? `${a.message} ${a.stack ?? ''}` : typeof a === 'string' ? a : (JSON.stringify(a) ?? '')
    )
    .join(' | ')
}

const storedNotify = (id: string) => (h.fake.order(id)?.locker as { notify?: Record<string, { sent: boolean; reason?: string }> } | undefined)?.notify

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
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
  h.sendLockerReadyWhatsApp.mockReset()
  h.sendLockerReadyWhatsApp.mockResolvedValue({ sent: true })
  h.sendPickupReadyWhatsApp.mockReset()
  h.sendPickupReadyWhatsApp.mockResolvedValue({ sent: true })
  h.sendEmail.mockReset()
  h.sendEmail.mockResolvedValue('email-id-1')
  vi.stubEnv('RESEND_API_KEY', 're_test_key')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

// --- 14. the admin-token block, on both routes ----------------------------

describe.each([
  ['POST /api/admin/ttlock/notify', (auth: string | null) => notifyReq({ orderId: 'o1' }, auth)],
  ['POST /api/pickup-ready', (auth: string | null) => pickupReadyReq({ orderId: 'o1' }, auth)],
])('%s — the admin-token block', (_name, call) => {
  function expectNothingHappened() {
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendPickupReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  }

  it('401 with no Authorization header', async () => {
    const res = await call(null)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('401 when the header lacks the Bearer prefix, and when the token is empty', async () => {
    expect((await call('good')).status).toBe(401)
    expect((await call('Bearer    ')).status).toBe(401)
    expectNothingHappened()
  })

  it('503 admin_sdk_unavailable when the Admin SDK is down', async () => {
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_PRIVATE_KEY')
    const res = await call('Bearer garbage')
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'admin_sdk_unavailable' })
    expectNothingHappened()
  })

  it('401 when the token is bad but the Admin SDK is healthy', async () => {
    const res = await call('Bearer garbage')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expectNothingHappened()
  })

  it('403 for a non-admin email or an unverified admin email', async () => {
    expect((await call('Bearer other')).status).toBe(403)
    const res = await call('Bearer unverified')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expectNothingHappened()
  })

  it('never logs the idToken', async () => {
    const spies = spyOnConsole()
    h.adminSdkUnavailable.mockReturnValue('missing FIREBASE_ADMIN_PRIVATE_KEY')
    await call('Bearer super-secret-id-token')
    expect(loggedText(spies)).not.toContain('super-secret-id-token')
  })
})

// --- 15 + 16. the resend route refuses before it sends --------------------

describe('POST /api/admin/ttlock/notify — a refused request sends nothing', () => {
  function expectRefused() {
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  }

  it.each([
    ['missing', {}],
    ['not a string', { orderId: 17 }],
    ['null', { orderId: null }],
    ['empty', { orderId: '' }],
    ['whitespace only', { orderId: '   ' }],
  ])('400 bad_params when orderId is %s', async (_label, body) => {
    const res = await notifyReq(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expectRefused()
  })

  it('400 bad_params on an unparseable body', async () => {
    const res = await notify(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/notify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
        body: 'not json',
      })
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad_params' })
    expectRefused()
  })

  it('404 order_not_found for an unknown order', async () => {
    const res = await notifyReq({ orderId: 'nope' })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'order_not_found' })
    expectRefused()
  })

  it('409 order_has_no_locker for an order holding no locker', async () => {
    const res = await notifyReq({ orderId: 'o2' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'order_has_no_locker' })
    expectRefused()
  })

  it('declares maxDuration 60, so a slow ManyChat answer is not cut off (§8.3)', () => {
    expect(maxDuration).toBe(60)
  })
})

// --- 17. a resend replaces the previous record ----------------------------

describe('POST /api/admin/ttlock/notify — the resend', () => {
  it('sends both legs again and returns the new record', async () => {
    const res = await notifyReq({ orderId: 'o1' })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      notify: {
        whatsapp: { sent: true, at: expect.any(Number) },
        email: { sent: true, at: expect.any(Number) },
      },
    })
    expect(h.sendLockerReadyWhatsApp).toHaveBeenCalledTimes(1)
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('overwrites a previous record instead of merging with it', async () => {
    patchOrder('o1', { locker: { ...LOCKER, notify: OLD_NOTIFY } })
    h.sendEmail.mockRejectedValue(new Error('Resend refused'))
    spyOnConsole()

    await notifyReq({ orderId: 'o1' })

    // The old record said whatsapp:false + email:true. The new one is the
    // opposite, and no field of the old one survives.
    expect(storedNotify('o1')).toStrictEqual({
      whatsapp: { sent: true, at: expect.any(Number) },
      email: { sent: false, reason: 'email_failed', at: expect.any(Number) },
    })
  })

  it('keeps the locker itself untouched while recording', async () => {
    await notifyReq({ orderId: 'o1' })

    const locker = h.fake.order('o1')?.locker as Record<string, unknown>
    expect(locker.lockId).toBe(LOCKER.lockId)
    expect(locker.passcodeId).toBe(PASSCODE_ID)
    expect(locker.code).toBe(CODE)
    expect(locker.number).toBe(3)
  })

  it('writes nothing when the locker was released while ManyChat was answering (§6)', async () => {
    h.sendLockerReadyWhatsApp.mockImplementation(async () => {
      const order = { ...(h.fake.order('o1') ?? {}) }
      delete order.locker
      h.fake.orders().set('o1', order)
      return { sent: true }
    })

    const res = await notifyReq({ orderId: 'o1' })

    expect(res.status).toBe(200)
    expect(h.fake.writes).toEqual([])
    // The zombie: `locker` carrying only `notify` would block every future assign
    // for this order while staying invisible to the occupancy query.
    expect(h.fake.order('o1')?.locker).toBeUndefined()
  })

  it('never returns or logs the passcode', async () => {
    const spies = spyOnConsole()
    const res = await notifyReq({ orderId: 'o1' })
    const text = await res.text()

    expect(text).not.toContain(CODE)
    expect(loggedText(spies)).not.toContain(CODE)
  })

  it('500 server_error when Firestore fails, with nothing from the error in the body', async () => {
    const spies = spyOnConsole()
    h.fake.db.collection = (() => {
      throw new Error('firestore exploded with secret-value')
    }) as typeof h.fake.db.collection

    const res = await notifyReq({ orderId: 'o1' })

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server_error' })
    expect(loggedText(spies)).not.toContain('secret-value')
  })
})

// --- 18 + 19. the pickup-ready switch -------------------------------------

describe('POST /api/pickup-ready — an order holding a locker', () => {
  it('sends the locker message and not the generic one', async () => {
    const res = await pickupReadyReq({ orderId: 'o1' })

    expect(res.status).toBe(200)
    expect(h.sendLockerReadyWhatsApp).toHaveBeenCalledTimes(1)
    expect(h.sendPickupReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('keeps the response shape the admin page already parses', async () => {
    const res = await pickupReadyReq({ orderId: 'o1' })
    const body = (await res.json()) as { success: boolean; whatsapp: { sent: boolean }; email: { sent: boolean } }

    // app/admin/orders/page.tsx reads result.whatsapp.sent — it is not this
    // ticket's file and must keep working untouched.
    expect(body.success).toBe(true)
    expect(body.whatsapp.sent).toBe(true)
    expect(body.email.sent).toBe(true)
  })

  it('records the send on the locker, like the resend route does', async () => {
    await pickupReadyReq({ orderId: 'o1' })

    expect(storedNotify('o1')).toStrictEqual({
      whatsapp: { sent: true, at: expect.any(Number) },
      email: { sent: true, at: expect.any(Number) },
    })
  })

  it('stamps pickupReadySentAt so a second «הושלם» click sends nothing', async () => {
    await pickupReadyReq({ orderId: 'o1' })
    expect(h.fake.order('o1')?.pickupReadySentAt).toBeDefined()
    expect(h.fake.order('o1')?.pickupReadyChannel).toBe('locker_auto')

    h.sendLockerReadyWhatsApp.mockClear()
    h.sendEmail.mockClear()
    const res = await pickupReadyReq({ orderId: 'o1' })

    expect(await res.json()).toEqual({ success: true, alreadySent: true })
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
  })
})

describe('POST /api/pickup-ready — an order with no locker is unchanged', () => {
  it('uses the generic sender and never touches the locker sender', async () => {
    const res = await pickupReadyReq({ orderId: 'o2' })

    expect(res.status).toBe(200)
    expect(h.sendPickupReadyWhatsApp).toHaveBeenCalledTimes(1)
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({ success: true, whatsapp: { sent: true } })
    expect(h.fake.order('o2')?.pickupReadySentAt).toBeDefined()
  })

  it('still refuses a delivery order', async () => {
    const res = await pickupReadyReq({ orderId: 'o3' })

    expect(res.status).toBe(400)
    expect(h.sendPickupReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
  })

  it('does not stamp when the generic send failed, so it can be retried', async () => {
    spyOnConsole()
    h.sendPickupReadyWhatsApp.mockResolvedValue({ sent: false, reason: 'MANYCHAT_PICKUP_FLOW_NS not set' })

    await pickupReadyReq({ orderId: 'o2' })

    expect(h.fake.order('o2')?.pickupReadySentAt).toBeUndefined()
  })
})

// --- 20 + R18. one message per order, and the configuration fallback ------

describe('POST /api/pickup-ready — R18, a configuration gap falls back', () => {
  const CONFIG_GAP = { sent: false, reason: 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set', configMissing: true }

  it('sends the generic WhatsApp when the locker template is not configured yet', async () => {
    h.sendLockerReadyWhatsApp.mockResolvedValue(CONFIG_GAP)

    const res = await pickupReadyReq({ orderId: 'o1' })
    const body = (await res.json()) as { whatsapp: { sent: boolean }; email: { sent: boolean } }

    expect(h.sendPickupReadyWhatsApp).toHaveBeenCalledTimes(1)
    // The customer still gets the code — by email — and a WhatsApp that tells
    // them the order is ready, which is what works today.
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
    expect(body.whatsapp.sent).toBe(true)
    expect(body.email.sent).toBe(true)
    expect(h.fake.order('o1')?.pickupReadySentAt).toBeDefined()
  })

  it('records the locker leg as not sent, even though the generic one went out', async () => {
    h.sendLockerReadyWhatsApp.mockResolvedValue(CONFIG_GAP)

    await pickupReadyReq({ orderId: 'o1' })

    // The record is about the locker message. The response merges the two; the
    // document must not claim a locker message that never went.
    expect(storedNotify('o1')?.whatsapp).toStrictEqual({
      sent: false,
      reason: 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set',
      at: expect.any(Number),
    })
  })

  it('falls back when a custom field is missing from the ManyChat account too', async () => {
    h.sendLockerReadyWhatsApp.mockResolvedValue({
      sent: false,
      reason: 'ManyChat custom field(s) not found: locker_valid_until',
      configMissing: true,
    })

    await pickupReadyReq({ orderId: 'o1' })

    expect(h.sendPickupReadyWhatsApp).toHaveBeenCalledTimes(1)
  })

  it('does NOT fall back on a real ManyChat failure — an outage is not another message', async () => {
    spyOnConsole()
    h.sendLockerReadyWhatsApp.mockResolvedValue({ sent: false, reason: 'ManyChat /fb/sending/sendFlow failed (502): ...' })

    const res = await pickupReadyReq({ orderId: 'o1' })
    const body = (await res.json()) as { whatsapp: { sent: boolean; reason?: string }; email: { sent: boolean } }

    expect(h.sendPickupReadyWhatsApp).not.toHaveBeenCalled()
    expect(body.whatsapp.sent).toBe(false)
    expect(body.whatsapp.reason).toContain('sendFlow failed')
    // The email still carried the code, so the order counts as told.
    expect(body.email.sent).toBe(true)
    expect(h.fake.order('o1')?.pickupReadySentAt).toBeDefined()
  })

  it('stamps on the email alone — today’s live path — so nobody is emailed twice', async () => {
    h.sendLockerReadyWhatsApp.mockResolvedValue(CONFIG_GAP)
    h.sendPickupReadyWhatsApp.mockResolvedValue({ sent: false, reason: 'MANYCHAT_PICKUP_FLOW_NS not set' })

    const res = await pickupReadyReq({ orderId: 'o1' })
    const body = (await res.json()) as { whatsapp: { sent: boolean }; email: { sent: boolean } }

    expect(body.whatsapp.sent).toBe(false)
    expect(body.email.sent).toBe(true)
    expect(h.fake.order('o1')?.pickupReadySentAt).toBeDefined()
  })

  it('does not stamp when nothing at all reached the customer', async () => {
    spyOnConsole()
    h.sendLockerReadyWhatsApp.mockResolvedValue(CONFIG_GAP)
    h.sendPickupReadyWhatsApp.mockResolvedValue({ sent: false, reason: 'MANYCHAT_PICKUP_FLOW_NS not set' })
    h.sendEmail.mockRejectedValue(new Error('Resend refused'))

    await pickupReadyReq({ orderId: 'o1' })

    expect(h.fake.order('o1')?.pickupReadySentAt).toBeUndefined()
  })

  it('an order already told sends nothing, locker or not', async () => {
    const res = await pickupReadyReq({ orderId: 'o4' })

    expect(await res.json()).toEqual({ success: true, alreadySent: true })
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendPickupReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(h.fake.writes).toEqual([])
  })

  it('never puts the passcode in the response or the logs', async () => {
    const spies = spyOnConsole()
    const res = await pickupReadyReq({ orderId: 'o1' })
    const text = await res.text()

    expect(text).not.toContain(CODE)
    expect(loggedText(spies)).not.toContain(CODE)
  })
})
