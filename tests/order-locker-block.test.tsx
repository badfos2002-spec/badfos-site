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

type Routes = { locks?: unknown; assign?: unknown; release?: unknown }

/** adminFetch לפי כתובת. כל כתובת שלא הוגדרה זורקת — כדי שקריאה לא צפויה תיראה. */
function routes(map: Routes) {
  h.adminFetch.mockImplementation(async (url: string) => {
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
    routes({ locks: res(200, { locks: LOCKS }), release: res(200, { released: true }) })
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
