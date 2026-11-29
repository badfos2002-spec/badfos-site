import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

// TICKET-033 — סטטוס תצוגה חדש «קובץ במייל» (`file_emailed`) בין «שולם»
// ל«בייצור». הבעלים שולח את קבצי ההדפסה במייל לשותף, והשותף רואה באדמין שהקובץ
// נשלח במקום להתקשר ולשאול. סטטוס בלבד: בלי מייל, בלי מלאי, בלי שדה חדש
// בהזמנה — ולכן אין לו שום ענף ב-handleStatusChange. הזמנה בסטטוס הזה היא
// הזמנה ששולמה שהייצור שלה עוד לא התחיל, ולכן כל רשימת "שולם ואילך" כוללת
// אותו מיד אחרי `paid`.

const ROOT = join(__dirname, '..')
const LABEL = 'קובץ במייל'

// ---------------------------------------------------------------------------
// מוקים לעמוד /admin/orders (נטען ב-jsdom) ולשרשרת הייבוא של upscale-order
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => {
  const order = {
    id: 'o1',
    orderNumber: 1592,
    status: 'file_emailed',
    customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: 'd@example.com' },
    shipping: { method: 'pickup' },
    items: [],
    subtotal: 100,
    discount: 0,
    total: 100,
    createdAt: { toDate: () => new Date('2026-11-29T10:00:00Z') },
    updatedAt: { toDate: () => new Date('2026-11-29T10:00:00Z') },
  }
  return { order }
})

vi.mock('@/lib/db', () => ({
  onOrdersSnapshot: (cb: (orders: unknown[]) => void) => {
    cb([h.order])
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
import { ORDER_STATUS_LABELS, ORDER_STATUS_COLORS } from '@/lib/constants'
import { PAID_STATUSES, aggregateDaily, type SiteOrderLike } from '@/lib/daily-orders'
import { PAID_OR_LATER } from '@/lib/order-emails'
import { UPSCALABLE_STATUSES } from '@/lib/upscale-order'
import { CLOSED_ORDER_MIN_AGE_DAYS, closedOrderMinAgeMs } from '@/lib/storage-cleanup'

afterEach(cleanup)

// ---------------------------------------------------------------------------
// 1. כל רשימת "שולם ואילך" מכילה אותו מיד אחרי paid — מקום, לא רק חברות
// ---------------------------------------------------------------------------

describe('הסטטוס נספר כ«שולם» בכל רשימה מיוצאת, מיד אחרי paid', () => {
  const LISTS: [string, readonly string[]][] = [
    ['PAID_STATUSES (lib/daily-orders)', PAID_STATUSES],
    ['PAID_OR_LATER (lib/order-emails)', PAID_OR_LATER],
    ['UPSCALABLE_STATUSES (lib/upscale-order)', UPSCALABLE_STATUSES],
  ]

  for (const [name, list] of LISTS) {
    it(`${name}: file_emailed בדיוק אחרי paid ולפני in_production`, () => {
      expect(list.indexOf('file_emailed')).toBe(list.indexOf('paid') + 1)
      expect(list.indexOf('in_production')).toBe(list.indexOf('file_emailed') + 1)
    })
  }
})

// ---------------------------------------------------------------------------
// 2. lib/constants — שתי המפות נשארות שלמות ובאותו סדר
// ---------------------------------------------------------------------------

describe('ORDER_STATUS_LABELS / ORDER_STATUS_COLORS', () => {
  it('file_emailed יושב בין paid ל-in_production בשתי המפות', () => {
    for (const keys of [Object.keys(ORDER_STATUS_LABELS), Object.keys(ORDER_STATUS_COLORS)]) {
      expect(keys.indexOf('file_emailed')).toBe(keys.indexOf('paid') + 1)
      expect(keys.indexOf('in_production')).toBe(keys.indexOf('file_emailed') + 1)
    }
  })

  it('התווית בעברית והצבע הוא teal', () => {
    expect((ORDER_STATUS_LABELS as Record<string, string>).file_emailed).toBe(LABEL)
    expect((ORDER_STATUS_COLORS as Record<string, string>).file_emailed).toBe('bg-teal-100 text-teal-800')
  })
})

// ---------------------------------------------------------------------------
// 3. ניקוי האחסון לא רואה בו הזמנה סגורה
//    שומר-רגרסיה: ירוק מלכתחילה (closedOrderMinAgeMs נכשל-סגור לכל מפתח לא
//    מוכר), ולא בדיקה אדומה-קודם. קיים כדי שמי שיוסיף את הסטטוס
//    ל-CLOSED_ORDER_MIN_AGE_DAYS יפיל אותה — הוספה כזאת מוחקת קבצי הדפסה של
//    לקוח משלם.
// ---------------------------------------------------------------------------

describe('ניקוי אחסון — file_emailed אינו סטטוס סגור', () => {
  it('closedOrderMinAgeMs מחזיר null והמפתח לא מופיע ב-CLOSED_ORDER_MIN_AGE_DAYS', () => {
    expect(closedOrderMinAgeMs('file_emailed')).toBeNull()
    expect('file_emailed' in CLOSED_ORDER_MIN_AGE_DAYS).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 4. הסיכום היומי סופר הזמנה בסטטוס הזה בדיוק כמו הזמנה ששולמה
// ---------------------------------------------------------------------------

describe('הסיכום היומי', () => {
  const orderIn = (status: string): SiteOrderLike => ({
    status,
    items: [{ productType: 'tshirt', fabricType: 'cotton', color: 'black', sizes: [{ size: 'L', quantity: 3 }] }],
  })

  it('הזמנה ב-file_emailed נספרת כמו אותה הזמנה ב-paid', () => {
    const emailed = aggregateDaily([orderIn('file_emailed')], [])
    const paid = aggregateDaily([orderIn('paid')], [])

    expect(emailed).toEqual(paid)
    expect(emailed.total).toBe(3)
    expect(emailed.siteOrders).toBe(1)
    expect(emailed.groups[0].sizes).toEqual([{ size: 'L', label: 'L', quantity: 3 }])
  })
})

// ---------------------------------------------------------------------------
// 5. תפריט הסטטוסים באדמין — החצי שהמשתמש רואה
// ---------------------------------------------------------------------------

describe('/admin/orders — התפריט והתג', () => {
  it('הסטטוסים בתפריט השורה קוראים «שולם», «קובץ במייל», «בייצור» בסדר הזה', () => {
    render(<AdminOrdersPage />)

    const rowSelect = screen.getAllByRole('combobox')[1]
    const labels = within(rowSelect)
      .getAllByRole('option')
      .map(o => o.textContent)

    expect(labels.indexOf(LABEL)).toBe(labels.indexOf('שולם') + 1)
    expect(labels.indexOf('בייצור')).toBe(labels.indexOf(LABEL) + 1)
  })

  it('התג של הזמנה ב-file_emailed צבוע teal', () => {
    render(<AdminOrdersPage />)

    expect(screen.getAllByRole('combobox')[1].className).toContain('teal')
  })

  it('הסטטוס גם מסונן — הוא מופיע בתפריט הסינון שבראש העמוד', () => {
    render(<AdminOrdersPage />)

    const filterSelect = screen.getAllByRole('combobox')[0]
    expect(within(filterSelect).getByRole('option', { name: LABEL })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// 6. שומר-מקור לשני ה-|| chains ששום grep לא תופס
//    app/admin/page.tsx ו-app/admin/analytics/page.tsx בודקים סטטוסים בשרשרת
//    `||` ולא ברשימה, כך ש-grep של `'paid', 'in_production'` עובר עליהם —
//    ו-app/admin/page.tsx לא מכיל את המילה in_production בכלל.
// ---------------------------------------------------------------------------

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

describe('שומר-מקור — אין רשימת "שולם ואילך" בלי file_emailed', () => {
  it("אף קובץ ב-app/lib/components לא כולל 'paid', 'in_production' צמודים", () => {
    const offenders = ['app', 'lib', 'components']
      .flatMap(d => sourceFiles(join(ROOT, d)))
      .filter(f => /'paid',\s*'in_production'/.test(readFileSync(f, 'utf8')))
      .map(f => f.slice(ROOT.length + 1))

    expect(offenders).toEqual([])
  })

  it('ספירת «הזמנות חדשות» בדשבורד סופרת גם file_emailed', () => {
    const line = readFileSync(join(ROOT, 'app', 'admin', 'page.tsx'), 'utf8')
      .split('\n')
      .find(l => l.includes('const newOrders'))

    expect(line).toContain('file_emailed')
  })

  it('סינון ההזמנות ששולמו באנליטיקס סופר גם file_emailed', () => {
    const line = readFileSync(join(ROOT, 'app', 'admin', 'analytics', 'page.tsx'), 'utf8')
      .split('\n')
      .find(l => l.includes('const paidOrders'))

    expect(line).toContain('file_emailed')
  })

  // ארבע הרשימות האלה הן route-local — לא מיוצאות, ולכן סעיף 1 (שבודק מקום
  // ברשימה מיוצאת) לא רואה אותן כלל, והשומר השלילי שמעל רואה רק כיוון אחד.
  // שתי מוטציות שעברו ירוקות לפני שהבדיקות האלה נוספו: מחיקת השורה
  // file_emailed ממפת statusLabels של האנליטיקס (האדמין היה מדפיס לשותף את
  // המפתח הלטיני 'file_emailed' במקום «קובץ במייל»), ושכתוב הרשימה של
  // donation-total כך ש-'paid' נעלם ממנה — השומר השלילי עדיין ריק כי אין בה
  // 'paid', 'in_production' צמודים. חמש הבדיקות הבאות ירוקות מלכתחילה, בדיוק
  // כמו שומר ניקוי האחסון: הן שומר-רגרסיה מכוון, לא בדיקות אדומות-קודם.
  const ROUTE_LOCAL_LISTS = [
    ['app/admin/analytics/page.tsx', 'PAID_STATUSES'],
    ['app/api/cost-digest/route.ts', 'PAID_STATUSES'],
    ['app/api/donation-total/route.ts', 'paidStatuses'],
    ['app/api/admin/system-status/route.ts', 'PAID_STATUSES'],
  ]

  for (const [file, name] of ROUTE_LOCAL_LISTS) {
    it(`${file} — ${name} מחזיקה את השלישייה 'paid', 'file_emailed', 'in_production' בסדר הזה`, () => {
      const src = readFileSync(join(ROOT, ...file.split('/')), 'utf8')

      expect(src).toMatch(/'paid',\s*'file_emailed',\s*'in_production'/)
    })
  }

  it('מפת statusLabels של האנליטיקס מתרגמת את הסטטוס לעברית', () => {
    const src = readFileSync(join(ROOT, 'app', 'admin', 'analytics', 'page.tsx'), 'utf8')
    const start = src.indexOf('const statusLabels')
    const literal = src.slice(start, src.indexOf('}', start))

    expect(literal).toMatch(/file_emailed\s*:\s*'קובץ במייל'/)
  })
})
