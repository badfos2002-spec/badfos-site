import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, within } from '@testing-library/react'
import type { ReactNode } from 'react'

// TICKET-065 — זמן אספקה לאזורי יהודה ושומרון: עד 12 ימי עסקים.
// המשפט נכנס בשלושה מקומות: §9 בתקנון, תשובת המשלוח ב-/faq,
// ואותה תשובה במחרוזת ה-JSON-LD שב-app/faq/layout.tsx.
//
// למה הטענה על ה-FAQ היא על ה*ראש* המשותף ולא על כל התשובה:
// שתי התשובות נבדלות בכוונה מאז ומתמיד — page.tsx נושאת משפטי
// קישור לעמודי ה-SEO (גם בתשובות 1 ו-5) שה-JSON-LD אינו כולל.
// לכן נועלים את הקטע עד «ניתן גם», שהוא בדיוק הקטע שהמשפט החדש
// נכנס אליו, וחייב להישאר זהה בית-בית בשני הקבצים.
// אל תחליף את זה בהשוואת שתי שורות מקור זו לזו: ב-layout.tsx זו
// מחרוזת אחת, ב-page.tsx זה JSX הפרוס על כמה שורות — ו-JSX מכווץ
// רווחים ושורות חדשות ברנדר. ההשוואה היא בין טקסט מרונדר למחרוזת,
// אחרי נרמול רווחים.
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

import FAQPage from '@/app/faq/page'
import FaqLayout from '@/app/faq/layout'
import TermsPage from '@/app/terms/page'

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

const SHIPPING_Q = 'כמה זמן לוקח למשלוח להגיע?'
/** כל מה שלפני «ניתן גם» — חייב להיות זהה ב-page.tsx וב-JSON-LD. */
const EXPECTED_HEAD =
  'זמן המשלוח הוא 3-7 ימי עסקים לכל הארץ. לאזורי יהודה ושומרון עד 12 ימי עסקים.'
const FAQ_SENTENCE = 'לאזורי יהודה ושומרון עד 12 ימי עסקים.'
const TERMS_SENTENCE =
  'באזורי יהודה ושומרון זמן האספקה המשוער הינו עד 12 ימי עסקים ממועד תחילת הייצור.'

afterEach(cleanup)

/** הטקסט המרונדר של תשובת המשלוח ב-/faq — הפסקה של אותה שאלה בלבד. */
function faqAnswerText(): string {
  const { container } = render(<FAQPage />)
  const heading = within(container).getByRole('heading', { name: SHIPPING_Q })
  const card = heading.closest('button')?.parentElement
  expect(card, 'לא נמצא הכרטיס של שאלת המשלוח').toBeTruthy()
  const answer = card!.querySelector('p')
  expect(answer, 'לא נמצאה פסקת התשובה של שאלת המשלוח').toBeTruthy()
  return norm(answer!.textContent)
}

/** אותה תשובה כפי שהיא יוצאת ב-JSON-LD של app/faq/layout.tsx. */
function jsonLdAnswerText(): string {
  const { container } = render(<FaqLayout>{null}</FaqLayout>)
  const script = container.querySelector('script[type="application/ld+json"]')
  expect(script, 'לא נמצא בלוק ה-JSON-LD ב-faq/layout').toBeTruthy()
  const data = JSON.parse(script!.textContent || '{}')
  const entry = (data.mainEntity as { name: string; acceptedAnswer: { text: string } }[]).find(
    (e) => e.name === SHIPPING_Q
  )
  expect(entry, 'שאלת המשלוח חסרה ב-JSON-LD').toBeTruthy()
  return norm(entry!.acceptedAnswer.text)
}

/** הפסקאות של סעיף בתקנון, לפי הכותרת, מנורמלות ולפי הסדר. */
function termsSectionItems(container: HTMLElement, title: string): string[] {
  const heading = within(container).getByRole('heading', { name: title })
  const card = heading.parentElement
  expect(card, `לא נמצא הכרטיס של «${title}»`).toBeTruthy()
  return Array.from(card!.querySelectorAll('p')).map((p) => norm(p.textContent))
}

describe('תקנון §9 — זמן אספקה לאזורי יהודה ושומרון', () => {
  it('המשפט החדש יושב בתוך 9.2 עצמו, מיד אחרי משפט 7 ימי העסקים', () => {
    const { container } = render(<TermsPage />)
    const items = termsSectionItems(container, '9. משלוחים ואספקה')
    expect(items[1]).toBe(
      `9.2 זמן האספקה המשוער הינו עד 7 ימי עסקים ממועד תחילת הייצור. ${TERMS_SENTENCE}`
    )
  })

  it('המספור בתוך §9 לא זז — 9.3 ו-9.4 הם מה שהיו', () => {
    // המשתמש אסר לשנות מספור של סעיף כלשהו, וזו הסיבה שהמשפט נכנס
    // *לתוך* 9.2 ולא כאיבר חדש במערך. המספרים מחושבים ברנדר
    // (`${index + 1}.${i + 1}`) ולכן אינם נראים בדיף כלל: איבר חדש
    // היה דוחף כאן את 9.3–9.5 ל-9.4–9.6 בשקט מוחלט.
    const { container } = render(<TermsPage />)
    const items = termsSectionItems(container, '9. משלוחים ואספקה')
    expect(items[2]).toBe('9.3 מניין ימי האספקה מתחיל לאחר: • אישור סקיצה סופי • קבלת תשלום מלא')
    expect(items[3]).toBe('9.4 זמני האספקה הינם משוערים בלבד ואינם מהווים התחייבות קשיחה.')
  })

  it('«7 ימי עסקים» של ההחזר הכספי ב-§12 לא נגע — זה החזר, לא משלוח', () => {
    const { container } = render(<TermsPage />)
    const items = termsSectionItems(container, '12. ביטול הזמנה על ידי העסק')
    expect(items[1]).toBe('12.2 במקרה כזה יינתן ללקוח החזר כספי מלא תוך 7 ימי עסקים.')
  })
})

describe('תקנון — מה שאסור שיזוז', () => {
  it('14.3 נשאר סעיף ההסכמה להודעות תפעוליות (מצוטט ב-lib/locker-notify.ts)', () => {
    const { container } = render(<TermsPage />)
    const clause = Array.from(container.querySelectorAll('p'))
      .map((p) => norm(p.textContent))
      .find((t) => t.startsWith('14.3 '))
    expect(clause, 'לא נמצא סעיף 14.3 בתקנון').toBeTruthy()
    expect(clause).toContain('הודעות תפעוליות')
  })

  it('שורת הגרסה זהה בית-בית', () => {
    // השוואה מול הטקסט ה*מרונדר*: במקור כתוב `תשמ&quot;א-1981` (ישות
    // HTML) וברנדר זה תו גרשיים אמיתי. יש `תשמ"א-1981` שני בגוף
    // התקנון (סעיף 1.7) — הסינון לפי «גרסה מעודכנת» מבודד את שורת
    // הגרסה בלבד ואינו נוגע בו.
    const { container } = render(<TermsPage />)
    const lines = Array.from(container.querySelectorAll('p'))
      .map((p) => norm(p.textContent))
      .filter((t) => t.startsWith('גרסה מעודכנת'))
    expect(lines).toEqual(['גרסה מעודכנת | יוני 2026 | תואמת חוק הגנת הצרכן, תשמ"א-1981'])
  })
})

describe('/faq — תשובת המשלוח בשני הקבצים', () => {
  it('המשפט החדש מופיע פעם אחת בכל אחד מהם', () => {
    for (const [where, text] of [
      ['page.tsx', faqAnswerText()],
      ['layout.tsx (JSON-LD)', jsonLdAnswerText()],
    ] as const) {
      expect(text.split(FAQ_SENTENCE).length - 1, `מופעי המשפט ב-${where}`).toBe(1)
    }
  })

  it('הראש המשותף — עד «ניתן גם» — זהה בשני הקבצים ובמקום הנכון', () => {
    const page = faqAnswerText()
    const ld = jsonLdAnswerText()
    for (const [where, text] of [
      ['page.tsx', page],
      ['layout.tsx (JSON-LD)', ld],
    ] as const) {
      expect(text.indexOf('ניתן גם'), `«ניתן גם» חסר ב-${where}`).toBeGreaterThan(-1)
    }
    const head = (t: string) => t.slice(0, t.indexOf('ניתן גם')).trim()
    expect(head(page)).toBe(head(ld))
    expect(head(ld)).toBe(EXPECTED_HEAD)
  })
})
