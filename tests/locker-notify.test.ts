// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFakeOrdersDb } from './helpers/fake-orders-db'
import { CONTACT_INFO } from '@/lib/constants'

// TICKET-047A — the locker_ready email and notifyLockerCustomer. What these cases
// exist to stop:
//  * §6's zombie. A dotted write of `locker.notify` onto an order whose locker was
//    released while ManyChat was answering RECREATES `locker` holding nothing but
//    `notify`: truthy forever (order_has_locker on every future assign) and
//    invisible to the occupancy query (no locker.lockId). Every write of notify is
//    therefore a transaction guarded on passcodeId, and dropping the record is the
//    correct outcome.
//  * One leg's failure taking the other down. The WhatsApp leg cannot send at all
//    today (no flow NS in production), so the email leg is the feature.
//  * `reason: undefined` reaching Firestore. R20 — ignoreUndefinedProperties is
//    not set on this project's Admin SDK, so an undefined field THROWS inside the
//    transaction and swallows the whole record. The key is omitted, not written.
//  * The email naming opening hours (the owner has none) or interpolating customer
//    input without escapeHtml.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  adminSdkUnavailable: vi.fn(() => null as string | null),
  sendLockerReadyWhatsApp: vi.fn(),
  sendEmail: vi.fn(),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: vi.fn() },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return h.fake.db
  },
}))

// The real lockerValidUntilText is kept: the email must say the same duration as
// the WhatsApp field, and a mocked formatter would prove nothing about that.
vi.mock('@/lib/manychat', async (orig) => ({
  ...(await orig<typeof import('@/lib/manychat')>()),
  sendLockerReadyWhatsApp: h.sendLockerReadyWhatsApp,
}))

vi.mock('@/lib/order-emails', async (orig) => ({
  ...(await orig<typeof import('@/lib/order-emails')>()),
  sendEmail: h.sendEmail,
}))

import { notifyLockerCustomer } from '@/lib/locker-notify'
import { LockerReadyEmail } from '@/lib/email-templates/locker-ready'

const ROOT = join(__dirname, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

/** שמונה ספרות כמו הקודים בפועל; הערך עצמו סינתטי (R34). */
const CODE = '80000001'
const PASSCODE_ID = 10236
// זמן יחסי: הפיקסצ'רה מתארת קוד חי. ראי ההערה ב-manychat-locker-ready.test.ts.
const NOW = Date.now()
const START = NOW
const END_72H = START + 72 * 3_600_000

const LOCKER = {
  lockId: 532323,
  number: 3,
  code: CODE,
  passcodeId: PASSCODE_ID,
  type: 'period' as const,
  start: START,
  end: END_72H,
  assignedAt: START,
}

function seed() {
  return {
    orders: {
      o1: {
        orderNumber: 1001,
        status: 'paid',
        customer: { firstName: 'דנה', lastName: 'כהן', email: 'dana@example.com', phone: '0501234567' },
        shipping: { method: 'pickup', cost: 0 },
        locker: { ...LOCKER },
      },
      // no email address at all
      o2: {
        orderNumber: 1002,
        status: 'paid',
        customer: { firstName: 'רון', lastName: 'לוי', email: '', phone: '0501234568' },
        shipping: { method: 'pickup', cost: 0 },
        locker: { ...LOCKER },
      },
      // released: holds no locker
      o3: {
        orderNumber: 1003,
        status: 'paid',
        customer: { firstName: 'אבי', lastName: 'מזרחי', email: 'avi@example.com', phone: '0501234569' },
        shipping: { method: 'pickup', cost: 0 },
        lockerReleasedAt: START,
      },
      // taken by phone — did not accept the site's terms
      o4: {
        orderNumber: 1004,
        status: 'paid',
        source: 'manual',
        customer: { firstName: 'שרה', lastName: 'דוד', email: 'sara@example.com', phone: '0501234570' },
        shipping: { method: 'pickup', cost: 0 },
        locker: { ...LOCKER },
      },
    },
  }
}

function patchOrder(id: string, patch: Record<string, unknown>) {
  h.fake.orders().set(id, { ...(h.fake.order(id) ?? {}), ...patch })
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

const emailProps = {
  orderNumber: 1001,
  firstName: 'דנה',
  lockerNumber: 3,
  code: CODE,
  validUntil: '72 שעות',
  validUntilExact: '21/12 14:30',
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  h.fake = createFakeOrdersDb(seed())
  h.adminSdkUnavailable.mockReset()
  h.adminSdkUnavailable.mockReturnValue(null)
  h.sendLockerReadyWhatsApp.mockReset()
  h.sendLockerReadyWhatsApp.mockResolvedValue({ sent: true })
  h.sendEmail.mockReset()
  h.sendEmail.mockResolvedValue('email-id-1')
  vi.stubEnv('RESEND_API_KEY', 're_test_key')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

// --- 6. the email body carries the four facts and the address --------------

describe('locker_ready email — the body', () => {
  it('carries the order number, the locker number, the code and the address', () => {
    const html = LockerReadyEmail(emailProps)

    expect(html).toContain('1001')
    expect(html).toContain(CODE)
    expect(html).toContain(CONTACT_INFO.address)
    expect(CONTACT_INFO.address).toBe('אליהו איתן 3, בית גירון, קומה 3, ראשון לציון')
    // The locker number appears in the steps, which is where it has to be: the
    // customer is standing in front of a wall of identical doors.
    expect(html).toContain('לוקר 3')
  })

  it('leads with the duration, exactly as the WhatsApp field says it', () => {
    const html = LockerReadyEmail(emailProps)
    const duration = html.indexOf('72 שעות')
    const exact = html.indexOf('21/12 14:30')

    expect(duration).toBeGreaterThan(-1)
    // The exact end may follow in brackets; the duration is what leads.
    expect(exact).toBeGreaterThan(duration)
  })

  it('tells the customer the three steps', () => {
    const html = LockerReadyEmail(emailProps)

    expect(html).toContain('מקלידים')
    expect(html).toContain('סוגרים את המנעול')
  })

  it('is a Hebrew RTL document in the existing shell', () => {
    const html = LockerReadyEmail(emailProps)

    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('dir="rtl"')
    expect(html).toContain('lang="he"')
  })
})

// --- 7. customer input goes through escapeHtml -----------------------------

describe('locker_ready email — escaping (CLAUDE.md, binding)', () => {
  it('escapes a customer name that carries markup', () => {
    const html = LockerReadyEmail({ ...emailProps, firstName: '<script>alert(1)</script>דנה' })

    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('interpolates the business address only through escapeHtml', () => {
    const src = read('lib/email-templates/locker-ready.tsx')

    expect(src).toContain('${escapeHtml(CONTACT_INFO.address)}')
    expect(src).not.toMatch(/\$\{CONTACT_INFO\.address\}/)
  })
})

// --- 9. no opening hours anywhere in the text ------------------------------

describe('locker_ready email — no opening hours (TICKET-047 §2)', () => {
  it('names no opening hours and no hour range', () => {
    const html = LockerReadyEmail(emailProps)

    expect(html).not.toContain('שעות פתיחה')
    expect(html).not.toContain('שעות הפעילות')
    expect(html).not.toContain('שעות קבלה')
    // «09:00-21:00» and «09:00 – 21:00» alike. The bracketed end time above is a
    // single clock, not a range, and must stay allowed.
    expect(html).not.toMatch(/\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}/)
  })

  it('does not reach for the shared BUSINESS_HOURS source at all', () => {
    const src = read('lib/email-templates/locker-ready.tsx')

    expect(src).not.toContain('BUSINESS_HOURS')
  })
})

// --- 8 + 10 + 11. the two legs --------------------------------------------

describe('notifyLockerCustomer — the two legs', () => {
  it('attempts both and records each with sent and at', async () => {
    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendLockerReadyWhatsApp).toHaveBeenCalledTimes(1)
    expect(h.sendEmail).toHaveBeenCalledTimes(1)
    expect(result.whatsapp).toStrictEqual({ sent: true, at: expect.any(Number) })
    expect(result.email).toStrictEqual({ sent: true, at: expect.any(Number) })

    const stored = (h.fake.order('o1')?.locker as { notify?: unknown }).notify
    // R20 — toStrictEqual, because `reason: undefined` throws inside the real
    // transaction and would swallow the whole record; the key must be ABSENT.
    expect(stored).toStrictEqual({
      whatsapp: { sent: true, at: expect.any(Number) },
      email: { sent: true, at: expect.any(Number) },
    })
  })

  it('hands the sender the locker, the code and the stored window', async () => {
    await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendLockerReadyWhatsApp).toHaveBeenCalledWith({
      phone: '0501234567',
      firstName: 'דנה',
      lastName: 'כהן',
      lockerNumber: 3,
      code: CODE,
      type: 'period',
      start: START,
      end: END_72H,
    })
  })

  it('carries the manual-order consent wording for an order taken by phone', async () => {
    await notifyLockerCustomer({ orderId: 'o4', expectedPasscodeId: PASSCODE_ID })

    const sent = h.sendLockerReadyWhatsApp.mock.calls[0][0] as { consentPhrase?: string }
    expect(sent.consentPhrase).toContain('מסירת טלפון בהזמנה טלפונית/וואטסאפ')
  })

  it('records a failed leg with its reason, and keeps the other leg’s reason absent', async () => {
    h.sendLockerReadyWhatsApp.mockResolvedValue({
      sent: false,
      reason: 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set',
      configMissing: true,
    })

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(result.whatsapp).toStrictEqual({
      sent: false,
      reason: 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set',
      at: expect.any(Number),
    })
    expect(result.email).toStrictEqual({ sent: true, at: expect.any(Number) })
  })

  it('sends the email even when the WhatsApp leg throws', async () => {
    spyOnConsole()
    h.sendLockerReadyWhatsApp.mockRejectedValue(new Error('manychat exploded'))

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendEmail).toHaveBeenCalledTimes(1)
    expect(result.email.sent).toBe(true)
    expect(result.whatsapp.sent).toBe(false)
    expect(result.whatsapp.reason).toBeTruthy()
    expect((h.fake.order('o1')?.locker as { notify?: { email?: { sent: boolean } } }).notify?.email?.sent).toBe(true)
  })

  it('reports a refused email without throwing, and still records the WhatsApp leg', async () => {
    spyOnConsole()
    h.sendEmail.mockRejectedValue(new Error('Resend rejected the recipient'))

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(result.whatsapp.sent).toBe(true)
    expect(result.email.sent).toBe(false)
    expect(result.email.reason).toBeTruthy()
  })

  // 8. no email address on the order
  it('skips the email leg with a reason when the order carries no address', async () => {
    const result = await notifyLockerCustomer({ orderId: 'o2', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(result.email).toStrictEqual({ sent: false, reason: 'no_email', at: expect.any(Number) })
    // The WhatsApp leg is unaffected — that order still gets its locker message.
    // (R43: the approved template carries no code; the customer taps «פרטי האיסוף»
    // and the follow-up message renders the three fields.)
    expect(result.whatsapp.sent).toBe(true)
  })

  it('skips the email leg when Resend is not configured, instead of throwing', async () => {
    vi.stubEnv('RESEND_API_KEY', '')

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(result.email).toStrictEqual({ sent: false, reason: 'resend_not_configured', at: expect.any(Number) })
  })

  it('sends the customer email to the order’s own address, with the order number in the subject', async () => {
    await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    const [to, subject, html] = h.sendEmail.mock.calls[0] as [string, string, string]
    expect(to).toBe('dana@example.com')
    expect(subject).toContain('1001')
    expect(subject).not.toContain(CODE) // a subject line shows up in notifications
    expect(html).toContain(CODE)
    expect(html).toContain('72 שעות')
  })

  it('never writes the passcode to a log line', async () => {
    const spies = spyOnConsole()
    h.sendLockerReadyWhatsApp.mockResolvedValue({ sent: false, reason: 'boom' })
    h.sendEmail.mockRejectedValue(new Error('boom'))

    await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(loggedText(spies)).not.toContain(CODE)
  })
})

// --- the bracketed end time is Israel time, on a UTC server ---------------

describe('locker_ready email — the exact end time in brackets', () => {
  it.each([
    // 2025-12-17T19:33:20Z — winter, Israel is UTC+2. A server rendering in UTC
    // would print 19:33 and nobody would notice: Vercel runs in UTC.
    // Fixed epochs on purpose: these two assert a rendering of a stored instant,
    // which is clock-free — nothing here compares end to Date.now().
    ['winter (UTC+2)', '17/12 21:33', '17/12 19:33', 1_766_000_000_000],
    // 2026-07-15T12:00:00Z — summer, Israel is UTC+3.
    ['summer, DST (UTC+3)', '15/07 15:00', '15/07 12:00', Date.UTC(2026, 6, 15, 12, 0, 0)],
  ])('%s renders «%s» from the stored end', async (_label, expected, utcRendering, end) => {
    patchOrder('o1', { locker: { ...LOCKER, start: end - 72 * 3_600_000, end } })

    await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    const html = (h.sendEmail.mock.calls[0] as [string, string, string])[2]
    expect(html).toContain(`(עד ${expected})`)
    expect(html).not.toContain(utcRendering)
    // The duration still leads; the exact end only follows it.
    expect(html.indexOf('72 שעות')).toBeLessThan(html.indexOf(expected))
  })
})

// --- R27. a broken window stops BOTH legs, not just the WhatsApp one -------

describe('notifyLockerCustomer — a broken locker window (R27)', () => {
  it('sends neither leg, and records why, when no duration can be read', async () => {
    patchOrder('o1', { locker: { ...LOCKER, end: LOCKER.start } })
    spyOnConsole()

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    // The email renders the same duration sentence, so letting it through would
    // put «NaN שעות» / «0 שעות» in front of the customer.
    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(result.whatsapp).toStrictEqual({ sent: false, reason: 'bad_locker_window', at: expect.any(Number) })
    expect(result.email).toStrictEqual({ sent: false, reason: 'bad_locker_window', at: expect.any(Number) })
    // Recorded, unlike a release: the order does hold this locker, and the card is
    // the only place the owner can learn why the customer heard nothing.
    expect((h.fake.order('o1')?.locker as { notify?: unknown }).notify).toBeDefined()
  })

  it('still sends for a one-time code whose six hours are not derived from the document', async () => {
    patchOrder('o1', { locker: { ...LOCKER, type: 'one_time', end: LOCKER.start } })

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(result.whatsapp.sent).toBe(true)
    expect(result.email.sent).toBe(true)
    const html = (h.sendEmail.mock.calls[0] as [string, string, string])[2]
    expect(html).toContain('6 שעות (לשימוש אחד)')
    expect(html).not.toContain('NaN')
  })
})

// --- 12 + 13. the §6 guard -------------------------------------------------

describe('notifyLockerCustomer — the §6 guard', () => {
  it('writes nothing when the order was released while ManyChat was answering', async () => {
    // The release happens DURING the send, so the pre-send read passed and only
    // the in-transaction guard can refuse. This is §6's exact scenario.
    h.sendLockerReadyWhatsApp.mockImplementation(async () => {
      const order = { ...(h.fake.order('o1') ?? {}) }
      delete order.locker
      h.fake.orders().set('o1', order)
      return { sent: true }
    })

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(result.whatsapp.sent).toBe(true) // the message really went out
    expect(h.fake.writes).toEqual([]) // and nothing was recorded
    // The zombie: a truthy `locker` carrying only `notify` would be
    // order_has_locker forever and invisible to the occupancy query.
    expect(h.fake.order('o1')?.locker).toBeUndefined()
  })

  it('writes nothing when the locker was re-assigned to a different passcode meanwhile', async () => {
    h.sendLockerReadyWhatsApp.mockImplementation(async () => {
      patchOrder('o1', { locker: { ...LOCKER, passcodeId: 99999, code: 'OTHERCODE' } })
      return { sent: true }
    })

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    expect(result.whatsapp.sent).toBe(true)
    expect(h.fake.writes).toEqual([])
    const locker = h.fake.order('o1')?.locker as { passcodeId: number; notify?: unknown }
    expect(locker.passcodeId).toBe(99999)
    expect(locker.notify).toBeUndefined()
  })

  it('sends nothing at all for an order that no longer holds a locker', async () => {
    const result = await notifyLockerCustomer({ orderId: 'o3', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(result.whatsapp.sent).toBe(false)
    expect(result.email.sent).toBe(false)
    expect(h.fake.writes).toEqual([])
    expect(h.fake.order('o3')?.locker).toBeUndefined()
  })

  it('sends nothing for an order whose passcode no longer matches at the first read', async () => {
    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: 1 })

    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(result.whatsapp.sent).toBe(false)
    expect(result.email.sent).toBe(false)
    expect(h.fake.writes).toEqual([])
  })

  it('sends nothing for an order that does not exist', async () => {
    const result = await notifyLockerCustomer({ orderId: 'nope', expectedPasscodeId: PASSCODE_ID })

    expect(h.sendLockerReadyWhatsApp).not.toHaveBeenCalled()
    expect(result.whatsapp.sent).toBe(false)
    expect(h.fake.writes).toEqual([])
  })

  it('never throws, not even when Firestore fails while recording', async () => {
    const spies = spyOnConsole()
    h.fake.db.runTransaction = (async () => {
      throw new Error('firestore exploded while holding secret-value')
    }) as typeof h.fake.db.runTransaction

    const result = await notifyLockerCustomer({ orderId: 'o1', expectedPasscodeId: PASSCODE_ID })

    // The sends happened and are reported; only the record is lost.
    expect(result.whatsapp.sent).toBe(true)
    expect(result.email.sent).toBe(true)
    expect(loggedText(spies)).not.toContain('secret-value')
  })
})
