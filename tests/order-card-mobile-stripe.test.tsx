import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, fireEvent, waitFor } from '@testing-library/react'

// TICKET-060 — כרטיס ההזמנה המכווץ במובייל: פס צבע לסטטוס (אופציה ג).
//
// המשתמש פסל את «שלוש הקומות» (056/057) ואת «סרגל הכלים» (058), ובחר פס
// צבע לסטטוס — «רק שיהיה אופציה לשינוי הסטטוס מבלי להיכנס לכרטיסייה עצמה».
// הפריסה החדשה במובייל: שורה 1 שם + סכום · שורה 2 מטא + פקד הסטטוס ·
// שורה 3 תגיות + כפתורי פעולה באייקון בלבד. **אין סרגל כלים ואין chevron.**
//
// הקובץ הזה מחליף את `order-card-mobile-toolbar.test.tsx` שנמחק: כל טענותיו
// הגנו על סרגל הכלים ועל תא ה-chevron — כלומר על מה שבוטל, וירוק על טענה
// שבוטלה הוא חוב ולא כיסוי. מה שעדיין נכון שם (ה-handlers, מצב ה-✓, 🎟️,
// «מחק הזמנה» דסקטופ-בלבד, טבלת מחלקות ה-sm) הועבר לכאן מותאם לפריסה.
//
// גבולות הקובץ, במפורש: jsdom אינו מריץ CSS (`css: false` ב-vitest.config).
// **אין כאן אף טענה גאומטרית** — לא 6px, לא 44px, לא «בקצה» ולא «אינו חופף».
// כל טענה על `w-1.5`/`h-11`/`row-start-2` היא טענה על מחרוזת המחלקות ותו לא.
// אפס החפיפות ב-360/390 ושטח המגע של פקד הסטטוס נמדדו בדפדפן ומצולמים
// ל-`/Users/mac/Desktop/badfos-qa/shots/060/`.
const CREATED = new Date(2026, 11, 23, 14, 5) // 23.12.2026 14:05 מקומי
const LONG_NAME = 'דבורה בת-שבע אלמוג-כהן'

const h = vi.hoisted(() => {
  const ts = (d: Date) => ({ toDate: () => d })
  const base = {
    customer: { firstName: 'דבי', lastName: 'כהן', phone: '0501234567', email: 'd@example.com' },
    shipping: {
      method: 'delivery',
      address: { street: 'אליהו איתן', number: '3', city: 'ראשון לציון' },
    },
    items: [],
    subtotal: 370,
    discount: 0,
    total: 370,
    createdAt: { toDate: () => new Date(2026, 11, 23, 14, 5) },
  }
  // כרטיס אחד לכל סטטוס — הפיקסצ'ר של §3 (פס נבדל לכל סטטוס) ושל §6.
  const byStatus = [
    ['pending_payment', 1801],
    ['cart_abandoned', 1802],
    ['paid', 1803],
    ['file_emailed', 1804],
    ['in_production', 1805],
    ['shipped', 1806],
    ['completed', 1807],
    ['cancelled', 1808],
  ] as [string, number][]
  return {
    byStatus,
    orders: [
      ...byStatus.map(([status, orderNumber]) => ({ ...base, id: `o-${status}`, orderNumber, status })),
      // המקרה הגרוע: ידני + אקספרס + לקוח חוזר + הערה + נערכה, שם ארוך,
      // ₪1234.5, וגם וואז + בקשת ביקורת + ערוך.
      {
        ...base,
        id: 'o-worst',
        orderNumber: 1758,
        status: 'shipped',
        source: 'manual',
        paymentMethod: 'cash',
        customer: { ...base.customer, firstName: 'דבורה בת-שבע', lastName: 'אלמוג-כהן', notes: 'להתקשר לפני המשלוח' },
        shipping: { ...base.shipping, express: true },
        recoverySentAt: ts(new Date(2026, 11, 20, 9, 0)),
        editedAt: ts(new Date(2026, 11, 22, 16, 30)),
        paymentSum: 1234.5,
      },
      // הושלם + «בקשת ביקורת ✓» — מצב ה-✓ שחייב לשרוד את המעבר לאייקון בלבד.
      { ...base, id: 'o-done', orderNumber: 1760, status: 'completed', reviewRequestSentAt: ts(new Date(2026, 11, 23, 8, 0)) },
      // 🎟️ ליד הסכום — דסקטופ בלבד, «כהיום».
      { ...base, id: 'o-coupon', orderNumber: 1766, status: 'shipped', couponCode: 'SAVE10-ABCD', paymentSum: 1234.5 },
      // נטוש שכבר נשלחה לו תזכורת: הכפתור מתחלף ב-span «✓ נשלחה תזכורת
      // אוטומטית» (`hidden sm:inline`) — ילד של אשכול הפעולות שאינו כפתור.
      { ...base, id: 'o-sent', orderNumber: 1767, status: 'cart_abandoned', recoverySentAt: ts(new Date(2026, 11, 20, 9, 0)) },
    ],
    updateOrderStatus: vi.fn(async () => {}),
    deleteDocument: vi.fn(async () => {}),
    updateDocument: vi.fn(async () => {}),
    createRecoveryCoupon: vi.fn(async () => 'BACK5-TEST'),
  }
})

vi.mock('@/lib/db', () => ({
  onOrdersSnapshot: (cb: (orders: unknown[]) => void) => {
    cb(h.orders)
    return () => {}
  },
  getAllOrders: vi.fn(),
  updateOrderStatus: h.updateOrderStatus,
  deleteDocument: h.deleteDocument,
  createCoupon: vi.fn(),
  createRecoveryCoupon: h.createRecoveryCoupon,
  updateDocument: h.updateDocument,
  deductInventory: vi.fn(),
  markAbandonedOrders: vi.fn(),
}))
vi.mock('@/lib/firebase', () => ({ auth: { currentUser: { getIdToken: async () => 'test-token' } } }))
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: vi.fn() }))
vi.mock('@/components/admin/ManualOrderForm', () => ({ default: () => <div>טופס הזמנה ידנית</div> }))
vi.mock('@/components/admin/OrderEditForm', () => ({ default: () => <div>טופס עריכת הזמנת אתר</div> }))
vi.mock('@/components/admin/SketchLinkButton', () => ({ default: () => null }))
vi.mock('@/components/admin/OrderItem3DButton', () => ({ default: () => null }))
vi.mock('@/components/admin/OrderZipButton', () => ({ default: () => null }))
vi.mock('@/lib/firebase-admin', () => ({ adminDb: {}, adminStorage: {}, adminAuth: {}, adminSdkUnavailable: () => null }))

import AdminOrdersPage from '@/app/admin/orders/page'

let openSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  openSpy = vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' } } as unknown as Window)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

/** הכרטיס של הזמנה אחת, לפי המספר שהדסקטופ מציג. */
const cardOf = (orderNumber: number) => {
  const el = screen.getByText(`הזמנה #${orderNumber}`)
  return (el.closest('div.bg-white') ?? el.parentElement!) as HTMLElement
}

/** טקסט ישיר בלבד, כמו getNodeText של testing-library — ילדי-טקסט ותו לא. */
const directText = (el: Element) =>
  [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('')

/** מחלקות כרשימת טוקנים — השוואת טוקן שלם ולא תת-מחרוזת. */
const cls = (el: Element) => el.className.split(/\s+/).filter(Boolean)

/** פס הסטטוס של הכרטיס. */
const stripeOf = (card: HTMLElement) =>
  card.querySelector('[data-testid="order-status-stripe"]') as HTMLElement | null

/** מחלקת הצבע של הפס — הטוקן היחיד מצורת `bg-*`. */
const stripeColor = (card: HTMLElement) =>
  cls(stripeOf(card)!).filter(c => c.startsWith('bg-'))

/** עטיפת פקד הסטטוס (זו שעוצרת את ההתפשטות). */
const statusCell = (card: HTMLElement) =>
  within(card).getByRole('combobox').parentElement as HTMLElement

/** האם הכרטיס פתוח — התוכן המורחב מתחיל ב«פרטי לקוח». */
const isExpanded = (card: HTMLElement) => within(card).queryByText('פרטי לקוח') !== null

/** כל הסטטוסים כפי שהקוד עצמו מרנדר אותם — רשימת ה-option של הבורר. */
const statusKeys = (card: HTMLElement) =>
  [...(within(card).getByRole('combobox') as HTMLSelectElement).options].map(o => o.value)

describe('TICKET-060 §3 — הפלטה: שדה `stripe` ב-statusLabels', () => {
  it('לכל סטטוס יש פס רווי משלו, והערכים ייחודיים — נקרא מהכרטיס, לא ממפה שנייה', () => {
    render(<AdminOrdersPage />)
    // §3: `statusLabels` החזיק זוגות Tailwind חיוורים, ו-`cart_abandoned`
    // ו-`cancelled` היו זהים לחלוטין (`bg-red-100 text-red-700`) — כלומר
    // «צבע נבדל לכל סטטוס» לא היה אפשרי מהפלטה כפי שהיא. הגלאי כאן נועל
    // זהות ולא מראה: שמונה מפתחות, שמונה ערכים שונים, כולם רוויים.
    //
    // רשימת המפתחות נלקחת מה-option-ים שהקוד מרנדר, ולכן סטטוס שיתווסף
    // ל-`statusLabels` בלי `stripe` ייכנס ללולאה הזאת ויפיל אותה — ולא
    // יישאר מחוץ לכיסוי בשקט.
    const keys = statusKeys(cardOf(1801))
    expect(keys).toHaveLength(h.byStatus.length)
    expect(keys.sort()).toEqual(h.byStatus.map(([s]) => s).sort())

    const seen = new Map<string, string>()
    for (const [status, orderNumber] of h.byStatus) {
      const colors = stripeColor(cardOf(orderNumber))
      expect(colors, `סטטוס ${status}: לפס אין מחלקת רקע אחת`).toHaveLength(1)
      const color = colors[0]
      // רווי: 500–800 בלבד. ערך 100 הוא גוון חיוור שכפס 6px כמעט בלתי
      // נראה, ונפילת ברירת המחדל (`bg-gray-300`) נתפסת כאן גם היא.
      expect(color, `סטטוס ${status}: «${color}» אינו גוון רווי`).toMatch(/^bg-[a-z]+-[5-8]00$/)
      expect(seen.has(color), `סטטוס ${status}: «${color}» כבר שייך ל-${seen.get(color)}`).toBe(false)
      seen.set(color, status)
    }
    expect(seen.size).toBe(h.byStatus.length)
  })

  it('«נטש עגלה» ו«בוטל» אינם עוד אותו צבע — הזוג שחסם את §3', () => {
    render(<AdminOrdersPage />)
    expect(stripeColor(cardOf(1802))).not.toEqual(stripeColor(cardOf(1808)))
  })

  it('צבע הפס משתנה עם הסטטוס, ולא רק «המחלקה קיימת»', async () => {
    render(<AdminOrdersPage />)
    // «הפס נקרא מ-statusLabels» היה עובר גם על פס בצבע קבוע. כאן הסטטוס
    // משתנה בפועל דרך הפקד, וה-DOM חייב לענות.
    const card = cardOf(1803)
    const before = stripeColor(card)[0]
    fireEvent.change(within(card).getByRole('combobox'), { target: { value: 'in_production' } })
    await waitFor(() => expect(stripeColor(cardOf(1803))[0]).not.toBe(before))
    expect(stripeColor(cardOf(1803))).toEqual(stripeColor(cardOf(1805)))
  })
})

describe('TICKET-060 §1 — הפס עצמו', () => {
  it('יושב בקצה ההתחלה, לכל גובה הכותרת, ואינו קיים בדסקטופ — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const stripe = stripeOf(cardOf(1758))
    expect(stripe, 'אין פס סטטוס בכרטיס').not.toBeNull()
    for (const c of ['absolute', 'inset-y-0', 'start-0', 'w-1.5', 'sm:hidden']) {
      expect(cls(stripe!)).toContain(c)
    }
    // והעוגן שלו: הכותרת היא `relative` במובייל ו-`sm:static` בדסקטופ,
    // אחרת הפס היה נתלה על תיבה אחרת לגמרי. `sm:static` הוא חלק מההבטחה
    // של §4 ולא קישוט.
    const header = stripe!.parentElement as HTMLElement
    expect(cls(header)).toContain('relative')
    expect(cls(header)).toContain('sm:static')
    expect(cls(header)).toContain('cursor-pointer')
  })

  it('קיים בכל כרטיס, גם באקספרס ובלקוח-חוזר ששומרים את המסגרת שלהם', () => {
    render(<AdminOrdersPage />)
    for (const orderNumber of [1801, 1758, 1760, 1766, 1767]) {
      expect(stripeOf(cardOf(orderNumber)), `כרטיס ${orderNumber}`).not.toBeNull()
    }
    // המסגרת הכתומה של האקספרס לא ירדה עם הוספת הפס.
    expect(cardOf(1758).className).toMatch(/\bborder-orange-400\b/)
  })
})

describe('TICKET-060 §2 — פקד הסטטוס', () => {
  it('הוא הפקד הקיים, פעם אחת בלבד, עם אותה רשימה ואותו disabled', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    // «אל תשכפל» — בורר אחד לכרטיס. פקד שני היה נותן שני מקורות אמת
    // להתנהגות שלמטה, ושתי הטענות האחרות כאן היו נשארות ירוקות.
    expect(within(card).getAllByRole('combobox')).toHaveLength(1)
    const select = within(card).getByRole('combobox') as HTMLSelectElement
    expect(select.value).toBe('shipped')
    const pending = [...select.options].find(o => o.value === 'pending_payment')!
    expect(pending.disabled).toBe(true)
    expect([...select.options].filter(o => o.disabled)).toHaveLength(1)
  })

  it('מוצג כגלולה — הבורר הנראה עצמו — בשני הרוחבים', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1806)
    const cell = statusCell(card)
    const select = within(card).getByRole('combobox') as HTMLSelectElement

    // ⛔ הטענה ההפוכה של 060, וזו הסיבה שהקובץ נגע בכלל: שם הסטטוס היה
    // **טקסט** (`order-status-text`) והבורר היה פרוס עליו שקוף. המשתמש
    // ביטל («שים את הסטטוס בתוך אמבטיה כמו מקודם … תחזיר את האמבטיה»),
    // ולכן התווית אינה אמורה להתקיים כלל — לא חבויה ולא aria-hidden.
    // בלי השורה הזאת אפשר להשאיר את שתי הצורות זו על זו, וכל שאר הטענות
    // כאן יישארו ירוקות.
    expect(card.querySelector('[data-testid="order-status-text"]')).toBeNull()

    // הגלולה היא הבורר עצמו, נראה: אין עליו יותר אף אחת מארבע המחלקות
    // שהעלימו אותו במובייל. השלילות הן הגלאי — `bg-purple-100` לבדו היה
    // נשאר ירוק גם על בורר ב-opacity-0.
    expect(cls(select)).not.toContain('opacity-0')
    expect(cls(select)).not.toContain('absolute')
    expect(cls(select)).not.toContain('inset-0')
    expect(cls(select)).not.toContain('sm:opacity-100')
    expect(cls(select)).not.toContain('sm:static')

    // ומראה הגלולה, כפי שהיה לפני 060 וכפי שהוא בדסקטופ: רקע הסטטוס,
    // פינה, מסגרת וטיפוגרפיה.
    expect(cls(select)).toContain('bg-purple-100')
    expect(cls(select)).toContain('rounded-lg')
    expect(cls(select)).toContain('border')
    expect(cls(select)).toContain('text-xs')
    expect(cls(select)).toContain('font-semibold')
    expect(cls(select)).toContain('appearance-none')

    // הרקע והתווית הנראית הם אותו מקור אמת — `statusLabels[order.status]`.
    expect(select.value).toBe('shipped')
    expect(select.selectedOptions[0].textContent).toBe('נשלח')

    // ה-ChevronDown חזר להיות בתוך הגלולה בשני הרוחבים, ולא `hidden sm:block`.
    // (`className` של svg הוא SVGAnimatedString ולא מחרוזת — ולכן getAttribute.)
    const chev = cell.querySelector('svg.lucide-chevron-down') as SVGElement
    expect(chev).not.toBeNull()
    const chevCls = (chev.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
    expect(chevCls).not.toContain('hidden')
    expect(chevCls).not.toContain('sm:block')
    expect(chevCls).toContain('pointer-events-none')
    expect(chevCls).toContain('absolute')
  })

  it('שטח מגע: הגלולה עצמה היא תיבת ה-44px, ואין עליה יותר שוליים שליליים', () => {
    render(<AdminOrdersPage />)
    // **מה שהבדיקה הזאת אינה:** היא אינה מודדת שטח מגע. jsdom אינו מריץ
    // CSS, ולכן `h-11` כאן הוא טוקן במחרוזת ולא 44px. 44px עצמם, היישור,
    // ו**שהגלולה אינה בולעת הקשות של כפתורי הפעולה** נמדדים בדפדפן
    // ב-elementFromPoint (§6) — והמדידה הזאת רצה מחדש בטיקט הזה, כי
    // העוגן השתנה: הבורר חדל להיות `absolute inset-0` ונעשה פריט בשורה.
    //
    // מה שכן נעול כאן הוא ההיפוך של 060: ב-060 תיבת ה-44px הייתה **שקופה**,
    // ולכן `-my-3.5` על העטיפה היה לגיטימי — היא גלשה 14px לכל צד אל
    // השורות השכנות בלי שרואים אותה (ו-`z-10` על אשכול הפעולות החזיק את
    // ההקשות). עכשיו התיבה **צבועה**: אותה גלישה הייתה מכסה 8px מטקסט השם
    // מלמעלה ומהתגיות מלמטה (gap-y-1.5 = 6px מתוך 14px גלישה). הגלולה
    // חוזרת לתפוס את מקומה בשורה, וגובה הכרטיס משלם על זה — כפי ששילם
    // לפני 060 (160px). שתי השלילות הן הגלאי: החזרת `-my-3.5` «כדי לכווץ
    // את הכרטיס» מחזירה בדיוק את הכיסוי הזה.
    const cell = statusCell(cardOf(1806))
    const select = within(cardOf(1806)).getByRole('combobox')
    expect(cls(select)).toContain('h-11')
    expect(cls(select)).toContain('sm:h-auto')
    expect(cls(cell)).toContain('relative')
    expect(cls(cell)).not.toContain('-my-3.5')
    expect(cls(cell)).not.toContain('sm:my-0')
  })

  it('שינוי סטטוס מהכרטיס המכווץ אינו פותח אותו — והלחיצה על הכרטיס כן פותחת', () => {
    render(<AdminOrdersPage />)
    // ⚠️ הטענה הזאת ירוקה מלידתה: העטיפה כבר עוצרת את ההתפשטות היום.
    // המוטנט שמסיר את `onClick={e => e.stopPropagation()}` מהעטיפה חייב
    // להפיל אותה — אחרת היא אינה גלאי אלא קישוט. הוא אומת כחי ב-060
    // ושוב ב-061, אחרי שהבורר חדל להיות פרוס על התווית.
    const card = cardOf(1806)
    expect(isExpanded(card)).toBe(false)

    fireEvent.click(within(card).getByRole('combobox'))
    expect(isExpanded(cardOf(1806))).toBe(false)

    // ושינוי בפועל: הסטטוס נשמר והכרטיס נשאר סגור.
    fireEvent.change(within(card).getByRole('combobox'), { target: { value: 'in_production' } })
    expect(h.updateOrderStatus).toHaveBeenCalledWith('o-shipped', 'in_production', undefined)
    expect(isExpanded(cardOf(1806))).toBe(false)

    // ולראיה שהטענות למעלה אינן ריקות: גוף הכותרת כן פותח.
    fireEvent.click(screen.getByText('הזמנה #1806'))
    expect(isExpanded(cardOf(1806))).toBe(true)
  })
})

describe('TICKET-060 §1 — שלוש השורות במובייל (ברמת המחלקות בלבד)', () => {
  it('שורה 1: המספר בהתחלה, אחריו השם, והסכום בסוף', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const name = within(card).getByText(LONG_NAME)
    // ב-061 תא שורה 1 הוא **העטיפה** ולא השם: המספר והשם חולקים אותו תא,
    // והעטיפה היא `sm:contents` כדי שבדסקטופ לא תהיה לה תיבה בכלל (אחרת
    // הבלוק המתכווץ של שורה 2 בדסקטופ מקבל ילד נוסף — ראו הטענה על כך
    // ב-order-card-mobile-floors).
    const row1 = name.parentElement as HTMLElement
    expect(cls(row1)).toContain('col-start-1')
    expect(cls(row1)).toContain('row-start-1')
    expect(cls(row1)).toContain('flex')
    expect(cls(row1)).toContain('sm:contents')
    expect(cls(name)).toContain('break-words')
    // המספר ראשון בעץ, בתוך אותו תא.
    const num = name.previousElementSibling as HTMLElement
    expect(num.textContent).toBe('#1758')
    expect(num.parentElement).toBe(row1)

    const amountCell = within(card).getByText(/^₪/).closest('[class*="col-start-2"]') as HTMLElement
    expect(amountCell).not.toBeNull()
    expect(cls(amountCell)).toContain('row-start-1')
    expect(cls(amountCell)).toContain('justify-self-end')
    expect(cls(amountCell)).toContain('sm:contents')
  })

  it('שורה 2: המטא ואחריו פקד הסטטוס, באותה תיבה', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const row2 = statusCell(card).parentElement as HTMLElement
    expect(cls(row2)).toContain('row-start-2')
    expect(cls(row2)).toContain('col-span-2')
    expect(cls(row2)).toContain('flex')
    // בדסקטופ אין לה תיבה בכלל — אחרת היא מוסיפה פריט flex לאשכול ומזיזה
    // את כל מה שלצידו.
    expect(cls(row2)).toContain('sm:contents')

    // המטא קודם לפקד, ובתוך אותה תיבה. האיתור מבני (שכנתו של הפקד) ולא
    // לפי טקסט — ב-061 הטקסט עצמו הוא מה שהשתנה, ואיתור לפי טקסט היה
    // מעלים את הטענה במקום להאדים אותה.
    const meta = statusCell(card).previousElementSibling as HTMLElement
    expect(meta.parentElement).toBe(row2)
    expect(cls(meta)).toContain('sm:hidden')
    expect(
      meta.compareDocumentPosition(statusCell(card)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // ⛔ 061: המספר עזב את השורה הזאת לשורה 1, ואיתו המפריד שלפניו. גם
    // המפריד שאחרי השעה ירד — הוא חיבר שני רצפי טקסט, ולפני גלולה
    // עם מסגרת ורקע הוא נקודה תלויה באוויר. המחרוזת המלאה היא הגלאי:
    // «#» שיישאר כאן הוא העתקה שנייה של המספר במובייל.
    expect(meta.textContent).toBe('23.12.2026 14:05')
    expect(meta.textContent).not.toContain('#')
  })

  it('שורה 3: התגיות בהתחלה וכפתורי הפעולה בסוף', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const tags = within(card).getByTestId('order-tags')
    expect(cls(tags)).toContain('col-start-1')
    expect(cls(tags)).toContain('row-start-3')
    expect(cls(tags)).toContain('flex-wrap')
    expect(cls(tags)).toContain('sm:contents')

    const actions = within(card).getByTestId('order-actions')
    expect(cls(actions)).toContain('col-start-2')
    expect(cls(actions)).toContain('row-start-3')
    expect(cls(actions)).toContain('justify-self-end')
    expect(cls(actions)).toContain('sm:contents')
    expect(actions.contains(within(card).getByTitle('בקשת ביקורת בוואטסאפ'))).toBe(true)
  })

  it('סרגל הכלים של 058 ותא ה-chevron ירדו מהמובייל', () => {
    render(<AdminOrdersPage />)
    // הטענה ההפוכה של 058 §2. בלעדיה אפשר להשאיר את הסרגל **וגם** להוסיף
    // את שלוש השורות, וכל הטענות למעלה יישארו ירוקות.
    for (const orderNumber of [1801, 1758, 1760, 1766, 1767]) {
      const card = cardOf(orderNumber)
      expect(card.querySelector('[data-testid="order-toolbar"]'), `כרטיס ${orderNumber}`).toBeNull()
      expect(card.querySelector('.w-12'), `כרטיס ${orderNumber}: תא ה-chevron עדיין כאן`).toBeNull()
    }
    // ה-chevron עצמו נשאר — דסקטופ בלבד, בסוף האשכול כמו ב-efe3526.
    const card = cardOf(1758)
    const header = card.querySelector('div.cursor-pointer') as HTMLElement
    const own = [...header.querySelectorAll('svg.lucide-chevron-down, svg.lucide-chevron-up')]
      .filter(svg => !svg.parentElement?.querySelector('select'))
    expect(own).toHaveLength(1)
    const wrap = own[0].parentElement as HTMLElement
    expect(cls(wrap)).toContain('hidden')
    expect(cls(wrap)).toContain('sm:block')
    expect(cls(wrap)).toContain('sm:order-last')
  })
})

describe('TICKET-060 §1 — כפתורי הפעולה: אייקון בלבד במובייל', () => {
  it('כל כפתור הוא ריבוע אייקון במובייל ומתרחב לתווית בדסקטופ', () => {
    render(<AdminOrdersPage />)
    for (const [orderNumber, how, name, label] of [
      [1758, 'link', 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון', 'נווט'],
      [1758, 'title', 'בקשת ביקורת בוואטסאפ', 'בקשת ביקורת'],
      [1758, 'button', 'עריכת ההזמנה הידנית', 'ערוך'],
      [1802, 'title', 'קופון 5% החזרת לקוח בוואטסאפ', 'קופון 5% החזרת לקוח'],
      [1801, 'button', 'עריכת הזמנה #1801', 'ערוך'],
    ] as [number, 'link' | 'title' | 'button', string, string][]) {
      const card = cardOf(orderNumber)
      const el = how === 'title' ? within(card).getByTitle(name) : within(card).getByRole(how, { name })
      expect(cls(el), `${name}`).toContain('h-11')
      expect(cls(el), `${name}`).toContain('w-11')
      expect(cls(el), `${name}`).toContain('sm:w-auto')
      // התווית עצמה — העתקה אחת, חבויה במובייל וחוזרת בדסקטופ. זה מה
      // שמחליף את שתי ההעתקות של 058: אין תווית מובייל, ולכן אין זוג
      // שיכול להיפרד.
      const text = within(el as HTMLElement).getByText(label)
      expect(cls(text), `${name} · ${label}`).toContain('hidden')
      expect(cls(text), `${name} · ${label}`).toContain('sm:inline')
    }
  })

  it('מצב ה-✓ של «בקשת ביקורת» שורד במובייל ובדסקטופ — ובקרה הפוכה בלעדיו', () => {
    render(<AdminOrdersPage />)
    // במובייל אין תווית, ולכן ה-✓ נושא את עצמו: תו ✓ נפרד (`sm:hidden`)
    // ליד האייקון, והנקודה הענברית כמו היום. שלושתם נגזרים מאותו שדה.
    const done = within(cardOf(1760)).getByTitle('בקשת ביקורת בוואטסאפ')
    expect(within(done).getByText('✓')).toBeInTheDocument()
    expect(cls(within(done).getByText('✓'))).toContain('sm:hidden')
    expect(within(done).getByText('בקשת ביקורת ✓')).toBeInTheDocument()
    expect(done.querySelector('span.rounded-full.bg-amber-300')).not.toBeNull()

    // כרטיס 1758 — לא נשלחה. בלי הבקרה ההפוכה «✓ קיים» היה עובר גם על
    // קוד שמדביק ✓ לכולם.
    const notSent = within(cardOf(1758)).getByTitle('בקשת ביקורת בוואטסאפ')
    expect(within(notSent).queryByText('✓')).toBeNull()
    expect(within(notSent).getByText('בקשת ביקורת')).toBeInTheDocument()
    expect(notSent.querySelector('span.rounded-full.bg-amber-300')).toBeNull()
  })

  it('נקודת «נשלחה בקשה» חזרה לפינה החיצונית בשני הרוחבים', () => {
    render(<AdminOrdersPage />)
    // זו ההיפוך של ארבע שורות הגלאי של 058 (548/551/555/556): שם התא נגע
    // ב-border-t של הסרגל ולכן הנקודה נדחפה פנימה (`top-1 left-1` עם
    // `sm:-top-1 sm:-left-1`). הסרגל ירד, הכפתור צף שוב — ולכן המיקום
    // השלילי הוא מחלקת הבסיס, ואין לו בן-זוג ב-sm.
    const dot = within(cardOf(1760)).getByTitle('בקשת ביקורת בוואטסאפ')
      .querySelector('span.rounded-full.bg-amber-300')!
    const t = cls(dot)
    expect(t).toContain('-top-1')
    expect(t).toContain('-left-1')
    expect(t).not.toContain('top-1')
    expect(t).not.toContain('left-1')
    expect(t).not.toContain('sm:-top-1')
  })

  it('לחיצה על כפתור פעולה מפעילה את ה-handler שלו ואינה פותחת את הכרטיס', () => {
    render(<AdminOrdersPage />)
    const worst = cardOf(1758)
    fireEvent.click(within(worst).getByTitle('בקשת ביקורת בוואטסאפ'))
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(isExpanded(worst)).toBe(false)

    openSpy.mockClear()
    const abandoned = cardOf(1802)
    fireEvent.click(within(abandoned).getByTitle('קופון 5% החזרת לקוח בוואטסאפ'))
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(isExpanded(abandoned)).toBe(false)

    fireEvent.click(within(cardOf(1801)).getByRole('button', { name: 'עריכת הזמנה #1801' }))
    expect(screen.getByText('טופס עריכת הזמנת אתר')).toBeInTheDocument()
    expect(isExpanded(cardOf(1801))).toBe(false)

    fireEvent.click(within(cardOf(1758)).getByRole('button', { name: 'עריכת ההזמנה הידנית' }))
    expect(screen.getByText('טופס הזמנה ידנית')).toBeInTheDocument()
    expect(isExpanded(cardOf(1758))).toBe(false)

    fireEvent.click(within(cardOf(1802)).getByRole('link', { name: /נווט לכתובת בוויז/ }))
    expect(isExpanded(cardOf(1802))).toBe(false)
  })
})

describe('TICKET-060 §4 — מה שלא זז', () => {
  it('כל מחלקת מראה של הכפתור בדסקטופ נשארת — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // ההגנה היחידה על §4 בתוך ה-CI. הבסיס החדש (מובייל) נושא את אותו
    // רקע/צבע/פינה/צל של הדסקטופ, ולכן המחלקות האלה אינן `sm:`-מוקדמות —
    // מה שחייב להישאר `sm:` הוא כל מה שהמובייל משנה: גובה, רוחב, ריפוד.
    const expected: [number, 'link' | 'button' | 'title', string, string[]][] = [
      [1758, 'link', 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון',
        ['bg-[#33CCFF]', 'hover:bg-[#1fb6e8]', 'text-slate-900', 'rounded-lg', 'shadow-sm', 'sm:h-8', 'sm:px-2.5', 'sm:gap-1']],
      [1802, 'title', 'קופון 5% החזרת לקוח בוואטסאפ',
        ['bg-green-600', 'hover:bg-green-700', 'text-white', 'rounded-lg', 'shadow-sm', 'sm:h-8', 'sm:px-2.5', 'sm:gap-1']],
      [1758, 'title', 'בקשת ביקורת בוואטסאפ',
        ['bg-amber-500', 'hover:bg-amber-600', 'text-white', 'rounded-lg', 'shadow-sm', 'sm:h-8', 'sm:px-2.5', 'sm:gap-1']],
      [1758, 'button', 'עריכת ההזמנה הידנית',
        ['bg-gray-900', 'hover:bg-gray-800', 'text-white', 'rounded-lg', 'shadow-sm', 'sm:h-8', 'sm:px-2.5', 'sm:gap-1']],
      // כפתור העריכה של הזמנת אתר הוא 44px גם בדסקטופ (TICKET-051).
      [1801, 'button', 'עריכת הזמנה #1801',
        ['bg-gray-900', 'hover:bg-gray-800', 'text-white', 'rounded-lg', 'shadow-sm', 'sm:px-2.5', 'sm:gap-1']],
    ]
    for (const [orderNumber, how, name, classes] of expected) {
      const card = cardOf(orderNumber)
      const el = how === 'title' ? within(card).getByTitle(name) : within(card).getByRole(how, { name })
      for (const c of classes) expect(cls(el), `${name} · ${c}`).toContain(c)
    }
    const siteEdit = within(cardOf(1801)).getByRole('button', { name: 'עריכת הזמנה #1801' })
    expect(cls(siteEdit)).toContain('sm:h-11')
    expect(cls(siteEdit)).not.toContain('sm:h-8')
  })

  it('🎟️ נשאר ליד הסכום, דסקטופ בלבד — «כהיום»', () => {
    render(<AdminOrdersPage />)
    const ticket = within(cardOf(1766)).getByTitle('קופון SAVE10-ABCD')
    expect(cls(ticket)).toContain('hidden')
    expect(cls(ticket)).toContain('sm:inline-flex')
    expect(ticket.parentElement).toBe(within(cardOf(1766)).getByText('₪1234.5').parentElement)
  })

  it('«מחק הזמנה» נשאר דסקטופ-בלבד ומחוץ לאשכול הפעולות של המובייל', () => {
    render(<AdminOrdersPage />)
    const del = within(cardOf(1758)).getByRole('button', { name: 'מחק הזמנה' })
    expect(cls(del)).toContain('hidden')
    expect(cls(del)).toContain('sm:block')
    expect(within(cardOf(1758)).getByTestId('order-actions').contains(del)).toBe(false)
  })

  it('ה-span «✓ נשלחה תזכורת אוטומטית» נשאר דסקטופ-בלבד ואינו כפתור', () => {
    render(<AdminOrdersPage />)
    const sent = within(cardOf(1767)).getByText('✓ נשלחה תזכורת אוטומטית')
    expect(sent.tagName).toBe('SPAN')
    expect(cls(sent)).toContain('hidden')
    expect(cls(sent)).toContain('sm:inline')
    expect(within(cardOf(1767)).queryByTitle('קופון 5% החזרת לקוח בוואטסאפ')).toBeNull()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// TICKET-061 — מספר ההזמנה עולה לשורה 1, ליד השם ובאותו פונט.
//
// בלשון המשתמש: «ותעלה את המספר הזמנה לשורה של השם של המזמין ובאותו הפונט».
// ודרישת הליד שמעליה: **«השם רשאי להיחתך או להישבר — המספר תמיד נראה
// במלואו»**. זו דרישת עדיפות-התכווצות ולא שאלת סדר: ב-056 פריט `nowrap`
// סירב להתכווץ וכל ההתכווצות נפלה על השם, ו«השם ראשון» לא הציל כלום.
// לכן המספר `shrink-0` והשם הוא היחיד עם `min-w-0`.
//
// גבול הקובץ חל גם כאן: jsdom אינו מריץ CSS. «המספר נראה במלואו» עצמו
// נמדד בדפדפן ב-320 וב-360 (רוחב נראה מול רוחב גולמי) ומצולם ל-shots/061.
// ─────────────────────────────────────────────────────────────────────────────
describe('TICKET-061 — מספר ההזמנה בשורה 1', () => {
  /** העתקת המובייל של המספר — איתור מבני, שכנו של השם בתא שורה 1. */
  const nameOf = (card: HTMLElement) => card.querySelector('span.break-words') as HTMLElement
  const numberOf = (card: HTMLElement) => nameOf(card).previousElementSibling as HTMLElement

  it('באותו פונט בדיוק כמו השם — קבוצת טוקנים מול קבוצה, לא «דומה»', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const name = nameOf(card)
    const num = numberOf(card)
    expect(name.textContent).toBe(LONG_NAME) // שער על האיתור עצמו
    // «באותו הפונט» בלשון המשתמש = גודל, משקל וצבע. הטענה היא קבוצה מול
    // קבוצה ולא שלושה `toContain` נפרדים: `text-sm` שיתווסף לצד אחד בלבד,
    // או `text-gray-600` שיחזור, מפילים אותה — וזה בדיוק אופן הדריפט של
    // שתי העתקות שנגזרות מאותו שדה אבל לא מאותה מחרוזת מחלקות.
    const typo = (el: Element) =>
      cls(el).filter(c => /^(text-(base|sm|xs|lg|xl)|font-[a-z]+|text-gray-\d+)$/.test(c)).sort()
    expect(typo(num)).toEqual(typo(name))
    // ולא «שתיהן ריקות»: אילו שתיהן היו בלי אף טוקן טיפוגרפי, השוויון למעלה
    // היה עובר. זה הקילר של הקילר.
    expect(typo(num)).toContain('font-bold')
    expect(typo(num)).toContain('text-base')
    expect(typo(num)).toContain('text-gray-900')
  })

  it('עדיפות התכווצות: המספר shrink-0, והשם היחיד שמתכווץ — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const name = nameOf(card)
    const num = numberOf(card)
    expect(name.textContent).toBe(LONG_NAME) // שער על האיתור עצמו
    // שלושת המחזיקים, כל אחד מהם לבדו מספיק כדי לאבד את ההבטחה:
    //   המספר `shrink-0`  — בלעדיו הוא מתכווץ ראשון (הוא הפריט הקצר).
    //   השם `min-w-0`     — בלעדיו רוחב המינימום האוטומטי שלו הוא המילה
    //                       הארוכה ביותר, והעודף גולש החוצה במקום להיחתך.
    //   השם `break-words` — מה שמאפשר לו להישבר בכלל.
    expect(cls(num)).toContain('shrink-0')
    expect(cls(name)).toContain('min-w-0')
    expect(cls(name)).toContain('break-words')
    // והשלילות: שום דבר שיעביר את ההתכווצות למספר.
    expect(cls(num)).not.toContain('min-w-0')
    expect(cls(num)).not.toContain('truncate')
    expect(cls(name)).not.toContain('shrink-0')
  })

  it('במובייל יש בדיוק העתקה אחת של המספר', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    // ב-056 נולדה כאן כפילות מובייל/דסקטופ, וב-061 המספר **עובר** תא —
    // כלומר ההעתקה הישנה יכולה פשוט להישאר במקומה ולא להפיל שום דבר.
    // `getAllByText` סופר לפי טקסט ישיר, ולכן «הזמנה #1758» של הדסקטופ
    // אינו נספר כאן: שתיים = ההעתקה הישנה נשארה בשורת המטא.
    expect(within(card).getAllByText('#1758')).toHaveLength(1)
    // ושתי ההעתקות חבויות בנקודות עצירה הפוכות — אחרת «אחת בדיוק» היה
    // עובר גם אם שתיהן מוצגות יחד באותו מסך.
    expect(cls(numberOf(card))).toContain('sm:hidden')
    const desktop = within(card).getByText('הזמנה #1758')
    expect(cls(desktop)).toContain('hidden')
    expect(cls(desktop)).toContain('sm:inline')
  })

  it('שתי ההעתקות אינן יכולות להיפרד: המובייל הוא הדסקטופ בלי המילה «הזמנה»', () => {
    render(<AdminOrdersPage />)
    // אותו גלאי של 056, מועבר למיקום החדש: המשוואה ראשונה, כדי שהיא
    // תהיה השורה שנופלת כששתי ההעתקות אינן מסכימות על הפורמט.
    for (const n of [1758, 1760, 1766]) {
      const card = cardOf(n)
      const mobile = numberOf(card)
      // המשוואה ראשונה, ועל שלושה כרטיסים — כולל שניים שאינם המקרה הגרוע.
      expect(within(card).getByText(`הזמנה #${n}`).textContent).toBe(`הזמנה ${mobile?.textContent}`)
      expect(mobile.textContent).toBe(`#${n}`)
    }
  })
})
