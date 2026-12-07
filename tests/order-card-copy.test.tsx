import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'

// TICKET-038 — הבעלים מקליד את פרטי המשלוח במערכת של חברת השליחויות, ולכן ליד
// כל שדה מוצג בכרטיס ההזמנה אייקון העתקה. דסקטופ בלבד (hidden md:inline-flex) —
// בטלפון אין לאן להדביק. שתי מלכודות שהבדיקות כאן שומרות עליהן:
// 1. הכפתור חייב להיות אח של ה-<a href="tel:/mailto:"> ולא בתוכו — כפתור בתוך
//    קישור גם מעתיק וגם מחייג, וזה גם מארקאפ לא חוקי.
// 2. «מספר» ו«דירה» של הזמנות ישנות מחושבים מפיצול «1/59» — ההעתקה חייבת להיות
//    של הערך המוצג, לא של addr.number הגולמי.

const h = vi.hoisted(() => ({ orders: [] as unknown[] }))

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
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: vi.fn() }))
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
// הזמנות הבדיקה
// ---------------------------------------------------------------------------

const stamp = { toDate: () => new Date('2026-12-07T10:00:00Z') }

/** הזמנת משלוח שכל שדה בה מלא — כולל phoneSecondary ו«1/59» של הזמנה ישנה. */
function fullDeliveryOrder(over: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    orderNumber: 1601,
    status: 'paid',
    customer: {
      firstName: 'דנה',
      lastName: 'לוי',
      phone: '0501234567',
      email: 'dana@example.com',
      phoneSecondary: '0529998888',
    },
    shipping: {
      method: 'delivery',
      cost: 35,
      additionalPhone: '0541112222',
      address: { street: 'אליהו איתן', number: '1/59', city: 'ראשון לציון', floor: '3', entrance: 'ב' },
    },
    items: [],
    subtotal: 100,
    discount: 0,
    total: 100,
    createdAt: stamp,
    updatedAt: stamp,
    ...over,
  }
}

const COPY_BUTTONS = /^העתק /

let writeText: ReturnType<typeof vi.fn>

beforeEach(() => {
  writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
})

afterEach(cleanup)

function renderExpanded(order: Record<string, unknown>) {
  h.orders = [order]
  render(<AdminOrdersPage />)
  fireEvent.click(screen.getByText(/הזמנה #/))
}

function copyNames(): (string | null)[] {
  return screen.getAllByRole('button', { name: COPY_BUTTONS }).map(b => b.getAttribute('aria-label'))
}

// ---------------------------------------------------------------------------
// 1. כפתור אחד לכל שדה מוצג — לא פחות ולא יותר
// ---------------------------------------------------------------------------

const ALL_FIELDS = [
  'העתק שם',
  'העתק טלפון',
  'העתק אימייל',
  'העתק טלפון משני',
  'העתק רחוב',
  'העתק מספר',
  'העתק דירה',
  'העתק קומה',
  'העתק כניסה',
  'העתק עיר',
  'העתק טלפון נוסף',
]

describe('כרטיס הזמנת משלוח מלאה — כפתור העתקה לכל שדה', () => {
  it('כל אחד-עשר השדות מקבלים כפתור יחיד, ואין כפתורים נוספים', () => {
    renderExpanded(fullDeliveryOrder())

    for (const name of ALL_FIELDS) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
    expect(copyNames()).toHaveLength(ALL_FIELDS.length)
  })

  it('הכפתורים: type=button, title זהה ל-aria-label, hidden + md:inline-flex, אייקון Copy, ומחוץ לכל <a>', () => {
    renderExpanded(fullDeliveryOrder())

    const buttons = screen.getAllByRole('button', { name: COPY_BUTTONS })
    expect(buttons).toHaveLength(ALL_FIELDS.length)
    for (const btn of buttons) {
      expect(btn).toHaveAttribute('type', 'button')
      expect(btn.getAttribute('title')).toBe(btn.getAttribute('aria-label'))
      expect(btn.className).toContain('hidden')
      expect(btn.className).toContain('md:inline-flex')
      // כפתור בתוך <a href="tel:…"> גם מעתיק וגם מחייג — ולכן אסור
      expect(btn.closest('a')).toBeNull()
      expect(btn.querySelector('svg')?.getAttribute('class')).toContain('lucide-copy')
    }
  })

  it('גובה תיבת הלחיצה מגיע מ-padding ולא מהאייקון (p-2 סביב w-4 h-4 = 32px)', () => {
    renderExpanded(fullDeliveryOrder())

    const btn = screen.getByRole('button', { name: 'העתק רחוב' })
    expect(btn.className).toMatch(/\bp-2\b/)
    expect(btn.querySelector('svg')?.getAttribute('class')).toContain('w-4')
    expect(btn.querySelector('svg')?.getAttribute('class')).toContain('h-4')
  })
})

// ---------------------------------------------------------------------------
// 2. כל לחיצה מעתיקה בדיוק את הערך המוצג
// ---------------------------------------------------------------------------

describe('הלחיצה מעתיקה את הערך המוצג, בלי התווית', () => {
  const CASES: [string, string][] = [
    ['העתק שם', 'דנה לוי'],
    ['העתק טלפון', '0501234567'],
    ['העתק אימייל', 'dana@example.com'],
    ['העתק טלפון משני', '0529998888'],
    ['העתק רחוב', 'אליהו איתן'],
    ['העתק מספר', '1'],
    ['העתק דירה', '59'],
    ['העתק קומה', '3'],
    ['העתק כניסה', 'ב'],
    ['העתק עיר', 'ראשון לציון'],
    ['העתק טלפון נוסף', '0541112222'],
  ]

  for (const [name, value] of CASES) {
    it(`${name} → «${value}»`, async () => {
      renderExpanded(fullDeliveryOrder())

      fireEvent.click(screen.getByRole('button', { name }))
      await act(async () => {})

      expect(writeText).toHaveBeenCalledWith(value)
      expect(writeText).toHaveBeenCalledTimes(1)
    })
  }

  it('«מספר» ו«דירה» של הזמנה ישנה — הערכים המפוצלים, לא «1/59» הגולמי', async () => {
    renderExpanded(fullDeliveryOrder())

    fireEvent.click(screen.getByRole('button', { name: 'העתק מספר' }))
    fireEvent.click(screen.getByRole('button', { name: 'העתק דירה' }))
    await act(async () => {})

    expect(writeText.mock.calls.map(c => c[0])).toEqual(['1', '59'])
    expect(writeText).not.toHaveBeenCalledWith('1/59')
  })

  it('«מספר» של הזמנה חדשה מעתיק את המספר כמו שהוא', async () => {
    renderExpanded(
      fullDeliveryOrder({
        shipping: {
          method: 'delivery',
          cost: 35,
          address: { street: 'הרצל', number: '12', apartment: '4', city: 'תל אביב' },
        },
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'העתק מספר' }))
    await act(async () => {})

    expect(writeText).toHaveBeenCalledWith('12')
  })

  it('הערך מועתק מגולח מרווחים — שם בלי שם משפחה', async () => {
    renderExpanded(
      fullDeliveryOrder({
        customer: { firstName: 'דנה', lastName: '', phone: '0501234567', email: 'dana@example.com' },
      })
    )

    fireEvent.click(screen.getByRole('button', { name: 'העתק שם' }))
    await act(async () => {})

    expect(writeText).toHaveBeenCalledWith('דנה')
  })
})

// ---------------------------------------------------------------------------
// 3. אין כפתור בלי ערך, ואין כפתורי כתובת באיסוף עצמי
// ---------------------------------------------------------------------------

describe('שדות ריקים והזמנת איסוף עצמי', () => {
  it('שדה ריק (או «—») לא מקבל כפתור', () => {
    renderExpanded(
      fullDeliveryOrder({
        customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: '' },
        shipping: {
          method: 'delivery',
          cost: 35,
          address: { street: 'הרצל', number: '12', city: 'תל אביב' },
        },
      })
    )

    for (const name of ['העתק אימייל', 'העתק טלפון משני', 'העתק דירה', 'העתק קומה', 'העתק כניסה', 'העתק טלפון נוסף']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(copyNames()).toEqual(['העתק שם', 'העתק טלפון', 'העתק רחוב', 'העתק מספר', 'העתק עיר'])
  })

  it('איסוף עצמי — רק כפתורי בלוק הלקוח', () => {
    renderExpanded(fullDeliveryOrder({ shipping: { method: 'pickup', cost: 0 } }))

    expect(copyNames()).toEqual(['העתק שם', 'העתק טלפון', 'העתק אימייל', 'העתק טלפון משני'])
  })
})

// ---------------------------------------------------------------------------
// 3ב. העטיפה שהפיצ'ר הוסיף לא מכווצת את שטח הלחיצה של הקישורים במובייל
//     ה-<a> נושא בעצמו flex items-center, ולכן כשהעטיפה היא div רגיל (מתחת
//     ל-md) הוא block-level flex וממלא את כל השורה — בדיוק כמו לפני הטיקט.
//     עטיפה שהיא flex בכל רוחב הופכת אותו לפריט מתכווץ, והקשה על החלק הריק
//     של השורה מפסיקה לחייג. מ-md ומעלה העטיפה היא flex והאייקון צמוד לערך.
// ---------------------------------------------------------------------------

describe('העטיפה של שורות הקישור — flex רק מ-md ומעלה', () => {
  // [aria-label של הכפתור, href של הקישור, מחרוזת המחלקות המדויקת של הקישור]
  const WRAPPED: [string, string, string][] = [
    ['העתק טלפון', 'tel:0501234567', 'flex items-center hover:text-blue-600'],
    ['העתק אימייל', 'mailto:dana@example.com', 'flex items-center hover:text-blue-600'],
    ['העתק טלפון משני', 'tel:0529998888', 'text-gray-900 hover:text-blue-600 flex items-center'],
    ['העתק טלפון נוסף', 'tel:0541112222', 'text-gray-900 hover:text-blue-600 flex items-center'],
  ]

  for (const [name, href, anchorClass] of WRAPPED) {
    it(`${name}: העטיפה md:flex md:items-center ולא flex, והקישור ילד ישיר שלה ולא נגוע`, () => {
      renderExpanded(fullDeliveryOrder())

      const wrapper = screen.getByRole('button', { name }).parentElement!
      const anchor = wrapper.querySelector(`:scope > a[href="${href}"]`)
      expect(anchor).not.toBeNull()

      // classList ולא מחרוזת: «md:flex» מכיל את המחרוזת «flex»
      expect(wrapper.classList.contains('md:flex')).toBe(true)
      expect(wrapper.classList.contains('md:items-center')).toBe(true)
      expect(wrapper.classList.contains('flex')).toBe(false)
      expect(wrapper.classList.contains('items-center')).toBe(false)

      // הקישור עצמו נשאר בדיוק כמו שהיה — הוא זה שממלא את השורה מתחת ל-md
      expect(anchor!.getAttribute('class')).toBe(anchorClass)
    })
  }
})

// ---------------------------------------------------------------------------
// 4. שורת «טלפון משני» — שדה שקיים בטיפוס ובשרת ולא הוצג עד היום
// ---------------------------------------------------------------------------

describe('שורת «טלפון משני:» בבלוק פרטי הלקוח', () => {
  it('מוצגת עם קישור tel: כשהשדה קיים', () => {
    renderExpanded(fullDeliveryOrder())

    expect(screen.getByText('טלפון משני:')).toBeInTheDocument()
    expect(screen.getByText('0529998888').closest('a')).toHaveAttribute('href', 'tel:0529998888')
  })

  it('לא מוצגת כשאין phoneSecondary', () => {
    renderExpanded(
      fullDeliveryOrder({
        customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: 'dana@example.com' },
      })
    )

    expect(screen.queryByText('טלפון משני:')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 5. משוב ✓ — לשדה שנלחץ בלבד, וחוזר לבד
// ---------------------------------------------------------------------------

describe('משוב אחרי לחיצה', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const iconOf = (name: string) =>
    screen.getByRole('button', { name }).querySelector('svg')?.getAttribute('class') ?? ''

  it('האייקון הופך ל-Check ירוק וחוזר ל-Copy אחרי 1.5 שניות', async () => {
    renderExpanded(fullDeliveryOrder())

    fireEvent.click(screen.getByRole('button', { name: 'העתק טלפון' }))
    await act(async () => {})

    expect(iconOf('העתק טלפון')).toContain('lucide-check')
    expect(iconOf('העתק טלפון')).toContain('text-green-600')

    act(() => {
      vi.advanceTimersByTime(1500)
    })

    expect(iconOf('העתק טלפון')).toContain('lucide-copy')
    expect(iconOf('העתק טלפון')).not.toContain('text-green-600')
  })

  it('ה-✓ מופיע רק בשדה שנלחץ', async () => {
    renderExpanded(fullDeliveryOrder())

    fireEvent.click(screen.getByRole('button', { name: 'העתק עיר' }))
    await act(async () => {})

    expect(iconOf('העתק עיר')).toContain('lucide-check')
    for (const name of ALL_FIELDS.filter(n => n !== 'העתק עיר')) {
      expect(iconOf(name)).toContain('lucide-copy')
    }
  })

  it('לחיצה שנייה באמצע החלון מאריכה אותו מחדש ולא משאירה טיימר תקוע', async () => {
    renderExpanded(fullDeliveryOrder())

    fireEvent.click(screen.getByRole('button', { name: 'העתק שם' }))
    await act(async () => {})
    act(() => {
      vi.advanceTimersByTime(1000)
    })

    fireEvent.click(screen.getByRole('button', { name: 'העתק שם' }))
    await act(async () => {})
    act(() => {
      vi.advanceTimersByTime(1000)
    })

    expect(iconOf('העתק שם')).toContain('lucide-check')

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(iconOf('העתק שם')).toContain('lucide-copy')
  })
})
