import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react'

// TICKET-056 — הכותרת המכווצת של כרטיס ההזמנה: המחרוזות, ה-handlers והתגיות.
//
// מה שנמדד בפרודקשן ב-400px (a6d0dc3): «הז… #1758» — מספר ההזמנה נחתך מתחת
// לכפתורים, שם הלקוח נשאר 2–4 אותיות, ואין שעה בכלל.
//
// **פריסת «שלוש הקומות» של 056/057 כבר אינה קיימת**: ב-TICKET-058 המשתמש
// בחר ראש דו-טורי + סרגל כלים בתחתית, וטענות הפריסה של 057 (ה-chevron בשורה 1,
// נעיצת התא לקצה, «שורת הפעולות בלי chevron») הוסרו מכאן — בדיקה ירוקה על
// טענה שבוטלה היא חוב ולא כיסוי. הפריסה החדשה נבדקת ב-
// `order-card-mobile-toolbar.test.tsx`; מה שנשאר כאן הוא מה ש-058 לא שינה
// ולא רשאי לשבור: המחרוזות השלמות, הפורמטים, ה-handlers, ה-stopPropagation,
// התגיות פר-תנאי, ושורה 2 בדסקטופ.
//
// גבולות הקובץ הזה, במפורש: jsdom אינו מריץ CSS (`css: false` ב-vitest.config).
// לכן **אין כאן אף טענה גאומטרית** — לא חיתוך, לא חפיפה ולא גודל נראה. כל טענה
// על `hidden`/`h-11` היא טענה על מחרוזת המחלקות ותו לא, ומסומנת ככזו בשם
// הבדיקה. אי-החיתוך, אי-החפיפה ו-≥44px נמדדים בדפדפן אמיתי ב-360/390/1280
// ומצולמים ל-`/Users/mac/Desktop/badfos-qa/shots/056/`.
const CREATED = new Date(2026, 11, 23, 14, 5) // 23.12.2026 14:05 מקומי
const MIDNIGHT = new Date(2026, 11, 23, 0, 5) // 00:05 מקומי
const LONG_NAME = 'דבורה בת-שבע אלמוג-כהן'

/** הפורמט שהבריף דורש: he-IL, 24 שעות, HH:MM, באזור הזמן של התאריך. */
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
      // המקרה הגרוע מ-§5: ידני + אקספרס + לקוח חוזר + הערה + נערכה, שם ארוך,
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
      // נטש עגלה — רק כאן קיים כפתור «קופון 5% החזרת לקוח» (isRecoveryEligible),
      // והוא לעולם אינו יושב באותו כרטיס עם 🎉 (שדורש «שולם» ומעלה).
      { ...base, id: 'o-abandoned', orderNumber: 1759, status: 'cart_abandoned' },
      // חמישה כרטיסים, תגית אחת בכל אחד. בלי אלה «hasTags» הוא העתק שני של
      // חמשת התנאים בלי גלאי: מחיקת תנאי בודד ממנו משאירה את הכרטיס הגרוע
      // (חמש תגיות) ואת הנקי (אפס) ירוקים, וכרטיס עם הערה בלבד היה מאבד את
      // כל שורת התגיות בלי שתיפול בדיקה.
      { ...base, id: 'o-tag-manual', orderNumber: 1761, status: 'paid', source: 'manual', paymentMethod: 'bit' },
      { ...base, id: 'o-tag-express', orderNumber: 1762, status: 'paid', shipping: { ...base.shipping, express: true } },
      { ...base, id: 'o-tag-recovered', orderNumber: 1763, status: 'paid', recoverySentAt: ts(new Date(2026, 11, 20, 9, 0)) },
      { ...base, id: 'o-tag-note', orderNumber: 1764, status: 'paid', customer: { ...base.customer, notes: 'לשים פתק' } },
      { ...base, id: 'o-tag-edited', orderNumber: 1765, status: 'paid', editedAt: ts(new Date(2026, 11, 22, 16, 30)) },
      // הושלם + חצות: גם «בקשת ביקורת ✓» וגם השעה 00:05.
      {
        ...base,
        id: 'o-done',
        orderNumber: 1760,
        status: 'completed',
        createdAt: { toDate: () => new Date(2026, 11, 23, 0, 5) },
        reviewRequestSentAt: ts(new Date(2026, 11, 23, 8, 0)),
      },
      // TICKET-057 §4 — הכרטיס שהמדידה והצילומים דורשים: אקספרס + 🎟️ קופון +
      // בקשת ביקורת + «ערוך» של הזמנת אתר, עם השם הארוך ו-₪1234.5. «קופון»
      // כאן הוא 🎟️ שבשורה 1 (couponCode), ולא כפתור «קופון 5% החזרת לקוח»
      // שחי בשורת הפעולות ודורש נטישה — שני הכרטיסים נמדדים בדפדפן.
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
// שני טפסי העריכה מוחלפים בסמן: לחיצה על «ערוך» חייבת להוכיח שה-handler עצמו
// רץ — לא רק שהלחיצה לא פתחה את הכרטיס.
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

/**
 * ה-chevron של הכרטיס — לא זה של בורר הסטטוס. בכותרת יש בדיוק שני chevron:
 * זה של הבורר, שהוא אח של ה-`select` באותה עטיפה, וזה של הכרטיס. האיתור כאן
 * הוא דרך השכנות ל-`select` ולא דרך מחלקות מיקום, ולכן הוא תקף באותה מידה
 * ב-`b5d02e1` (שורת הפעולות) ואחרי השינוי (שורה 1) — כלומר השורה שנופלת
 * בבדיקות שלמטה היא הטענה עצמה ולא שורת האיתור. זה ממצא [6] של 056: איתור
 * שנשבר יחד עם השינוי מסתיר את הגלאי שהוא אמור להריץ.
 */
const headerChevron = (card: HTMLElement) => {
  const header = card.querySelector('div.cursor-pointer') as HTMLElement
  const all = [...header.querySelectorAll('svg.lucide-chevron-down, svg.lucide-chevron-up')]
  const own = all.filter(svg => !svg.parentElement?.querySelector('select'))
  expect(own).toHaveLength(1)
  return own[0] as SVGElement
}

/**
 * שלושת האיברים של שורה 2, באיתור מבני ולא לפי טקסט: הטקסט עצמו הוא מה
 * שהטיקטים האלה מזיזים, ולוקייטור לפי טקסט נופל יחד עם השינוי ומעלים את
 * הטענה שהוא אמור להריץ (ממצא [6] של 056).
 *   nameOf        — שם הלקוח; `break-words` הוא שלו בלבד בכותרת.
 *   row1Of        — עטיפת תא שורה 1 במובייל (המספר + השם), `sm:contents`.
 *   row2Of        — הבלוק המתכווץ של הדסקטופ, שמכיל את שניהם.
 *   desktopMetaOf — העתקת «&bull; תאריך» של הדסקטופ, שכנתה של עטיפת שורה 1.
 */
const nameOf = (card: HTMLElement) => card.querySelector('span.break-words') as HTMLElement
const row1Of = (card: HTMLElement) => nameOf(card).parentElement as HTMLElement
const row2Of = (card: HTMLElement) => row1Of(card).parentElement as HTMLElement
const desktopMetaOf = (card: HTMLElement) => row1Of(card).nextElementSibling as HTMLElement

/** המחלקות שאינן נושאות וריאנט — כלומר מה שמוצג במובייל. */
const baseCls = (el: Element) => String(el.className).split(/\s+/).filter(c => !c.includes(':'))

describe('TICKET-056 §1 — הקומות נושאות את המחרוזות השלמות', () => {
  it('מציגה את שם הלקוח המלא, את מספר ההזמנה, את התאריך, את השעה ואת הסכום', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)

    // מלכודת 1: `toContain('דבורה')` היה עובר גם על «דבורה…». הטענה היא על
    // המחרוזת השלמה — `getByText` עם מחרוזת דורש התאמה מלאה של טקסט האלמנט,
    // ולכן שם חתוך או שם שמודבק לתאריך באותו אלמנט לא יימצא כאן.
    expect(within(card).getByText(LONG_NAME)).toBeInTheDocument()

    // מספר ההזמנה כאלמנט משלו בשורת המטא — «הז… #1758» של הפרודקשן נולד
    // מזה שהמספר חלק מאותה שורה עמוסה.
    expect(within(card).getByText('#1758')).toBeInTheDocument()

    // תאריך ושעה יחד, מחרוזת שלמה. השעה מחושבת כאן מאותו Date לפי המפרט
    // (he-IL, 24 שעות) — אם הקוד ישתמש ב-toLocaleString או בשעון 12, לא יתאים.
    // ⚠️ TICKET-063: השעה היא **של המובייל בלבד**. העתקת הדסקטופ («תאריך ·
    // שעה») בוטלה, ולכן המחרוזת הנבדקת כאן היא זו של שורת המטא במובייל —
    // `{date} {time}`, ברווח ולא במפריד.
    expect(heTime(CREATED)).toMatch(/^\d{2}:\d{2}$/) // שער על האורקל של הבדיקה עצמה
    expect(within(card).getByText(`${heDate(CREATED)} ${heTime(CREATED)}`)).toBeInTheDocument()

    // הסכום (paymentSum גובר על total) — נשאר כפי שהוא היום.
    expect(within(card).getByText('₪1234.5')).toBeInTheDocument()
  })

  it('מקטינה את שורת המטא במובייל בלבד — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // נמדד בדפדפן ב-360px: ב-text-sm השורה «#1758 · 23.12.2026 · 14:05» רוחבה
    // 169.3px בתוך תא של 165px — היא גולשת מהתא ומשאירה 7.7px בלבד עד בורר
    // הסטטוס. מספר הזמנה בן חמש ספרות היה סוגר את הפער. text-xs במובייל מחזיר
    // את הרוחב ל-~145px; בדסקטופ sm:text-sm — אותו גודל כמו היום, שינוי אפס.
    // זו טענה על מחלקות; הרוחבים עצמם נמדדים בדפדפן ומדווחים בגוף הקומיט.
    // (ב-058 המספר עזב את השורה הזאת ועבר לשורה 1, ולכן היא קצרה מכפי שנמדדה
    // כאן — ה-text-xs נשאר כי התא עצמו לא התרחב.)
    // TICKET-063 — האיתור עבר להיות מבני: טקסט הדסקטופ השתנה (אין בו עוד
    // שעה), ולוקייטור לפי טקסט היה מת יחד איתו.
    const meta = desktopMetaOf(cardOf(1758))
    expect(meta.className).toMatch(/\btext-xs\b/)
    expect(meta.className).toMatch(/\bsm:text-sm\b/)
  })

  it('מציגה חצות כ-00:05 ולא כ-24:05', () => {
    render(<AdminOrdersPage />)
    // hour12:false החזיר «24:05» בגרסאות ICU מסוימות. הפיקסצ'ר הזה הוא הגלאי.
    // TICKET-063 — הגלאי היחיד לחצות, ולכן הוא עבר להעתקת המובייל (ששומרת
    // את השעה) ולא נמחק יחד עם העתקת הדסקטופ.
    expect(heTime(MIDNIGHT)).toMatch(/^00:/)
    expect(within(cardOf(1760)).getByText(`${heDate(MIDNIGHT)} ${heTime(MIDNIGHT)}`)).toBeInTheDocument()
  })

  it('שומרת את «הזמנה #1751» לדסקטופ — ברמת המחלקות בלבד (hidden sm:inline)', () => {
    render(<AdminOrdersPage />)
    // טקסט הדסקטופ של היום נשאר מילה במילה: ארבעה קבצי בדיקות קיימים
    // (order-locker-block, order-card-copy, order-edited-badge,
    // order-locker-complete-dialog) מאתרים את הכרטיס דרכו.
    const desktopNumber = screen.getByText('הזמנה #1751')
    expect(desktopNumber).toBeInTheDocument()
    // טענה על מחרוזת המחלקות — לא על מה שנראה בפועל בדפדפן.
    expect(desktopNumber.className).toMatch(/\bhidden\b/)
    expect(desktopNumber.className).toMatch(/\bsm:inline\b/)
  })

  it('מדגישה את שם הלקוח **במובייל** ולא משאירה אותו קטן ואפור — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const name = within(cardOf(1758)).getByText(LONG_NAME)
    // TICKET-063 — הטענה נשארה חיה, אבל היא של המובייל בלבד: בדסקטופ השם
    // חזר להיות `text-sm text-gray-600` של a6d0dc3 (ראו הבלוק של 063 למטה),
    // ולכן המחרוזת נושאת גם `sm:text-gray-600`. הסינון למחלקות בלי וריאנט
    // הוא מה שמפריד בין שתי הטענות — `not.toMatch(/text-gray-600/)` היה
    // נופל על הווריאנט ומוחק את הדרישה של המובייל.
    expect(baseCls(name)).toContain('font-bold')
    expect(baseCls(name)).toContain('text-base')
    expect(baseCls(name)).toContain('text-gray-900')
    expect(baseCls(name)).not.toContain('text-gray-600')
  })
})

describe('TICKET-056 §1 — שורת הפעולות', () => {
  it('מרנדרת כל פעולה שקיימת היום, עם ה-aria/title ועם התווית של הדסקטופ מילה במילה', () => {
    render(<AdminOrdersPage />)
    const worst = cardOf(1758)

    // וואז — aria-label ו-title נשארים מילה במילה.
    const waze = within(worst).getByRole('link', { name: 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון' })
    expect(waze).toHaveAttribute('href', expect.stringContaining('waze.com/ul?q='))
    expect(within(waze).getByText('נווט')).toBeInTheDocument()

    // בקשת ביקורת — הזמנה «נשלח». ב-058 התווית התקצרה במובייל («ביקורת»)
    // ונשארה מילה במילה בדסקטופ; «גלויה במובייל» ירד מכאן ועבר לטבלת
    // זוגות התוויות ב-order-card-mobile-toolbar, ששתי ההעתקות נבדקות בה
    // זו מול זו. כאן נשארת רק המחרוזת שהדסקטופ חייב לשמר.
    const review = within(worst).getByTitle('בקשת ביקורת בוואטסאפ')
    expect(within(review).getByText('בקשת ביקורת')).toBeInTheDocument()

    // ערוך — ההזמנה הידנית שומרת את ה-aria-label שלה.
    const edit = within(worst).getByRole('button', { name: 'עריכת ההזמנה הידנית' })
    expect(within(edit).getByText('ערוך')).toBeInTheDocument()

    // «בקשת ביקורת ✓» על הזמנה שכבר נשלחה לה בקשה.
    const done = cardOf(1760)
    expect(within(within(done).getByTitle('בקשת ביקורת בוואטסאפ')).getByText('בקשת ביקורת ✓')).toBeInTheDocument()

    // קופון 5% — קיים רק על נטישת עגלה.
    const abandoned = cardOf(1759)
    const recovery = within(abandoned).getByTitle('קופון 5% החזרת לקוח בוואטסאפ')
    expect(within(recovery).getByText('קופון 5% החזרת לקוח')).toBeInTheDocument()

    // ועל הזמנת אתר — כפתור העריכה של האתר, עם ה-aria-label של TICKET-051.
    expect(within(cardOf(1751)).getByRole('button', { name: 'עריכת הזמנה #1751' })).toBeInTheDocument()
  })

  it('שומרת על ה-handler ועל ה-stopPropagation של כל פעולה', () => {
    render(<AdminOrdersPage />)

    // בקשת ביקורת: פותחת חלון וואטסאפ (window.open סינכרוני) ולא פותחת את הכרטיס.
    const worst = cardOf(1758)
    fireEvent.click(within(worst).getByTitle('בקשת ביקורת בוואטסאפ'))
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(isExpanded(worst)).toBe(false)

    // קופון 5%: אותו דבר, מ-handleRowRecovery.
    openSpy.mockClear()
    const abandoned = cardOf(1759)
    fireEvent.click(within(abandoned).getByTitle('קופון 5% החזרת לקוח בוואטסאפ'))
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect(isExpanded(abandoned)).toBe(false)

    // ערוך (הזמנת אתר): פותח את טופס העריכה — ולא את הכרטיס.
    const plain = cardOf(1751)
    fireEvent.click(within(plain).getByRole('button', { name: 'עריכת הזמנה #1751' }))
    expect(screen.getByText('טופס עריכת הזמנת אתר')).toBeInTheDocument()
    expect(isExpanded(plain)).toBe(false)

    // ערוך (הזמנה ידנית): פותח את הטופס הידני — ולא את הכרטיס. הטענה השנייה
    // חסרה כאן בגרסה הקודמת, ומוטנט שהסיר את ה-stopPropagation שרד את כל
    // החבילה (ממצא [1] של איתן): לחיצה בלי טענה על התוצאה בודקת שהכפתור
    // קיים, לא שהוא עוצר את ההתפשטות.
    const worstCard = cardOf(1758)
    fireEvent.click(within(worstCard).getByRole('button', { name: 'עריכת ההזמנה הידנית' }))
    expect(screen.getByText('טופס הזמנה ידנית')).toBeInTheDocument()
    expect(isExpanded(cardOf(1758))).toBe(false)

    // וואז: אין לו handler משלו מלבד stopPropagation — זה כל מה שנטען כאן.
    const card1759 = cardOf(1759)
    fireEvent.click(within(card1759).getByRole('link', { name: /נווט לכתובת בוויז/ }))
    expect(isExpanded(card1759)).toBe(false)

    // ולראיה שהבדיקה למעלה אינה ריקה: לחיצה על גוף הכותרת כן פותחת את הכרטיס.
    fireEvent.click(screen.getByText('הזמנה #1759'))
    expect(isExpanded(cardOf(1759))).toBe(true)
  })

  it('עטיפת בורר הסטטוס בולעת את הלחיצה — הכרטיס לא נפתח מלחיצה על הבורר', () => {
    render(<AdminOrdersPage />)
    // ממצא [2] של איתן: `fireEvent.change` אינו עובר דרך click, ולכן ה-onClick
    // של העטיפה לא נבדק כלל — ומוטנט שהסיר אותו שרד את כל החבילה. הבורר הוא
    // האלמנט שהפריסה החדשה העבירה לתא גריד אחר, כלומר הדבר שנפגע ראשון.
    const card = cardOf(1751)
    expect(isExpanded(card)).toBe(false)
    fireEvent.click(within(card).getByRole('combobox'))
    expect(isExpanded(cardOf(1751))).toBe(false)
  })

  it('«מחק הזמנה» מפעיל את המחיקה ואינו פותח את הכרטיס', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<AdminOrdersPage />)
    // לפני כן איש לא לחץ על המחיקה: הסרת הקריאה ל-handleDelete הייתה עוברת
    // בשקט, והטענה היחידה עליה הייתה מחרוזת המחלקות שלה.
    const card = cardOf(1751)
    fireEvent.click(within(card).getByRole('button', { name: 'מחק הזמנה' }))
    expect(confirmSpy).toHaveBeenCalledWith('למחוק את ההזמנה?')
    expect(h.deleteDocument).toHaveBeenCalledWith('orders', 'o-plain')
    expect(isExpanded(cardOf(1751))).toBe(false)
    confirmSpy.mockRestore()
  })

  it('ה-chevron קיים בכותרת ומתהפך בין סגור לפתוח', () => {
    render(<AdminOrdersPage />)
    // ממצא [3] של איתן: מוטנט שמחק את ה-chevron כליל שרד את כל החבילה, והוא
    // האלמנט היחיד שהחליף מקום בפריסה (sm:order-last בדסקטופ, ומ-TICKET-057
    // שורה 1 במובייל). נוכחות וכיוון נבדקים כאן; המיקום עצמו הוא גאומטריה
    // ונמדד בדפדפן בלבד — שתי מדידות שונות, ואין לערבב.
    const header = () => cardOf(1751).querySelector('div.cursor-pointer') as HTMLElement
    const downs = () => header().querySelectorAll('svg.lucide-chevron-down').length
    const ups = () => header().querySelectorAll('svg.lucide-chevron-up').length

    // סגור: החץ של הבורר + ה-chevron של הכותרת, ואף אחד כלפי מעלה.
    expect(downs()).toBe(2)
    expect(ups()).toBe(0)

    fireEvent.click(screen.getByText('הזמנה #1751'))

    // פתוח: ה-chevron של הכותרת התהפך, והחץ של הבורר נשאר כפי שהוא.
    expect(ups()).toBe(1)
    expect(downs()).toBe(1)
  })

  it('נותנת לכל כפתורי הפעולה 44px במובייל ומשאירה h-8 בדסקטופ — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const worst = cardOf(1758)
    // ב-058 הגובה הקבוע h-11 התחלף ב-min-h-11, כי התא נמתח לגובה הסרגל;
    // ב-060 הסרגל ירד והכפתור צף שוב, ולכן הגובה חזר להיות קבוע.
    // השוואת הטוקן ולא `toMatch(/\bh-11\b/)`: המקף הוא גבול-מילה, ולכן
    // הביטוי הישן היה נותן ירוק גם על `min-h-11` — כלומר הוא היה מפסיק
    // להבחין בין «גובה 44» ל«גובה מינימלי 44» בדיוק כשזה התחיל לעניין.
    const tokens = (el: Element) => el.className.split(/\s+/).filter(Boolean)
    for (const el of [
      within(worst).getByRole('link', { name: /נווט לכתובת בוויז/ }),
      within(worst).getByTitle('בקשת ביקורת בוואטסאפ'),
      within(worst).getByRole('button', { name: 'עריכת ההזמנה הידנית' }),
      within(cardOf(1759)).getByTitle('קופון 5% החזרת לקוח בוואטסאפ'),
    ]) {
      expect(tokens(el)).toContain('h-11')
      expect(tokens(el)).toContain('sm:h-8')
    }

    // כפתור העריכה של הזמנת אתר הוא 44px גם בדסקטופ מ-TICKET-051, ולכן
    // sm:h-11 ולעולם לא sm:h-8.
    const siteEdit = within(cardOf(1751)).getByRole('button', { name: 'עריכת הזמנה #1751' })
    expect(tokens(siteEdit)).toContain('h-11')
    expect(tokens(siteEdit)).toContain('sm:h-11')
    expect(tokens(siteEdit)).not.toContain('sm:h-8')
  })

  it('«מחק הזמנה» נשאר דסקטופ-בלבד — ברמת המחלקות בלבד, לא כיסוי ויזואלי', () => {
    render(<AdminOrdersPage />)
    // מלכודת 3: מחלקות אינן רואות סדר ואינן רואות חפיפה. זו טענה על
    // `hidden sm:block` ותו לא; שהכפתור באמת אינו מצויר ב-390px נמדד בדפדפן.
    const del = within(cardOf(1758)).getByRole('button', { name: 'מחק הזמנה' })
    expect(del.className).toMatch(/\bhidden\b/)
    expect(del.className).toMatch(/\bsm:block\b/)
  })
})

describe('TICKET-056 §1 — שורת התגיות', () => {
  it('קיימת כששיש לפחות תגית אחת, ונושאת את כל חמש התגיות של המקרה הגרוע', () => {
    render(<AdminOrdersPage />)
    // מלכודת 2: «השורה נעדרת כשאין תגיות» עוברת מאליה גם כשאין שורה בכלל.
    // זו הבקרה ההפוכה — בלעדיה אפשר למחוק את השורה והבדיקה תישאר ירוקה.
    const tags = within(cardOf(1758)).getByTestId('order-tags')
    expect(within(tags).getByText('✍️ ידנית · מזומן')).toBeInTheDocument()
    expect(within(tags).getByText('⚡ אקספרס')).toBeInTheDocument()
    expect(within(tags).getByText('🎉 לקוח חזר אחרי קופון')).toBeInTheDocument()
    expect(within(tags).getByText('הערה')).toBeInTheDocument()
    expect(within(tags).getByText('נערכה')).toBeInTheDocument()
  })

  it('קיימת גם כשיש תגית אחת בלבד — כל אחת מהחמש בנפרד', () => {
    render(<AdminOrdersPage />)
    // הכרטיס הגרוע (חמש תגיות) והנקי (אפס) אינם בודקים את hasTags: הוא העתק
    // שני של חמשת התנאים, ומחיקת תנאי בודד ממנו שורדת את שניהם. כאן כל תנאי
    // לבדו הוא פיקסצ'ר, ולכן נפילת כל אחד מהם נראית.
    for (const [orderNumber, tag] of [
      [1761, '✍️ ידנית · ביט'],
      [1762, '⚡ אקספרס'],
      [1763, '🎉 לקוח חזר אחרי קופון'],
      [1764, 'הערה'],
      [1765, 'נערכה'],
    ] as [number, string][]) {
      const tags = within(cardOf(orderNumber)).getByTestId('order-tags')
      expect(within(tags).getByText(tag)).toBeInTheDocument()
    }
  })

  it('נעדרת לגמרי כשאין אף תגית', () => {
    render(<AdminOrdersPage />)
    expect(within(cardOf(1751)).queryByTestId('order-tags')).toBeNull()
  })
})

describe('TICKET-056 — שתי העתקות מספר ההזמנה', () => {
  it('אינן יכולות להיפרד: המובייל הוא בדיוק הדסקטופ בלי המילה «הזמנה»', () => {
    render(<AdminOrdersPage />)
    // דרישת הליד: מספר ההזמנה הוא האטום היחיד שמופיע פעמיים — «הזמנה #1758»
    // לדסקטופ ו-«#1758» למובייל — ושתי העתקות יכולות להיפרד בשקט. שינוי פורמט
    // בצד אחד בלבד (מפריד אחר, שדה אחר, ריפוד אחר) לא יאדים שום דבר אלא אם
    // שתי המחרוזות נמדדות **זו מול זו**, על אותו כרטיס ומאותו orderNumber.
    const card = cardOf(1758)
    const desktop = within(card).getByText('הזמנה #1758')
    // איתור מבני, לא לפי הטקסט: כשהעתקת המובייל אותרה ב-getByText('#1758'),
    // שינוי פורמט בצד המובייל הפיל את שורת האיתור — והמשוואה, שהיא הגלאי
    // שהליד ביקש, לא הגיעה לרוץ אף פעם.
    // ב-058 העתקת המובייל עזבה את שורת המטא ועברה לשורה 1, לצד העתקת
    // הדסקטופ; ב-060 היא חזרה לשורת המטא, לצד פקד הסטטוס; וב-061 היא
    // עלתה שוב לשורה 1 — הפעם לצד **השם**, לבקשת המשתמש. האיתור נשאר
    // מבני ולא לפי טקסט (שכנו של השם בתא שורה 1), ולכן שינוי פורמט בצד
    // המובייל מפיל את המשוואה במקום להעלים את הגלאי.
    const name = card.querySelector('span.break-words') as HTMLElement
    expect(name.textContent).toBe(LONG_NAME) // שער על האיתור עצמו
    const mobile = name.previousElementSibling as HTMLElement

    // המשוואה ראשונה, כדי שהיא תהיה השורה שנופלת כששתי ההעתקות אינן מסכימות.
    expect(desktop.textContent).toBe(`הזמנה ${mobile?.textContent}`)
    expect(desktop.textContent).toBe('הזמנה #1758')
    expect(mobile?.textContent).toBe('#1758')

    // ושתיהן חבויות בנקודות עצירה הפוכות — טענה ברמת המחלקות בלבד, שבלעדיה
    // «שתיהן מסכימות» היה עובר גם אם שתיהן מוצגות יחד באותו מסך.
    expect(desktop.className).toMatch(/\bhidden\b/)
    expect(desktop.className).toMatch(/\bsm:inline\b/)
    // ב-061 ההעתקה אינה עוד בתוך שורת המטא אלא פריט בפני עצמו בשורה 1,
    // ולכן ההסתרה בדסקטופ חייבת לשבת **עליה** — `sm:hidden` משלה, ולא
    // מחלקה שתחזיר אותה.
    expect(mobile.className).toMatch(/\bsm:hidden\b/)
    expect(mobile.className).not.toMatch(/\bsm:(inline|block|flex)\b/)
  })
})

describe('TICKET-056 §3 — מה שאסור להשתנות', () => {
  it('בורר הסטטוס שומר על הערך, על הצבע ועל ההתנהגות', () => {
    render(<AdminOrdersPage />)
    const select = within(cardOf(1758)).getByRole('combobox') as HTMLSelectElement
    expect(select.value).toBe('shipped')
    expect(select.className).toContain('bg-purple-100')

    // יעד מגע: הבורר היה 28px (py-1.5 בלבד) ונכשל ב-§5. טענה ברמת המחלקות
    // בלבד — ה-44px עצמם נמדדים בדפדפן. הטענה הזאת נולדה ממוטציה: החזרת
    // הבורר ל-28px השאירה את כל 12 הבדיקות ירוקות, כלומר לא היה לה גלאי.
    expect(select.className).toMatch(/\bh-11\b/)
    expect(select.className).toMatch(/\bsm:h-auto\b/)

    fireEvent.change(select, { target: { value: 'completed' } })
    // הארגומנט השלישי (paidAtPatch) הוא undefined בכל מעבר שאינו ל«שולם» —
    // נשאר כפי שהוא היום, והבדיקה מצטטת אותו כדי לא לרכך את הטענה.
    expect(h.updateOrderStatus).toHaveBeenCalledWith('o-worst', 'completed', undefined)
  })

  it('שורה 2 בדסקטופ היא בלוק אחד מתכווץ עם השם ראשון — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // נמדד בדפדפן בתוך מעטפת /admin האמיתית, מול הבסיס 865ac4e באותו סקריפט:
    // כשהשם והתאריך הם שני פריטי flex, התאריך הוא פריט whitespace-nowrap
    // והמינימום האוטומטי שלו הוא רוחב הטקסט — כלומר הוא אינו מתכווץ, וכל
    // ההתכווצות נופלת על השם. ב-768 וב-1024 תיבת השם הגיעה ל-0px (גלישה
    // +180) בכרטיסים 1758 ו-1759, שבבסיס נשארו בהם 85px ו-109.3px; ב-640
    // כרטיס 1751 ירד ל-21.7px מול 156.8px בבסיס שאינו נחתך כלל. זה שינוי
    // דסקטופ שלישי מעבר לשניים ש-§2 מתיר, והוא מחזיר את תלונת הפרודקשן
    // («השם נעלם») אל sm+.
    // התיקון: שורה 2 חוזרת להיות בלוק אחד מתכווץ כמו היום, עם השם ראשון —
    // ולכן החיתוך נופל על סוף השורה ולא מוחק את השם.
    // טענה ברמת המחלקות: jsdom אינו מריץ CSS, והרוחבים עצמם נמדדים בדפדפן.
    const card = cardOf(1758)
    const meta = desktopMetaOf(card)
    const row2 = row2Of(card)
    // ב-061 נכנסה בין השניים עטיפת תא שורה 1 של המובייל (המספר + השם).
    // היא חייבת להיות `sm:contents` — אחרת היא תיבה נוספת בתוך הבלוק
    // המתכווץ, וזו בדיוק התקלה שהטענה הזאת נולדה בשבילה.
    const row1 = row1Of(card)
    expect(row1.className).toMatch(/\bsm:contents\b/)
    const name = nameOf(card)

    // מבנה: השם קודם לשורת המטא בתוך אותה עטיפה — «השם ראשון» הוא מה שקובע
    // איזה קצה נחתך, ולכן הוא נבדק ולא מונח.
    expect(name.textContent).toBe(LONG_NAME)

    // העטיפה מתכווצת בדסקטופ במקום לפרוס שני פריטים
    expect(row2.className).toMatch(/\bsm:truncate\b/)
    expect(row2.className).toMatch(/\bsm:block\b/)
    expect(row2.className).not.toMatch(/\bsm:flex\b/)

    // ושני הילדים אינם מתכווצים או נפרסים בנפרד: בלעדי שתי השלילות האלה
    // החיתוך חוזר ליפול על השם לבדו — הן הגלאי של התקלה עצמה.
    expect(name.className).not.toMatch(/\bsm:truncate\b/)
    expect(meta.className).not.toMatch(/\bsm:contents\b/)

    // ⛔ TICKET-063 — «המפריד שמר על המרווח שה-gap נתן קודם» ירד מכאן:
    // ה-gap שהוא בא להחליף היה של 056, והמרווח שיצא ממנו נמדד בדפדפן 17.3px
    // מול 12.2px ב-a6d0dc3. המפריד, המרווח והתוכן של שורת המטא בדסקטופ
    // נבדקים עכשיו בבלוק של TICKET-063 שלמטה — מול הפרודקשן, לא מול 056.
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// TICKET-057 — ה-chevron אינו פעולה, הוא מצב הכרטיס.
//
// ב-057 זה הוביל אותו לשורה 1 ליד הסכום. ב-058 הפריסה כולה התחלפה והוא ירד
// לתא האחרון של סרגל הכלים — ושלוש הטענות של 057 שנעצו אותו בשורה 1
// («יושב בתא של שורה 1», «תא שורה 1 נעוץ לקצה», «שורת הפעולות בלי chevron»)
// **הוסרו מכאן**, כי הן מגנות על מה שבוטל. מה שהחליף אותן — ה-chevron כתא
// אחרון, הנעיצה שעברה לתא הסכום, והסרגל כמלואו — נמצא ב-
// `order-card-mobile-toolbar.test.tsx`. מה שנשאר כאן הוא מה שלא השתנה
// בשתי הפריסות: הדסקטופ (sm:order-last) ושתי טענות הפתיחה והסגירה.
//
// גבולות הקובץ לא השתנו: jsdom אינו מריץ CSS, ולכן כל טענה כאן היא על
// מחרוזת המחלקות או על מבנה העץ — לא על מיקום ויזואלי.
// ─────────────────────────────────────────────────────────────────────────────
describe('TICKET-057 §1 — ה-chevron בדסקטופ', () => {
  it('ה-chevron שומר על sm:order-last — בדסקטופ הוא נשאר בסוף האשכול', () => {
    render(<AdminOrdersPage />)
    // זו הטענה היחידה שמחזיקה את הדסקטופ מהצד של jsdom: כל עוד העטיפה היא
    // sm:order-last בתוך אשכול שה-sm:contents מסביבו ממיסים, סדר הפריטים
    // בדסקטופ אינו תלוי במקום שלו בעץ. ההפרש האמיתי נמדד בדפדפן מול הבסיס
    // של הטיקט (057: b5d02e1 · 058: efe3526).
    const wrap = headerChevron(cardOf(1758)).parentElement as HTMLElement
    expect(wrap.className).toMatch(/\bsm:order-last\b/)
    expect(wrap.className).toMatch(/\bshrink-0\b/)
  })
})

describe('TICKET-057 §3 — מה שאסור להישבר', () => {
  it('הכרטיס נפתח **ונסגר** בלחיצה על הכותרת', () => {
    render(<AdminOrdersPage />)
    // כל הבדיקות הקיימות פותחות בלבד. מוטנט שהופך את ה-handler ל-
    // `setExpandedOrderId(order.id)` — כלומר כרטיס שנפתח ולא נסגר — שרד את
    // כולן. הסגירה היא טענה על התוצאה, לא על הלחיצה.
    expect(isExpanded(cardOf(1751))).toBe(false)
    fireEvent.click(screen.getByText('הזמנה #1751'))
    expect(isExpanded(cardOf(1751))).toBe(true)
    fireEvent.click(screen.getByText('הזמנה #1751'))
    expect(isExpanded(cardOf(1751))).toBe(false)
  })

  it('לחיצה על ה-chevron עצמו פותחת וסוגרת את הכרטיס', () => {
    render(<AdminOrdersPage />)
    // ה-chevron עובר דירה, ועם דירה חדשה קל להוסיף לו stopPropagation «כדי
    // שלא יתנגש» — וזה היה הופך את הסמן למצב שאי אפשר ללחוץ עליו. אין לו
    // handler משלו, והלחיצה עליו חייבת להמשיך להתפשט לכותרת.
    fireEvent.click(headerChevron(cardOf(1751)) as unknown as Element)
    expect(isExpanded(cardOf(1751))).toBe(true)
    fireEvent.click(headerChevron(cardOf(1751)) as unknown as Element)
    expect(isExpanded(cardOf(1751))).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// TICKET-063 — הדסקטופ חוזר ל-a6d0dc3. המובייל לא זז.
//
// בלשון המשתמש: «למה שינית את המבנה של הכרטיסי הזמנות בדסקטופ אמרתי לך לא».
// שתי התוספות של 056 לדסקטופ — שם מודגש ושעה — מבוטלות, והמובייל של 060/061
// (פס הסטטוס, הגלולה, «#מספר שם») נשאר בדיוק כפי שהוא בפרודקשן.
//
// **הטענה היא על הפלט, לא על הקוד**: המבנה אינו יכול לחזור (מובייל ודסקטופ
// חולקים DOM אחד, והמובייל הוא גריד עם `sm:contents`), ולכן מה שנמדד הוא
// שהרנדר ב-sm+ זהה. ההצמדה כאן היא לערכים שנמדדו בדפדפן ב-1280 מול שלושת
// העצים באותה ריצה (`trees-063.mjs`, פורט 3063, ארבעה כרטיסים):
//
//              a6d0dc3   53a0b03 (לפני)   אחרי
//   שם          14px/400/gray-600   16px/700/gray-900   14px/400/gray-600
//   שורה 2      font 14px lh 20px   font 16px lh 24px   font 14px lh 20px
//   mt          2px                 0px                 2px
//   מפריד       12.2px              17.3px              12.2px
//   שעה         0 אלמנטים           1                   0
//   גובה כרטיס  100px               102px               100px
//
// חמישה הפרשים ולא שניים: מלבד השם והשעה נמצאו גם ה-strut של הבלוק (שממנו
// גובה השורה), ה-mt שירד, והמרווח סביב המפריד. כולם על אותה שורה אחת.
//
// גבול הקובץ חל גם כאן: jsdom אינו מריץ CSS, ולכן **כל טענה כאן היא על
// מחרוזת המחלקות או על הטקסט** — הפיקסלים עצמם נמדדו בדפדפן ומדווחים בגוף
// הקומיט ובצילומים ב-shots/063.
// ─────────────────────────────────────────────────────────────────────────────
describe('TICKET-063 — הרנדר בדסקטופ חוזר לפרודקשן', () => {
  /** המחלקות של sm+ בלבד, בלי התחילית. */
  const smCls = (el: Element) =>
    String(el.className).split(/\s+/).filter(c => c.startsWith('sm:')).map(c => c.slice(3))

  /** כל אלמנט בכותרת שנושא את המחרוזת כטקסט **ישיר** משלו. */
  const carriers = (card: HTMLElement, needle: string) => {
    const header = (card.querySelector('div.cursor-pointer') ?? card) as HTMLElement
    return [...header.querySelectorAll('*')].filter(el =>
      [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').includes(needle),
    )
  }

  it('טיפוגרפיית השם בדסקטופ היא זו של a6d0dc3 — ובמובייל לא השתנתה', () => {
    render(<AdminOrdersPage />)
    for (const n of [1758, 1751, 1766]) {
      const card = cardOf(n)
      const name = nameOf(card)
      // שער על האיתור: בלעדיו שלוש הטענות שלמטה יכולות לרוץ על אלמנט אחר.
      expect(name.textContent, `כרטיס ${n}`).toBe(
        n === 1751 ? 'דבי כהן' : LONG_NAME,
      )
      // המוטנט שהליד דרש: החזרת `font-bold text-base text-gray-900` לדסקטופ
      // = מחיקת שלוש השורות האלה. כל אחת מהן לבדה מפילה.
      expect(smCls(name), `כרטיס ${n}`).toContain('text-sm')
      expect(smCls(name), `כרטיס ${n}`).toContain('font-normal')
      expect(smCls(name), `כרטיס ${n}`).toContain('text-gray-600')
      // ובקרה הפוכה באותה נשימה: המובייל לא קיבל את ההורדה הזאת. בלעדיה
      // «הדסקטופ חזר» היה עובר גם אם השם הפך קטן ואפור בכל הרוחבים — וזו
      // בדיוק הדליפה שהטיקט הזה נזהר ממנה.
      expect(baseCls(name), `כרטיס ${n}`).toContain('font-bold')
      expect(baseCls(name), `כרטיס ${n}`).toContain('text-base')
      expect(baseCls(name), `כרטיס ${n}`).toContain('text-gray-900')
    }
  })

  it('הבלוק של שורה 2 נושא את גובה השורה ואת ה-mt של a6d0dc3', () => {
    render(<AdminOrdersPage />)
    const row2 = row2Of(cardOf(1758))
    // `sm:text-sm` כאן אינו כפילות של השם: הוא ה-strut של הבלוק, וממנו גובה
    // תיבת השורה. בלעדיו נמדדו 24px במקום 20px גם כשהשם עצמו 14px — כלומר
    // כרטיס גבוה ב-2px והמחיקה «…» בגודל ובצבע של טקסט אחר.
    expect(smCls(row2)).toContain('text-sm')
    // ה-mt שירד ב-056: a6d0dc3 הפריד 2px בין שורה 1 לשורה 2.
    expect(smCls(row2)).toContain('mt-0.5')
    // ושתי המחלקות שהבלוק כבר נשען עליהן — כאן כדי שלא ייפלו יחד עם השאר.
    expect(smCls(row2)).toContain('truncate')
    expect(smCls(row2)).toContain('block')
    // ובמובייל אין לו תיבה בכלל, ולכן אף אחת מהן אינה פעילה שם.
    expect(baseCls(row2)).toContain('contents')
  })

  it('ה-«…» של החיתוך בדסקטופ נצבע gray-600 — הצבע על הבלוק, לא על הילדים', () => {
    render(<AdminOrdersPage />)
    const row2 = row2Of(cardOf(1758))
    // שער על האיתור, והוא גם הנימוק: ה-«…» מצויר על ידי האלמנט שנושא את
    // `text-overflow` — כלומר הבלוק הזה — ולכן הוא נצבע בצבעו **שלו**, ולא
    // בצבעו של הילד שאת הטקסט שלו הוא חותך.
    expect(smCls(row2)).toContain('truncate')
    // ב-a6d0dc3 הבלוק היה `<p className="text-sm text-gray-600 mt-0.5 truncate">`
    // והצבע ישב עליו עצמו. אם הוא יושב רק על שני הילדים, לבלוק אין צבע משלו
    // ב-sm+, הוא יורש מהשרשרת שמעליו — שאין בה gray-600 — וה-«…» יוצא כהה
    // מהשורה שהוא חותך. זה הטוקן שההערה בקוד כבר מבטיחה («בגודל ובצבע»).
    expect(smCls(row2)).toContain('text-gray-600')
  })

  it('אין שעה בדסקטופ: בכותרת יש בדיוק העתקה אחת של השעה, והיא של המובייל', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1758)
    // הספירה היא הגלאי: «שורת הדסקטופ אינה נושאת שעה» עובר גם כששורת
    // הדסקטופ אינה קיימת בכלל, ו«יש שעה במובייל» עובר גם כשיש שתיים.
    const withTime = carriers(card, heTime(CREATED))
    expect(withTime).toHaveLength(1)
    expect(withTime[0].className).toMatch(/\bsm:hidden\b/)
    expect(withTime[0].className).not.toMatch(/\bsm:(inline|block|flex)\b/)
    // ומה שכן קרה: שורת המטא של הדסקטופ קיימת, נושאת את התאריך, ורק אותו.
    const meta = desktopMetaOf(card)
    expect(meta.textContent).toContain(heDate(CREATED))
    expect(meta.textContent).not.toContain(heTime(CREATED))
    expect(meta.className).toMatch(/\bsm:inline\b/)
  })

  it('שורת המטא בדסקטופ היא «&bull; תאריך» ברווחים רגילים — ולא מפריד עם מרווח משלו', () => {
    render(<AdminOrdersPage />)
    for (const [n, d] of [[1758, CREATED], [1760, MIDNIGHT]] as [number, Date][]) {
      const card = cardOf(n)
      // המחרוזת המלאה, כולל הרווח הפותח: זה מה שמחזיר את «שם &bull; תאריך»
      // של a6d0dc3 כשורה אחת רציפה. גם השעה וגם מפריד «·» נוסף נופלים כאן.
      expect(desktopMetaOf(card).textContent, `כרטיס ${n}`).toBe(` • ${heDate(d)}`)
      // והמרווח: ב-a6d0dc3 הוא רווחי טקסט (12.2px), לא `mx` על אלמנט מפריד
      // (17.3px). אלמנט כזה הוא הדרך שבה המרווח חוזר בלי שהמחרוזת תשתנה.
      const header = card.querySelector('div.cursor-pointer') as HTMLElement
      expect(
        [...header.querySelectorAll('*')].filter(el => /\bm[xyse]?-1\.5\b/.test(String(el.className))),
        `כרטיס ${n}`,
      ).toHaveLength(0)
    }
  })
})
