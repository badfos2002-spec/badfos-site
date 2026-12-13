import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import PrivacyPage from '@/app/privacy/page'
import TermsPage from '@/app/terms/page'
import { CAP_MIN_QUANTITY, BUFF_QUANTITIES, EXPRESS_PICKUP, CONTACT_INFO } from '@/lib/constants'
import { CLOSED_ORDER_MIN_AGE_DAYS } from '@/lib/storage-cleanup'
import { BACKUP_RETENTION } from '@/lib/backup'

// TICKET-042 — the privacy policy and the terms are rewritten statement by
// statement against what the code actually does. These are the pins.
//
// Why lib/backup is mocked at the module boundary and lib/storage-cleanup is
// not: storage-cleanup imports only ./sketch-retention, which imports nothing,
// so it is safe in a test. lib/backup imports @/lib/firebase-admin, whose
// module body tries to initialise the Admin SDK on import. The page itself
// must NEVER import it (a server component pulling in the Admin SDK), so the
// page hardcodes 14 and this test binds that 14 to BACKUP_RETENTION.
//
// The mock below covers @/lib/firebase-admin only. lib/backup ALSO imports
// Timestamp from 'firebase-admin/firestore' directly, which this mock does not
// intercept — that one is harmless here: it needs no env and opens no socket,
// so tests/setup.ts's network guard never fires. Noted so the next reader does
// not have to re-derive it.
vi.mock('@/lib/firebase-admin', () => ({
  adminDb: undefined,
  adminAuth: undefined,
  adminStorage: undefined,
  adminSdkUnavailable: () => 'mocked in tests/legal-pages.test.tsx (TICKET-042)',
}))

const PRIVACY_TITLES = [
  '1. איזה מידע אנו אוספים',
  '2. מטרות השימוש במידע',
  '3. איפה המידע נשמר ולכמה זמן',
  '4. למי המידע נמסר',
  '5. עוגיות (Cookies)',
  '6. אבטחת מידע',
  '7. זכויות המשתמש',
  '8. שינויים במדיניות',
  '9. פרטי התקשרות',
]

const TERMS_TITLES = [
  '1. פרטי העסק',
  '2. ביצוע הזמנה',
  '3. מוצרים בהתאמה אישית וביטול עסקה',
  '4. קבצים, עיצובים וזכויות יוצרים',
  '5. איכות הקבצים',
  '6. סטיות בהדפסה',
  '7. טעויות בהזמנה',
  '8. חוסר במלאי',
  '9. משלוחים ואספקה',
  '10. פגמים במוצר',
  '11. הוראות כביסה וטיפול',
  '12. ביטול הזמנה על ידי העסק',
  '13. שימוש בעיצובים לפרסום',
  '14. הגנת פרטיות',
  '15. הגבלת אחריות',
  '16. הזמנות בכמויות גדולות',
  '17. עדכון התקנון',
  '18. סמכות שיפוט',
]

// Each §4 bullet's label is the run before the em dash. «Meta» legitimately
// starts TWO bullets (browser pixel, server report) — and the bare substring
// «Meta» occurs more than four times in that slice, so counting bullet STARTS
// is the only count that bites.
const P4_LABELS: Array<[string, number]> = [
  ['חברת המשלוחים', 1],
  ['ספק התשלום (Grow Payment)', 1],
  ['Make', 1],
  ['Google (Analytics, Ads, Tag Manager)', 1],
  ['Meta (Facebook/Instagram)', 2],
  ['ManyChat', 1],
  ['Resend', 1],
  ['Replicate', 1],
  ['Telegram', 1],
  ['OpenAI', 1],
  ['רשויות מוסמכות', 1],
]

const ONLY = 'אך ורק'
const DEC = 'דצמבר 2026'
const NOV = 'נובמבר 2026'
const JUNE = 'יוני 2026'

const privacySrc = () => readFileSync(join(__dirname, '..', 'app', 'privacy', 'page.tsx'), 'utf8')
const section4Src = () => {
  const src = privacySrc()
  return src.slice(src.indexOf('4. למי המידע נמסר'), src.indexOf('5. עוגיות (Cookies)'))
}
const heads = (el: HTMLElement) => Array.from(el.querySelectorAll('h2')).map((h) => h.textContent ?? '')
const text = (el: HTMLElement) => el.textContent ?? ''
const count = (hay: string, needle: string) => hay.split(needle).length - 1
/**
 * The terms sub-number is rendered as `${index + 1}.${i + 1} ` in a text node
 * of its own, so it only exists on the <p>'s textContent — never on a single
 * text node. Items are numbered only when a section has more than one item.
 */
const clause = (el: HTMLElement, n: string) =>
  Array.from(el.querySelectorAll('p'))
    .map((p) => p.textContent ?? '')
    .find((t) => t.startsWith(n + ' ')) ?? ''

describe('privacy policy — TICKET-042 full text pass', () => {
  it('keeps sections 1-8 in order, with §3 renamed, plus the hardcoded 9', () => {
    const { container } = render(<PrivacyPage />)
    expect(heads(container)).toEqual(PRIVACY_TITLES)
  })

  it('drops the «only these» exhaustiveness claim from the whole page', () => {
    // Both the old §2 intro (אנו משתמשים במידע אך ורק למטרות הבאות:) and the old §4 intro
    // claimed an exhaustiveness the business cannot back.
    const { container } = render(<PrivacyPage />)
    expect(text(container)).not.toContain(ONLY)
  })

  it('names every §4 recipient as its own bullet, Meta twice', () => {
    const slice = section4Src()
    for (const [label, expected] of P4_LABELS) {
      expect(count(slice, "'" + label + ' \u2014 ')).toBe(expected)
    }
    // …and §4 holds exactly those bullets and no others. The <ul>s render in
    // section order and §8 has none, so §4's list is the fourth.
    const { container } = render(<PrivacyPage />)
    const lists = container.querySelectorAll('ul')
    expect(lists[3].querySelectorAll('li')).toHaveLength(
      P4_LABELS.reduce((n, [, c]) => n + c, 0)
    )
  })

  it('says in §5 that the server report to Meta is not gated on cookie consent', () => {
    const { container } = render(<PrivacyPage />)
    expect(text(container)).toContain('הדיווח מהשרת ל-Meta המתואר בסעיף 4 נשלח עבור כל הזמנה ששולמה באתר, ואינו תלוי באישור העוגיות')
  })

  it('binds the design-file retention window to CLOSED_ORDER_MIN_AGE_DAYS', () => {
    // The page repeats both of these windows in other sentences, so the numbers
    // are asserted inside their own clause and never as a page-wide substring.
    const { container } = render(<PrivacyPage />)
    const expected = 'קובצי עיצוב — מיועדים להימחק מהאחסון בתהליך ניקוי תקופתי, לא לפני שחלפו {{D30}} יום מאז שההזמנה הושלמה, נשלחה או בוטלה, ולא לפני שחלפו {{D90}} יום כשמדובר בעגלה שלא שולמה. קבצים של הזמנה פתוחה אינם נמחקים, וייתכן שקבצים מסוימים יישארו באחסון זמן רב יותר'
      .replace('{{D30}}', String(CLOSED_ORDER_MIN_AGE_DAYS.completed))
      .replace('{{D90}}', String(CLOSED_ORDER_MIN_AGE_DAYS.cart_abandoned))
    expect(text(container)).toContain(expected)
    expect(CLOSED_ORDER_MIN_AGE_DAYS.shipped).toBe(CLOSED_ORDER_MIN_AGE_DAYS.completed)
    expect(CLOSED_ORDER_MIN_AGE_DAYS.cancelled).toBe(CLOSED_ORDER_MIN_AGE_DAYS.completed)
  })

  it('binds the backup window to BACKUP_RETENTION', () => {
    const { container } = render(<PrivacyPage />)
    const expected = 'גיבויים — גיבוי יומי של המאגר נשמר ב-{{D14}} הגרסאות האחרונות, ולכן מידע שנמחק עשוי להישאר בגיבוי כשבועיים נוספים'.replace('{{D14}}', String(BACKUP_RETENTION))
    expect(text(container)).toContain(expected)
  })

  it('carries the new date twice and the old month nowhere', () => {
    const { container } = render(<PrivacyPage />)
    expect(count(text(container), DEC)).toBe(2)
    expect(count(text(container), NOV)).toBe(0)
  })
})

describe('terms — TICKET-042 full text pass', () => {
  it('keeps exactly 18 sections with their titles, in order', () => {
    const { container } = render(<TermsPage />)
    expect(heads(container)).toEqual(TERMS_TITLES)
  })

  it('keeps 14.3 word for word, under its number', () => {
    const { container } = render(<TermsPage />)
    expect(clause(container, '14.3')).toBe('14.3 ' + 'במסירת פרטי התקשרות (טלפון/אימייל) בעת ביצוע הזמנה או פנייה, הלקוח מאשר לעסק לשלוח לו הודעות תפעוליות בערוצים אלה (וואטסאפ/מייל/SMS), לרבות עדכוני הזמנה, תזכורות להשלמת הזמנה והטבות אישיות הקשורות להזמנתו.')
  })

  it('keeps 14.4 word for word, under its number', () => {
    const { container } = render(<TermsPage />)
    expect(clause(container, '14.4')).toBe('14.4 ' + 'הלקוח רשאי להסיר עצמו מקבלת הודעות בכל עת בפנייה לעסק או במענה "הסר" בוואטסאפ.')
  })

  it('keeps 3.4 pointing at the same section number', () => {
    const { container } = render(<TermsPage />)
    expect(clause(container, '3.4')).toBe('3.4 ' + 'למרות האמור לעיל, במקרה שבו המוצר שהתקבל פגום עקב תקלת ייצור מצד העסק, הלקוח יהיה זכאי להחלפה או להחזר כספי מלא, ללא דמי ביטול, בהתאם להוראות סעיף 10.')
  })

  it('keeps section 10 under its title, which 3.4 depends on', () => {
    const { container } = render(<TermsPage />)
    expect(heads(container)[9]).toBe('10. פגמים במוצר')
  })

  it('drops the old 14.2 blanket claim about third parties', () => {
    const { container } = render(<TermsPage />)
    expect(text(container)).not.toContain('המידע לא יועבר לצד שלישי, למעט')
  })

  it('binds the 2.9 minimums to CAP_MIN_QUANTITY and BUFF_QUANTITIES', () => {
    // 2.9 carries two «10»s — caps and DTF metres — so the whole clause is the
    // assertion; a bare toContain('10') would pass under any mutation.
    const { container } = render(<TermsPage />)
    const expected = 'לחלק מהמוצרים נקבעה כמות מינימלית להזמנה באתר, והיא מוצגת בעמוד המוצר. נכון למועד עדכון התקנון: כובעים — החל מ-{{CAP}} יחידות; באפים — בכמויות של {{B0}} או {{B1}} יחידות; הדפסת DTF לפי מטר — החל מ-10 מטרים, והזמנתה נעשית בוואטסאפ.'
      .replace('{{CAP}}', String(CAP_MIN_QUANTITY))
      .replace('{{B0}}', String(BUFF_QUANTITIES[0].value))
      .replace('{{B1}}', String(BUFF_QUANTITIES[1].value))
    expect(clause(container, '2.9')).toBe('2.9 ' + expected)
  })

  it('binds the 9.8 express cap to EXPRESS_PICKUP.maxQuantity', () => {
    const { container } = render(<TermsPage />)
    const expected = 'שירות אקספרס, בתוספת תשלום המוצגת בעגלה, מוצע לאיסוף עצמי בלבד ולהזמנות של עד {{EXP}} יחידות. בשירות זה ההזמנה מוכנה תוך 1-2 ימי עסקים, בתיאום מראש.'.replace('{{EXP}}', String(EXPRESS_PICKUP.maxQuantity))
    expect(clause(container, '9.8')).toBe('9.8 ' + expected)
  })

  it('binds the 9.7 pickup address to CONTACT_INFO.address', () => {
    // The address already renders in 1.3, so this is scoped to 9.7's own clause.
    const { container } = render(<TermsPage />)
    const expected = 'איסוף עצמי מכתובת העסק ({{ADDR}}) הוא ללא עלות ונעשה בתיאום מראש. כשהזמנה לאיסוף מוכנה, העסק מודיע על כך ללקוח.'.replace('{{ADDR}}', CONTACT_INFO.address)
    expect(clause(container, '9.7')).toBe('9.7 ' + expected)
  })

  it('carries the new date twice and neither old month', () => {
    const { container } = render(<TermsPage />)
    expect(count(text(container), DEC)).toBe(2)
    expect(count(text(container), NOV)).toBe(0)
    expect(count(text(container), JUNE)).toBe(0)
  })
})

describe('cross-page — every section reference points at a section that exists', () => {
  // Hebrew final forms: the singular «סעיף» ends in U+05DF, while the
  // plural «סעיפים» carries U+05E4 in that position. They are DIFFERENT
  // characters, so a regex written off the plural with an optional suffix never
  // matches the singular. Both forms are listed below, and a plural reference
  // «סעיפים 4 ו-5» counts as TWO references, not one.
  const REFS = /(?:סעיפים|סעיף) (\d+)(?: ו-(\d+))?/g
  const refsIn = (t: string) => {
    const out: number[] = []
    for (const m of t.matchAll(REFS)) {
      out.push(Number(m[1]))
      if (m[2]) out.push(Number(m[2]))
    }
    return out
  }
  const nums = (el: HTMLElement) => new Set(heads(el).map((h) => Number(h.split('.')[0])))

  it('finds the references the new text actually makes', () => {
    // Asserting the parsed list itself, because "all refs resolve" is vacuously
    // true on a page that makes none — which is exactly today's privacy page.
    const privacy = render(<PrivacyPage />)
    expect(refsIn(text(privacy.container))).toEqual([4, 5, 4, 4, 4, 3])
    const terms = render(<TermsPage />)
    expect(refsIn(text(terms.container)).sort((a, b) => a - b)).toEqual([10, 14])
  })

  it('resolves every reference against the page it is on', () => {
    const privacy = render(<PrivacyPage />)
    const pNums = nums(privacy.container)
    expect(pNums.size).toBe(9)
    for (const n of refsIn(text(privacy.container))) expect(pNums.has(n)).toBe(true)

    const terms = render(<TermsPage />)
    const tNums = nums(terms.container)
    expect(tNums.size).toBe(18)
    for (const n of refsIn(text(terms.container))) expect(tNums.has(n)).toBe(true)
  })
})

describe('TICKET-042 Revision 1 — the corrected statements', () => {
  // R1 rewrote twelve sentences that claimed more than the code does. The
  // thirteenth, terms 2.14, is SUPERSEDED by Revision 2 and is asserted in the
  // LAST describe of this file, not here. אורי (Reviewer) found why R1's own
  // replacement could not ship either: on a CACHE HIT in CartPage the checkout
  // path resolves the cached Grow link with zero server contact, and the pause
  // flag lives only in /api/payment/create, so on that path it is not consulted
  // — which left R1's replacement still an absolute the code does not honour.
  //
  // §3 b4 is absent from R1_PRIVACY on purpose: its 30/90 bind to
  // CLOSED_ORDER_MIN_AGE_DAYS, so it is pinned by the retention case above
  // rather than duplicated here with raw digits.
  const R1_PRIVACY = [
    'בנוסף נאסף באופן אוטומטי מידע טכני: סוג הדפדפן (user agent) נשמר יחד עם ההזמנה; מזהי הקליק הפרסומיים של Google ושל Meta (gclid, fbclid), אם הגעתם לאתר ממודעה, נשמרים בדפדפן שלכם — בעוגייה למשך 90 יום ובאחסון המקומי עד למחיקת נתוני האתר. מזהה הקליק של Google מצורף להזמנה או לפנייה, ומזהה הקליק של Meta מצורף להזמנה; וכתובת ה-IP משמשת אותנו ברגע הבקשה בלבד, להגבלת עומסים ולמניעת שימוש לרעה, ואינה נשמרת במאגר שלנו. ספקי האחסון והתשתית שלנו עשויים לרשום כתובות IP ביומני המערכת שלהם. מפרטי התשלום נשמרים אצלנו רק נתוני העסקה הדרושים לניהול ההזמנה, כגון סטטוס התשלום והסכום. באתר מוצגות גם ביקורות מ-Google, עם שם הכותב ותמונת הפרופיל כפי שהם מופיעים ב-Google. באתר אין הרשמה ואין חשבון משתמש.',
    'הדפדפן שלכם — תוכן עגלת הקניות נשמר במכשיר שלכם ללא תאריך תפוגה, וניתן למחוק אותו בריקון העגלה או במחיקת נתוני האתר בדפדפן. קובצי העיצוב עצמם מועלים לאחסון שלנו עוד לפני התשלום, וריקון העגלה אינו מוחק אותם משם',
    'Meta (Facebook/Instagram) — פיקסל הפרסום בדפדפן: צפיות בעמודים, לחיצות על וואטסאפ ועל טלפון, ורכישות. הפיקסל נטען רק לאחר אישור העוגיות, למעט בדפדפן שבו JavaScript מושבת — שם נשלחת ל-Meta צפייה בעמוד ללא תלות באישור',
    'Resend — שליחת הודעות האימייל: ללקוח — כתובת האימייל ותוכן ההודעה (פרטי ההזמנה, ובהודעת משלוח גם הכתובת); לבעלי העסק — התראות על הזמנות ועל פניות, הכוללות שם, טלפון ותוכן הפנייה',
    'שמירת מזהי הקליק של Google ושל Meta (GCLID, fbclid), לצורך דיווח המרות — בעוגייה למשך 90 יום ובאחסון המקומי של הדפדפן עד למחיקת נתוני האתר. מזהים אלה נשמרים גם ללא אישור העוגיות',
    'תגי המדידה של Google נטענים בכל ביקור, במצב שבו אחסון עוגיות הפרסום והניתוח מסומן כלא מאושר (Consent Mode); לחיצה על "אישור" בהודעת העוגיות מסמנת אותו כמאושר. פיקסל Meta ו-Google AdSense נטענים רק לאחר לחיצה על "אישור", למעט החריג לדפדפן ללא JavaScript המתואר בסעיף 4. הדיווח מהשרת ל-Meta המתואר בסעיף 4 נשלח עבור כל הזמנה ששולמה באתר, ואינו תלוי באישור העוגיות. ניתן לנהל או למחוק עוגיות דרך הגדרות הדפדפן. כדי לבטל אישור שניתן יש למחוק את נתוני האתר בדפדפן (עוגיות ואחסון מקומי). השבתת עוגיות עשויה לפגוע בחלק מפונקציות האתר.',
  ]

  // The old claims, pinned ABSENT. Each was machine-checked to occur exactly
  // once on the page before R1 and not at all after it, so none can pass
  // vacuously.
  //
  // Every pin is the claim's MINIMAL FAITHFUL SPAN: the shortest word-aligned
  // span that still asserts the false claim when read alone. Both halves of that
  // were learned from a failure here, in opposite directions. Keeping the old
  // span's edge punctuation (a «;», a trailing comma) narrows the pin to the old
  // wording, so a reintroduction ending in a period instead walks through a
  // green suite — אורי (Reviewer) caught that with a mutation. Shrinking instead
  // to the shortest string that merely still measures absent lands on «נמחקים»,
  // «הכרטיס», «ומצורפים»: each distinguishing today, none of them the claim, and
  // a bare «נמחקים» would false-fail the first legitimate «אינם נמחקים»
  // sentence. So the floor is MEASURED and the span is RULED against it;
  // badfos-qa/ticket-042/absence.mjs prints both numbers for every pin.
  //
  // Ten of R1's twelve corrections are pinned here. The other two are ruled to
  // carry NO absence pin, and the asymmetry is deliberate: old terms 2.7 is TRUE
  // and merely narrower — card details really are entered at the processor — and
  // old §4 b8 is an OMISSION, not a false sentence. Reintroducing either asserts
  // nothing wrong, so a pin there would be false-fail surface with no payoff.
  // Both are covered by PRESENCE pins on the corrected text instead.
  const R1_PRIVACY_GONE = [
    'מזהי הקליק הפרסומיים של Google ושל Meta (gclid, fbclid), אם הגעתם לאתר ממודעה, נשמרים בדפדפן שלכם למשך 90 יום ומצורפים להזמנה או לפנייה;',
    'למשך 90 יום ומצורפים להזמנה או לפנייה',
    'הדפדפן שלכם — עגלת הקניות והעיצובים שבה נשמרים במכשיר שלכם ללא תאריך תפוגה. ניתן למחוק אותם בריקון העגלה או במחיקת נתוני האתר בדפדפן',
    'למחוק אותם בריקון העגלה',
    'קובצי עיצוב — נמחקים מהאחסון בתהליך ניקוי תקופתי, לא לפני שחלפו 30 יום מאז שההזמנה הושלמה, נשלחה או בוטלה, ולא לפני שחלפו 90 יום כשמדובר בעגלה שלא שולמה. קבצים של הזמנה פתוחה אינם נמחקים',
    'נמחקים מהאחסון בתהליך ניקוי תקופתי, לא לפני שחלפו 30 יום מאז שההזמנה הושלמה, נשלחה או בוטלה, ולא לפני שחלפו 90 יום כשמדובר בעגלה שלא שולמה. קבצים של הזמנה פתוחה אינם נמחקים',
    'נטען רק לאחר אישור העוגיות:',
    'למשך 90 יום, לצורך דיווח המרות',
    'פיקסל Meta ו-Google AdSense נטענים רק לאחר לחיצה על "אישור".',
    'נטענים רק לאחר לחיצה על "אישור".',
    'ניתן לנהל או למחוק עוגיות דרך הגדרות הדפדפן, וכך גם לבטל אישור שניתן.',
    'וכך גם לבטל אישור שניתן',
  ]

  const R1_TERMS: Array<[string, string]> = [
    ['2.7', 'התשלום באתר מתבצע בכרטיס אשראי, או באמצעי תשלום אחר שמציע ספק הסליקה Grow, בעמוד תשלום מאובטח של ספק הסליקה. פרטי אמצעי התשלום מוזנים אצל ספק הסליקה בלבד, אינם עוברים דרך האתר ואינם נשמרים בו.'],
    ['2.8', 'המחיר המחייב הוא המחיר המוצג בעגלה בעת התשלום, לרבות דמי משלוח ותוספות. לפני פתיחת התשלום האתר רשאי לבדוק מחדש את סכום ההזמנה, ואם נמצאה אי-התאמה התשלום לא ייפתח.'],
    ['2.10', 'הנחות כמות וחבילות חלות כפי שהן מוצגות באתר במועד ההזמנה, ומחושבות בעגלה לפני התשלום. מבצע חל בתנאים שפורסמו בעמוד המבצע, ואם נקבע לו מועד סיום — עד למועד זה.'],
    ['5.7', 'העסק אינו מתחייב לשמור את קובצי העיצוב לאחר סיום ההזמנה. הקבצים מיועדים להימחק מהמערכת בחלוף תקופה, כמפורט במדיניות הפרטיות, ולכן מומלץ לשמור עותק של הקובץ לקראת הזמנה חוזרת.'],
  ]

  const R1_TERMS_GONE = [
    'המחיר המחייב הוא המחיר המוצג בעגלה בעת התשלום, לרבות דמי משלוח ותוספות. סכום ההזמנה נבדק מחדש בשרת לפני פתיחת התשלום, ואם נמצאה אי-התאמה התשלום לא ייפתח.',
    'מבצעים וחבילות חלים כפי שהם מוצגים באתר',
    'הקבצים נמחקים מהמערכת',
  ]

  it('carries every corrected privacy sentence', () => {
    const { container } = render(<PrivacyPage />)
    for (const s of R1_PRIVACY) expect(text(container)).toContain(s)
  })

  it('drops the privacy claims the code does not honour', () => {
    const { container } = render(<PrivacyPage />)
    for (const s of R1_PRIVACY_GONE) expect(text(container)).not.toContain(s)
  })

  it('carries every corrected terms clause word for word, under its number', () => {
    const { container } = render(<TermsPage />)
    for (const [n, s] of R1_TERMS) expect(clause(container, n)).toBe(n + ' ' + s)
  })

  it('drops the terms claims the code does not honour', () => {
    const { container } = render(<TermsPage />)
    for (const s of R1_TERMS_GONE) expect(text(container)).not.toContain(s)
  })

  // @r1-guard-helper-start — extracted verbatim by badfos-qa/ticket-042's mutation
  // probe, so that probe measures the helper that actually ships here.
  //
  // Two pins are VERB-INITIAL, because a subject-bearing pin is escapable: אורי
  // (Reviewer) got «הסכום נבדק מחדש בשרת…» past a pin beginning «סכום ההזמנה».
  // Verb-initial catches every subject — but Hebrew puts the negation particle
  // BETWEEN subject and verb, so the span is contained in its own TRUTHFUL
  // negation, «סכום ההזמנה אינו נבדק מחדש בשרת…», which these pages plausibly
  // would write: they already say «אינם נמחקים». A plain substring pin would
  // false-fail on the very correction it is meant to protect.
  //
  // So these pins assert the CLAIM rather than the substring: an occurrence
  // preceded by a negator is a truthful denial and does not count. ו/ש/כש glue
  // onto negators in Hebrew («ולא», «ואינם», «שאינו»), so the preceding token is
  // compared after those prefixes are stripped — matching whole tokens against
  // the bare list would false-fail exactly the sentences the guard exists for.
  //
  // Accepted residual, אורי's note: an adverb between negator and verb («אינו
  // בהכרח נבדק…») still reads as unnegated and would false-fail. Rare enough to
  // leave, and in a freeze suite a false-fail forces a review while a coverage
  // hole ships a lie.
  const NEGATORS = ['אינו', 'אינה', 'אינם', 'אינן', 'אין', 'לא']
  const isNegator = (tok: string) => NEGATORS.includes(tok.replace(/^(?:כש|ש|ו)+/, ''))
  const assertsUnnegated = (hay: string, span: string) => {
    for (let i = hay.indexOf(span); i !== -1; i = hay.indexOf(span, i + 1)) {
      const before = hay.slice(0, i).trimEnd()
      if (!isNegator(before.slice(before.lastIndexOf(' ') + 1))) return true
    }
    return false
  }
  // @r1-guard-helper-end

  const R1_PRIVACY_GONE_UNNEGATED = [
    'נמחקים מהאחסון בתהליך ניקוי תקופתי',
  ]

  const R1_TERMS_GONE_UNNEGATED = [
    'נבדק מחדש בשרת לפני פתיחת התשלום',
  ]

  it('drops the verb-initial privacy claim, counting unnegated occurrences only', () => {
    const { container } = render(<PrivacyPage />)
    for (const s of R1_PRIVACY_GONE_UNNEGATED) expect(assertsUnnegated(text(container), s)).toBe(false)
  })

  it('drops the verb-initial terms claim, counting unnegated occurrences only', () => {
    const { container } = render(<TermsPage />)
    for (const s of R1_TERMS_GONE_UNNEGATED) expect(assertsUnnegated(text(container), s)).toBe(false)
  })
})

describe('TICKET-042 Revision 2 — terms 2.14 promises nothing about payments', () => {
  // R2 deletes 2.14's second sentence, and the clause keeps only its first.
  //
  // Why no sentence about payments during a pause can survive: on a cache hit
  // components/cart/CartPage.tsx resolves a Grow link kept in sessionStorage as
  // `Promise.resolve({ url: cachedPaymentUrl })` — zero server contact — while
  // the pause flag is read only in app/api/payment/create/route.ts, which gates
  // the creation of NEW links. A link created before a pause therefore still
  // pays during it. What is left is a statement of what the business MAY do: it
  // promises no behaviour at all, which is exactly why the cached link — or any
  // other thing the code does during a pause — cannot falsify it.
  //
  // Both halves of the deleted promise are pinned ABSENT. Each is its claim's
  // MINIMAL FAITHFUL SPAN — read alone it still asserts the false claim — and
  // each was measured present exactly once on the terms page before this change
  // and absent after it, so neither can pass vacuously. The floors beneath them
  // are the bare words «נפתחים» (6 chars) and «מתבצעים» (7 chars): distinguishing
  // today but not the claim, so they are NOT taken.
  // badfos-qa/ticket-042/r2-shrink.mjs prints both numbers and every
  // allowed-but-not-taken shrink.
  //
  // NO negation guard here, unlike R1's two verb-initial pins: the false claim IS
  // the negation, so there is no truthful negated form for a plain substring to
  // false-fail on, and the ו-glued shape «ולא מתבצעים חיובים» — how the page
  // writes it today — contains its pin as a plain substring anyway.
  //
  // Pin 1 also blocks R1's own rejected narrowing of this clause —
  //   «בזמן השהיה לא נפתחים תשלומים חדשים דרך האתר.»
  // — which is the ruling: on the cached path that sentence is false too.
  //
  // Accepted residual, same class as R1: a future truthful meta-sentence that
  // QUOTES the old promise would false-fail. In a freeze suite a red forces a
  // review, which is the behaviour we want.
  const R2_CLAUSE = 'העסק רשאי להשהות זמנית את קבלת ההזמנות באתר.'
  const R2_GONE = [
    'לא נפתחים תשלומים',
    'לא מתבצעים חיובים',
  ]

  it('pins the new 2.14 as the whole clause', () => {
    // clause() is the <p>'s whole textContent, so toBe forbids anything appended
    // INSIDE the paragraph as well as any change to the sentence itself.
    const { container } = render(<TermsPage />)
    expect(clause(container, '2.14')).toBe('2.14 ' + R2_CLAUSE)
  })

  it('keeps 3.1 as the paragraph immediately after 2.14, so nothing can be appended', () => {
    // This is the OTHER direction of «nothing appended»: a 15th item in section 2
    // leaves 2.14 itself untouched, so the case above cannot see it.
    //
    // Two things make the assertion sound, and both were measured rather than
    // assumed. (a) Items are numbered only when a section has more than one item
    // (`{section.items.length > 1 && ...}`); terms section 3 has five, so «3.1 »
    // renders. (b) The check is on the IMMEDIATELY NEXT <p> in document order,
    // not on the next NUMBERED <p> — this page really does render unnumbered <p>s
    // (the header, the version line, the closing note), so «next numbered» would
    // let an unnumbered paragraph be slipped in between.
    //
    // Accepted residual (lead's ruling, R2 stays one clause): this covers <p>
    // elements only. A non-<p> element inserted between the two paragraphs is
    // unseen by it. Nothing in the page's `items` array can produce one — it
    // would take JSX surgery on the render block — so the spec is NOT widened.
    const { container } = render(<TermsPage />)
    const ps = Array.from(container.querySelectorAll('p')).map((p) => p.textContent ?? '')
    expect(ps.filter((t) => t.startsWith('2.14 ')).length).toBe(1)
    const i = ps.findIndex((t) => t.startsWith('2.14 '))
    expect((ps[i + 1] ?? '').slice(0, 4)).toBe('3.1 ')
  })

  it('drops both halves of the old payment promise', () => {
    const { container } = render(<TermsPage />)
    for (const s of R2_GONE) expect(text(container)).not.toContain(s)
  })
})
