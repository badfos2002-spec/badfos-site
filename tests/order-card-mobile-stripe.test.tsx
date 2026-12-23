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

  it('מוצג כטקסט צבעוני מודגש עם ▾ במובייל, וכבורר המלא של היום בדסקטופ', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1806)
    const cell = statusCell(card)
    const select = within(card).getByRole('combobox')

    // התווית הנראית במובייל היא **אותה תווית** של האפשרות הנבחרת, מאותו
    // `statusLabels` — ולכן שתיהן אינן יכולות להיפרד בשקט.
    const label = within(cell).getByTestId('order-status-text')
    const selected = (select as HTMLSelectElement).selectedOptions[0]
    expect(directText(label)).toBe(selected.textContent)
    // ה-▾ הוא תו ולא אייקון: אייקון כאן היה נספר כ-chevron של הכרטיס
    // בשני קבצי הבדיקות (האיתור שם הוא «svg שאינו שכן של select»).
    expect(within(label).getByText('\u25BE')).toBeInTheDocument()
    expect(cls(label)).toContain('sm:hidden')
    expect(cls(label)).toContain('font-bold')
    // צבע הטקסט מגיע מ-`color` הקיים; הרקע החיוור שלו מנוטרל כאן בלבד,
    // ולכן `color` עצמו לא נגע (§3: דסקטופ דורש אפס הפרש).
    expect(cls(label)).toContain('text-purple-700')
    expect(cls(label)).toContain('!bg-transparent')
    // ובמובייל הבורר עצמו שקוף ופרוס על התווית — פקד אחד, לא שניים.
    expect(cls(select)).toContain('absolute')
    expect(cls(select)).toContain('opacity-0')
    expect(cls(select)).toContain('sm:static')
    expect(cls(select)).toContain('sm:opacity-100')
    // דסקטופ: הבורר של היום, מילה במילה.
    expect(cls(select)).toContain('h-11')
    expect(cls(select)).toContain('sm:h-auto')
    expect(cls(select)).toContain('bg-purple-100')
  })

  it('שטח מגע: התווית במובייל היא h-11, הבורר פרוס עליה, ואינה דוחפת את השורות — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // **מה שהבדיקה הזאת אינה:** היא אינה מודדת שטח מגע. jsdom אינו מריץ
    // CSS, ולכן `h-11` כאן הוא טוקן במחרוזת ולא 44px. מה שהיא כן נועלת
    // הוא את שלושת המחזיקים של ההבטחה, שכל אחד מהם לבדו מספיק כדי
    // לאבד אותה בשקט:
    //   `h-11`    — גובה תיבת ההקשה. צמצומו (h-6) מפיל כאן.
    //   `inset-0` — הבורר פרוס על כל התיבה; בלעדיו הוא מתכווץ לגודלו
    //               והתווית נשארת כקישוט שאי אפשר ללחוץ עליו.
    //   `-my-3.5` — השוליים השליליים, **על העטיפה ולא על התווית.** הם
    //               לא מקטינים את שטח המגע אלא רק את תרומתו לפריסה
    //               (44px תיבה, 16px בשורה).
    //
    // למה דווקא על העטיפה, ולמה זו טענה ולא פרט מימוש: העטיפה היא
    // הבסיס של `inset-0`. כששמו אותם על התווית, העטיפה התכווצה ל-16px
    // והבורר נעגן לראשה ומטה — **44px שיושבים 14px מתחת לטקסט**, כך
    // ש-14px העליונים של הסטטוס הנראה פתחו את הכרטיס במקום את הבורר.
    // נמדד בדפדפן (TICKET-060): «תווית top=458 · עטיפה top=472 · בורר
    // top=472», סטייה 14px; אחרי המעבר לעטיפה — 0px. המוטנט של הטענה
    // הזאת הוא בדיוק הרגרסיה הזאת: החזרת `-my-3.5` לתווית מפילה כאן.
    //
    // 44px עצמם, היישור עצמו, ו**שהתיבה הגולשת אינה בולעת הקשות של
    // כפתורי הפעולה** (היא בלעה — ולכן לאשכול יש `z-10`) — כולם
    // נמדדים בדפדפן ב-elementFromPoint (§6), לא כאן.
    const cell = statusCell(cardOf(1806))
    const label = within(cell).getByTestId('order-status-text')
    expect(cls(label)).toContain('h-11')
    expect(cls(cell)).toContain('relative')
    expect(cls(cell)).toContain('-my-3.5')
    expect(cls(cell)).toContain('sm:my-0')
    expect(cls(label)).not.toContain('-my-3.5')
    expect(cls(within(cardOf(1806)).getByRole('combobox'))).toContain('inset-0')
    // ואשכול הפעולות מעל התיבה הגולשת, אחרת היא בולעת את «נווט».
    expect(cls(within(cardOf(1806)).getByTestId('order-actions'))).toContain('z-10')
  })

  it('שינוי סטטוס מהכרטיס המכווץ אינו פותח אותו — והלחיצה על הכרטיס כן פותחת', () => {
    render(<AdminOrdersPage />)
    // ⚠️ הטענה הזאת ירוקה מלידתה: העטיפה כבר עוצרת את ההתפשטות היום.
    // המוטנט שמסיר את `onClick={e => e.stopPropagation()}` מהעטיפה חייב
    // להפיל אותה — אחרת היא אינה גלאי אלא קישוט. הוא אומת כחי בטיקט הזה.
    const card = cardOf(1806)
    expect(isExpanded(card)).toBe(false)

    // לחיצה על התווית הנראית (מה שהאצבע פוגעת בו) ועל הבורר עצמו.
    fireEvent.click(within(statusCell(card)).getByTestId('order-status-text'))
    expect(isExpanded(cardOf(1806))).toBe(false)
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
  it('שורה 1: השם בהתחלה והסכום בסוף', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const name = within(card).getByText(LONG_NAME)
    expect(cls(name)).toContain('col-start-1')
    expect(cls(name)).toContain('row-start-1')
    expect(cls(name)).toContain('break-words')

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

    // המטא קודם לפקד, ובתוך אותה תיבה.
    const meta = within(row2).getByText('#1758').parentElement as HTMLElement
    expect(meta.parentElement).toBe(row2)
    expect(cls(meta)).toContain('sm:hidden')
    expect(
      meta.compareDocumentPosition(statusCell(card)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(meta.textContent).toBe('#1758 · 23.12.2026 14:05 · ')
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
