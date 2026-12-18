// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { sendLockerReadyWhatsApp, lockerValidUntilText } from '@/lib/manychat'

// TICKET-047A — «מוכן לאיסוף בלוקר» WhatsApp. What these cases exist to stop:
//  * A send going out when MANYCHAT_PICKUP_LOCKER_FLOW_NS is not set. That env is
//    NOT set in production today, so the skip is the live path and it must be
//    silent, free of API calls, and carry the exact reason the card shows.
//  * The flow being triggered before (or without) the three custom fields. Meta
//    approved the template WITHOUT the code (R43): it carries a «פרטי האיסוף»
//    reply button, and the follow-up free-form message is what renders the three
//    fields by name. Fields written after the flow can therefore be read empty the
//    moment the customer taps, and a message that went out cannot be recalled.
//  * `locker_valid_until` carrying a date. The user decided (18.12.2026) that the
//    customer is told a DURATION: «<N> שעות» / «6 שעות (לשימוש אחד)». Only the
//    admin card shows an exact end time.
//  * The passcode leaking. mcFetch puts 300 characters of the failing response
//    body into its Error, and that body can echo the field value we just posted —
//    so the code must appear in no log line and in no reason string.

const API = 'https://api.manychat.com'
const TOKEN = 'mc-token'
const FLOW_NS = 'content20260101000000_000000'

/** שמונה ספרות כמו הקודים בפועל; הערך עצמו סינתטי (R34). */
const CODE = '80000001'
/** A one-time window: TTLock fixes it at 6 hours from the start. */
// הפיקסצ'רות מתארות קוד **חי**: ברגע שמישהו ישווה end לשעון (TICKET-048 וחסימת
// הכרטיס), אפוק קבוע מהעבר היה הופך כל בדיקה כאן לבדיקה של קוד שפג — בלי ששום
// בדיקה תיפול. חישוב המשך עצמו (end - start) אינו תלוי בשעון.
const NOW = Date.now()
const ONE_TIME_START = NOW
const ONE_TIME_END = ONE_TIME_START + 6 * 3_600_000

const FIELDS = [
  { id: 101, name: 'wa_phone' },
  { id: 201, name: 'locker_number' },
  { id: 202, name: 'locker_code' },
  { id: 203, name: 'locker_valid_until' },
]

type Call = { path: string; body: Record<string, unknown> | null }

function ok(payload: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: 'success', ...payload }),
  } as unknown as Response
}

/**
 * The slice of the ManyChat API that this sender touches, as a fetch stub.
 * `failOn` fails every request whose path starts with it, with `failBody` as the
 * response text — mcFetch copies 300 characters of that text into its Error.
 */
function fakeManychat(
  opts: {
    fields?: { id: number; name: string }[]
    subscriberFound?: boolean
    failOn?: string
    failBody?: string
  } = {}
) {
  const calls: Call[] = []
  const found = opts.subscriberFound !== false
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const path = String(url).replace(API, '')
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    calls.push({ path, body })

    if (opts.failOn && path.startsWith(opts.failOn)) {
      return {
        ok: false,
        status: 500,
        text: async () => opts.failBody ?? '{"status":"error","message":"boom"}',
      } as unknown as Response
    }
    if (path.startsWith('/fb/page/getCustomFields')) return ok({ data: opts.fields ?? FIELDS })
    if (path.startsWith('/fb/subscriber/findByCustomField')) return ok({ data: found ? [{ id: 7001 }] : [] })
    if (path.startsWith('/fb/subscriber/findBySystemField')) return ok({ data: found ? { id: 7001 } : null })
    if (path.startsWith('/fb/subscriber/createSubscriber')) return ok({ data: { id: 7002 } })
    if (path.startsWith('/fb/subscriber/setCustomField')) return ok({ data: null })
    if (path.startsWith('/fb/sending/sendFlow')) return ok({ data: null })
    throw new Error(`unexpected ManyChat path in test: ${path}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    calls,
    paths: () => calls.map((c) => c.path.split('?')[0]),
    /** every /fb/subscriber/setCustomField body, in order */
    fieldWrites: () =>
      calls
        .filter((c) => c.path.startsWith('/fb/subscriber/setCustomField'))
        .map((c) => c.body as { subscriber_id: string; field_id: number; field_value: string }),
  }
}

type Spy = { mock: { calls: unknown[][] } }

function spyOnConsole(): Spy[] {
  return (['log', 'info', 'warn', 'error', 'debug'] as const).map(
    (m) => vi.spyOn(console, m).mockImplementation(() => {}) as unknown as Spy
  )
}

/** Everything handed to console.*, flattened; an Error is unwrapped explicitly. */
function loggedText(spies: Spy[]): string {
  return spies
    .flatMap((s) => s.mock.calls.flat())
    .map((a) =>
      a instanceof Error ? `${a.message} ${a.stack ?? ''}` : typeof a === 'string' ? a : (JSON.stringify(a) ?? '')
    )
    .join(' | ')
}

/** A 72-hour period code — the default window of the assign dialog. */
function input(over: Partial<Parameters<typeof sendLockerReadyWhatsApp>[0]> = {}) {
  return {
    phone: '0501234567',
    firstName: 'דנה',
    lastName: 'כהן',
    lockerNumber: 3,
    code: CODE,
    type: 'period' as const,
    start: ONE_TIME_START,
    end: ONE_TIME_START + 72 * 3_600_000,
    ...over,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.stubEnv('MANYCHAT_API_TOKEN', TOKEN)
  vi.stubEnv('MANYCHAT_PICKUP_LOCKER_FLOW_NS', FLOW_NS)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

// --- 1. today's real path: the flow NS is not set -------------------------

describe('sendLockerReadyWhatsApp — the env is not configured', () => {
  it('skips with the exact reason the card shows, and calls nothing at all', async () => {
    vi.stubEnv('MANYCHAT_PICKUP_LOCKER_FLOW_NS', '')
    const server = fakeManychat()

    const result = await sendLockerReadyWhatsApp(input())

    // configMissing marks a configuration gap, which is what R18 lets the
    // pickup-ready switch fall back on; an API failure must never carry it.
    expect(result).toEqual({ sent: false, reason: 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set', configMissing: true })
    expect(server.calls).toEqual([])
  })

  it('skips when the API token is missing, before the flow NS is even read', async () => {
    vi.stubEnv('MANYCHAT_API_TOKEN', '')
    const server = fakeManychat()

    const result = await sendLockerReadyWhatsApp(input())

    expect(result).toEqual({ sent: false, reason: 'missing MANYCHAT_API_TOKEN', configMissing: true })
    expect(server.calls).toEqual([])
  })

  it('never puts the passcode in a log line on the skip path', async () => {
    vi.stubEnv('MANYCHAT_PICKUP_LOCKER_FLOW_NS', '')
    const spies = spyOnConsole()
    fakeManychat()

    await sendLockerReadyWhatsApp(input())

    expect(loggedText(spies)).not.toContain(CODE)
  })
})

// --- 2. a phone normalizeIlPhone rejects ----------------------------------

describe('sendLockerReadyWhatsApp — an unusable phone', () => {
  it.each([
    ['empty', ''],
    ['a landline', '039876543'],
    ['nonsense', 'לא טלפון'],
  ])('refuses a %s number with a reason, and creates no subscriber', async (_label, phone) => {
    const server = fakeManychat()

    const result = await sendLockerReadyWhatsApp(input({ phone }))

    expect(result.sent).toBe(false)
    // R35 — טוקן יציב בלי מספר הטלפון: הסיבה נשמרת על ההזמנה ומוצגת בכרטיס,
    // ואסור שמספר הלקוח ייכנס לשם.
    expect(result.reason).toBe('bad_phone')
    if (phone) expect(result.reason).not.toContain(phone)
    expect(result.configMissing).toBeUndefined()
    expect(server.calls).toEqual([])
  })
})

// --- 3. the three fields are set BEFORE the flow is triggered --------------

describe('sendLockerReadyWhatsApp — the three custom fields', () => {
  it('sets locker_number, locker_code and locker_valid_until before sendFlow', async () => {
    const server = fakeManychat()

    const result = await sendLockerReadyWhatsApp(input())

    expect(result).toEqual({ sent: true })
    const paths = server.paths()
    const sets = paths
      .map((p, i) => (p === '/fb/subscriber/setCustomField' ? i : -1))
      .filter((i) => i >= 0)
    const flow = paths.indexOf('/fb/sending/sendFlow')

    expect(sets).toHaveLength(3)
    expect(flow).toBeGreaterThan(-1)
    // An approved template whose variables are still empty cannot be recalled.
    expect(Math.max(...sets)).toBeLessThan(flow)
  })

  it('addresses each field by its exact name, and sends the flow NS from the env', async () => {
    const server = fakeManychat()

    await sendLockerReadyWhatsApp(input({ lockerNumber: 3 }))

    const byId = new Map(server.fieldWrites().map((w) => [w.field_id, w.field_value]))
    // The ids come from the account's own getCustomFields answer, so matching on
    // them is matching on the three names — a typo resolves to no id at all.
    expect(byId.get(201)).toBe('3')
    expect(byId.get(202)).toBe(CODE)
    expect(byId.get(203)).toBe('72 שעות')
    expect(server.fieldWrites().every((w) => w.subscriber_id === '7001')).toBe(true)

    const flow = server.calls.find((c) => c.path.startsWith('/fb/sending/sendFlow'))
    expect(flow?.body).toEqual({ subscriber_id: '7001', flow_ns: FLOW_NS })
  })

  it('does not trigger the flow when a field name is missing from the account', async () => {
    const server = fakeManychat({ fields: FIELDS.filter((f) => f.name !== 'locker_valid_until') })

    const result = await sendLockerReadyWhatsApp(input())

    expect(result.sent).toBe(false)
    expect(result.reason).toContain('locker_valid_until')
    // The field has to be created in ManyChat — a configuration gap, not an outage.
    expect(result.configMissing).toBe(true)
    expect(server.paths()).not.toContain('/fb/sending/sendFlow')
  })
})

// --- 3a. locker_valid_until is a DURATION, never a date -------------------

describe('locker_valid_until — a duration, not a date (user decision 18.12.2026)', () => {
  it.each([
    ['the default 72-hour window', '72 שעות', { type: 'period' as const, start: ONE_TIME_START, end: ONE_TIME_START + 72 * 3_600_000 }],
    ['a non-default 24-hour window', '24 שעות', { type: 'period' as const, start: ONE_TIME_START, end: ONE_TIME_START + 24 * 3_600_000 }],
    ['a one-time code', '6 שעות (לשימוש אחד)', { type: 'one_time' as const, start: ONE_TIME_START, end: ONE_TIME_END }],
  ])('%s reads «%s»', async (_label, expected, window) => {
    const server = fakeManychat()

    await sendLockerReadyWhatsApp(input(window))

    const value = server.fieldWrites().find((w) => w.field_id === 203)?.field_value
    expect(value).toBe(expected)
  })

  it.each([
    ['period', { type: 'period' as const, start: ONE_TIME_START, end: ONE_TIME_START + 72 * 3_600_000 }],
    ['one_time', { type: 'one_time' as const, start: ONE_TIME_START, end: ONE_TIME_END }],
  ])('carries no date and no clock time for a %s code', async (_label, window) => {
    const server = fakeManychat()

    await sendLockerReadyWhatsApp(input(window))

    const value = server.fieldWrites().find((w) => w.field_id === 203)?.field_value ?? ''
    expect(value).not.toMatch(/\d+\s*[/.]\s*\d+/) // 21/12 or 21.12
    expect(value).not.toMatch(/\d+:\d+/) // 14:30
  })

  it('rounds a fractional window DOWN — never promises an hour the lock will not honour (R19)', async () => {
    // `hours` is validated 1..168 with no integer check, so 2.5 reaches the lock.
    // Rounding up would promise the customer 30 minutes they do not have, and
    // they are the one standing at a dead keypad. Two hours is «שעתיים» (R26).
    const server = fakeManychat()

    await sendLockerReadyWhatsApp(input({ type: 'period', start: ONE_TIME_START, end: ONE_TIME_START + 2.5 * 3_600_000 }))

    expect(server.fieldWrites().find((w) => w.field_id === 203)?.field_value).toBe('שעתיים')

    await sendLockerReadyWhatsApp(input({ type: 'period', start: ONE_TIME_START, end: ONE_TIME_START + 3.9 * 3_600_000 }))

    expect(server.fieldWrites().at(-1)?.field_value).toBe('3 שעות')
  })

  it.each([
    ['one hour', 'שעה אחת', 1],
    ['two hours', 'שעתיים', 2],
    ['three hours', '3 שעות', 3],
    ['the default', '72 שעות', 72],
  ])('R26 — %s reads «%s» and is grammatical on its own', async (_label, expected, hours) => {
    // The approved template says «הקוד תקף ל-{{locker_valid_until}} מרגע קבלת
    // ההודעה», so the variable has to stand alone: «1 שעות» would reach a customer.
    const server = fakeManychat()

    await sendLockerReadyWhatsApp(input({ type: 'period', start: ONE_TIME_START, end: ONE_TIME_START + hours * 3_600_000 }))

    expect(server.fieldWrites().find((w) => w.field_id === 203)?.field_value).toBe(expected)
  })

  it('is the one wording, shared with the email leg', () => {
    // Exported so the email says the same thing; «<N> שעות» exactly as dictated,
    // with N taken from the stored window and never from a caller's string.
    expect(lockerValidUntilText({ type: 'period', start: ONE_TIME_START, end: ONE_TIME_START + 72 * 3_600_000 })).toBe('72 שעות')
    expect(lockerValidUntilText({ type: 'period', start: ONE_TIME_START, end: ONE_TIME_START + 24 * 3_600_000 })).toBe('24 שעות')
    expect(lockerValidUntilText({ type: 'one_time', start: ONE_TIME_START, end: ONE_TIME_END })).toBe('6 שעות (לשימוש אחד)')
  })
})

// --- R27. a window no duration can be read from --------------------------

describe('sendLockerReadyWhatsApp — a broken locker window (R27)', () => {
  it.each([
    ['zero length', { start: ONE_TIME_START, end: ONE_TIME_START }],
    ['end before start', { start: ONE_TIME_START, end: ONE_TIME_START - 3_600_000 }],
    ['a non-finite end', { start: ONE_TIME_START, end: Number.NaN }],
    ['a non-finite start', { start: Number.NaN, end: ONE_TIME_START + 72 * 3_600_000 }],
    ['under an hour', { start: ONE_TIME_START, end: ONE_TIME_START + 59 * 60_000 }],
  ])('refuses to send for %s, and calls nothing', async (_label, window) => {
    // «NaN שעות» or «0 שעות» inside an approved template is worse than no message
    // at all, and a quiet refusal leaves the corruption underneath visible.
    const server = fakeManychat()

    const result = await sendLockerReadyWhatsApp(input({ type: 'period', ...window }))

    expect(result).toEqual({ sent: false, reason: 'bad_locker_window' })
    expect(server.calls).toEqual([])
  })

  it('still sends a one-time code, whose six hours are not derived from the document', async () => {
    const server = fakeManychat()

    const result = await sendLockerReadyWhatsApp(input({ type: 'one_time', start: ONE_TIME_START, end: ONE_TIME_START }))

    expect(result).toEqual({ sent: true })
    expect(server.fieldWrites().find((w) => w.field_id === 203)?.field_value).toBe('6 שעות (לשימוש אחד)')
  })
})

// --- 4. a ManyChat failure at any step never throws ------------------------

describe('sendLockerReadyWhatsApp — a ManyChat API failure', () => {
  // The lookup steps are deliberately NOT in this list: findSubscriberByWaPhone
  // and findSubscriberByPhone swallow their own failures as a miss, by design, so
  // a failing lookup ends in createSubscriber and not in a reason.
  it.each([
    ['creating the subscriber', '/fb/subscriber/createSubscriber'],
    ['the custom-field list', '/fb/page/getCustomFields'],
    ['a field write', '/fb/subscriber/setCustomField'],
    ['the flow trigger', '/fb/sending/sendFlow'],
  ])('reports %s as a reason instead of throwing', async (_label, failOn) => {
    spyOnConsole()
    const server = fakeManychat({ failOn, subscriberFound: false })

    const result = await sendLockerReadyWhatsApp(input())

    expect(result.sent).toBe(false)
    expect(typeof result.reason).toBe('string')
    expect(result.reason).not.toBe('')
    // R18 — an outage must not be dressed up as a configuration gap, or the
    // pickup-ready switch would quietly send the generic message instead.
    expect(result.configMissing).toBeUndefined()
    // A failing field write must not be followed by the flow.
    if (failOn === '/fb/subscriber/setCustomField') {
      expect(server.paths()).not.toContain('/fb/sending/sendFlow')
    }
  })

  it('keeps the passcode out of the reason and out of every log line', async () => {
    const spies = spyOnConsole()
    // ManyChat echoes the rejected request back in its error body, and the field
    // value we posted is the customer's passcode.
    fakeManychat({
      failOn: '/fb/subscriber/setCustomField',
      failBody: `{"status":"error","message":"invalid field_value ${CODE}"}`,
    })

    const result = await sendLockerReadyWhatsApp(input())

    expect(result.sent).toBe(false)
    expect(result.reason ?? '').not.toContain(CODE)
    expect(loggedText(spies)).not.toContain(CODE)
  })

  it('never logs the passcode on the happy path either', async () => {
    const spies = spyOnConsole()
    fakeManychat()

    await sendLockerReadyWhatsApp(input())

    expect(loggedText(spies)).not.toContain(CODE)
  })
})

// --- 5. the consent phrase of a manual order ------------------------------

describe('sendLockerReadyWhatsApp — the consent phrase on a new subscriber', () => {
  it('passes the caller’s wording through to createSubscriber', async () => {
    const server = fakeManychat({ subscriberFound: false })
    const manual = 'מסירת טלפון בהזמנה טלפונית/וואטסאפ — הודעות תפעוליות על ההזמנה (מדיניות פרטיות סעיף 2, תקנון 14.3)'

    await sendLockerReadyWhatsApp(input({ consentPhrase: manual }))

    const created = server.calls.find((c) => c.path.startsWith('/fb/subscriber/createSubscriber'))
    expect(created?.body).toMatchObject({
      whatsapp_phone: '+972501234567',
      has_opt_in_whatsapp: true,
      consent_phrase: manual,
    })
  })

  it('falls back to the site-terms wording when the caller passes none', async () => {
    const server = fakeManychat({ subscriberFound: false })

    await sendLockerReadyWhatsApp(input())

    const created = server.calls.find((c) => c.path.startsWith('/fb/subscriber/createSubscriber'))
    expect(created?.body).toMatchObject({ consent_phrase: 'אישור תקנון בהזמנה באתר badfos.co.il' })
  })
})
