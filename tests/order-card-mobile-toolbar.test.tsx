import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react'

// TICKET-058 — פריסת מובייל חדשה לכרטיס ההזמנה המכווץ: ראש דו-טורי + סרגל
// כלים בתחתית, במקום «שלוש הקומות» של 056/057.
//
// המשתמש בחר את הפריסה מתוך ארטיפקט («א · קרוב למקור … תוסיף את ב · סרגל
// כלים … במקום האייקונים»). הערובות הנמדדות של 056 לא מתבטלות איתה: השם
// אינו מתכווץ ל-0, מספר ההזמנה אינו נחתך — הן נמדדות מחדש על הפריסה הזאת.
//
// גבולות הקובץ הזה, במפורש וכמו ב-056/057: jsdom אינו מריץ CSS
// (`css: false` ב-vitest.config). **אין כאן אף טענה גאומטרית** — לא רוחב
// שווה, לא 44px, לא «מעל» ולא «ליד». כל טענה על `flex-1`/`min-h-11`/
// `row-start-2` היא טענה על מחרוזת המחלקות ותו לא, ומסומנת ככזו בשם
// הבדיקה. הרוחב השווה, הגובה, אי-החפיפה ו«הסכום מעל הבורר» (שהוא היפוך
// גריד ולא סדר DOM) נמדדים בדפדפן ב-360/390/1280 בתוך מעטפת האדמין
// האמיתית, ומצולמים ל-`/Users/mac/Desktop/badfos-qa/shots/058/`.
const CREATED = new Date(2026, 11, 23, 14, 5) // 23.12.2026 14:05 מקומי
const LONG_NAME = 'דבורה בת-שבע אלמוג-כהן'

const heDate = (d: Date) => d.toLocaleDateString('he-IL')
const heTime = (d: Date) =>
  d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false })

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
  return {
    orders: [
      // אתר, שולם, בלי אף תגית — הבקרה ההפוכה לשורת התגיות.
      { ...base, id: 'o-plain', orderNumber: 1751, status: 'paid' },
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
      // נטש עגלה — רק כאן קיים כפתור «קופון 5% החזרת לקוח».
      { ...base, id: 'o-abandoned', orderNumber: 1759, status: 'cart_abandoned' },
      // חמישה כרטיסים, תגית אחת בכל אחד — פיקסצ'ר פר-תנאי, כדי ש«התגיות
      // בשורת המספר» ייבדק על כל תגית בנפרד ולא רק על «חמש או אפס».
      { ...base, id: 'o-tag-manual', orderNumber: 1761, status: 'paid', source: 'manual', paymentMethod: 'bit' },
      { ...base, id: 'o-tag-express', orderNumber: 1762, status: 'paid', shipping: { ...base.shipping, express: true } },
      { ...base, id: 'o-tag-recovered', orderNumber: 1763, status: 'paid', recoverySentAt: ts(new Date(2026, 11, 20, 9, 0)) },
      { ...base, id: 'o-tag-note', orderNumber: 1764, status: 'paid', customer: { ...base.customer, notes: 'לשים פתק' } },
      { ...base, id: 'o-tag-edited', orderNumber: 1765, status: 'paid', editedAt: ts(new Date(2026, 11, 22, 16, 30)) },
      // הושלם + «בקשת ביקורת ✓» — מצב ה-✓ שחייב לשרוד בשתי התוויות.
      {
        ...base,
        id: 'o-done',
        orderNumber: 1760,
        status: 'completed',
        reviewRequestSentAt: ts(new Date(2026, 11, 23, 8, 0)),
      },
      // אקספרס + 🎟️ + בקשת ביקורת + «ערוך» של הזמנת אתר, שם ארוך ו-₪1234.5.
      {
        ...base,
        id: 'o-coupon',
        orderNumber: 1766,
        status: 'shipped',
        customer: { ...base.customer, firstName: 'דבורה בת-שבע', lastName: 'אלמוג-כהן' },
        shipping: { ...base.shipping, express: true },
        couponCode: 'SAVE10-ABCD',
        paymentSum: 1234.5,
      },
      // נטוש שכבר נשלחה לו תזכורת: הכרטיס היחיד שבו הסרגל מכיל ילד שאינו
      // תא — ה-span «✓ נשלחה תזכורת אוטומטית» (`hidden sm:inline`). בלעדיו
      // «תאי הסרגל» הוא הגדרה שמעולם לא נפגשה עם ילד שאינו תא, וספירת
      // התאים והמפרידים הייתה נכונה במקרה.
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

/** האם הכרטיס פתוח — התוכן המורחב מתחיל ב«פרטי לקוח». */
const isExpanded = (card: HTMLElement) => within(card).queryByText('פרטי לקוח') !== null

/** מחלקות כרשימת טוקנים. `toMatch(/\bh-11\b/)` נותן ירוק גם על `min-h-11`,
 *  כי המקף הוא גבול-מילה — ולכן כאן משווים טוקן שלם ולא תת-מחרוזת. */
const cls = (el: Element) => el.className.split(/\s+/).filter(Boolean)

/** סרגל הכלים של הכרטיס. */
const toolbarOf = (card: HTMLElement) =>
  card.querySelector('[data-testid="order-toolbar"]') as HTMLElement | null

/**
 * תאי הפעולה של הסרגל: ילדים ישירים שהם קישור או כפתור. ה-span «✓ נשלחה
 * תזכורת אוטומטית» הוא ילד ישיר שאינו תא (כרטיס 1767), ולכן ההגדרה כאן
 * לפי תגית ולא לפי מיקום.
 */
const actionCells = (toolbar: HTMLElement) =>
  [...toolbar.children].filter(el => el.tagName === 'A' || el.tagName === 'BUTTON') as HTMLElement[]

/**
 * ה-chevron של הכרטיס — לא זה של בורר הסטטוס. האיתור הוא דרך השכנות
 * ל-`select` ולא דרך מחלקות מיקום, ולכן הוא תקף גם ב-`efe3526` (שורה 1)
 * וגם אחרי השינוי (הסרגל) — כלומר השורה שנופלת היא הטענה ולא האיתור.
 */
const headerChevron = (card: HTMLElement) => {
  const header = card.querySelector('div.cursor-pointer') as HTMLElement
  const all = [...header.querySelectorAll('svg.lucide-chevron-down, svg.lucide-chevron-up')]
  const own = all.filter(svg => !svg.parentElement?.querySelector('select'))
  expect(own).toHaveLength(1)
  return own[0] as SVGElement
}

/** כל הכרטיסים שיש בהם סרגל מלא (שלוש פעולות + chevron). */
const ALL_CARDS = [1751, 1758, 1759, 1760, 1766, 1767]

describe('TICKET-058 §1 — ראש דו-טורי: הטור הימני', () => {
  it('המספר והתגיות יושבים יחד בתא של שורה 1 — ברמת המחלקות בלבד, לא מיקום ויזואלי', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    const desktopNumber = within(card).getByText('הזמנה #1758')
    const row1 = desktopNumber.parentElement as HTMLElement

    // התא של שורה 1 בטור הראשון (ההתחלה ב-RTL), ותיבה אמיתית במובייל —
    // ב-056/057 הוא היה `contents` והתגיות היו שורה משלהן (col-span-2).
    expect(cls(row1)).toContain('col-start-1')
    expect(cls(row1)).toContain('row-start-1')
    expect(cls(row1)).toContain('flex')
    expect(cls(row1)).toContain('flex-wrap') // «עוטפות בעת הצורך»

    // התגיות בתוך אותו תא, ולא בשורה משלהן.
    const tags = within(card).getByTestId('order-tags')
    expect(row1.contains(tags)).toBe(true)

    // והעתקת המובייל של המספר היא השכנה הישירה של העתקת הדסקטופ — כלומר
    // היא עזבה את שורת המטא ועברה לכאן.
    const mobileNumber = desktopNumber.nextElementSibling as HTMLElement
    expect(mobileNumber.textContent).toBe('#1758')
    expect(cls(mobileNumber)).toContain('sm:hidden')
    expect(cls(mobileNumber)).toContain('font-bold') // «#<orderNumber> מודגש»
  })

  it('כל תגית בנפרד יושבת בשורת המספר ולא בשורה משלה — פיקסצ\'ר פר-תנאי, ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // חמש התגיות בכרטיס אחד אינן בודקות את התנאים: מחיקת תנאי בודד
    // מ-`hasTags` שורדת גם את הכרטיס הגרוע וגם את הנקי. כאן כל תנאי לבדו.
    //
    // ו«בתוך שורת המספר» לבדו אינו הגלאי: ב-`efe3526` עטיפת התגיות כבר
    // הייתה **ילדה** של עטיפת שורה 1 (שהייתה `contents`), ובכל זאת התגיות
    // היו שורת גריד משלהן דרך `col-span-2`. מה שמחזיק את «באותה שורה» הוא
    // ששתי העטיפות החליפו תפקיד: עטיפת שורה 1 היא תיבה, ולעטיפת התגיות
    // אין תיבה ואין פריסת גריד משלה.
    for (const [orderNumber, tag] of [
      [1761, '✍️ ידנית · ביט'],
      [1762, '⚡ אקספרס'],
      [1763, '🎉 לקוח חזר אחרי קופון'],
      [1764, 'הערה'],
      [1765, 'נערכה'],
    ] as [number, string][]) {
      const card = cardOf(orderNumber)
      const row1 = within(card).getByText(`הזמנה #${orderNumber}`).parentElement as HTMLElement
      const tags = within(card).getByTestId('order-tags')
      const tagEl = within(card).getByText(tag)

      expect(cls(row1), `כרטיס ${orderNumber}: שורת המספר אינה תיבה`).toContain('flex')
      expect(tags.parentElement, `כרטיס ${orderNumber}: התגיות אינן בשורת המספר`).toBe(row1)
      expect(tags.contains(tagEl), `כרטיס ${orderNumber}: «${tag}» אינה בעטיפת התגיות`).toBe(true)
      expect(cls(tags), `כרטיס ${orderNumber}`).toContain('contents')
      expect(cls(tags), `כרטיס ${orderNumber}: לתגיות עדיין שורת גריד משלהן`).not.toContain('col-span-2')
    }
  })

  it('השם לבדו בשורה 2 והתאריך והשעה בשורה 3 — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)

    const name = within(card).getByText(LONG_NAME)
    expect(cls(name)).toContain('col-start-1')
    expect(cls(name)).toContain('row-start-2')

    const meta = within(card).getByText(`${heDate(CREATED)} · ${heTime(CREATED)}`)
    expect(cls(meta)).toContain('col-start-1')
    expect(cls(meta)).toContain('row-start-3')

    // והמספר באמת עזב את שורת המטא: לולא הטענה הזאת, «המספר בשורה 1» היה
    // עובר גם כששתי העתקות חיות זו לצד זו ושורת המטא עדיין נושאת «#1758 · ».
    expect(within(meta).queryByText('#1758')).toBeNull()
  })

  it('לטור הראשון יש רצפת רוחב, ולכן השם אינו יכול להידחק ל-0 — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // «השם לעולם אינו מתכווץ ל-0» חייב מחזיק. במובייל השם לבדו בטור הראשון
    // מול בורר סטטוס ברוחב max-content בטור השני; `minmax(0,1fr)` מתיר לטור
    // לרדת לאפס אם הבורר יתארך (תווית סטטוס ארוכה יותר). הרצפה היא המחזיק,
    // ו-`break-words` הוא מה שמונע חיתוך בתוך הרוחב הזה.
    const grid = cardOf(1758).querySelector('div[class*="grid-cols-"]') as HTMLElement
    expect(cls(grid)).toContain('grid-cols-[minmax(7rem,1fr)_auto]')
    expect(cls(within(cardOf(1758)).getByText(LONG_NAME))).toContain('break-words')
  })
})

describe('TICKET-058 §1 — ראש דו-טורי: הטור השמאלי', () => {
  it('הסכום בשורה 1 של הטור השני והבורר בשורה 2 — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    for (const orderNumber of ALL_CARDS) {
      const card = cardOf(orderNumber)
      const amount = within(card).getByText(/^₪/)
      const amountCell = amount.closest('[class*="col-start-2"]') as HTMLElement | null
      expect(amountCell, `כרטיס ${orderNumber}: לסכום אין תא עם col-start-2`).not.toBeNull()
      expect(cls(amountCell!)).toContain('row-start-1')
      expect(cls(amountCell!)).toContain('justify-self-end')
      // בדסקטופ לתא הזה אין תיבה בכלל — אחרת הוא מוסיף פריט flex לאשכול
      // ומזיז את כל מה שלצידו, וזה בדיוק מה ש-§3 אוסר.
      expect(cls(amountCell!)).toContain('sm:contents')

      const selectCell = within(card).getByRole('combobox').parentElement as HTMLElement
      expect(cls(selectCell)).toContain('col-start-2')
      expect(cls(selectCell)).toContain('row-start-2')
      expect(cls(selectCell)).toContain('justify-self-end')
    }
  })

  it('«הסכום מעל הבורר» הוא היפוך גריד ולא סדר DOM — הבורר נשאר ראשון בעץ', () => {
    render(<AdminOrdersPage />)
    // הדסקטופ מסדר את האשכול לפי סדר העץ, ולכן סדר ה-DOM חייב להישאר
    // בורר → סכום כמו ב-`efe3526`. המובייל מציג את הסכום מעל הבורר דרך
    // שורות הגריד בלבד. בדיקה שתטען «הסכום קודם בעץ» תהיה ירוקה ושקרית,
    // ו-«הסכום מעל» עצמו אינו נראה כאן כלל — הוא נמדד בדפדפן כ-
    // `amount.y < select.y` ב-360 וב-390.
    const card = cardOf(1758)
    const selectCell = within(card).getByRole('combobox').parentElement as HTMLElement
    const amountCell = within(card).getByText(/^₪/).closest('[class*="col-start-2"]') as HTMLElement
    expect(
      selectCell.compareDocumentPosition(amountCell) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('🎟️ נשאר ליד הסכום כמו היום — כלומר דסקטופ בלבד, ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // «כמו היום» הוא `hidden sm:inline-flex` גם ב-a6d0dc3 וגם ב-efe3526:
    // 🎟️ אינו מוצג במובייל. הטענה כאן היא שהשינוי לא הפך אותו לגלוי,
    // ושהוא נשאר באותה קבוצה עם הסכום (ה-gap-1.5 שלה הוא מה שמחזיק את
    // הדסקטופ ללא הזזה — ממצא 057).
    const ticket = within(cardOf(1766)).getByTitle('קופון SAVE10-ABCD')
    expect(cls(ticket)).toContain('hidden')
    expect(cls(ticket)).toContain('sm:inline-flex')
    const amount = within(cardOf(1766)).getByText('₪1234.5')
    expect(ticket.parentElement).toBe(amount.parentElement)
  })
})

describe('TICKET-058 §2 — סרגל הכלים', () => {
  it('הוא תיבה ברוחב מלא בתחתית הכרטיס במובייל, וללא תיבה בכלל בדסקטופ', () => {
    render(<AdminOrdersPage />)
    const toolbar = toolbarOf(cardOf(1758))
    expect(toolbar, 'אין סרגל כלים בכרטיס').not.toBeNull()
    // רוחב מלא: השוליים השליליים מבטלים בדיוק את ה-p-4 של הכותרת, ולכן
    // הסרגל נוגע בשני קצות הכרטיס ובתחתיתו.
    expect(cls(toolbar!)).toContain('-mx-4')
    expect(cls(toolbar!)).toContain('-mb-4')
    expect(cls(toolbar!)).toContain('col-span-2')
    expect(cls(toolbar!)).toContain('border-t')
    expect(cls(toolbar!)).toContain('bg-gray-50')
    expect(cls(toolbar!)).toContain('flex')
    // ובדסקטופ אין לו תיבה — וזה מה שמעלים את השוליים, הגבול והרקע בלי
    // אף מחלקת ביטול, ומחזיר את הכפתורים לאשכול של `efe3526`.
    expect(cls(toolbar!)).toContain('sm:contents')
  })

  it('כל פעולה קיימת מרונדרת כתא בסרגל, עם ה-aria/title שלה מילה במילה', () => {
    render(<AdminOrdersPage />)

    const worst = cardOf(1758)
    const worstBar = toolbarOf(worst)!
    const waze = within(worst).getByRole('link', { name: 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון' })
    expect(waze).toHaveAttribute('href', expect.stringContaining('waze.com/ul?q='))
    expect(waze.parentElement).toBe(worstBar)
    expect(within(worst).getByTitle('בקשת ביקורת בוואטסאפ').parentElement).toBe(worstBar)
    expect(within(worst).getByRole('button', { name: 'עריכת ההזמנה הידנית' }).parentElement).toBe(worstBar)

    const abandoned = cardOf(1759)
    expect(within(abandoned).getByTitle('קופון 5% החזרת לקוח בוואטסאפ').parentElement).toBe(toolbarOf(abandoned))
    expect(within(abandoned).getByRole('button', { name: 'עריכת הזמנה #1759' }).parentElement).toBe(toolbarOf(abandoned))

    // ובכל כרטיס הסרגל מכיל בדיוק את הפעולות שקיימות בו, לא יותר. המספרים
    // כאן הם גם התיעוד של המקסימום האמיתי: שלוש פעולות, כי «קופון 5%»
    // דורש נטישה ו«בקשת ביקורת» דורש נשלח/הושלם — והם סותרים.
    for (const [orderNumber, count] of [
      [1751, 2], // וואז + ערוך (שולם: אין ביקורת ואין קופון)
      [1758, 3], // וואז + ביקורת + ערוך
      [1759, 3], // וואז + קופון 5% + ערוך
      [1760, 3],
      [1766, 3],
      [1767, 2], // נשלחה תזכורת: הכפתור מתחלף ב-span שאינו תא
    ] as [number, number][]) {
      expect(actionCells(toolbarOf(cardOf(orderNumber))!), `כרטיס ${orderNumber}`).toHaveLength(count)
    }
    // והכרטיס שבו נשלחה כבר תזכורת: ה-span «✓ נשלחה תזכורת אוטומטית» הוא
    // ילד ישיר של הסרגל ואינו אחת מהפעולות.
    const sentBar = toolbarOf(cardOf(1767))!
    expect(within(sentBar).getByText('✓ נשלחה תזכורת אוטומטית').tagName).toBe('SPAN')
  })

  it('כל תא נושא את התווית הקצרה במובייל ואת הארוכה של efe3526 בדסקטופ', () => {
    render(<AdminOrdersPage />)
    // שתי העתקות לכל תווית שהתקצרה, ולכן חל עליהן התנאי של 056: הן חייבות
    // להיות בלתי-יכולות להיפרד בשקט. הטבלה כאן היא הגלאי — שינוי בצד אחד
    // בלבד מפיל שורה. «נווט» ו«ערוך» קצרות מלכתחילה ולכן יש להן span אחד.
    for (const [orderNumber, title, short, long] of [
      [1758, 'בקשת ביקורת בוואטסאפ', 'ביקורת', 'בקשת ביקורת'],
      [1759, 'קופון 5% החזרת לקוח בוואטסאפ', 'קופון 5%', 'קופון 5% החזרת לקוח'],
    ] as [number, string, string, string][]) {
      const cell = within(cardOf(orderNumber)).getByTitle(title)
      const mobile = within(cell).getByText(short)
      const desktop = within(cell).getByText(long)
      expect(cls(mobile)).toContain('sm:hidden')
      expect(cls(desktop)).toContain('hidden')
      expect(cls(desktop)).toContain('sm:inline')
    }

    // «נווט» ו«ערוך» — העתקה אחת בלבד, גלויה בשני הרוחבים.
    for (const [orderNumber, name, label] of [
      [1758, 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון', 'נווט'],
      [1758, 'עריכת ההזמנה הידנית', 'ערוך'],
      [1751, 'עריכת הזמנה #1751', 'ערוך'],
    ] as [number, string, string][]) {
      const cell = within(cardOf(orderNumber)).getByRole(label === 'נווט' ? 'link' : 'button', { name })
      const only = within(cell).getByText(label)
      expect(cls(only)).not.toContain('hidden')
      expect(cls(only)).not.toContain('sm:hidden')
    }
  })

  it('תאי הפעולה ברוחב שווה — המחזיק הוא flex-1 על כל תא, ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // «תאים ברוחב שווה» הוא בדיוק מהסוג של `justify-self-end` ב-057:
    // קל לנעול את המראה ולא את מה שמחזיק אותו. המחזיק הוא `flex-1` על כל
    // תא **בנפרד** — תא אחד שיאבד אותו ייקבע לפי רוחב הטקסט שלו ויפר את
    // ההבטחה בלי לגעת באף מחלקה אחרת. לכן הלולאה עוברת על כל תא בכל
    // כרטיס, כולל התאים המותנים שאינם מופיעים יחד (קופון מול ביקורת).
    // הרוחב השווה עצמו נמדד בדפדפן; `flex-1` כאן הוא מחרוזת ותו לא.
    for (const orderNumber of ALL_CARDS) {
      for (const cell of actionCells(toolbarOf(cardOf(orderNumber))!)) {
        const label = cell.getAttribute('aria-label') ?? cell.getAttribute('title') ?? cell.textContent
        expect(cls(cell), `כרטיס ${orderNumber} · ${label}`).toContain('flex-1')
        expect(cls(cell), `כרטיס ${orderNumber} · ${label}`).toContain('min-w-0')
        // ובדסקטופ התא חוזר להיות כפתור ברוחב התוכן שלו.
        expect(cls(cell), `כרטיס ${orderNumber} · ${label}`).toContain('sm:flex-none')
      }
    }
  })

  it('התא האחרון הוא ה-chevron: צר, ברוחב קבוע, ואינו flex-1', () => {
    render(<AdminOrdersPage />)
    for (const orderNumber of ALL_CARDS) {
      const bar = toolbarOf(cardOf(orderNumber))!
      const chev = headerChevron(cardOf(orderNumber))
      const cell = chev.parentElement as HTMLElement
      expect(cell.parentElement, `כרטיס ${orderNumber}: ה-chevron אינו בסרגל`).toBe(bar)
      expect(bar.lastElementChild, `כרטיס ${orderNumber}: ה-chevron אינו התא האחרון`).toBe(cell)
      expect(cls(cell), `כרטיס ${orderNumber}`).toContain('w-12')
      expect(cls(cell), `כרטיס ${orderNumber}`).toContain('shrink-0')
      expect(cls(cell), `כרטיס ${orderNumber}`).not.toContain('flex-1')
    }
  })

  it('ה-chevron ירד משורה 1 ואינו עוד בתא הסכום', () => {
    render(<AdminOrdersPage />)
    // הטענה ההפוכה של 057 §1. בלעדיה אפשר להשאיר אותו בשורה 1 **וגם**
    // להוסיף תא בסרגל, ושתי הבדיקות למעלה יישארו ירוקות.
    for (const orderNumber of ALL_CARDS) {
      const card = cardOf(orderNumber)
      const chev = headerChevron(card) as unknown as Node
      const amountCell = within(card).getByText(/^₪/).closest('[class*="col-start-2"]') as HTMLElement
      expect(amountCell.contains(chev), `כרטיס ${orderNumber}: ה-chevron עדיין בתא הסכום`).toBe(false)
      expect(cls(amountCell), `כרטיס ${orderNumber}`).not.toContain('gap-2')
    }
  })

  it('מפריד בין תאים: כל תא חוץ מהאחרון נושא border-e, והאחרון לא', () => {
    render(<AdminOrdersPage />)
    // n תאים → n-1 מפרידים, בלי קשר לאילו פעולות קיימות. ה-span שאינו תא
    // (כרטיס 1767) אינו נושא מפריד ואינו נספר.
    for (const orderNumber of ALL_CARDS) {
      const bar = toolbarOf(cardOf(orderNumber))!
      const cells = [...actionCells(bar), bar.lastElementChild as HTMLElement]
      for (const cell of cells.slice(0, -1)) {
        expect(cls(cell), `כרטיס ${orderNumber} · ${cell.getAttribute('title') ?? cell.textContent}`).toContain('border-e')
      }
      expect(cls(cells[cells.length - 1]), `כרטיס ${orderNumber}: לתא האחרון יש מפריד`).not.toContain('border-e')
    }
  })

  it('יעד מגע: min-h-11 בכל תא במובייל, ואפס min-height בדסקטופ', () => {
    render(<AdminOrdersPage />)
    // `min-h-11` בלי `sm:min-h-0` היה מותיר 44px גם בדסקטופ ומנפח את
    // כפתורי ה-h-8 — כלומר הביטול הוא חלק מההבטחה, לא קישוט.
    for (const orderNumber of ALL_CARDS) {
      const bar = toolbarOf(cardOf(orderNumber))!
      for (const cell of [...actionCells(bar), bar.lastElementChild as HTMLElement]) {
        const label = cell.getAttribute('aria-label') ?? cell.getAttribute('title') ?? cell.textContent
        expect(cls(cell), `כרטיס ${orderNumber} · ${label}`).toContain('min-h-11')
        expect(cls(cell), `כרטיס ${orderNumber} · ${label}`).toContain('sm:min-h-0')
      }
    }
  })

  it('לחיצה על תא פעולה מפעילה את ה-handler שלו ואינה פותחת את הכרטיס', () => {
    render(<AdminOrdersPage />)

    // בקשת ביקורת: פותחת חלון וואטסאפ ולא פותחת את הכרטיס.
    const worst = cardOf(1758)
    fireEvent.click(within(worst).getByTitle('בקשת ביקורת בוואטסאפ'))
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(isExpanded(worst)).toBe(false)

    // קופון 5%.
    openSpy.mockClear()
    const abandoned = cardOf(1759)
    fireEvent.click(within(abandoned).getByTitle('קופון 5% החזרת לקוח בוואטסאפ'))
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(isExpanded(abandoned)).toBe(false)

    // ערוך (הזמנת אתר) — הטופס נפתח, הכרטיס לא.
    fireEvent.click(within(cardOf(1751)).getByRole('button', { name: 'עריכת הזמנה #1751' }))
    expect(screen.getByText('טופס עריכת הזמנת אתר')).toBeInTheDocument()
    expect(isExpanded(cardOf(1751))).toBe(false)

    // ערוך (ידנית).
    fireEvent.click(within(cardOf(1758)).getByRole('button', { name: 'עריכת ההזמנה הידנית' }))
    expect(screen.getByText('טופס הזמנה ידנית')).toBeInTheDocument()
    expect(isExpanded(cardOf(1758))).toBe(false)

    // וואז — אין לו handler משלו מלבד stopPropagation.
    fireEvent.click(within(cardOf(1759)).getByRole('link', { name: /נווט לכתובת בוויז/ }))
    expect(isExpanded(cardOf(1759))).toBe(false)

    // ולראיה שהטענות למעלה אינן ריקות: לחיצה על גוף הכותרת כן פותחת.
    fireEvent.click(screen.getByText('הזמנה #1759'))
    expect(isExpanded(cardOf(1759))).toBe(true)
  })

  it('לחיצה על תא ה-chevron פותחת וסוגרת את הכרטיס, גם במקומו החדש', () => {
    render(<AdminOrdersPage />)
    // ה-chevron עובר דירה בפעם השנייה, ועם דירה חדשה קל להוסיף לו
    // stopPropagation «כדי שלא יתנגש» — והוא היה הופך לסמן שאי אפשר ללחוץ.
    const cellOf = (n: number) => headerChevron(cardOf(n)).parentElement as HTMLElement
    fireEvent.click(cellOf(1751))
    expect(isExpanded(cardOf(1751))).toBe(true)
    fireEvent.click(cellOf(1751))
    expect(isExpanded(cardOf(1751))).toBe(false)
  })

  it('מצב ה-✓ של «בקשת ביקורת» נשמר בשתי התוויות ובנקודה — ובקרה הפוכה בלעדיו', () => {
    render(<AdminOrdersPage />)
    // כרטיס 1760 — נשלחה בקשה.
    const done = within(cardOf(1760)).getByTitle('בקשת ביקורת בוואטסאפ')
    expect(within(done).getByText('ביקורת ✓')).toBeInTheDocument()
    expect(within(done).getByText('בקשת ביקורת ✓')).toBeInTheDocument()
    expect(done.querySelector('span.rounded-full.bg-amber-300')).not.toBeNull()

    // כרטיס 1758 — לא נשלחה. בלי הבקרה ההפוכה, «✓ קיים» היה עובר גם על
    // קוד שמדביק ✓ לכולם.
    const notSent = within(cardOf(1758)).getByTitle('בקשת ביקורת בוואטסאפ')
    expect(within(notSent).getByText('ביקורת')).toBeInTheDocument()
    expect(within(notSent).getByText('בקשת ביקורת')).toBeInTheDocument()
    expect(notSent.querySelector('span.rounded-full.bg-amber-300')).toBeNull()
  })

  // ממצא של איתן (Reviewer) על 68318b2: מוטנט שהחזיר את הנקודה למיקום
  // הדסקטופ במובייל (absolute -top-1 -left-1 במקום top-1 left-1 עם
  // sm:-top-1 sm:-left-1) **שרד 204/204** — והוא אומת כחי. כלומר ההבטחה
  // הייתה כתובה בהערה בקוד ולא היה לה גלאי: הבדיקה שמעליי אוכפת שהנקודה
  // *קיימת*, ולא היכן היא יושבת.
  //
  // מה שהבדיקה הזאת **אינה**: היא אינה מודדת מיקום. jsdom חסר CSS, ושתי
  // המחלקות ייראו לו זהות. היא נועלת את **זוג המחלקות** שמייצר את שני
  // המצבים, ולכן שמה אומר «מחלקות» ולא «יושבת פנימה».
  // הצד השני של הזוג חשוב לא פחות: מוטנט שימחק רק את sm:-top-1/sm:-left-1
  // יזיז את הנקודה בדסקטופ ויפר את «אפס הפרש מול efe3526» — בלי שאיש
  // ירגיש, כי במובייל הכל ייראה תקין.
  it('מחלקות המיקום של נקודת «נשלחה בקשה»: פנימה במובייל ו-sm: לפינה בדסקטופ', () => {
    render(<AdminOrdersPage />)
    const done = within(cardOf(1760)).getByTitle('בקשת ביקורת בוואטסאפ')
    const dot = done.querySelector('span.rounded-full.bg-amber-300')!
    expect(dot).not.toBeNull()
    const t = cls(dot)

    // מובייל: התא נוגע ב-border-t של הסרגל, ולכן הנקודה בפנים.
    expect(t).toContain('top-1')
    expect(t).toContain('left-1')
    // ובקרה הפוכה: המיקום השלילי של הדסקטופ אינו מחלקת הבסיס.
    expect(t).not.toContain('-top-1')
    expect(t).not.toContain('-left-1')

    // דסקטופ: חוזרת לפינה שמחוץ לכפתור, כמו ב-efe3526.
    expect(t).toContain('sm:-top-1')
    expect(t).toContain('sm:-left-1')
  })
})

describe('TICKET-058 §3 — דסקטופ זהה ל-efe3526', () => {
  it('כל תא משחזר ב-sm את המראה המלא של הכפתור של היום — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // זו ההגנה היחידה על §3 בתוך ה-CI: ההשוואה המחושבת בדפדפן אינה רצה
    // כאן. כל מחלקת צבע, ריפוד, גובה, פינה וצל של `efe3526` עברה מתחת
    // ל-`sm:`, ומחלקה אחת שתישכח תיתן כפתור חסר רקע או חסר צבע טקסט
    // בדסקטופ — הפרש שאינו נראה כלל בהשוואת x/y/w/h.
    const expected: [number, string, 'link' | 'button' | 'title', string[]][] = [
      [1758, 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון', 'link',
        ['sm:inline-flex', 'sm:flex-row', 'sm:gap-1', 'sm:h-8', 'sm:px-2.5', 'sm:py-0', 'sm:border-0',
         'sm:rounded-lg', 'sm:bg-[#33CCFF]', 'sm:hover:bg-[#1fb6e8]', 'sm:text-slate-900', 'sm:shadow-sm']],
      [1759, 'קופון 5% החזרת לקוח בוואטסאפ', 'title',
        ['sm:inline-flex', 'sm:flex-row', 'sm:gap-1', 'sm:h-8', 'sm:px-2.5', 'sm:py-0', 'sm:border-0',
         'sm:rounded-lg', 'sm:bg-green-600', 'sm:hover:bg-green-700', 'sm:text-white', 'sm:shadow-sm']],
      [1758, 'בקשת ביקורת בוואטסאפ', 'title',
        ['sm:inline-flex', 'sm:flex-row', 'sm:gap-1', 'sm:h-8', 'sm:px-2.5', 'sm:py-0', 'sm:border-0',
         'sm:rounded-lg', 'sm:bg-amber-500', 'sm:hover:bg-amber-600', 'sm:text-white', 'sm:shadow-sm']],
      [1758, 'עריכת ההזמנה הידנית', 'button',
        ['sm:inline-flex', 'sm:flex-row', 'sm:gap-1', 'sm:h-8', 'sm:px-2.5', 'sm:py-0', 'sm:border-0',
         'sm:rounded-lg', 'sm:bg-gray-900', 'sm:hover:bg-gray-800', 'sm:text-white', 'sm:shadow-sm']],
      // כפתור העריכה של הזמנת אתר הוא היחיד שגובהו 44px גם בדסקטופ
      // (TICKET-051), ולכן `sm:h-11` ולא `sm:h-8` — יוצא דופן שנשמר.
      [1751, 'עריכת הזמנה #1751', 'button',
        ['sm:inline-flex', 'sm:flex-row', 'sm:gap-1', 'sm:h-11', 'sm:px-2.5', 'sm:py-0', 'sm:border-0',
         'sm:rounded-lg', 'sm:bg-gray-900', 'sm:hover:bg-gray-800', 'sm:text-white', 'sm:shadow-sm']],
    ]
    for (const [orderNumber, name, how, classes] of expected) {
      const card = cardOf(orderNumber)
      const el = how === 'title' ? within(card).getByTitle(name) : within(card).getByRole(how, { name })
      for (const c of classes) expect(cls(el), `כרטיס ${orderNumber} · ${name} · ${c}`).toContain(c)
    }
    // ושל ה-chevron: בדסקטופ הוא חוזר ל-block ולסוף האשכול, בלי רוחב קבוע.
    const chevCell = headerChevron(cardOf(1758)).parentElement as HTMLElement
    for (const c of ['sm:w-auto', 'sm:block', 'sm:order-last']) expect(cls(chevCell)).toContain(c)
  })

  it('«מחק הזמנה» נשאר דסקטופ-בלבד ומחוץ לסרגל', () => {
    render(<AdminOrdersPage />)
    const del = within(cardOf(1758)).getByRole('button', { name: 'מחק הזמנה' })
    expect(cls(del)).toContain('hidden')
    expect(cls(del)).toContain('sm:block')
    // ומחוץ לסרגל: אחרת הוא היה תא חמישי במובייל (מוסתר, אך עדיין ילד
    // ישיר) והיה נספר כתא ומקבל מפריד.
    expect(toolbarOf(cardOf(1758))!.contains(del)).toBe(false)
  })
})
