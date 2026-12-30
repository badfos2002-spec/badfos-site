import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import PrivacyPage from '@/app/privacy/page'

// TICKET-040 §8. The ticket says: add the server-side report only if the page
// enumerates what is shared. §4 does enumerate, and exhaustively — «אנו מעבירים
// מידע חלקי אך ורק לספקים הבאים» — so after this ticket, in which the SERVER
// hands Meta hashed email / phone / name for every paid order, the list is
// factually false without this bullet. §5 (cookies) already covers the Pixel;
// it does not cover a server-to-server report of a paid order.

const BULLET =
  'Meta (Facebook/Instagram) — דיווח מהשרת על הזמנה ששולמה למטרת מדידת פרסום ולשיפור התאמת המודעות, בהתאם למדיניות הפרטיות של Meta: סכום ההזמנה, מזהי העוגייה הפרסומיים של מטא, נתוני דפדפן טכניים (user agent), ופרטי הלקוח (אימייל, טלפון ושם) מגובבים חד-כיווני ולא בטקסט גלוי'

describe('privacy policy — the server-side report to Meta is disclosed', () => {
  it('renders the bullet on the page', () => {
    render(<PrivacyPage />)
    expect(screen.getByText(BULLET)).toBeInTheDocument()
  })

  it('names hashing, so the page does not imply plain-text identifiers', () => {
    render(<PrivacyPage />)
    const text = document.body.textContent ?? ''
    expect(text).toContain('מגובבים חד-כיווני')
  })

  it('sits in §4 «למי המידע נמסר», not in §5 «עוגיות»', () => {
    const src = readFileSync(join(__dirname, '..', 'app', 'privacy', 'page.tsx'), 'utf8')
    const start = src.indexOf('4. למי המידע נמסר')
    const end = src.indexOf('5. עוגיות')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(src.slice(start, end)).toContain(BULLET)
  })

  // The payload has FOUR kinds of content and the bullet must name all four,
  // or the exhaustive list is still incomplete. The user agent is the one that
  // travels UNHASHED (Meta requires client_user_agent in the clear), so it is
  // the least defensible thing to leave unnamed. דניאל (Reviewer) caught this.
  it('names the user agent, which is sent unhashed', () => {
    render(<PrivacyPage />)
    expect(document.body.textContent ?? '').toContain('נתוני דפדפן טכניים (user agent)')
  })

  // TICKET-042 dropped the «אך ורק לספקים הבאים» assertion from this
  // case: the new §4 intro no longer claims the list is exhaustive, because the
  // page now also names Make, Google, ManyChat, Resend, Replicate, Telegram and
  // OpenAI, and the claim was unbackable for Google and Meta. The two recipients
  // this case was written for stay pinned. The removed phrase is now asserted
  // ABSENT, three cases below.
  it('leaves the existing recipients in place', () => {
    render(<PrivacyPage />)
    const text = document.body.textContent ?? ''
    expect(text).toContain('חברת המשלוחים')
    expect(text).toContain('ספק התשלום (Grow Payment)')
  })

  // TICKET-041. The user added «ad matching, under Meta own privacy policy» to
  // the Meta bullet. The placement is part of the ticket: the run attaches after
  // the purpose clause and BEFORE the colon, so the phrase is pinned with its colon.
  it('names ad matching under Meta own privacy policy, before the colon', () => {
    render(<PrivacyPage />)
    expect(document.body.textContent ?? '').toContain(
      'למטרת מדידת פרסום ולשיפור התאמת המודעות, בהתאם למדיניות הפרטיות של Meta:'
    )
  })

  // TICKET-042 supersedes the TICKET-041 freeze on these two sentences: the user
  // listed the old closing promise as an open problem, so both the intro and the
  // closing are rewritten here. They stay pinned in the SOURCE with their
  // delimiters, so appending a clause inside either string, or rewording it,
  // still fails here. The Meta bullet above is untouched, byte for byte.
  const section4 = () => {
    const src = readFileSync(join(__dirname, '..', 'app', 'privacy', 'page.tsx'), 'utf8')
    return src.slice(src.indexOf('4. למי המידע נמסר'), src.indexOf('5. עוגיות'))
  }

  it('keeps the new §4 intro sentence word for word', () => {
    expect(section4()).toContain(
      'content: \'אנו לא מוכרים ולא משכירים את המידע האישי שלכם לצדדים שלישיים. אנו מעבירים מידע לספקי השירות הבאים, לכל אחד בהיקף הדרוש לתפקידו:\','
    )
  })

  it('keeps the new §4 closing sentence word for word', () => {
    expect(section4()).toContain(
      'extra: \'ספקים אלו מעבדים את המידע כדי לספק לנו את השירות, בכפוף לתנאים ולמדיניות הפרטיות של כל אחד מהם. Google ו-Meta משתמשות במידע שמגיע אליהן גם במסגרת מערכות הפרסום שלהן, בהתאם למדיניות הפרטיות שלהן.\','
    )
  })

  // The three promises the page can no longer make: an exhaustive recipient
  // list, "service only", and "may not use it for anything else" — none of
  // which the business can back for Google and Meta.
  it('drops the blanket promises from the page', () => {
    render(<PrivacyPage />)
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('אך ורק לספקים הבאים')
    expect(text).not.toContain('לצורך מתן השירות בלבד')
    expect(text).not.toContain('אינם רשאים להשתמש במידע למטרות אחרות')
  })
})
