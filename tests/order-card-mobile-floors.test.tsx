import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react'

// TICKET-056 — הכותרת המכווצת של כרטיס ההזמנה: שלוש קומות במובייל.
//
// מה שנמדד בפרודקשן ב-400px (a6d0dc3): «הז… #1758» — מספר ההזמנה נחתך מתחת
// לכפתורים, שם הלקוח נשאר 2–4 אותיות, ואין שעה בכלל. הפריסה החדשה נותנת
// שורה לשם+סכום, שורה למספר+תאריך+שעה+סטטוס, שורת תגיות ושורת פעולות.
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
    expect(heTime(CREATED)).toMatch(/^\d{2}:\d{2}$/) // שער על האורקל של הבדיקה עצמה
    expect(within(card).getByText(`${heDate(CREATED)} · ${heTime(CREATED)}`)).toBeInTheDocument()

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
    const meta = within(cardOf(1758)).getByText(`${heDate(CREATED)} · ${heTime(CREATED)}`)
    expect(meta.className).toMatch(/\btext-xs\b/)
    expect(meta.className).toMatch(/\bsm:text-sm\b/)
  })

  it('מציגה חצות כ-00:05 ולא כ-24:05', () => {
    render(<AdminOrdersPage />)
    // hour12:false החזיר «24:05» בגרסאות ICU מסוימות. הפיקסצ'ר הזה הוא הגלאי.
    expect(heTime(MIDNIGHT)).toMatch(/^00:/)
    expect(within(cardOf(1760)).getByText(`${heDate(MIDNIGHT)} · ${heTime(MIDNIGHT)}`)).toBeInTheDocument()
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

  it('מדגישה את שם הלקוח ולא משאירה אותו קטן ואפור — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const name = within(cardOf(1758)).getByText(LONG_NAME)
    expect(name.className).not.toMatch(/text-gray-600/)
    expect(name.className).toMatch(/font-bold/)
  })
})

describe('TICKET-056 §1 — שורת הפעולות', () => {
  it('מרנדרת כל פעולה שקיימת היום, עם התווית שלה גלויה גם במובייל', () => {
    render(<AdminOrdersPage />)
    const worst = cardOf(1758)

    // וואז — aria-label ו-title נשארים מילה במילה.
    const waze = within(worst).getByRole('link', { name: 'נווט לכתובת בוויז: אליהו איתן 3, ראשון לציון' })
    expect(waze).toHaveAttribute('href', expect.stringContaining('waze.com/ul?q='))
    const wazeLabel = within(waze).getByText('נווט')
    // התווית חייבת להיות גלויה במובייל — כלומר בלי `hidden` במחרוזת המחלקות.
    expect(wazeLabel.className).not.toMatch(/\bhidden\b/)

    // בקשת ביקורת — הזמנה «נשלח».
    const review = within(worst).getByTitle('בקשת ביקורת בוואטסאפ')
    expect(within(review).getByText('בקשת ביקורת').className).not.toMatch(/\bhidden\b/)

    // ערוך — ההזמנה הידנית שומרת את ה-aria-label שלה.
    const edit = within(worst).getByRole('button', { name: 'עריכת ההזמנה הידנית' })
    expect(within(edit).getByText('ערוך').className).not.toMatch(/\bhidden\b/)

    // «בקשת ביקורת ✓» על הזמנה שכבר נשלחה לה בקשה.
    const done = cardOf(1760)
    expect(within(within(done).getByTitle('בקשת ביקורת בוואטסאפ')).getByText('בקשת ביקורת ✓')).toBeInTheDocument()

    // קופון 5% — קיים רק על נטישת עגלה.
    const abandoned = cardOf(1759)
    const recovery = within(abandoned).getByTitle('קופון 5% החזרת לקוח בוואטסאפ')
    expect(within(recovery).getByText('קופון 5% החזרת לקוח').className).not.toMatch(/\bhidden\b/)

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

  it('נותנת לכל כפתורי הפעולה h-11 במובייל ומשאירה h-8 בדסקטופ — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    const worst = cardOf(1758)

    for (const el of [
      within(worst).getByRole('link', { name: /נווט לכתובת בוויז/ }),
      within(worst).getByTitle('בקשת ביקורת בוואטסאפ'),
      within(worst).getByRole('button', { name: 'עריכת ההזמנה הידנית' }),
      within(cardOf(1759)).getByTitle('קופון 5% החזרת לקוח בוואטסאפ'),
    ]) {
      expect(el.className).toMatch(/\bh-11\b/)
      expect(el.className).toMatch(/\bsm:h-8\b/)
    }

    // כפתור העריכה של הזמנת אתר כבר h-11 מ-TICKET-051, ובדסקטופ הוא נשאר כזה.
    const siteEdit = within(cardOf(1751)).getByRole('button', { name: 'עריכת הזמנה #1751' })
    expect(siteEdit.className).toMatch(/\bh-11\b/)
    expect(siteEdit.className).not.toMatch(/\bsm:h-8\b/)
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
    // שהליד ביקש, לא הגיעה לרוץ אף פעם. שורת המטא מאותרת לפי התאריך והשעה
    // (בלתי תלויים במספר), והעתקת המובייל היא הילד הראשון שלה.
    const meta = within(card).getByText(`${heDate(CREATED)} · ${heTime(CREATED)}`)
    const mobile = meta.firstElementChild as HTMLElement

    // המשוואה ראשונה, כדי שהיא תהיה השורה שנופלת כששתי ההעתקות אינן מסכימות.
    expect(desktop.textContent).toBe(`הזמנה ${mobile?.textContent}`)
    expect(desktop.textContent).toBe('הזמנה #1758')
    expect(mobile?.textContent).toBe('#1758')

    // ושתיהן חבויות בנקודות עצירה הפוכות — טענה ברמת המחלקות בלבד, שבלעדיה
    // «שתיהן מסכימות» היה עובר גם אם שתיהן מוצגות יחד באותו מסך.
    expect(desktop.className).toMatch(/\bhidden\b/)
    expect(desktop.className).toMatch(/\bsm:inline\b/)
    expect(mobile.className).toMatch(/\bsm:hidden\b/)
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
    const meta = within(card).getByText(`${heDate(CREATED)} · ${heTime(CREATED)}`)
    const row2 = meta.parentElement as HTMLElement
    const name = meta.previousElementSibling as HTMLElement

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

    // המפריד שמר על המרווח שה-gap נתן קודם
    const bullet = within(card).getByText('\u2022')
    expect(bullet.className).toMatch(/\bsm:mx-1\.5\b/)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// TICKET-057 — ה-chevron עובר לשורה העליונה במובייל.
//
// תשובת המשתמש לשאלת ה-chevron מ-056 הגיעה אחרי המיזוג: «להעביר לשורה
// העליונה». ב-056 נעצנו אותו בסוף שורת הפעולות כי הוא ברח לשורה משלו; עכשיו
// ברור למה הוא לא שייך לשם מלכתחילה — ה-chevron אינו פעולה, הוא מצב הכרטיס.
// שורת הפעולות היא לפעולות, ושורה 1 היא לזהות ולמצב.
//
// גבולות הקובץ הזה לא השתנו: jsdom אינו מריץ CSS, ולכן כל טענה כאן היא על
// מחרוזת המחלקות או על מבנה העץ — לא על מיקום ויזואלי. «ליד הסכום», אפס
// חפיפה ו-≥44px נמדדים בדפדפן ב-360/390/1280 בתוך מעטפת האדמין האמיתית,
// ומצולמים ל-`/Users/mac/Desktop/badfos-qa/shots/057/`.
// ─────────────────────────────────────────────────────────────────────────────
describe('TICKET-057 §1 — ה-chevron בשורה 1', () => {
  it('יושב בתא של שורה 1 יחד עם הסכום — ברמת המחלקות בלבד, לא מיקום ויזואלי', () => {
    render(<AdminOrdersPage />)
    // כל חמשת הכרטיסים, כי §1 דורש «באותו מקום בכל כרטיס»: נקי · המקרה הגרוע ·
    // נטוש (קופון 5%) · הושלם · הכרטיס עם 🎟️. אם רק אחד מהם נבדק, מספיק שתנאי
    // רינדור אחד יזיז את ה-chevron לשורת הפעולות בכרטיס אחר וזה יעבור בשקט.
    for (const orderNumber of [1751, 1758, 1759, 1760, 1766]) {
      const card = cardOf(orderNumber)
      const chev = headerChevron(card)

      // העטיפה שנושאת את מחלקות המיקום של שורה 1 במובייל.
      const cell = chev.closest('[class*="row-start-1"]') as HTMLElement | null
      expect(cell, `כרטיס ${orderNumber}: ל-chevron אין אב עם row-start-1`).not.toBeNull()
      expect(cell!.className).toMatch(/\bcol-start-2\b/)
      // «ליד הסכום»: אותו תא נושא גם את הסכום עצמו.
      expect(cell!.textContent).toMatch(/₪/)
      // ובדסקטופ לתא הזה אין תיבה כלל — אחרת הוא מוסיף פריט flex לאשכול
      // ומזיז את כל מה שמשמאלו, וזה בדיוק מה ש-§1 אוסר («דסקטופ לא זז»).
      expect(cell!.className).toMatch(/\bsm:contents\b/)

      // ולא **בתוך** קבוצת הסכום: שם הוא היה יורש את ה-gap-1.5 שלה במקום
      // sm:gap-2 של האשכול, כלומר 2px הזזה בדסקטופ בכל כרטיס עם 🎟️.
      const amount = within(card).getByText(/^₪/)
      expect(amount.parentElement!.contains(chev as unknown as Node)).toBe(false)
    }
  })

  it('תא שורה 1 נעוץ לקצה — ברמת המחלקות בלבד, והוא מה שמחזיק «אותו מקום בכל כרטיס»', () => {
    render(<AdminOrdersPage />)
    // הטענה הזאת נולדה ממוטציה ולא מקריאה. הסרת `justify-self-end` מהתא
    // השאירה את כל עשרים ושלוש הבדיקות ירוקות —
    //
    //   Tests  23 passed (23)
    //
    // כלומר להבטחה המרכזית של §1, «באותו מקום בכל כרטיס», לא היה גלאי
    // בכלל: ארבע הטענות שמעל נועלות את **השיוך** של ה-chevron לתא של
    // שורה 1, ואף אחת מהן אינה נוגעת במה שנועץ את התא עצמו לקצה השורה.
    // בלי הנעיצה התא נמתח על כל הטור, ה-chevron מתיישב מיד אחרי הסכום,
    // ומיקומו נגרר אחרי רוחבו — ₪370 מול ₪1234.5 הם שני מקומות שונים.
    //
    // ברמת המחלקות בלבד, כרגיל כאן: ש-21px מקצה הכרטיס הם באמת אותם 21px
    // בכל ששת הכרטיסים נמדד בדפדפן ב-360 וב-390, לא ב-jsdom.
    for (const orderNumber of [1751, 1758, 1759, 1760, 1766]) {
      const cell = headerChevron(cardOf(orderNumber)).closest('[class*="row-start-1"]') as HTMLElement
      expect(cell.className, `כרטיס ${orderNumber}`).toMatch(/\bjustify-self-end\b/)
    }
  })

  it('שורת הפעולות נשארת עם כפתורי פעולה בלבד — ברמת המחלקות בלבד', () => {
    render(<AdminOrdersPage />)
    // בקרה הפוכה (מלכודת 2): «אין chevron בשורת הפעולות» עובר מאליו בכרטיס
    // בלי כפתורים — ואף בכרטיס בלי שורת פעולות בכלל. לכן כל כרטיס כאן נבדק
    // קודם על כך שהשורה שלו באמת מלאה, ורק אחר כך על כך שה-chevron אינו בה.
    for (const [orderNumber, editLabel] of [
      [1758, 'עריכת ההזמנה הידנית'],
      [1766, 'עריכת הזמנה #1766'],
    ] as [number, string][]) {
      const card = cardOf(orderNumber)
      const row = within(card)
        .getByRole('button', { name: editLabel })
        .closest('div.col-span-2') as HTMLElement | null
      expect(row, `כרטיס ${orderNumber}: אין שורת פעולות`).not.toBeNull()

      expect(within(row!).getByRole('link', { name: /נווט לכתובת בוויז/ })).toBeInTheDocument()
      expect(within(row!).getByTitle('בקשת ביקורת בוואטסאפ')).toBeInTheDocument()
      expect(within(row!).getByRole('button', { name: editLabel })).toBeInTheDocument()

      expect(row!.querySelectorAll('svg.lucide-chevron-down, svg.lucide-chevron-up')).toHaveLength(0)
    }
  })

  it('ה-chevron שומר על sm:order-last — בדסקטופ הוא נשאר בסוף האשכול', () => {
    render(<AdminOrdersPage />)
    // זו הטענה היחידה שמחזיקה את הדסקטופ מהצד של jsdom: כל עוד העטיפה היא
    // sm:order-last בתוך אשכול שה-sm:contents מסביבו ממיסים, סדר הפריטים
    // בדסקטופ אינו תלוי במקום שלו בעץ. ההפרש האמיתי נמדד בדפדפן מול b5d02e1.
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
