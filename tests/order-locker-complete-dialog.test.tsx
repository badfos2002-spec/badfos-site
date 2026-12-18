import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'

// TICKET-045B, החלטה A — שחרור לוקר ב«הושלם» נשאל, לא אוטומטי.
// הסדר נעול בכוונה: הסטטוס נשמר קודם (updateOrderStatus + התיקון המקומי), אחר
// כך נפתח הדיאלוג, ורק אחריו רץ בלוק הוואטסאפ «מוכן לאיסוף» הקיים — כך ששתי
// התשובות משאירות את הסטטוס שמור, ואף אחת מהן לא יכולה לגלגל אותו אחורה.
// הדיאלוג נפתח משני התפריטים (שורת הכותרת ו«עדכון סטטוס» שבכרטיס) כי שניהם
// עוברים דרך handleStatusChange — ולכן הוא יושב שם פעם אחת.

const h = vi.hoisted(() => ({ orders: [] as unknown[], adminFetch: vi.fn() }))

vi.mock('@/lib/db', () => ({
  onOrdersSnapshot: (cb: (orders: unknown[]) => void) => {
    cb(h.orders)
    return () => {}
  },
  getAllOrders: vi.fn(),
  updateOrderStatus: vi.fn(async () => {}),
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
import { updateOrderStatus } from '@/lib/db'

const updateStatusMock = vi.mocked(updateOrderStatus)

// ---------------------------------------------------------------------------
// עזרי הבדיקה
// ---------------------------------------------------------------------------

const stamp = { toDate: () => new Date('2026-12-18T10:00:00Z') }

const LOCKS_URL = '/api/admin/ttlock/locks'
const RELEASE_URL = '/api/admin/ttlock/release'
const PICKUP_READY_URL = '/api/pickup-ready'

const LOCKS = [{ lockId: 532323, name: '3', battery: 70, mac: 'BB' }]

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function routes(map: { release?: unknown; pickupReady?: unknown }) {
  h.adminFetch.mockImplementation(async (url: string) => {
    if (url === LOCKS_URL) return res(200, { locks: LOCKS })
    if (url === RELEASE_URL) {
      if (!map.release) throw new Error('release route not stubbed')
      return map.release
    }
    if (url === PICKUP_READY_URL) return map.pickupReady ?? res(200, { whatsapp: { sent: true } })
    throw new Error(`unexpected adminFetch: ${url}`)
  })
}

const LOCKER = {
  lockId: 532323,
  number: 3,
  code: '482913',
  passcodeId: 7,
  type: 'period',
  start: Date.parse('2026-12-18T10:00:00Z'),
  end: Date.parse('2026-12-21T10:00:00Z'),
  assignedAt: Date.parse('2026-12-18T10:00:00Z'),
}

function order(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'o1',
    orderNumber: 1592,
    status: 'in_production',
    customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567' },
    shipping: { method: 'pickup', cost: 0 },
    items: [],
    subtotal: 100,
    discount: 0,
    total: 100,
    locker: LOCKER,
    // ברירת המחדל: ההודעה כבר נשלחה, כדי שהבדיקות כאן יראו רק את הדיאלוג.
    pickupReadySentAt: stamp,
    createdAt: stamp,
    updatedAt: stamp,
    ...over,
  }
}

const DIALOG_TEXT = 'ההזמנה משויכת ללוקר 3. לשחרר את הלוקר?'

function renderPage(orders: Record<string, unknown>[]) {
  h.orders = orders
  render(<AdminOrdersPage />)
}

function expand() {
  fireEvent.click(screen.getByText('הזמנה #1592'))
}

/** ה-select של «עדכון סטטוס» שבתוך הכרטיס המורחב (אין לו תווית נגישה). */
function cardStatusSelect(): HTMLSelectElement {
  const heading = screen.getByRole('heading', { name: 'עדכון סטטוס' })
  return heading.parentElement!.querySelector('select') as HTMLSelectElement
}

/** ה-select שבשורת הכותרת — הראשון אחרי תפריט הסינון שבראש העמוד. */
function headerStatusSelect(): HTMLSelectElement {
  return screen.getAllByRole('combobox')[1] as HTMLSelectElement
}

async function complete(select: HTMLSelectElement) {
  fireEvent.change(select, { target: { value: 'completed' } })
  await act(async () => {})
}

function dialog(): HTMLElement {
  return screen.getByRole('dialog')
}

type FetchCall = [string, { method?: string; body?: string }]

function releaseCalls(): FetchCall[] {
  return h.adminFetch.mock.calls.filter(c => c[0] === RELEASE_URL) as FetchCall[]
}

beforeEach(() => {
  h.adminFetch.mockReset()
  updateStatusMock.mockClear()
  updateStatusMock.mockResolvedValue(undefined as never)
  // TICKET-046D — the route answers releaseLocker's whole outcome; a successful
  // release whose delete also succeeded is {released, codeDeleted}. `{released: true}`
  // alone is a shape it cannot produce.
  routes({ release: res(200, { released: true, codeDeleted: true }) })
  vi.spyOn(window, 'alert').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// 1. הדיאלוג נפתח — והסטטוס כבר נשמר
// ---------------------------------------------------------------------------

describe('מעבר ל«הושלם» בהזמנה עם לוקר', () => {
  it('הדיאלוג נפתח, נוקב במספר הלוקר, והסטטוס כבר נשמר לפניו', async () => {
    renderPage([order()])
    expand()
    await complete(cardStatusSelect())

    expect(updateStatusMock).toHaveBeenCalledTimes(1)
    expect(updateStatusMock).toHaveBeenCalledWith('o1', 'completed', undefined)
    expect(within(dialog()).getByText(DIALOG_TEXT)).toBeInTheDocument()
  })

  // R8 (חוזה §8): הדיאלוג הוא div משלנו עם role="dialog" ו-aria-modal, ולא
  // <dialog> נייטיב ולא ספרייה — לאלה יש Esc ו-backdrop ש-jsdom לא מריץ, ואז
  // הבדיקה הזאת הייתה עוברת בגלל שתיקת jsdom ולא בגלל שהכלל מתקיים.
  it('הדיאלוג מודאלי, ולחיצה על הרקע או Escape לא סוגרות אותו', async () => {
    renderPage([order()])
    expand()
    await complete(cardStatusSelect())

    const d = dialog()
    expect(d).toHaveAttribute('aria-modal', 'true')
    expect(d.tagName).toBe('DIV')
    const buttons = within(d).getAllByRole('button')
    expect(buttons.map(b => b.textContent)).toEqual(['שחרר', 'השאר משויך'])

    // הרקע הוא ההורה של תיבת הדיאלוג — הלחיצה עליו היא הלחיצה ש«סוגרת» במודאל רגיל
    const backdrop = d.parentElement as HTMLElement
    expect(backdrop.className).toContain('fixed')
    fireEvent.click(backdrop)
    fireEvent.keyDown(backdrop, { key: 'Escape', code: 'Escape' })
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    await act(async () => {})

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(screen.getByRole('dialog')).getByText(DIALOG_TEXT)).toBeInTheDocument()
  })

  it('גם התפריט שבשורת הכותרת פותח את אותו דיאלוג', async () => {
    renderPage([order()])
    await complete(headerStatusSelect())

    expect(within(dialog()).getByText(DIALOG_TEXT)).toBeInTheDocument()
    expect(updateStatusMock).toHaveBeenCalledTimes(1)
  })

  it('סטטוס אחר (נשלח) לא פותח דיאלוג', async () => {
    renderPage([order()])
    expand()
    fireEvent.change(cardStatusSelect(), { target: { value: 'shipped' } })
    await act(async () => {})

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateStatusMock).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// 2. «שחרר» / «השאר משויך»
// ---------------------------------------------------------------------------

describe('שתי התשובות', () => {
  it('«שחרר» — POST release, הדיאלוג נסגר, הלוקר נעלם והסטטוס נשאר «הושלם»', async () => {
    renderPage([order()])
    expand()
    await complete(cardStatusSelect())

    fireEvent.click(within(dialog()).getByRole('button', { name: 'שחרר' }))
    await act(async () => {})

    expect(releaseCalls()).toHaveLength(1)
    expect(JSON.parse(releaseCalls()[0][1].body as string)).toEqual({ orderId: 'o1' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('482913')).toBeNull()
    expect(cardStatusSelect().value).toBe('completed')
    expect(updateStatusMock).toHaveBeenCalledTimes(1)
  })

  it('«השאר משויך» — אין קריאת release, הלוקר נשאר והסטטוס נשמר', async () => {
    renderPage([order()])
    expand()
    await complete(cardStatusSelect())

    fireEvent.click(within(dialog()).getByRole('button', { name: 'השאר משויך' }))
    await act(async () => {})

    expect(releaseCalls()).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('482913')).toBeInTheDocument()
    expect(cardStatusSelect().value).toBe('completed')
  })

  it('כשל בשחרור — השגיאה בעברית בתוך הדיאלוג, הוא נשאר פתוח עם שני הכפתורים, והסטטוס שמור', async () => {
    routes({ release: res(404, { error: 'order_not_found' }) })
    renderPage([order()])
    expand()
    await complete(cardStatusSelect())

    fireEvent.click(within(dialog()).getByRole('button', { name: 'שחרר' }))
    await act(async () => {})

    const d = screen.getByRole('dialog')
    expect(within(d).getByRole('alert')).toHaveTextContent('ההזמנה לא נמצאה')
    expect(within(d).getByRole('button', { name: 'שחרר' })).toBeInTheDocument()
    expect(within(d).getByRole('button', { name: 'השאר משויך' })).toBeInTheDocument()
    expect(cardStatusSelect().value).toBe('completed')
    expect(updateStatusMock).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// 3. הזמנה בלי לוקר
// ---------------------------------------------------------------------------

describe('הזמנה בלי לוקר', () => {
  it('אין דיאלוג בכלל, והסטטוס נשמר כרגיל', async () => {
    renderPage([order({ locker: undefined })])
    expand()
    await complete(cardStatusSelect())

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(updateStatusMock).toHaveBeenCalledTimes(1)
    expect(releaseCalls()).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// 4. בלוק הוואטסאפ «מוכן לאיסוף» הקיים ממשיך לרוץ אחרי פתיחת הדיאלוג
// ---------------------------------------------------------------------------

describe('«מוכן לאיסוף» לא נפגע', () => {
  it('הדיאלוג פתוח וגם /api/pickup-ready נקרא', async () => {
    renderPage([order({ pickupReadySentAt: undefined })])
    expand()
    await complete(cardStatusSelect())

    expect(h.adminFetch.mock.calls.filter(c => c[0] === PICKUP_READY_URL)).toHaveLength(1)
    expect(within(dialog()).getByText(DIALOG_TEXT)).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 5. ?q= — הקישור של עמוד הלוקרים נוחת על ההזמנה
// ---------------------------------------------------------------------------

describe('?q= בכתובת', () => {
  afterEach(() => window.history.replaceState({}, '', '/'))

  it('ממלא את תיבת החיפוש ומסנן להזמנה הזאת', async () => {
    window.history.replaceState({}, '', '/admin/orders?q=1592')
    renderPage([order(), order({ id: 'o9', orderNumber: 1777, locker: undefined })])
    await act(async () => {})

    expect((screen.getByPlaceholderText(/חיפוש לפי מספר הזמנה/) as HTMLInputElement).value).toBe('1592')
    expect(screen.getByText('הזמנה #1592')).toBeInTheDocument()
    expect(screen.queryByText('הזמנה #1777')).toBeNull()
  })

  it('בלי ?q= תיבת החיפוש נשארת ריקה', async () => {
    window.history.replaceState({}, '', '/admin/orders')
    renderPage([order()])
    await act(async () => {})

    expect((screen.getByPlaceholderText(/חיפוש לפי מספר הזמנה/) as HTMLInputElement).value).toBe('')
  })
})
