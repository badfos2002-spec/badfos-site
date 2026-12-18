import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'

// TICKET-045B — בלוק «לוקר» בכרטיס ההזמנה המורחב ב-/admin/orders.
// נבנה מול .tickets/TICKET-045-CONTRACT.md: הלקוח לא שולח מספר לוקר (השרת
// פותר lockId→number בעצמו), התפוסה מחושבת מההזמנות שכבר בזיכרון העמוד (בלי
// קריאת רשת נוספת), והשגיאות בעברית לפי §6 של החוזה.
//
// שלוש מלכודות שהבדיקות כאן שומרות עליהן:
// 1. הבלוג מוצג רק באיסוף עצמי — בכרטיס משלוח אין כותרת «לוקר» בכלל.
// 2. גוף הבקשה הוא בדיוק {orderId, lockId, type, hours} — מפתח `number`
//    שנשלח מהדפדפן נחשב בחוזה כערך שהשרת מתעלם ממנו, ולכן אסור לשלוח אותו.
// 3. רשימת המנעולים נטענת פעם אחת לעמוד, מתוך העמוד, ובתוך try/catch —
//    בלי זה הסוויטות הקיימות (שמחזירות undefined מ-adminFetch) נופלות.

const h = vi.hoisted(() => ({ orders: [] as unknown[], adminFetch: vi.fn() }))

vi.mock('@/lib/db', () => ({
  onOrdersSnapshot: (cb: (orders: unknown[]) => void) => {
    cb(h.orders)
    return () => {}
  },
  getAllOrders: vi.fn(),
  updateOrderStatus: vi.fn(),
  deleteDocument: vi.fn(),
  createCoupon: vi.fn(),
  createRecoveryCoupon: vi.fn(),
  updateDocument: vi.fn(),
  deductInventory: vi.fn(),
  markAbandonedOrders: vi.fn(),
}))
vi.mock('@/lib/firebase', () => ({ auth: { currentUser: { getIdToken: async () => 'test-token' } } }))
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: h.adminFetch }))
vi.mock('@/components/admin/ManualOrderForm', () => ({ default: () => null }))
vi.mock('@/components/admin/SketchLinkButton', () => ({ default: () => null }))
vi.mock('@/components/admin/OrderItem3DButton', () => ({ default: () => null }))
vi.mock('@/components/admin/OrderZipButton', () => ({ default: () => null }))
vi.mock('@/lib/firebase-admin', () => ({
  adminDb: {},
  adminStorage: {},
  adminAuth: {},
  adminSdkUnavailable: () => null,
}))

import AdminOrdersPage from '@/app/admin/orders/page'

// ---------------------------------------------------------------------------
// עזרי הבדיקה
// ---------------------------------------------------------------------------

const stamp = { toDate: () => new Date('2026-12-18T10:00:00Z') }

const LOCKS_URL = '/api/admin/ttlock/locks'
const ASSIGN_URL = '/api/admin/ttlock/assign'
const RELEASE_URL = '/api/admin/ttlock/release'

/** חשבון TTLock מעורבב: שם לא-מספרי (היום באמת כך), «02» ו-«3» התפוס. */
const LOCKS = [
  { lockId: 999, name: 'מנעול לוקר 1', battery: 80, mac: 'AA' },
  { lockId: 532323, name: '3', battery: 70, mac: 'BB' },
  { lockId: 111, name: '1', battery: 60, mac: 'CC' },
  { lockId: 222, name: ' 02 ', battery: 50, mac: 'DD' },
]

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

type Routes = { locks?: unknown; assign?: unknown; release?: unknown; retry?: unknown }
/** TICKET-046D — POST /api/admin/ttlock/locker-delete-retry, with its payload. */
const RETRY_URL = '/api/admin/ttlock/locker-delete-retry'
let retryBodies: unknown[] = []

/** adminFetch לפי כתובת. כל כתובת שלא הוגדרה זורקת — כדי שקריאה לא צפויה תיראה. */
function routes(map: Routes) {
  h.adminFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === RETRY_URL) retryBodies.push(JSON.parse(String(init?.body ?? '{}')))
    if (url === LOCKS_URL) {
      if (!map.locks) throw new Error('locks route not stubbed')
      return map.locks
    }
    if (url === ASSIGN_URL) {
      if (!map.assign) throw new Error('assign route not stubbed')
      return map.assign
    }
    if (url === RELEASE_URL) {
      if (!map.release) throw new Error('release route not stubbed')
      return map.release
    }
    if (url === RETRY_URL) {
      if (!map.retry) throw new Error('retry route not stubbed')
      return map.retry
    }
    throw new Error(`unexpected adminFetch: ${url}`)
  })
}

function pickupOrder(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'o1',
    orderNumber: 1592,
    status: 'paid',
    customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567' },
    shipping: { method: 'pickup', cost: 0 },
    items: [],
    subtotal: 100,
    discount: 0,
    total: 100,
    createdAt: stamp,
    updatedAt: stamp,
    ...over,
  }
}

/** ההזמנה שמחזיקה את לוקר 3 — התפוסה מגיעה ממנה, לא מהשרת. */
function holderOrder(over: Record<string, unknown> = {}): Record<string, unknown> {
  return pickupOrder({
    id: 'o2',
    orderNumber: 1601,
    locker: {
      lockId: 532323,
      number: 3,
      code: '482913',
      passcodeId: 7,
      type: 'period',
      start: Date.parse('2026-12-18T10:00:00Z'),
      end: Date.parse('2026-12-21T10:00:00Z'),
      assignedAt: Date.parse('2026-12-18T10:00:00Z'),
    },
    ...over,
  })
}

function deliveryOrder(over: Record<string, unknown> = {}): Record<string, unknown> {
  return pickupOrder({
    shipping: { method: 'delivery', cost: 35, address: { street: 'הרצל', number: '12', city: 'תל אביב' } },
    ...over,
  })
}

async function renderExpanded(orders: Record<string, unknown>[], openNumber = 1592) {
  h.orders = orders
  render(<AdminOrdersPage />)
  fireEvent.click(screen.getByText(`הזמנה #${openNumber}`))
  await act(async () => {})
}

/** הבלוק עצמו — כדי שחיפוש טקסט לא ייתפס בכרטיס אחר. */
function block(): HTMLElement {
  return screen.getByRole('heading', { name: 'לוקר' }).parentElement as HTMLElement
}

const SELECT_LABEL = 'מספר לוקר'
const ASSIGN_BUTTON = 'שייך לוקר וצור קוד'

function formatEnd(end: number): string {
  return new Date(end).toLocaleString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** ה-end השמור של קוד חד-פעמי — 6 שעות מרגע השיוך, כפי שהשרת כתב אותו. */
const ONE_TIME_END = Date.parse('2026-12-18T16:00:00Z')

function urlsCalled(): string[] {
  return h.adminFetch.mock.calls.map(c => c[0] as string)
}

beforeEach(() => {
  retryBodies = []
  h.adminFetch.mockReset()
  routes({ locks: res(200, { locks: LOCKS }) })
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
    writable: true,
  })
})

afterEach(cleanup)

// ---------------------------------------------------------------------------
// 1. איסוף עצמי בלבד
// ---------------------------------------------------------------------------

describe('הבלוק מוצג רק בהזמנת איסוף עצמי', () => {
  it('כרטיס משלוח מורחב — אין כותרת «לוקר» ואין בכלל קריאה לרשימת המנעולים', async () => {
    await renderExpanded([deliveryOrder()])

    expect(screen.queryByRole('heading', { name: 'לוקר' })).toBeNull()
    expect(urlsCalled()).not.toContain(LOCKS_URL)
  })

  it('כרטיס איסוף עצמי מורחב — הכותרת, הבחירה והכפתור', async () => {
    await renderExpanded([pickupOrder()])

    expect(screen.getByRole('heading', { name: 'לוקר' })).toBeInTheDocument()
    expect(screen.getByLabelText(SELECT_LABEL)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: ASSIGN_BUTTON })).toBeInTheDocument()
  })

  // שומר-ה-ref של העמוד, ולא memoization של הכרטיס: העמוד מרחיב כרטיס אחד בכל
  // רגע, ולכן כרטיס שני שפותח קריאה משלו ייראה כאן מיד.
  it('רשימת המנעולים נטענת פעם אחת לביקור — בשני כרטיסים ואחרי פתיחה מחדש', async () => {
    await renderExpanded([pickupOrder(), pickupOrder({ id: 'o3', orderNumber: 1777 })])

    fireEvent.click(screen.getByText('הזמנה #1777'))
    await act(async () => {})
    fireEvent.click(screen.getByText('הזמנה #1592'))
    await act(async () => {})

    expect(urlsCalled().filter(u => u === LOCKS_URL)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 2. רשימת הלוקרים — סינון, מיון ותפוסה
// ---------------------------------------------------------------------------

describe('רשימת הלוקרים בבחירה', () => {
  it('רק שמות מספריים, ממוינים לפי המספר, והתפוס חסום ונושא את מספר ההזמנה', async () => {
    await renderExpanded([pickupOrder(), holderOrder()])

    const select = screen.getByLabelText(SELECT_LABEL)
    const options = within(select).getAllByRole('option') as HTMLOptionElement[]

    expect(options.map(o => o.textContent)).toEqual([
      'בחר/י לוקר',
      'לוקר 1',
      'לוקר 2',
      'לוקר 3 — תפוס (#1601)',
    ])
    expect(options.map(o => o.value)).toEqual(['', '111', '222', '532323'])
    expect(options[3].disabled).toBe(true)
    expect(options[1].disabled).toBe(false)
    expect(options[2].disabled).toBe(false)
  })

  it('התפוסה לא עולה לשרת — רק רשימת המנעולים נקראת', async () => {
    await renderExpanded([pickupOrder(), holderOrder()])

    expect(urlsCalled()).toEqual([LOCKS_URL])
  })

  it('חשבון שכל שמותיו לא מספריים — הסבר במקום בחירה', async () => {
    routes({ locks: res(200, { locks: [LOCKS[0]] }) })
    await renderExpanded([pickupOrder()])

    expect(screen.queryByLabelText(SELECT_LABEL)).toBeNull()
    expect(
      within(block()).getByText('אין מנעולים עם שם מספרי בחשבון TTLock — אי אפשר לשייך לוקר')
    ).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 3. השיוך — גוף הבקשה בדיוק לפי החוזה
// ---------------------------------------------------------------------------

describe('«שייך לוקר וצור קוד»', () => {
  const NEW_LOCKER = {
    lockId: 111,
    number: 1,
    code: '735160',
    passcodeId: 42,
    type: 'period',
    start: Date.parse('2026-12-18T12:00:00Z'),
    end: Date.parse('2026-12-21T12:00:00Z'),
    assignedAt: Date.parse('2026-12-18T12:00:00Z'),
  }

  async function assignLock(assignRes: unknown) {
    routes({ locks: res(200, { locks: LOCKS }), assign: assignRes })
    await renderExpanded([pickupOrder(), holderOrder()])
    fireEvent.change(screen.getByLabelText(SELECT_LABEL), { target: { value: '111' } })
    fireEvent.click(screen.getByRole('button', { name: ASSIGN_BUTTON }))
    await act(async () => {})
  }

  it('שולח בדיוק {orderId, lockId, type, hours} עם ברירות המחדל period/72 — ובלי מפתח number', async () => {
    await assignLock(res(200, { locker: NEW_LOCKER }))

    const call = h.adminFetch.mock.calls.find(c => c[0] === ASSIGN_URL)!
    expect(call[1].method).toBe('POST')
    const body = JSON.parse(call[1].body as string)
    expect(body).toEqual({ orderId: 'o1', lockId: 111, type: 'period', hours: 72 })
    expect(Object.keys(body).sort()).toEqual(['hours', 'lockId', 'orderId', 'type'])
    expect('number' in body).toBe(false)
  })

  it('הכפתור חסום עד שנבחר לוקר, ולא נשלחת בקשה', async () => {
    await renderExpanded([pickupOrder()])

    const button = screen.getByRole('button', { name: ASSIGN_BUTTON }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    await act(async () => {})
    expect(urlsCalled()).not.toContain(ASSIGN_URL)
  })

  it('בהצלחה הכרטיס מציג «לוקר 1», את הקוד ואת «תקף עד», וכפתור ההעתקה אח של הקוד ודסקטופ בלבד', async () => {
    await assignLock(res(200, { locker: NEW_LOCKER }))

    const scope = within(block())
    expect(scope.getByText('לוקר 1')).toBeInTheDocument()
    const code = scope.getByText('735160')
    expect(code).toHaveAttribute('dir', 'ltr')
    expect(code.className).toContain('select-all')
    expect(code.className).toContain('font-mono')
    expect(scope.getByText(`תקף עד ${formatEnd(NEW_LOCKER.end)}`)).toBeInTheDocument()

    const copy = screen.getByRole('button', { name: 'העתק קוד לוקר' })
    expect(copy.parentElement).toBe(code.parentElement)
    expect(copy.className).toContain('hidden')
    expect(copy.className).toContain('md:inline-flex')

    // אחרי שיוך אין יותר בחירה בכרטיס הזה
    expect(screen.queryByLabelText(SELECT_LABEL)).toBeNull()
  })

  it('בזמן הבקשה הכפתור קורא «משייך…» וחסום', async () => {
    let resolveAssign: (value: unknown) => void = () => {}
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      if (url === ASSIGN_URL) return new Promise(resolve => { resolveAssign = resolve })
      throw new Error(`unexpected adminFetch: ${url}`)
    })
    await renderExpanded([pickupOrder()])
    fireEvent.change(screen.getByLabelText(SELECT_LABEL), { target: { value: '111' } })
    fireEvent.click(screen.getByRole('button', { name: ASSIGN_BUTTON }))
    await act(async () => {})

    expect(screen.getByRole('button', { name: 'משייך…' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: ASSIGN_BUTTON })).toBeNull()

    await act(async () => {
      resolveAssign(res(200, { locker: NEW_LOCKER }))
    })
    expect(within(block()).getByText('לוקר 1')).toBeInTheDocument()
  })

  it('409 locker_taken — ההודעה בעברית עם מספר ההזמנה המחזיקה, ושום דבר לא שויך', async () => {
    await assignLock(res(409, { error: 'locker_taken', orderNumber: 1601 }))

    const scope = within(block())
    expect(scope.getByRole('alert')).toHaveTextContent('הלוקר כבר משויך להזמנה #1601')
    expect(screen.getByLabelText(SELECT_LABEL)).toBeInTheDocument()
    expect(screen.queryByText('735160')).toBeNull()
    expect(screen.getByRole('button', { name: ASSIGN_BUTTON })).toBeInTheDocument()
  })

  it('200 בלי קוד שמיש — שגיאה, לא תצוגת קוד ריקה', async () => {
    await assignLock(res(200, { locker: { ...NEW_LOCKER, code: '' } }))

    expect(within(block()).getByRole('alert')).toBeInTheDocument()
    expect(screen.getByLabelText(SELECT_LABEL)).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 4. כשל בטעינת רשימת המנעולים
// ---------------------------------------------------------------------------

describe('רשימת המנעולים לא נטענה', () => {
  it('תשובה שגויה — הודעת טעינה אחת, בלי בחירה ובלי קריסה', async () => {
    routes({ locks: res(503, { error: 'ttlock_not_configured' }) })
    await renderExpanded([pickupOrder()])

    expect(within(block()).getByRole('alert')).toHaveTextContent('לא הצלחנו לטעון את רשימת המנעולים')
    expect(screen.queryByLabelText(SELECT_LABEL)).toBeNull()
  })

  it('adminFetch שמחזיר undefined (כמו בסוויטות הקיימות) — אותה הודעה, בלי דחייה לא מטופלת', async () => {
    h.adminFetch.mockImplementation(async () => undefined)
    await renderExpanded([pickupOrder()])

    expect(within(block()).getByRole('alert')).toHaveTextContent('לא הצלחנו לטעון את רשימת המנעולים')
    expect(screen.queryByLabelText(SELECT_LABEL)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 5. שחרור מתוך הבלוק — אישור בתוך העמוד
// ---------------------------------------------------------------------------

describe('«שחרר לוקר»', () => {
  it('«ביטול» לא משנה כלום ולא קורא לשרת', async () => {
    routes({ locks: res(200, { locks: LOCKS }) })
    await renderExpanded([holderOrder()], 1601)

    // כרטיס שכבר משויך לא מבקש את רשימת המנעולים בכלל
    expect(urlsCalled()).not.toContain(LOCKS_URL)

    fireEvent.click(screen.getByRole('button', { name: 'שחרר לוקר' }))
    expect(screen.getByText('לשחרר את לוקר 3?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'ביטול' }))
    await act(async () => {})

    expect(urlsCalled()).not.toContain(RELEASE_URL)
    expect(within(block()).getByText('לוקר 3')).toBeInTheDocument()
    expect(screen.queryByText('לשחרר את לוקר 3?')).toBeNull()
  })

  it('«שחרר» שולח release ומנקה את הלוקר מהכרטיס', async () => {
    // TICKET-046D — the real route answers `releaseLocker`'s whole outcome, and a
    // successful release whose delete also succeeded is {released, codeDeleted}.
    // `{released: true}` alone is a shape it cannot produce: green, but no longer
    // describing the response it stands in for.
    routes({
      locks: res(200, { locks: LOCKS }),
      release: res(200, { released: true, codeDeleted: true }),
    })
    await renderExpanded([holderOrder()], 1601)

    fireEvent.click(screen.getByRole('button', { name: 'שחרר לוקר' }))
    fireEvent.click(screen.getByRole('button', { name: 'שחרר' }))
    await act(async () => {})

    const call = h.adminFetch.mock.calls.find(c => c[0] === RELEASE_URL)!
    expect(call[1].method).toBe('POST')
    expect(JSON.parse(call[1].body as string)).toEqual({ orderId: 'o2' })
    expect(screen.queryByText('482913')).toBeNull()
    expect(screen.getByLabelText(SELECT_LABEL)).toBeInTheDocument()
  })

  it('כשל בשחרור — שגיאה בעברית והלוקר נשאר', async () => {
    routes({ locks: res(200, { locks: LOCKS }), release: res(404, { error: 'order_not_found' }) })
    await renderExpanded([holderOrder()], 1601)

    fireEvent.click(screen.getByRole('button', { name: 'שחרר לוקר' }))
    fireEvent.click(screen.getByRole('button', { name: 'שחרר' }))
    await act(async () => {})

    expect(within(block()).getByRole('alert')).toHaveTextContent('ההזמנה לא נמצאה')
    expect(within(block()).getByText('לוקר 3')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 6. חד-פעמי מול לתקופה
// ---------------------------------------------------------------------------

describe('סוג הקוד', () => {
  it('ברירת המחדל היא «לתקופה» עם 72 שעות, הניתנות לעריכה בטווח 1–168', async () => {
    await renderExpanded([pickupOrder()])

    expect((screen.getByLabelText('סוג קוד') as HTMLSelectElement).value).toBe('period')
    const hours = screen.getByLabelText('שעות תוקף') as HTMLInputElement
    expect(hours.value).toBe('72')
    expect(hours.disabled).toBe(false)
    expect(hours).toHaveAttribute('min', '1')
    expect(hours).toHaveAttribute('max', '168')
  })

  it('«חד-פעמי» — שדה השעות חסום ומוצג המשפט על התוקף הקבוע', async () => {
    await renderExpanded([pickupOrder()])

    fireEvent.change(screen.getByLabelText('סוג קוד'), { target: { value: 'one_time' } })

    expect((screen.getByLabelText('שעות תוקף') as HTMLInputElement).disabled).toBe(true)
    expect(
      within(block()).getByText('בקוד חד-פעמי התוקף קבוע ולא תלוי בשדה הזה.')
    ).toBeInTheDocument()
  })

  it('לוקר משויך בקוד חד-פעמי — «לשימוש אחד, עד …» מתוך ה-end השמור', async () => {
    const order = holderOrder({
      locker: {
        ...(holderOrder().locker as Record<string, unknown>),
        type: 'one_time',
        end: ONE_TIME_END,
      },
    })
    await renderExpanded([order], 1601)

    const scope = within(block())
    // R3 (חוזה §8): הכרטיס נקרא גם יומיים אחרי השיוך, ולכן הוא נוקב ב-end
    // השמור ולא אומר «מעכשיו» — הניסוח ההוא נשאר רק בעמוד הלוקרים.
    expect(
      scope.getByText(`קוד חד-פעמי — לשימוש אחד, עד ${formatEnd(ONE_TIME_END)}`)
    ).toBeInTheDocument()
    expect(scope.queryByText(/תקף עד/)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 7. מובייל — שטחי לחיצה
// ---------------------------------------------------------------------------

describe('שטחי לחיצה במובייל', () => {
  it('הבחירה, שדה השעות והכפתור ברוחב מלא ובגובה 44px לפחות', async () => {
    await renderExpanded([pickupOrder()])

    for (const el of [
      screen.getByLabelText(SELECT_LABEL),
      screen.getByLabelText('סוג קוד'),
      screen.getByLabelText('שעות תוקף'),
      screen.getByRole('button', { name: ASSIGN_BUTTON }),
    ]) {
      expect(el.className).toMatch(/\bh-11\b|\bmin-h-\[44px\]/)
      expect(el.className).toMatch(/\bw-full\b/)
    }
  })

  it('«שחרר לוקר» ושני כפתורי האישור גם הם', async () => {
    routes({ locks: res(200, { locks: LOCKS }) })
    await renderExpanded([holderOrder()], 1601)

    const release = screen.getByRole('button', { name: 'שחרר לוקר' })
    expect(release.className).toMatch(/\bh-11\b|\bmin-h-\[44px\]/)

    fireEvent.click(release)
    for (const name of ['שחרר', 'ביטול']) {
      expect(screen.getByRole('button', { name }).className).toMatch(/\bh-11\b|\bmin-h-\[44px\]/)
    }
  })
})


// ───────────────────────────────────────────────────────────────────────────
// TICKET-046D — what the card says about the send, and about a code it could
// not delete. Both read fields the routes have been writing since 045B/047A
// and that NO UI has ever rendered: `locker.notify` had zero renderers across
// app/admin and components/admin, so every claim below is new on screen.
// ───────────────────────────────────────────────────────────────────────────

/** The same formatter the card uses — the assertion is on what the owner reads. */
function fmtEnd(end: number): string {
  return new Date(end).toLocaleString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** A leg as lib/locker-notify.ts writes it. */
function leg(sent: boolean, reason?: string) {
  return reason === undefined ? { sent, at: stamp } : { sent, reason, at: stamp }
}

function notified(whatsapp: ReturnType<typeof leg>, email: ReturnType<typeof leg>) {
  return holderOrder({
    locker: { ...(holderOrder().locker as Record<string, unknown>), notify: { whatsapp, email } },
  })
}

describe('order card — what was sent to the customer (§7, R43, R60)', () => {
  it('claims only that the template went out, and that the email carried the code', async () => {
    await renderExpanded([notified(leg(true), leg(true))], 1601)

    expect(within(block()).getByText('וואטסאפ: התבנית יצאה')).toBeTruthy()
    expect(within(block()).getByText('מייל: הקוד נשלח')).toBeTruthy()
  })

  it('never says the code was sent to the customer on the WhatsApp leg (R43/R44)', async () => {
    await renderExpanded([notified(leg(true), leg(true))], 1601)

    // The template goes out WITHOUT the code: it reaches the customer only after
    // they tap «פרטי האיסוף». A ✓ beside «וואטסאפ» under «נשלח ללקוח» is the exact
    // implication R43 forbids, and it is what §7's table said until 18.12.
    expect(within(block()).queryByText(/נשלח ללקוח/)).toBeNull()
    expect(within(block()).queryByText(/וואטסאפ.*✓/)).toBeNull()
  })

  it.each([
    ['whatsapp', 'whatsapp_failed', 'וואטסאפ לא נשלח (שליחת הוואטסאפ נכשלה)'],
    ['whatsapp', 'bad_phone', 'וואטסאפ לא נשלח (מספר הטלפון אינו תקין)'],
    ['whatsapp', 'bad_locker_window', 'וואטסאפ לא נשלח (טווח התוקף של הקוד אינו תקין)'],
    ['whatsapp', 'locker_released', 'וואטסאפ לא נשלח (הלוקר שוחרר — אין קוד לשלוח)'],
    ['email', 'no_email', 'מייל לא נשלח (לא נשלח מייל: אין כתובת מייל בהזמנה)'],
    ['email', 'resend_not_configured', 'מייל לא נשלח (לא נשלח מייל: שירות המייל אינו מוגדר)'],
    ['email', 'email_failed', 'מייל לא נשלח (שליחת המייל נכשלה)'],
  ])('%s leg, reason %s, reads in Hebrew (R35/R60)', async (which, reason, expected) => {
    const order =
      which === 'whatsapp' ? notified(leg(false, reason), leg(true)) : notified(leg(true), leg(false, reason))
    await renderExpanded([order], 1601)

    expect(within(block()).getByText(expected)).toBeTruthy()
  })

  it('falls back to «תקלת ManyChat» on the WhatsApp leg only', async () => {
    await renderExpanded([notified(leg(false, 'ManyChat custom field(s) not found: pickup_code'), leg(true))], 1601)

    expect(within(block()).getByText('וואטסאפ לא נשלח (תקלת ManyChat)')).toBeTruthy()
  })

  it('falls back to «שליחת המייל נכשלה» on the email leg — NOT to a ManyChat fault (R60)', async () => {
    // The whole point of R60's per-leg default: `no_email`, `resend_not_configured`
    // and `email_failed` reach the email leg only, so «תקלת ManyChat» there would
    // assert a fault in a service that was never involved.
    await renderExpanded([notified(leg(true), leg(false, 'Resend 429 rate limited'))], 1601)

    expect(within(block()).getByText('מייל לא נשלח (שליחת המייל נכשלה)')).toBeTruthy()
    expect(within(block()).queryByText(/ManyChat/)).toBeNull()
  })

  it('never shows the raw reason — it can carry a phone number or a code (R35)', async () => {
    // R34 — synthetic code, synthetic phone.
    await renderExpanded(
      [notified(leg(false, 'unparseable IL phone: 0509998877 code 14418730'), leg(true))],
      1601
    )

    const text = block().textContent ?? ''
    expect(text).not.toContain('0509998877')
    expect(text).not.toContain('14418730')
    expect(within(block()).getByText('וואטסאפ לא נשלח (תקלת ManyChat)')).toBeTruthy()
  })

  it('says nothing about sending when no send was ever recorded', async () => {
    await renderExpanded([holderOrder()], 1601)

    expect(within(block()).queryByText(/וואטסאפ/)).toBeNull()
    expect(within(block()).queryByText(/מייל/)).toBeNull()
  })
})

/** A released order that still owes a code — no `locker` field, by construction. */
function debtorOrder(reason = 'ttlock_delete_failed', endOffset = 3_600_000) {
  return pickupOrder({
    lockerPendingDeletes: [
      { lockId: 532323, number: 3, passcodeId: 7, code: '14418730', end: Date.now() + endOffset, lastTriedAt: stamp, reason },
    ],
    lockerPendingLockIds: [532323],
  })
}

describe('order card — a debt on a lock the order no longer holds (R70)', () => {
  it('warns about the live code on lock A while the order holds lock B', async () => {
    // R70 — assignment is blocked only by debts on the REQUESTED lock, so an order
    // released from A with a failed delete can be given B and hold it while A's
    // code is still live. Rendering the row only in the no-locker branch rested on
    // a universal that is true at the moment of release and not afterwards.
    const order = holderOrder({
      lockerPendingDeletes: [
        { lockId: 991_100, number: 5, passcodeId: 9, code: '26630011', end: Date.now() + 3_600_000, lastTriedAt: stamp, reason: 'ttlock_delete_failed' },
      ],
      lockerPendingLockIds: [991_100],
    })
    await renderExpanded([order], 1601)

    expect(
      within(block()).getByText(/הלוקר שוחרר, אבל הקוד לא נמחק מהמנעול ועדיין תקף עד/)
    ).toBeTruthy()
    // and it still shows the locker it DOES hold
    expect(within(block()).getByText('לוקר 3')).toBeTruthy()
  })

  it('stays quiet on a card holding a locker with nothing owed', async () => {
    await renderExpanded([holderOrder()], 1601)

    expect(within(block()).queryByText(/לא נמחק מהמנעול/)).toBeNull()
  })
})

describe('order card — a code we could not delete (§7, R62)', () => {
  it('says the released code is still valid, and offers to delete it again', async () => {
    await renderExpanded([debtorOrder()], 1592)

    expect(within(block()).getByText(/הלוקר שוחרר, אבל הקוד לא נמחק מהמנעול ועדיין תקף עד/)).toBeTruthy()
    expect(within(block()).getByRole('button', { name: 'נסה שוב למחוק' })).toBeTruthy()
  })

  it('claims no validity for a cleanup_failed record — the code is already gone (R62/R66)', async () => {
    await renderExpanded([debtorOrder('cleanup_failed')], 1592)

    expect(within(block()).queryByText(/עדיין תקף עד/)).toBeNull()
    expect(within(block()).getByText('הקוד כבר נמחק מהמנעול — נשאר רישום אצלנו שלא נוקה')).toBeTruthy()
    expect(within(block()).getByRole('button', { name: 'נקה את הרישום' })).toBeTruthy()
  })

  it('says nothing once the window has lapsed — a dead code opens no door (R12)', async () => {
    await renderExpanded([debtorOrder('ttlock_delete_failed', -1)], 1592)

    expect(within(block()).queryByText(/עדיין תקף עד/)).toBeNull()
    expect(within(block()).queryByRole('button', { name: 'נסה שוב למחוק' })).toBeNull()
  })

  it('never shows the stored code, even while reporting the debt (§4)', async () => {
    await renderExpanded([debtorOrder()], 1592)

    expect(block().textContent ?? '').not.toContain('14418730')
  })

  it('speaks for the LIVE debt when a settled record sits on the same lock', async () => {
    // Found by the sibling below. Picking the furthest `end` alone makes a
    // settled record out-rank a live one whenever its window runs longer, and the
    // card then says «הקוד כבר נמחק מהמנעול» about a lock whose code still opens.
    // That is the exact false all-clear R62 exists to prevent, so «live wins» has
    // to be the rule here as it already is on the lockers page.
    const order = pickupOrder({
      lockerPendingDeletes: [
        { lockId: 532323, number: 3, passcodeId: 7, code: '14418730', end: Date.now() + 3_600_000, lastTriedAt: stamp, reason: 'ttlock_delete_failed' },
        { lockId: 532323, number: 3, passcodeId: 8, code: '26630011', end: Date.now() + 7_200_000, lastTriedAt: stamp, reason: 'cleanup_failed' },
      ],
      lockerPendingLockIds: [532323],
    })
    await renderExpanded([order], 1592)

    expect(within(block()).getByText(/ועדיין תקף עד/)).toBeTruthy()
    expect(within(block()).queryByText(/נשאר רישום אצלנו שלא נוקה/)).toBeNull()

    // ...and the TIME is the live debt's. Asserting only the sentence let a hybrid
    // through that kept the live wording while showing the settled record's longer
    // window — a window belonging to a code that is already gone from the lock.
    const liveEnd = Date.now() + 3_600_000
    const settledEnd = Date.now() + 7_200_000
    expect(fmtEnd(liveEnd)).not.toBe(fmtEnd(settledEnd))
    expect(within(block()).getByText(new RegExp(fmtEnd(liveEnd)))).toBeTruthy()
    expect(within(block()).queryByText(new RegExp(fmtEnd(settledEnd)))).toBeNull()
  })

  it('drops every record this order owed on that lock, because the server cleared them all', async () => {
    // F3, card half — deliberately keyed on lockId, NOT on the single row acted on.
    // `retryPendingDelete` is scoped to one order and clears EVERY settled record
    // of that order on that lock before handling the blocking one, so one
    // `cleared: true` really does mean all of this order's rows there are gone.
    // (The lockers page is the opposite case: it holds OTHER orders' rows, which
    // the server did not touch — hence (lockId AND orderId) there.)
    const order = pickupOrder({
      lockerPendingDeletes: [
        { lockId: 532323, number: 3, passcodeId: 7, code: '14418730', end: Date.now() + 3_600_000, lastTriedAt: stamp, reason: 'ttlock_delete_failed' },
        { lockId: 532323, number: 3, passcodeId: 8, code: '26630011', end: Date.now() + 7_200_000, lastTriedAt: stamp, reason: 'cleanup_failed' },
      ],
      lockerPendingLockIds: [532323],
    })
    routes({ locks: res(200, { locks: LOCKS }), retry: res(200, { cleared: true }) })
    await renderExpanded([order], 1592)

    fireEvent.click(within(block()).getByRole('button', { name: 'נסה שוב למחוק' }))
    await act(async () => {})

    expect(within(block()).queryByText(/עדיין תקף עד/)).toBeNull()
    expect(within(block()).queryByText(/נשאר רישום אצלנו שלא נוקה/)).toBeNull()
  })

  it('says «מוחק…» on a live row and «מנקה…» on a settled one (R71)', async () => {
    const pendingRetry = { ok: true, status: 200, json: () => new Promise(() => {}) }

    routes({ locks: res(200, { locks: LOCKS }), retry: pendingRetry })
    await renderExpanded([debtorOrder()], 1592)
    fireEvent.click(within(block()).getByRole('button', { name: 'נסה שוב למחוק' }))
    await act(async () => {})
    expect(within(block()).getByText('מוחק…')).toBeTruthy()

    cleanup()
    routes({ locks: res(200, { locks: LOCKS }), retry: pendingRetry })
    await renderExpanded([debtorOrder('cleanup_failed')], 1592)
    fireEvent.click(within(block()).getByRole('button', { name: 'נקה את הרישום' }))
    await act(async () => {})
    expect(within(block()).getByText('מנקה…')).toBeTruthy()
  })

  it('tells the owner the code may still open when the delete fails (R71)', async () => {
    // The card swallowed failures silently: the owner pressed, nothing moved, and
    // nothing said why — on the one row that means a door can still be opened.
    routes({
      locks: res(200, { locks: LOCKS }),
      retry: res(200, { cleared: false, reason: 'ttlock_delete_failed' }),
    })
    await renderExpanded([debtorOrder()], 1592)

    fireEvent.click(within(block()).getByRole('button', { name: 'נסה שוב למחוק' }))
    await act(async () => {})

    expect(within(block()).getByText('המחיקה לא הצליחה — הקוד עדיין עשוי לפתוח')).toBeTruthy()
    // and the row itself stays, because the code is still live
    expect(within(block()).getByText(/ועדיין תקף עד/)).toBeTruthy()
  })

  it('tells the owner the record is still there when the clear fails (R71)', async () => {
    routes({ locks: res(200, { locks: LOCKS }), retry: res(200, { cleared: false }) })
    await renderExpanded([debtorOrder('cleanup_failed')], 1592)

    fireEvent.click(within(block()).getByRole('button', { name: 'נקה את הרישום' }))
    await act(async () => {})

    expect(within(block()).getByText('לא הצלחנו לנקות את הרישום — נסו שוב')).toBeTruthy()
  })

  it('sends the retry with the order and the lock it belongs to', async () => {
    routes({ locks: res(200, { locks: LOCKS }), retry: res(200, { cleared: true }) })
    await renderExpanded([debtorOrder()], 1592)

    fireEvent.click(within(block()).getByRole('button', { name: 'נסה שוב למחוק' }))
    await act(async () => {})

    // Without orderId the route cannot find the debt, and the button would be dead
    // on arrival — the class of defect R30/R59 keep catching.
    expect(retryBodies).toEqual([{ orderId: 'o1', lockId: 532323 }])
  })
})
