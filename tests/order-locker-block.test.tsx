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

const h = vi.hoisted(() => ({
  orders: [] as unknown[],
  adminFetch: vi.fn(),
  /** TICKET-048B — the live snapshot callback. A test re-fires it to change the
   *  card's props WHILE the renew dialog is open; without that there is no way to
   *  tell «captured at open» from «re-read at confirm» (TDD 11). */
  emit: null as null | ((orders: unknown[]) => void),
}))

vi.mock('@/lib/db', () => ({
  onOrdersSnapshot: (cb: (orders: unknown[]) => void) => {
    h.emit = cb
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

type Routes = {
  locks?: unknown
  assign?: unknown
  release?: unknown
  retry?: unknown
  renew?: unknown
  notify?: unknown
}
/** TICKET-046D — POST /api/admin/ttlock/locker-delete-retry, with its payload. */
const RETRY_URL = '/api/admin/ttlock/locker-delete-retry'
let retryBodies: unknown[] = []

/** TICKET-048B — POST /api/admin/ttlock/renew, with every body it was sent. */
const RENEW_URL = '/api/admin/ttlock/renew'
let renewBodies: unknown[] = []

/** TICKET-049A — POST /api/admin/ttlock/notify, with every body it was sent. The
 *  route has shipped since 047A with NO caller at all, so every call recorded here
 *  is new behaviour. */
const NOTIFY_URL = '/api/admin/ttlock/notify'
let notifyBodies: unknown[] = []
const RESEND_BUTTON = 'שלח שוב ללקוח'
const RESEND_BUSY = 'שולח שוב…'

/** adminFetch לפי כתובת. כל כתובת שלא הוגדרה זורקת — כדי שקריאה לא צפויה תיראה. */
function routes(map: Routes) {
  h.adminFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === RETRY_URL) retryBodies.push(JSON.parse(String(init?.body ?? '{}')))
    if (url === RENEW_URL) renewBodies.push(JSON.parse(String(init?.body ?? '{}')))
    if (url === NOTIFY_URL) notifyBodies.push(JSON.parse(String(init?.body ?? '{}')))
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
    if (url === RENEW_URL) {
      if (!map.renew) throw new Error('renew route not stubbed')
      return map.renew
    }
    if (url === NOTIFY_URL) {
      if (!map.notify) throw new Error('notify route not stubbed')
      return map.notify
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
      // TICKET-048B — יחסי לשעון, בכיוון הבטוח (R38): הקוד הזה אמור להיות **חי**
      // בכל ריצה, והתאריך הקבוע שעמד כאן היה פג מעצמו ב-21.12.2026 ומדליק את
      // השורה האדומה בכל בדיקת מחזיק בקובץ. `start`/`assignedAt` נשארים קבועים —
      // הם לעולם אינם נמדדים מול השעון.
      end: Date.now() + 72 * 3_600_000,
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

/**
 * ה-end השמור של קוד חד-פעמי — 6 שעות מרגע השיוך, כפי שהשרת כתב אותו.
 *
 * TICKET-048B — **יחסי לשעון, בכיוון הבטוח (R38).** מאז שהכרטיס מסתיר את שורת
 * התוקף על קוד שפג, ה-end הזה נמדד מול השעון, ו-`2026-12-18T16:00Z` הקבוע כבר
 * היה בעבר בזמן שנכתבה השורה הזאת — כלומר הבדיקה הייתה טוענת «קוד חי» על
 * פיקסצ'רה פגה, ומאדימה על המימוש הנכון. חסם עליון בעתיד הוא הכיוון שאינו
 * מתהפך מעצמו.
 */
const ONE_TIME_END = Date.now() + 6 * 3_600_000

function urlsCalled(): string[] {
  return h.adminFetch.mock.calls.map(c => c[0] as string)
}

beforeEach(() => {
  retryBodies = []
  renewBodies = []
  notifyBodies = []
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
    // TICKET-048B — יחסי לשעון, בכיוון הבטוח (R38), מאותה סיבה כמו ב-`holderOrder`.
    end: Date.now() + 72 * 3_600_000,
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

  it('«קוד חדש» ושני כפתורי דיאלוג החידוש גם הם (TICKET-048B)', async () => {
    routes({ locks: res(200, { locks: LOCKS }) })
    await renderExpanded([holderOrder()], 1601)

    // The three buttons this ticket ADDED were the only ones in the block with no
    // floor pinned anywhere: the two cases above cover the assign fields, «שחרר
    // לוקר» and the RELEASE dialog, and stop there. The floor could have been
    // deleted from all three without a single test going red.
    //
    // Same regex and same shape as the case above on purpose: jsdom does not lay
    // out, so a class pin is all this layer can witness — but the floor and the
    // 4px vertical overflow are two different claims, and only the second one is
    // beyond what a test can reach.
    const renewBtn = screen.getByRole('button', { name: RENEW_BUTTON })
    expect(renewBtn.className).toMatch(/\bh-11\b|\bmin-h-\[44px\]/)

    fireEvent.click(renewBtn)
    for (const name of [RENEW_CONFIRM, 'ביטול']) {
      expect(screen.getByRole('button', { name }).className).toMatch(/\bh-11\b|\bmin-h-\[44px\]/)
    }
  })

  it('«שלח שוב ללקוח» גם הוא, והרצפה אינה מאחורי prefix (TICKET-049A)', async () => {
    routes({ locks: res(200, { locks: LOCKS }) })
    await renderExpanded([notified(leg(false, 'whatsapp_failed'), leg(true))], 1601)

    // 048B's floor was forgotten here and caught only AFTER the report — deleting it
    // from all three buttons reddened 0 of 166. This case is the reason the next one
    // cannot repeat that.
    //
    // NOT the `\b…\b` regex the three cases above use: `\bh-11\b` matches INSIDE
    // `sm:h-11`, because `\b` sits happily between `:` and `h`. A floor that only
    // applies from the `sm` breakpoint is no floor at 390 — which is the width this
    // whole describe exists for (049 candidate no. 6). `(^|\s)` is what refuses it.
    const cls = within(block()).getByRole('button', { name: RESEND_BUTTON }).className
    expect(cls).toMatch(/(^|\s)(h-11|min-h-\[44px\])(\s|$)/)
    expect(cls).not.toMatch(/(^|\s)sm:(h-11|min-h-\[44px\])(\s|$)/)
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

// ---------------------------------------------------------------------------
// TICKET-048B — «קוד חדש» לאותו לוקר, וקוד שפג
// ---------------------------------------------------------------------------

const RENEW_BUTTON = 'קוד חדש'
const RENEW_CONFIRM = 'צור קוד חדש ושלח ללקוח'
/** The component's own two sentences, asserted verbatim as the rest of this
 *  suite does: the component must REUSE `HOURS_RANGE_ERROR` and
 *  `CLIENT_FAILURES.malformed_passcode_response` rather than grow a second copy,
 *  and these literals are what goes red if a copy drifts from either. */
const HOURS_RANGE_ERROR_TEXT = 'שעות תוקף: בין 1 ל-168'
/**
 * B2 — **past tense, and that is the whole point.** Two earlier wordings were
 * withdrawn for the same reason, both of them text that reality overtakes:
 *  - «שורת המחיקה תופיע אחרי רענון» — a promise about the future, and false the
 *    moment it is written: the orders page carries a LIVE snapshot
 *    (`lib/db.ts:298` → `setOrders(updatedOrders)`), so the amber row arrives by
 *    itself, beside the sentence saying it had not.
 *  - «הקוד הישן עדיין לא נמחק» — a claim about the PRESENT, which expires inside
 *    the same card: the owner presses «נסה שוב למחוק», the row clears, and the
 *    sentence above it still says «עדיין לא».
 * Phrased as evidence about THIS call, it can never go stale — no mechanism, no
 * binding, no clearing. Same fact, different tense.
 */
const PENDING_NOTICE = 'מחיקת הקוד הישן לא הצליחה במהלך החידוש'
const MALFORMED_TEXT = 'TTLock לא החזיר קוד'

/** The renewed locker the route answers with — a DIFFERENT passcodeId and code
 *  from `holderOrder()`'s, so that a card still showing the old one is visible. */
const RENEWED = {
  lockId: 532323,
  number: 3,
  code: '907241',
  passcodeId: 55,
  type: 'period',
  start: Date.parse('2026-12-18T12:00:00Z'),
  end: Date.parse('2026-12-21T12:00:00Z'),
  assignedAt: Date.parse('2026-12-18T10:00:00Z'),
  renewedAt: Date.parse('2026-12-18T12:00:00Z'),
}

/** Open the renew dialog on the holder card and confirm it. */
async function renew(renewRes: unknown, order = holderOrder()) {
  routes({ locks: res(200, { locks: LOCKS }), renew: renewRes })
  await renderExpanded([order], 1601)
  fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
  await act(async () => {})
  fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
  await act(async () => {})
}

describe('TICKET-048B — «קוד חדש»: הכפתור ומשטח הבקשה', () => {
  it('מופיע רק כשההזמנה מחזיקה לוקר, ולא כשאין לוקר (TDD 1)', async () => {
    await renderExpanded([holderOrder()], 1601)
    expect(within(block()).getByRole('button', { name: RENEW_BUTTON })).toBeTruthy()

    cleanup()
    await renderExpanded([pickupOrder()])
    expect(within(block()).queryByRole('button', { name: RENEW_BUTTON })).toBeNull()
  })

  it('אישור שולח קריאה אחת עם ארבעת השדות, ו-expectedPasscodeId הוא זה שהוצג (TDD 2)', async () => {
    await renew(res(200, { locker: RENEWED, oldCode: 'deleted' }))

    // Exactly one call, and the whole body: a missing `expectedPasscodeId` is a
    // 400 on every click, and `toEqual` is what makes its absence red (R17).
    expect(renewBodies).toEqual([
      { orderId: 'o2', expectedPasscodeId: 7, type: 'period', hours: 72 },
    ])
    expect(urlsCalled().filter(u => u === RENEW_URL)).toHaveLength(1)
    // 7 is `holderOrder().locker.passcodeId` — the code the admin was looking at.
    expect((holderOrder().locker as { passcodeId: number }).passcodeId).toBe(7)
  })

  it('בהצלחה מוצג הקוד החדש במקום הישן (TDD 2)', async () => {
    await renew(res(200, { locker: RENEWED, oldCode: 'deleted' }))

    const scope = within(block())
    expect(scope.getByText('907241')).toBeTruthy()
    expect(scope.queryByText('482913')).toBeNull()
    expect(scope.getByText('לוקר 3')).toBeTruthy()
  })

  it('הכפתור חסום וקורא «יוצר קוד…» כל עוד הבקשה באוויר', async () => {
    let finish: (value: unknown) => void = () => {}
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      if (url === RENEW_URL) return new Promise(resolve => { finish = resolve })
      throw new Error(`unexpected adminFetch: ${url}`)
    })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    // A second tap must not fire a second renew: the first one invalidates the
    // passcodeId the second would send, so it would paint `passcode_mismatch`
    // over a renewal that actually succeeded.
    const busy = within(block()).getByRole('button', { name: 'יוצר קוד…' }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
    fireEvent.click(busy)
    await act(async () => {})
    expect(urlsCalled().filter(u => u === RENEW_URL)).toHaveLength(1)

    await act(async () => { finish(res(200, { locker: RENEWED, oldCode: 'deleted' })) })
  })

  it('«ביטול» סוגר בלי לשלוח דבר', async () => {
    routes({ locks: res(200, { locks: LOCKS }) })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: 'ביטול' }))
    await act(async () => {})

    expect(urlsCalled()).not.toContain(RENEW_URL)
    expect(within(block()).queryByRole('button', { name: RENEW_CONFIRM })).toBeNull()
  })

  it('«לתקופה» שולח את ערך השדה עצמו, ולא את ברירת המחדל (F7, הכיוון השני)', async () => {
    routes({ locks: res(200, { locks: LOCKS }), renew: res(200, { locker: RENEWED, oldCode: 'deleted' }) })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.change(within(block()).getByLabelText('שעות תוקף'), { target: { value: '24' } })
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    // Without this, «always send 72» would satisfy the one_time case and silently
    // ignore every window the owner ever chooses.
    expect(renewBodies).toEqual([
      { orderId: 'o2', expectedPasscodeId: 7, type: 'period', hours: 24 },
    ])
  })

  it('ה-expectedPasscodeId נלכד בפתיחת הדיאלוג ואינו נקרא מחדש באישור (TDD 11 / R75)', async () => {
    routes({ locks: res(200, { locks: LOCKS }), renew: res(200, { locker: RENEWED, oldCode: 'deleted' }) })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})

    // The locker is reassigned while the dialog sits open: the card's props change
    // under it. R75's whole purpose is that the server then REFUSES, so the value
    // sent must be the one the admin actually looked at (7), never the fresh one.
    const moved = holderOrder({
      locker: { ...(holderOrder().locker as Record<string, unknown>), passcodeId: 4242, code: '111111' },
    })
    await act(async () => { h.emit!([moved]) })

    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    expect(renewBodies).toEqual([
      { orderId: 'o2', expectedPasscodeId: 7, type: 'period', hours: 72 },
    ])
  })

  it('«לתקופה» עם ערך מחוץ לטווח → נעצר בדיאלוג, בלי לפנות לרשת', async () => {
    routes({ locks: res(200, { locks: LOCKS }) })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.change(within(block()).getByLabelText('שעות תוקף'), { target: { value: '0' } })
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    expect(within(block()).getByText(HOURS_RANGE_ERROR_TEXT)).toBeTruthy()
    expect(urlsCalled()).not.toContain(RENEW_URL)
  })

  it('«חד-פעמי» נושא תמיד את ברירת המחדל 72, גם אם בשדה נשאר ערך פסול (F7)', async () => {
    routes({ locks: res(200, { locks: LOCKS }), renew: res(200, { locker: RENEWED, oldCode: 'deleted' }) })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    // The stale remainder, and it IS the original defect: 200 typed while «לתקופה»
    // was selected, then the type switched. Without this fixture the remainder rides
    // along into the request and brings back the very 400-on-a-disabled-field the
    // ruling removes.
    fireEvent.change(within(block()).getByLabelText('שעות תוקף'), { target: { value: '200' } })
    fireEvent.change(within(block()).getByLabelText('סוג קוד'), { target: { value: 'one_time' } })
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    // The route validates `hours` for one_time as well and then ignores the value,
    // so an always-valid value removes the 400 instead of explaining it — and the
    // owner is never asked to fix a field whose value does not matter.
    expect(renewBodies).toEqual([
      { orderId: 'o2', expectedPasscodeId: 7, type: 'one_time', hours: 72 },
    ])
    expect(within(block()).queryByText(HOURS_RANGE_ERROR_TEXT)).toBeNull()
    expect(within(block()).getByText('907241')).toBeTruthy()
  })
})

describe('TICKET-048B — הטוקנים של החידוש בעברית (TDD 2ב / 10, R35/R68)', () => {
  const CASES: [string, number, string][] = [
    ['bad_params', 400, 'הפרמטרים לא תקינים'],
    ['order_not_found', 404, 'ההזמנה לא נמצאה'],
    ['order_has_no_locker', 409, 'ההזמנה כבר לא מחזיקה לוקר — רענן את הדף'],
    ['passcode_mismatch', 409, 'הקוד שעל המסך כבר לא העדכני — רענן את הדף ונסה שוב'],
    ['locker_code_pending', 409, 'יש קוד שממתין למחיקה על המנעול הזה — נסה שוב בעוד רגע'],
    ['locker_code_pending_unverified', 409, 'מחיקת הקוד הקודם עדיין לא אומתה — נסה שוב בעוד רגע'],
    ['create_failed', 502, 'המנעול לא ענה — נסה שוב'],
  ]

  it.each(CASES)('%s → ההודעה שבטבלה', async (token, status, message) => {
    await renew(res(status, { error: token }))

    expect(within(block()).getByRole('alert').textContent).toBe(message)
    // A refused renew leaves the old code standing — the order never moved.
    expect(within(block()).getByText('482913')).toBeTruthy()
  })

  it('כל שבע ההודעות שונות זו מזו — אחרת שורה אחת טוענת על שני מצבים (R66)', () => {
    expect(new Set(CASES.map(c => c[2])).size).toBe(CASES.length)
  })

  it('טוקן שאינו מוכר → ההודעה הגנרית, ולא שתיקה ולא אנגלית (TDD 10 / R68)', async () => {
    await renew(res(418, { error: 'a_token_no_screen_knows' }))

    const alert = within(block()).getByRole('alert')
    expect(alert.textContent).toBe('השרת החזיר שגיאה (418)')
    expect(alert.textContent).not.toContain('a_token_no_screen_knows')
  })

  it('נפילת הרשת עצמה אומרת משהו, ולא נבלעת (TDD 6)', async () => {
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      throw new Error('network down')
    })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    expect(within(block()).getByRole('alert').textContent).toBe('לא הצלחנו ליצור קוד חדש')
  })

  it('200 בלי קוד שמיש אינו נראה כהצלחה', async () => {
    await renew(res(200, { locker: { ...RENEWED, code: '  ' }, oldCode: 'deleted' }))

    expect(within(block()).getByRole('alert').textContent).toBe(MALFORMED_TEXT)
    expect(within(block()).getByText('482913')).toBeTruthy()
  })
})

describe('TICKET-048B — `oldCode` כהודעה רגעית בלבד (TDD 9 / B2)', () => {
  it("'pending' → נאמר לבעלים שהקוד הישן לא נמחק", async () => {
    await renew(res(200, { locker: RENEWED, oldCode: 'pending', reason: 'ttlock_delete_failed' }))

    // B2, as corrected — the amber row arrives by itself through the live snapshot,
    // so there is no refresh to announce. What IS worth saying at the moment of the
    // click is which of the three things happened to the old code, and this is the
    // only surface that can say it if the listener is delayed or dropped. The row
    // itself still comes from the DOCUMENT and never from this response (R62).
    expect(within(block()).getByText(PENDING_NOTICE)).toBeTruthy()
  })

  it("'pending' — ההודעה אינה מבטיחה דבר על רענון או על עתיד", async () => {
    await renew(res(200, { locker: RENEWED, oldCode: 'pending', reason: 'ttlock_delete_failed' }))

    // The live listener may be delayed or dropped, so the sentence must stand on its
    // own as a statement about what just happened — and must not tell the owner to
    // wait for something that may already have arrived.
    const text = within(block()).getByText(PENDING_NOTICE).textContent ?? ''
    expect(text).not.toContain('רענון')
    expect(text).not.toContain('תופיע')
    // And not the present tense either: «עדיין לא» is a claim about the world that
    // the very next click can falsify.
    expect(text).not.toContain('עדיין')
  })

  it('וההודעה אינה מתיישנת גם אחרי שהמחיקה החוזרת הצליחה והשורה נעלמה', async () => {
    const owing = holderOrder({
      lockerPendingDeletes: [
        { lockId: 532323, number: 3, passcodeId: 7, code: '14418730', end: Date.now() + 3_600_000, lastTriedAt: stamp, reason: 'ttlock_delete_failed' },
      ],
      lockerPendingLockIds: [532323],
    })
    routes({
      locks: res(200, { locks: LOCKS }),
      renew: res(200, { locker: RENEWED, oldCode: 'pending', reason: 'ttlock_delete_failed' }),
      retry: res(200, { cleared: true }),
    })
    await renderExpanded([owing], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})

    fireEvent.click(within(block()).getByRole('button', { name: 'נסה שוב למחוק' }))
    await act(async () => {})

    // The row is gone — the delete finally worked — and the sentence is STILL true,
    // because it reports what happened during the renewal and not what is the case
    // now. Both surfaces are correct at the same time, which is exactly what the
    // past tense buys and what no amount of clearing logic would have bought.
    expect(within(block()).queryByText(/לא נמחק מהמנעול ועדיין תקף עד/)).toBeNull()
    expect(within(block()).queryByText(/הקוד הקודם לא נמחק/)).toBeNull()
    expect(within(block()).getByText(PENDING_NOTICE)).toBeTruthy()
  })

  it("'pending' אינו מייצר שורה כתומה מהתשובה (R62)", async () => {
    await renew(res(200, { locker: RENEWED, oldCode: 'pending', reason: 'ttlock_delete_failed' }))

    // The amber row is the DOCUMENT's claim. This order carries no debt row, so a
    // card that shows one is reading the response — the false amber R62 forbids.
    expect(within(block()).queryByText(/לא נמחק מהמנעול ועדיין תקף עד/)).toBeNull()
    expect(within(block()).queryByRole('button', { name: 'נסה שוב למחוק' })).toBeNull()
  })

  it.each(['deleted', 'lapsed'])("'%s' → בלי משפט אישור כלל", async (oldCode) => {
    await renew(res(200, { locker: RENEWED, oldCode }))

    expect(within(block()).queryByText(PENDING_NOTICE)).toBeNull()
    expect(within(block()).getByText('907241')).toBeTruthy()
  })

  it('ההודעה נעלמת ברגע שהלוקר שעל הכרטיס אינו הקוד שעליו היא מדברת (F6)', async () => {
    await renew(res(200, { locker: RENEWED, oldCode: 'pending', reason: 'ttlock_delete_failed' }))
    expect(within(block()).getByText(PENDING_NOTICE)).toBeTruthy()

    // The same live snapshot that falsified the «after a refresh» wording: the card
    // learns the locker moved on. The sentence is about RENEWED's predecessor, so it
    // must not survive a card that no longer holds RENEWED.
    const moved = holderOrder({
      locker: { ...(holderOrder().locker as Record<string, unknown>), passcodeId: 4242, code: '111111' },
    })
    await act(async () => { h.emit!([moved]) })

    expect(within(block()).queryByText(PENDING_NOTICE)).toBeNull()
  })

  it('ולא שורדת את הרצף «חידוש pending → שחרור → שיוך חדש» (F6)', async () => {
    routes({
      locks: res(200, { locks: LOCKS }),
      renew: res(200, { locker: RENEWED, oldCode: 'pending', reason: 'ttlock_delete_failed' }),
      release: res(200, { released: true }),
      assign: res(200, { locker: { ...RENEWED, lockId: 111, number: 1, code: '735160', passcodeId: 99 } }),
    })
    await renderExpanded([holderOrder()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_BUTTON }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: RENEW_CONFIRM }))
    await act(async () => {})
    expect(within(block()).getByText(PENDING_NOTICE)).toBeTruthy()

    fireEvent.click(within(block()).getByRole('button', { name: 'שחרר לוקר' }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: 'שחרר' }))
    await act(async () => {})
    fireEvent.change(within(block()).getByLabelText(SELECT_LABEL), { target: { value: '111' } })
    fireEvent.click(within(block()).getByRole('button', { name: ASSIGN_BUTTON }))
    await act(async () => {})

    // Two assignments later, beside a brand-new code, the sentence would be about a
    // code the owner can no longer act on at all.
    expect(within(block()).getByText('735160')).toBeTruthy()
    expect(within(block()).queryByText(PENDING_NOTICE)).toBeNull()
  })

  it("'deleted' עם חוב חי במסמך → השורה כן מופיעה, כי מקורה המסמך (הכיוון השני)", async () => {
    // The killer for the two absence cases above: a card that never renders the
    // row at all would pass them both. Same flow, same 200, the ONLY difference is
    // a live debt in the document — and that is what the row answers to (R62).
    const order = holderOrder({
      lockerPendingDeletes: [
        { lockId: 532323, number: 3, passcodeId: 7, code: '14418730', end: Date.now() + 3_600_000, lastTriedAt: stamp, reason: 'ttlock_delete_failed' },
      ],
      lockerPendingLockIds: [532323],
    })
    await renew(res(200, { locker: RENEWED, oldCode: 'deleted' }), order)

    expect(within(block()).getByText(/הקוד הקודם לא נמחק מהמנעול ועדיין תקף עד/)).toBeTruthy()
  })
})

describe('TICKET-048B — F4: הנוסח עוקב אחרי החוב שהשורה בחרה (R66/R80)', () => {
  // The clock is pinned so the two ends are exact: the assertion names the
  // timestamp, which is how «the row picked the other debt» goes red instead of
  // passing on a sentence that happens to match.
  const NOW = Date.parse('2026-12-19T09:00:00Z')
  const NEAR = NOW + 3_600_000
  const FAR = NOW + 7_200_000
  const HELD = 532323
  const RELEASED = 991_100

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function debt(lockId: number, end: number) {
    return { lockId, number: lockId === HELD ? 3 : 5, passcodeId: 7, code: '14418730', end, lastTriedAt: stamp, reason: 'ttlock_delete_failed' }
  }
  /** An order HOLDING lock 3 that owes on both lock 3 and a lock it released.
   *  `DebtLine` renders ONE row — the furthest `end` — so both wordings are
   *  reachable from one fixture, and only the selected debt may speak. */
  function owingBoth(heldEnd: number, releasedEnd: number) {
    const debts = [debt(HELD, heldEnd), debt(RELEASED, releasedEnd)]
    return holderOrder({ lockerPendingDeletes: debts, lockerPendingLockIds: debts.map(d => d.lockId) })
  }

  it('כשהחוב הרחוק הוא על המנעול המוחזק → «הקוד הקודם», עם ה-end שלו', async () => {
    await renderExpanded([owingBoth(FAR, NEAR)], 1601)

    const scope = within(block())
    expect(scope.getByText(`הקוד הקודם לא נמחק מהמנעול ועדיין תקף עד ${formatEnd(FAR)}`)).toBeTruthy()
    // 048A made «הלוקר שוחרר» false about a lock the order still holds.
    expect(scope.queryByText(/הלוקר שוחרר/)).toBeNull()
    expect(scope.getByText('לוקר 3')).toBeTruthy()
  })

  it('כשהחוב הרחוק הוא על מנעול ששוחרר → הנוסח הקיים, עם ה-end שלו', async () => {
    await renderExpanded([owingBoth(NEAR, FAR)], 1601)

    const scope = within(block())
    // The same card, the same held locker, the same two debts — only which one is
    // furthest changed. An implementation asking «is there a debt on the held
    // lock?» answers «הקוד הקודם» here too, and that is the false claim.
    expect(
      scope.getByText(`הלוקר שוחרר, אבל הקוד לא נמחק מהמנעול ועדיין תקף עד ${formatEnd(FAR)}`)
    ).toBeTruthy()
    expect(scope.queryByText(/הקוד הקודם לא נמחק/)).toBeNull()
  })

  it('«נסה שוב למחוק» קיים בשני המצבים — הפעולה לא השתנתה, רק המשפט', async () => {
    await renderExpanded([owingBoth(FAR, NEAR)], 1601)
    expect(within(block()).getByRole('button', { name: 'נסה שוב למחוק' })).toBeTruthy()

    cleanup()
    await renderExpanded([owingBoth(NEAR, FAR)], 1601)
    expect(within(block()).getByRole('button', { name: 'נסה שוב למחוק' })).toBeTruthy()
  })

  it('בלי לוקר כלל → הנוסח הקיים, בלי שומר נוסף (R70)', async () => {
    // `debt.lockId === order.locker?.lockId` is already false when there is no
    // locker, so the released branch needs no extra guard.
    await renderExpanded([debtorOrder()], 1592)
    expect(within(block()).getByText(/הלוקר שוחרר, אבל הקוד לא נמחק מהמנעול ועדיין תקף עד/)).toBeTruthy()
    expect(within(block()).queryByText(/הקוד הקודם לא נמחק/)).toBeNull()
  })
})

describe('TICKET-048B — קוד שפג בכרטיס (TDD 4/5/7, R38)', () => {
  // R38 — the clock is pinned, because `>` versus `>=` cannot be measured without
  // it, and a fixture whose meaning flips as the real date moves is the failure
  // that looks identical to green.
  const NOW = Date.parse('2026-12-19T09:00:00Z')
  const LAPSED_END = Date.parse('2026-12-19T08:00:00Z')
  const LIVE_END = Date.parse('2026-12-19T10:00:00Z')

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** `end` differs from `start`, from `assignedAt` and from any debt end, so a card
   *  that prints the wrong timestamp goes red instead of passing on a coincidence. */
  function withEnd(end: number) {
    return holderOrder({
      locker: { ...(holderOrder().locker as Record<string, unknown>), end },
    })
  }

  it('end בעבר → השורה האדומה עם הזמן והמספר, ו«תקף עד» נעלמת (TDD 4/7)', async () => {
    await renderExpanded([withEnd(LAPSED_END)], 1601)

    const scope = within(block())
    const line = scope.getByText(`הקוד פג ב-${formatEnd(LAPSED_END)} — ההזמנה עדיין בלוקר 3`)
    expect(line).toBeTruthy()
    expect(line.className).toContain('red')
    // Both claims in ONE case: a builder who adds the red line and leaves «תקף עד»
    // standing would otherwise stay green on the very two-line state the ruling
    // exists to prevent.
    expect(scope.queryByText(/תקף עד/)).toBeNull()
    expect(scope.queryByText(/לשימוש אחד, עד/)).toBeNull()
  })

  it('end בעתיד → אין שורה אדומה, ו«תקף עד» כן מורכב (TDD 4)', async () => {
    await renderExpanded([withEnd(LIVE_END)], 1601)

    const scope = within(block())
    expect(scope.queryByText(/הקוד פג ב-/)).toBeNull()
    expect(scope.getByText(`תקף עד ${formatEnd(LIVE_END)}`)).toBeTruthy()
  })

  it('end שווה בדיוק לעכשיו → פג (הגבול הוא end <= now)', async () => {
    await renderExpanded([withEnd(NOW)], 1601)

    expect(within(block()).getByText(`הקוד פג ב-${formatEnd(NOW)} — ההזמנה עדיין בלוקר 3`)).toBeTruthy()
  })

  it('קוד חד-פעמי שפג → גם שורתו אינה מורכבת', async () => {
    const order = holderOrder({
      locker: { ...(holderOrder().locker as Record<string, unknown>), type: 'one_time', end: LAPSED_END },
    })
    await renderExpanded([order], 1601)

    expect(within(block()).queryByText(/לשימוש אחד, עד/)).toBeNull()
    expect(within(block()).getByText(`הקוד פג ב-${formatEnd(LAPSED_END)} — ההזמנה עדיין בלוקר 3`)).toBeTruthy()
  })

  it('פקיעה אינה משנה תפוסה: הלוקר, הקוד ו«שחרר לוקר» נשארים (TDD 5)', async () => {
    await renderExpanded([withEnd(LAPSED_END)], 1601)

    const scope = within(block())
    // «הקוד פג» is not «אין קוד»: the parcel is still inside and the order still
    // holds the locker, so nothing here may read as free.
    expect(scope.getByText('לוקר 3')).toBeTruthy()
    expect(scope.getByText('482913')).toBeTruthy()
    expect(scope.getByRole('button', { name: 'שחרר לוקר' })).toBeTruthy()
    expect(scope.getByRole('button', { name: RENEW_BUTTON })).toBeTruthy()
    expect(scope.queryByText('פנוי')).toBeNull()
  })

  it('ולוקר שפג עדיין תפוס בעיני כרטיס אחר (TDD 5)', async () => {
    await renderExpanded([pickupOrder(), withEnd(LAPSED_END)], 1592)

    const option = within(block()).getByRole('option', { name: 'לוקר 3 — תפוס (#1601)' }) as HTMLOptionElement
    expect(option.disabled).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// TICKET-049A — «שלח שוב ללקוח»: הצרכן הראשון של /api/admin/ttlock/notify
// ---------------------------------------------------------------------------
//
// הראוט מוזג ב-047A ונשאר בלי קורא: `git grep "ttlock/notify"` על הבסיס 4fd670a
// מחזיר את קובץ הראוט ואת הסוויטה שלו בלבד. כלומר הבעלים ראה «וואטסאפ לא נשלח»
// ולא הייתה לו שום פעולה. הבדיקות כאן הן על הכפתור בלבד — הראוט בדוק משלו
// (tests/locker-notify-api.test.ts) ואינו שייך לטיקט הזה.
//
// TDD 7 — אין רשת אמיתית: `tests/setup.ts` חוסם, `adminFetch` ממוקק, ו-`routes()`
// זורק על כל כתובת שלא הוגדרה, כך שקריאה לא צפויה נראית מיד.

/**
 * שלושת המשפטים הרגעיים, כפי שהוכרעו (יואב, 19.12.2026) — **«ניסינו» ולא «נשלח»,
 * וזה העיקר.** `notifyLockerCustomer` לעולם אינו זורק, ולכן הראוט מחזיר 200
 * `{ notify }` גם כששתי הרגליים `sent:false`; ובנתיב החי היום רגל הוואטסאפ נכשלת
 * ב**כל** לחיצה, כי `MANYCHAT_PICKUP_LOCKER_FLOW_NS` אינו קיים בפרודקשן
 * (`manychat.ts:491-496`, וההערה שם אומרת זאת במפורש). «ההודעה נשלחה שוב» על
 * `res.ok` היה אפוא משפט שקרי בכל לחיצה — מחלקת ה-✓ ש-R43 פסל.
 *
 * המשפט טוען על **הקריאה**, לא על מה שהלקוח קיבל. R43 חל גם כששתי הרגליים `true`:
 * הצלחת הוואטסאפ פירושה שהתבנית יצאה, לא שהקוד הגיע.
 */
const RESEND_SOME = 'ניסינו לשלוח שוב — הפירוט בשורות למטה'
const RESEND_NONE = 'ניסינו לשלוח שוב, ואף הודעה לא יצאה'
const RESEND_FAILED = 'לא הצלחנו לשלוח שוב'

/** תשובת 200 של הראוט: `{ notify }` ובו שתי רגליים. */
function notifyRes(whatsapp: ReturnType<typeof leg>, email: ReturnType<typeof leg>) {
  return res(200, { notify: { whatsapp, email } })
}

/** הזמנה שיש עליה רישום שליחה — המצב היחיד שבו הכפתור קיים. ברירת המחדל היא
 *  **הנתיב החי**: הוואטסאפ נכשל, המייל יצא. */
function withNotify(
  whatsapp = leg(false, 'whatsapp_failed'),
  email = leg(true)
): Record<string, unknown> {
  return notified(whatsapp, email)
}

async function resend(response: unknown, order = withNotify()) {
  routes({ locks: res(200, { locks: LOCKS }), notify: response })
  await renderExpanded([order], 1601)
  fireEvent.click(within(block()).getByRole('button', { name: RESEND_BUTTON }))
  await act(async () => {})
}

describe('TICKET-049A — «שלח שוב ללקוח»: הכפתור ומשטח הבקשה', () => {
  it('מופיע רק כשיש לוקר וגם רישום שליחה (TDD 1)', async () => {
    await renderExpanded([withNotify()], 1601)
    expect(within(block()).getByRole('button', { name: RESEND_BUTTON })).toBeTruthy()

    cleanup()
    // לוקר **בלי** `notify` — הזמנות מלפני 047, והמרוץ של 047A — נשאר בלי כפתור
    // ביודעין (מועמד 049 מס' 7), אף שהראוט היה מקבל את הקריאה: «שלח שוב» בלי
    // שליחה ראשונה הוא פיצ'ר אחר. הגבול נבדק כאן כדי שלא ייסגר בשקט לכאן או לכאן.
    await renderExpanded([holderOrder()], 1601)
    expect(within(block()).queryByRole('button', { name: RESEND_BUTTON })).toBeNull()

    cleanup()
    await renderExpanded([pickupOrder()])
    expect(within(block()).queryByRole('button', { name: RESEND_BUTTON })).toBeNull()
  })

  it('לחיצה שולחת קריאה אחת, ובגוף יש orderId בלבד (TDD 2)', async () => {
    await resend(notifyRes(leg(true), leg(true)))

    // `toEqual` ולא `toMatchObject`: שדה נוסף חייב להאדים, ו-`expectedPasscodeId`
    // הוא השדה שמעתיקים לכאן מ-renew בלי לחשוב. הוא אינו חסר כאן — **השומר כבר
    // קיים, בשכבה היחידה שבה הוא אומר משהו:** `notify/route.ts:43` קורא את
    // ה-passcodeId מהמסמך ומצמיד אותו, ו-`locker-notify.ts:136`+`:156` מסרבים
    // לשלוח ולרשום אם הקוד התחלף באמצע הטיסה. שדה כזה מהדפדפן היה משכפל שומר קיים
    // ברמה הלא-נכונה, ו-§8.1 אוסר על הראוט לקחת ערכים כאלה מהלקוח ממילא.
    expect(notifyBodies).toEqual([{ orderId: 'o2' }])
    expect(urlsCalled().filter(u => u === NOTIFY_URL)).toHaveLength(1)
  })

  it('אין רשת אמיתית: רק המנעולים וה-notify נקראים (TDD 7)', async () => {
    await resend(notifyRes(leg(true), leg(true)))

    for (const url of urlsCalled()) expect([LOCKS_URL, NOTIFY_URL]).toContain(url)
    expect(urlsCalled()).toContain(NOTIFY_URL)
  })
})

describe('TICKET-049A — התצוגה נגזרת מהמסמך, לא מהתשובה (TDD 3 — הגלאי המרכזי)', () => {
  it('200 עם notify הפוך מזה שבמסמך — המסך מציג את זה שבמסמך', async () => {
    // המסמך: הוואטסאפ נכשל, המייל יצא. התשובה אומרת את ההפך **בשתי** הרגליים.
    await resend(notifyRes(leg(true), leg(false, 'no_email')))

    // הקריאה באמת קרתה. בלי השורה הזאת כל ה-`it` עובר גם מול כפתור שאינו עושה
    // דבר — «המסך מציג את המסמך» היא טענה שלילית, והיא נכונה גם כשלא קרה כלום
    // (R74: טענה על התוכן אינה טענה שהדבר קרה).
    expect(urlsCalled().filter(u => u === NOTIFY_URL)).toHaveLength(1)
    // והתשובה אכן נצרכה — המשפט הרגעי נגזר ממנה, ולכן הוא עד לכך שה-200 הגיע
    // והוכרע. בלעדיו «לא קראנו לתשובה בכלל» ו«קראנו ולא חיווטנו» נראים זהים.
    expect(within(block()).getByText(RESEND_SOME)).toBeTruthy()

    const scope = within(block())
    expect(scope.getByText('וואטסאפ לא נשלח (שליחת הוואטסאפ נכשלה)')).toBeTruthy()
    expect(scope.getByText('מייל: הקוד נשלח')).toBeTruthy()
    // ומה שהתשובה הייתה מציירת אילו חוּוטה לתצוגה:
    expect(scope.queryByText('וואטסאפ: התבנית יצאה')).toBeNull()
    expect(scope.queryByText('מייל לא נשלח (לא נשלח מייל: אין כתובת מייל בהזמנה)')).toBeNull()
  })

  it('ומה שכן מזיז את שתי השורות הוא המסמך עצמו', async () => {
    await resend(notifyRes(leg(true), leg(false, 'no_email')))

    // בלי הכיוון הזה, שתי ההשוואות שלמעלה עוברות גם על שורות מקובעות או על שורות
    // שאינן מורכבות כלל. כאן נראה שהן **יכולות** להשתנות, ושמה שמשנה אותן הוא
    // המאזין החי: `onOrdersSnapshot` → `setOrders` (page.tsx:119-121).
    await act(async () => {
      h.emit!([withNotify(leg(true), leg(false, 'no_email'))])
    })

    const scope = within(block())
    expect(scope.getByText('וואטסאפ: התבנית יצאה')).toBeTruthy()
    expect(scope.getByText('מייל לא נשלח (לא נשלח מייל: אין כתובת מייל בהזמנה)')).toBeTruthy()
  })
})

describe('TICKET-049A — המשפט הרגעי: «ניסינו», לא «נשלח» (TDD 8)', () => {
  it.each([
    ['שתי הרגליים יצאו', leg(true), leg(true), RESEND_SOME],
    ['רק המייל יצא — הנתיב החי היום', leg(false, 'whatsapp_failed'), leg(true), RESEND_SOME],
    ['רק התבנית יצאה', leg(true), leg(false, 'no_email'), RESEND_SOME],
    ['אף רגל לא יצאה, ועדיין 200', leg(false, 'whatsapp_failed'), leg(false, 'no_email'), RESEND_NONE],
  ])('%s → המשפט שבטבלה', async (_case, whatsapp, email, expected) => {
    await resend(notifyRes(whatsapp, email))

    expect(within(block()).getByText(expected)).toBeTruthy()
    // ושהמשפט השני אינו שם: בלי זה «תמיד להציג את הראשון» עובר את שלוש השורות
    // הראשונות, וזה בדיוק הגלאי של «200 אינו נשלח».
    const other = expected === RESEND_SOME ? RESEND_NONE : RESEND_SOME
    expect(within(block()).queryByText(other)).toBeNull()
  })

  it('שני המשפטים שונים, ואף אחד אינו טוען שההודעה או הקוד הגיעו ללקוח (R43)', () => {
    expect(RESEND_SOME).not.toBe(RESEND_NONE)
    for (const text of [RESEND_SOME, RESEND_NONE]) {
      expect(text).toContain('ניסינו')
      expect(text).not.toContain('נשלח ללקוח')
      expect(text).not.toContain('הקוד נשלח')
    }
  })

  it('המשפט אינו מצטט את מחרוזות §7, אחרת הגלאי המרכזי מת', () => {
    // אילו המשפט הרגעי היה מדפיס «וואטסאפ: התבנית יצאה» מתוך התשובה, TDD 3 לא היה
    // יכול להבחין בין הודעה רגעית מותרת לבין תצוגה מחווטת לתשובה.
    for (const text of [RESEND_SOME, RESEND_NONE, RESEND_FAILED]) {
      expect(text).not.toContain('וואטסאפ')
      expect(text).not.toContain('מייל')
    }
  })

  it('ה-reason של התשובה לעולם אינו מגיע למסך (R35)', async () => {
    // R34 — טלפון וקוד סינתטיים. רגל הוואטסאפ מכניסה ל-`reason` טקסט חריגה גולמי
    // (`manychat.ts:526`), ולכן תשובה היא מקור אפשרי לקוד ולטלפון בדיוק כמו המסמך.
    await resend(notifyRes(leg(false, 'unparseable IL phone: 0509998877 code 14418730'), leg(false, 'no_email')))

    const text = block().textContent ?? ''
    expect(text).not.toContain('0509998877')
    expect(text).not.toContain('14418730')
    expect(within(block()).getByText(RESEND_NONE)).toBeTruthy()
  })
})

describe('TICKET-049A — המשפט מוצמד ל-passcodeId שלו (TDD 9 / F6)', () => {
  it('נעלם כשהכרטיס עובר לקוד אחר', async () => {
    await resend(notifyRes(leg(true), leg(true)))
    expect(within(block()).getByText(RESEND_SOME)).toBeTruthy()

    // «שחרר ואז שייך» מביא לכרטיס קוד אחר לגמרי. המשפט מתאר שליחה אחת, של הקוד
    // ההוא, ובלי ההצמדה הוא היה יושב ליד שיוך חדש. זהות בלבד — את הזמן כבר מטפל
    // הניסוח בזמן עבר (F6).
    const moved = withNotify(leg(true), leg(true))
    ;(moved.locker as Record<string, unknown>).passcodeId = 4242
    await act(async () => {
      h.emit!([moved])
    })

    expect(within(block()).queryByText(RESEND_SOME)).toBeNull()
  })

  it('ונשאר כל עוד זה אותו קוד', async () => {
    await resend(notifyRes(leg(true), leg(true)))

    // הכיוון השני, אחרת «אל תציג לעולם» היה עובר את הבדיקה שמעליה.
    await act(async () => {
      h.emit!([withNotify(leg(true), leg(true))])
    })

    expect(within(block()).getByText(RESEND_SOME)).toBeTruthy()
  })
})

describe('TICKET-049A — הטוקנים והכשלים (TDD 4/5, R68)', () => {
  /** `server_error` **אינו** ב-`lockerErrorText` ונשאר בגנרית במכוון (הכרעת יואב):
   *  הוא תפיסת-הכול של throw לא צפוי, ומשפט עברית ייעודי היה מרמז שאנחנו יודעים
   *  מה קרה. הגנרית נושאת את הסטטוס, וזה מה שדרוש לאבחון. השורה כאן קיימת כדי
   *  שהוספת טוקן «לשם שלמות» תצטרך לעבור כאן קודם. */
  const CASES: [string, number, string][] = [
    ['bad_params', 400, 'הפרמטרים לא תקינים'],
    ['order_not_found', 404, 'ההזמנה לא נמצאה'],
    ['order_has_no_locker', 409, 'ההזמנה כבר לא מחזיקה לוקר — רענן את הדף'],
    ['server_error', 500, 'השרת החזיר שגיאה (500)'],
  ]

  it.each(CASES)('%s → ההודעה שבטבלה', async (token, status, message) => {
    await resend(res(status, { error: token }))

    expect(within(block()).getByRole('alert').textContent).toBe(message)
    // ושום משפט הצלחה לצידה — כישלון הקריאה אינו «ניסינו לשלוח שוב».
    expect(within(block()).queryByText(RESEND_SOME)).toBeNull()
    expect(within(block()).queryByText(RESEND_NONE)).toBeNull()
  })

  it('טוקן שאינו מוכר → הגנרית, ולא שתיקה ולא אנגלית (R68)', async () => {
    await resend(res(418, { error: 'a_token_no_screen_knows' }))

    const alert = within(block()).getByRole('alert')
    expect(alert.textContent).toBe('השרת החזיר שגיאה (418)')
    expect(alert.textContent).not.toContain('a_token_no_screen_knows')
  })

  it('נפילת הרשת עצמה אומרת משהו, ולא נבלעת (TDD 5)', async () => {
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      throw new Error('network down')
    })
    await renderExpanded([withNotify()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RESEND_BUTTON }))
    await act(async () => {})

    expect(within(block()).getByRole('alert').textContent).toBe(RESEND_FAILED)
  })

  it('כישלון אינו מוחק את מה שהמסמך אומר על השליחה הקודמת', async () => {
    await resend(res(500, { error: 'server_error' }))

    const scope = within(block())
    // R74 — **נמדד, לא נקרא.** מול סטאב שמחזיר 200 קבוע, הגרסה הראשונה של ה-`it`
    // הזה עברה: היא טענה על **תוכן** השורות בלי לקבוע שהכישלון בכלל קרה, וזאת בדיוק
    // המשפחה של «הלוג אינו נושא את הקוד» שעבר בלי שיהיה לוג. השורה הזאת היא מה
    // שהופך את ה-`it` לטענה על תרחיש כישלון.
    expect(scope.getByRole('alert').textContent).toBe('השרת החזיר שגיאה (500)')
    expect(scope.getByText('וואטסאפ לא נשלח (שליחת הוואטסאפ נכשלה)')).toBeTruthy()
    expect(scope.getByText('מייל: הקוד נשלח')).toBeTruthy()
  })
})

describe('TICKET-049A — נעילה בזמן הקריאה (TDD 6)', () => {
  it('הכפתור קורא «שולח שוב…», חסום, ולחיצה שנייה אינה שולחת', async () => {
    let finish: (value: unknown) => void = () => {}
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      if (url === NOTIFY_URL)
        return new Promise(resolve => {
          finish = resolve
        })
      throw new Error(`unexpected adminFetch: ${url}`)
    })
    await renderExpanded([withNotify()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RESEND_BUTTON }))
    await act(async () => {})

    // לחיצה כפולה = שתי הודעות ללקוח על אותו קוד, ושני רישומים. הראוט יענה 200
    // לשתיהן, ולכן אין שום דבר למטה שיעצור את השנייה.
    const busy = within(block()).getByRole('button', { name: RESEND_BUSY }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
    fireEvent.click(busy)
    await act(async () => {})
    expect(urlsCalled().filter(u => u === NOTIFY_URL)).toHaveLength(1)

    await act(async () => {
      finish(notifyRes(leg(true), leg(true)))
    })

    // ומשתחרר בסוף: בלי זה שליחה אחת נועלת את הכפתור לנצח.
    expect(within(block()).getByRole('button', { name: RESEND_BUTTON })).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// TICKET-049A — שני פגמים שנתפסו אחרי קומיט המימוש הראשון
// ---------------------------------------------------------------------------
//
// שניהם נתפסו בקריאת הצילום, לא בבדיקה: אימות המרקאפ בהארנס משווה **מחרוזות
// מחלקה**, ולא סדר אלמנטים ולא תוויות־מצב — ולכן שניהם עברו אותו.

describe('TICKET-049A — ההודעה מצביעה לאן שהיא אומרת', () => {
  it('יושבת מעל שתי השורות, כי היא מפנה «למטה»', async () => {
    await resend(notifyRes(leg(true), leg(true)))

    const scope = within(block())
    const notice = scope.getByText(RESEND_SOME)
    // שורת המסמך, לא שורת התשובה: התשובה אומרת ששתי הרגליים יצאו, והמסך מציג את
    // מה שבמסמך (TDD 3). הגרסה הראשונה של ה-`it` הזה חיפשה את שורת התשובה והאדימה
    // מהסיבה הלא-נכונה — היא סתרה את ההכרעה המרכזית של הטיקט בלי לומר זאת.
    const waRow = scope.getByText('וואטסאפ לא נשלח (שליחת הוואטסאפ נכשלה)')

    // המשפט אומר «הפירוט בשורות למטה». כשההודעה מרונדרת **אחרי** השורות, «למטה»
    // מצביע על שלושת הכפתורים, והמשפט נעשה שקרי על המסך — בדיוק המחלקה שהטיקט
    // הזה קיים בשבילה. הסדר ב-DOM הוא הטענה, ולא המרחק בפיקסלים.
    expect(notice.compareDocumentPosition(waRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('והקשר בין הניסוח לסדר נעול: מי שיהפוך את הכיוון חייב לעבור כאן', () => {
    // בלי השורה הזאת אפשר «לתקן» את הפגם בכיוון השני — לשנות את המילה ל«למעלה»
    // ולהשאיר את הסדר — והבדיקה שמעליה הייתה מאדימה בלי שאיש יבין למה.
    expect(RESEND_SOME).toContain('למטה')
  })
})

describe('TICKET-049A — תווית העסוק שייכת לפעולה שלה (R71)', () => {
  /** פעולה אחרת של הכרטיס תלויה באוויר, בזמן שבלוק ה-notify מורכב מעליה. */
  async function releaseInFlight() {
    let finish: (value: unknown) => void = () => {}
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      if (url === RELEASE_URL)
        return new Promise(resolve => {
          finish = resolve
        })
      throw new Error(`unexpected adminFetch: ${url}`)
    })
    await renderExpanded([withNotify()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: 'שחרר לוקר' }))
    await act(async () => {})
    fireEvent.click(within(block()).getByRole('button', { name: 'שחרר' }))
    await act(async () => {})
    return () => finish(res(200, {}))
  }

  it('שחרור באוויר אינו הופך את כפתור השליחה ל«שולח שוב…»', async () => {
    const done = await releaseInFlight()

    // `busy` משותף לשיוך, לשחרור, לחידוש ולשליחה. עד הטיקט הזה ארבע התוויות היו
    // סותרות זו את זו — דיאלוג פתוח הסתיר את הכפתורים האחרים — ולכן השיתוף לא
    // הזיק. בלוק ה-notify מורכב מעל הטרנרי, והוא הראשון שנראה יחד עם דיאלוג פתוח.
    expect(within(block()).queryByRole('button', { name: RESEND_BUSY })).toBeNull()
    expect(within(block()).getByRole('button', { name: RESEND_BUTTON })).toBeTruthy()

    await act(async () => {
      done()
    })
  })

  it('אבל הכפתור עדיין חסום בזמן אותו שחרור — הנעילה נשמרת, רק הטקסט נגמל', async () => {
    const done = await releaseInFlight()

    // הקוטל של התיקון עצמו: `disabled={resending}` במקום `disabled={busy || resending}`
    // היה מרפא את התווית ופותח לחיצה על שליחה חוזרת באמצע שחרור.
    const btn = within(block()).getByRole('button', { name: RESEND_BUTTON }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)

    await act(async () => {
      done()
    })
  })

  it('ושליחה חוזרת באוויר אינה הופכת את «שחרר» ל«משחרר…»', async () => {
    let finish: (value: unknown) => void = () => {}
    h.adminFetch.mockImplementation(async (url: string) => {
      if (url === LOCKS_URL) return res(200, { locks: LOCKS })
      if (url === NOTIFY_URL)
        return new Promise(resolve => {
          finish = resolve
        })
      throw new Error(`unexpected adminFetch: ${url}`)
    })
    await renderExpanded([withNotify()], 1601)
    fireEvent.click(within(block()).getByRole('button', { name: RESEND_BUTTON }))
    await act(async () => {})

    // «שחרר לוקר» אינו נושא `disabled`, ולכן הבעלים באמת מגיע לדיאלוג בזמן הזה.
    fireEvent.click(within(block()).getByRole('button', { name: 'שחרר לוקר' }))
    await act(async () => {})

    expect(within(block()).getByRole('button', { name: 'שחרר' })).toBeTruthy()
    expect(within(block()).queryByRole('button', { name: 'משחרר…' })).toBeNull()

    await act(async () => {
      finish(notifyRes(leg(true), leg(true)))
    })
  })
})

// ---------------------------------------------------------------------------
// TICKET-049A — קוד שפג אינו ניתן לשליחה חוזרת (הכרעת יואב, 19.12)
// ---------------------------------------------------------------------------
//
// `isUsableLockerWindow` (manychat.ts:396-404) בודק **משך בלבד**: `one_time` מחזיר
// true ללא תנאי, ו-`period` דורש `end - start >= שעה`. **אף ענף אינו בודק אם ה-end
// עבר.** כלומר שליחה חוזרת על קוד שפג יוצאת באמת, והמייל נושא קוד שאינו פותח —
// מתחת לשורה שהכרטיס עצמו מדפיס ואומרת שהקוד פג. כפתור ששולח קוד מת גרוע מהיעדר
// כפתור: הלקוח מקבל משהו שנראה כמו עזרה ואינו.
describe('TICKET-049A — קוד שפג אינו ניתן לשליחה חוזרת', () => {
  const NOW_049 = Date.parse('2026-12-19T09:00:00Z')
  const LAPSED_049 = Date.parse('2026-12-19T08:00:00Z')

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(NOW_049)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** הזמנה עם רישום שליחה **וקוד שפג** — שני התנאים שהכפתור היה נשען עליהם. */
  function lapsedWithNotify() {
    const o = withNotify()
    ;(o.locker as Record<string, unknown>).end = LAPSED_049
    return o
  }

  it('אין כפתור, אף שיש גם לוקר וגם notify', async () => {
    await renderExpanded([lapsedWithNotify()], 1601)

    expect(within(block()).queryByRole('button', { name: RESEND_BUTTON })).toBeNull()
  })

  it('ואין בור לבעלים: הכרטיס אומר שהקוד פג ומציע «קוד חדש»', async () => {
    await renderExpanded([lapsedWithNotify()], 1601)

    // המסלול הנכון כבר קיים ואינו דורש עברית חדשה — «קוד חדש ושלח ללקוח» עושה את
    // שתי הפעולות יחד. בלי ה-`it` הזה, «פשוט להסתיר» היה עובר את הבדיקה שמעליו.
    const scope = within(block())
    expect(scope.getByText(`הקוד פג ב-${formatEnd(LAPSED_049)} — ההזמנה עדיין בלוקר 3`)).toBeTruthy()
    expect(scope.getByRole('button', { name: 'קוד חדש' })).toBeTruthy()
  })

  it('ושתי שורות הרישום נשארות — מה שנשלח פעם עדיין מדווח', async () => {
    await renderExpanded([lapsedWithNotify()], 1601)

    // הסתרת הכפתור אינה הסתרת ההיסטוריה: §7 מדווח על השליחה שכן קרתה, והיא עדיין
    // המידע היחיד שיש לבעלים על מה שהלקוח קיבל.
    const scope = within(block())
    expect(scope.getByText('וואטסאפ לא נשלח (שליחת הוואטסאפ נכשלה)')).toBeTruthy()
    expect(scope.getByText('מייל: הקוד נשלח')).toBeTruthy()
  })

  it('וקוד חי באותה פיקסצ\'רה כן נושא כפתור — אחרת «אל תרכיב לעולם» היה עובר', async () => {
    const live = withNotify()
    ;(live.locker as Record<string, unknown>).end = NOW_049 + 3_600_000
    await renderExpanded([live], 1601)

    expect(within(block()).getByRole('button', { name: RESEND_BUTTON })).toBeTruthy()
  })
})
