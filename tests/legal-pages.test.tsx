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
    const expected = 'קובצי עיצוב — נמחקים מהאחסון בתהליך ניקוי תקופתי, לא לפני שחלפו {{D30}} יום מאז שההזמנה הושלמה, נשלחה או בוטלה, ולא לפני שחלפו {{D90}} יום כשמדובר בעגלה שלא שולמה. קבצים של הזמנה פתוחה אינם נמחקים'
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
    expect(refsIn(text(privacy.container))).toEqual([4, 5, 4, 4, 3])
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
