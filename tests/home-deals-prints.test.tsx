import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { expectOptimized, useProjectImageConfig } from './helpers/next-image-config'
import { dealPath } from '@/lib/deals'
import type { Deal } from '@/lib/types'

// TICKET-069C — שני האזורים החדשים של דף הבית: §5 «המבצעים שלנו עכשיו» (הבלוק
// הצהוב, רכיב שרת שמקבל את המבצעים כ-prop) ו-§6 «מהדפוס שלנו» (פס אלכסוני +
// <dialog>). הרכיבים האלה עוד לא מחוברים ל-/ — 069D מחליף שם.
//
// על ה-<dialog>: jsdom 29.1.1 מביא HTMLDialogElement עם `open` בלבד —
// showModal ו-close אינם פונקציות (נמדד בעץ הזה). הרכיב משתמש ב-showModal()
// בכוונה, כי זה מה שנותן בדפדפן top-layer, מלכודת פוקוס ו-Esc בחינם; ויתור
// עליו לטובת ניהול `open` ביד היה מוריד נגישות בשביל נוחות בדיקה. לכן כאן
// מוחלפים שני המתודות ב-STUB, והבדיקות מוכיחות אך ורק מה שהמטפל עושה:
// ה-iframe נטען בלחיצה ומוסר בסגירה. **Esc סוגר ומחזיר פוקוס אינו נבדק כאן** —
// את זה הדפדפן עושה ו-jsdom לא מממש; הראיה לכך היא בפלייווייט.

// vi.hoisted, not a plain const: HomePrintsSection reaches @/lib/db through a dynamic
// import, but a component that ever imports it STATICALLY makes the factory below run
// before a plain const is initialized, and the suite dies with «Cannot access
// 'getDocument' before initialization» — `Tests no tests`, which proves nothing either
// way. Measured here while killing the §5 «no Firestore read» claim: with a plain const
// that claim had no detector at all, because the mutation could not even be collected.
const h = vi.hoisted(() => ({
  getDocument: vi.fn<(collection: string, id: string) => Promise<Record<string, string> | null>>(),
}))
const getDocument = h.getDocument
vi.mock('@/lib/db', () => ({ getDocument: h.getDocument }))

import HomeDealsSection from '@/components/home/HomeDealsSection'
import HomePrintsSection from '@/components/home/HomePrintsSection'

useProjectImageConfig()

// הכתובת שבטיקט, כמחרוזת מפורשת: אם הרכיב ישנה את ברירת המחדל שלו, הבדיקה תיפול.
const DEFAULT_VIDEO =
  'https://www.youtube.com/embed/ZBnLtKpF3l8?start=64&autoplay=1&mute=1&loop=1&playlist=ZBnLtKpF3l8'
const DEFAULT_POSTER = '/assets/video-poster.webp'

function d(i: number, extra: Partial<Deal> = {}): Deal {
  return {
    id: `d${i}`,
    slug: `deal-${i}`,
    title: `מבצע ${i}`,
    shortText: `שורה א ${i}`,
    priceText: `₪${30 + i}`,
    imageSquare: `/images/deals/${i}-square.jpg`,
    isActive: true,
    sortOrder: i,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  }
}

const ALL_DEALS = /לכל המבצעים/

/** שתי הבדיקות הסטטיות: `duration-[…]`/`delay-[…]` לא מתקמפלים ברפו הזה, ואין GSAP באזורים החדשים. */
const source = (name: string) => readFileSync(join(__dirname, '..', 'components', 'home', `${name}.tsx`), 'utf8')

afterEach(() => cleanup())

describe('§5 HomeDealsSection', () => {
  it('בלי מבצע חי האזור כולו לא מרונדר — לא כותרת ולא מסגרת ריקה', () => {
    const { container } = render(<HomeDealsSection deals={[]} />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText('המבצעים שלנו עכשיו')).not.toBeInTheDocument()
  })

  it('מבצע אחד: data-count="1", יש «לפרטי המבצע» ואין «לכל המבצעים»', () => {
    render(<HomeDealsSection deals={[d(1)]} />)
    expect(screen.getByTestId('home-deals')).toHaveAttribute('data-count', '1')
    expect(screen.getAllByTestId('home-deal')).toHaveLength(1)
    expect(screen.getByRole('link', { name: /לפרטי המבצע/ })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: ALL_DEALS })).not.toBeInTheDocument()
    expect(screen.queryByText('לכל המבצעים')).not.toBeInTheDocument()
  })

  it('שני מבצעים: «לכל המבצעים» קיים פעם אחת ומצביע ל-/deals, ו-data-count="2"', () => {
    render(<HomeDealsSection deals={[d(1), d(2)]} />)
    expect(screen.getByTestId('home-deals')).toHaveAttribute('data-count', '2')
    const all = screen.getAllByRole('link', { name: ALL_DEALS })
    expect(all).toHaveLength(1)
    expect(all[0]).toHaveAttribute('href', '/deals')
  })

  it('עד 3 מבצעים: הרביעי לא מוצג ו-data-count="3"', () => {
    render(<HomeDealsSection deals={[d(1), d(2), d(3), d(4)]} />)
    expect(screen.getAllByTestId('home-deal')).toHaveLength(3)
    expect(screen.getByTestId('home-deals')).toHaveAttribute('data-count', '3')
    expect(screen.queryByText('מבצע 4')).not.toBeInTheDocument()
  })

  it('כל קישור בכרטיס שווה ל-dealPath(slug) — גם לסלאג עברי עם תו שמור', () => {
    const slug = 'מבצע-חורף&קיץ'
    render(<HomeDealsSection deals={[d(1, { slug })]} />)
    const card = screen.getByTestId('home-deal')
    const links = Array.from(card.querySelectorAll('a'))
    expect(links.length).toBeGreaterThan(0)
    // dealPath מקודד; נתיב שנבנה ביד (`/deals/${slug}`) ייתן href אחר ויפיל את זה.
    links.forEach((a) => expect(a).toHaveAttribute('href', dealPath(slug)))
    expect(dealPath(slug)).not.toBe(`/deals/${slug}`)
    links.forEach((a) => expect(a.getAttribute('href')).not.toBe(`/deals/${slug}`))
  })

  it('shortText שומר שורות: גם בטקסט וגם בעיצוב', () => {
    const shortText = 'שורה ראשונה\nשורה שנייה\nשורה שלישית'
    render(<HomeDealsSection deals={[d(1, { shortText })]} />)
    const p = screen.getByTestId('home-deal-text')
    // getByText מכווץ רווחים, ולכן ההשוואה היא על textContent הגולמי.
    expect(p.textContent).toBe(shortText)
    expect(p.textContent).toContain('\n')
    expect(p.className).toContain('whitespace-pre-line')
  })

  it('priceText מוצג כשהוא קיים ואינו מרונדר כשאין', () => {
    const { rerender } = render(<HomeDealsSection deals={[d(1, { priceText: '₪35 למטר' })]} />)
    expect(screen.getByTestId('home-deal-price')).toHaveTextContent('₪35 למטר')
    rerender(<HomeDealsSection deals={[d(1, { priceText: undefined })]} />)
    expect(screen.queryByTestId('home-deal-price')).not.toBeInTheDocument()
  })

  it('מבצע עם תמונה ריבועית: ריבועי בכל רוחב, דרך האופטימייזר', () => {
    render(<HomeDealsSection deals={[d(1, { imageSquare: '/images/deals/s.jpg', imageDesktop: '/images/deals/wide.jpg' })]} />)
    const img = screen.getByTestId('home-deal').querySelector('picture img')
    expectOptimized(img, 'src', '/images/deals/s.jpg')
    const box = img!.closest('div')!
    expect(box.className).toContain('aspect-square')
    expect(box.className).not.toContain('aspect-[16/10]')
    expect(box.className).not.toContain('aspect-[4/5]')
  })

  // הכרעת הליד: `imageSquare` אינו חובה (lib/types.ts:448, והטופס מאתחל ל-''), ולתמונת
  // מבצע יש טקסט. לכן האילוץ הקשיח «אסור לחתוך» גובר על הרך «ריבועי בכל רוחב»: מבצע בלי
  // תמונה ריבועית מקבל את הצורה הטבעית שלו ולא נדחס לריבוע חותך.
  it('מבצע בלי תמונה ריבועית לא נדחס לתיבה ריבועית חותכת', () => {
    render(
      <HomeDealsSection
        deals={[d(1, { imageSquare: undefined, imageMobile: '/images/deals/m.jpg', imageDesktop: '/images/deals/wide.jpg' })]}
      />
    )
    const img = screen.getByTestId('home-deal').querySelector('picture img')!
    expectOptimized(img, 'src', '/images/deals/m.jpg')
    const box = img.closest('div')!
    expect(box.className).not.toContain('aspect-square')
    expect(box.className).toContain('aspect-[4/5]')
    expect(box.className).toContain('md:aspect-[16/10]')
  })

  // סקירת איתן: ההערה בקוד מבטיחה שהתמונה מוסתרת מהקורא ומסדר הטאב (כמו בסקיצה),
  // ולא הייתה בדיקה — מחיקת שני האטריבוטים השאירה את הסוויטה ירוקה.
  it('קישור התמונה מוסתר מהקורא ומסדר הטאב, וקישור הפרטים לא', () => {
    render(<HomeDealsSection deals={[d(1)]} />)
    const pic = screen.getByTestId('home-deal').querySelector('picture')!.closest('a')!
    expect(pic).toHaveAttribute('aria-hidden', 'true')
    expect(pic).toHaveAttribute('tabindex', '-1')
    const details = screen.getByRole('link', { name: /לפרטי המבצע/ })
    expect(details).not.toHaveAttribute('aria-hidden')
    expect(details).not.toHaveAttribute('tabindex')
  })

  // סקיצה שורה 275: `margin: 8px 0 0` לפס · שורה 279: בשני מבצעים `margin: 0`.
  // שתי המחלקות יחד הן התנגשות שהסדר בגיליון מכריע, ולכן `mt-2` פשוט לא נפלט לזוג.
  it('בשני מבצעים אין מרווח עליון לפס בדסקטופ, ובשלושה יש', () => {
    render(<HomeDealsSection deals={[d(1), d(2)]} />)
    expect(screen.getByTestId('home-deals-list').className).not.toContain('min-[800px]:mt-2')
    cleanup()
    render(<HomeDealsSection deals={[d(1), d(2), d(3)]} />)
    expect(screen.getByTestId('home-deals-list').className).toContain('min-[800px]:mt-2')
  })

  // בפס, `.copy` הוא flex-column והכיתוב מיושר להתחלה; גלולה ממורכזת בתוכו נראית תלושה.
  it('גלולת המחיר מיושרת להתחלה ואינה ממורכזת', () => {
    render(<HomeDealsSection deals={[d(1), d(2)]} />)
    const pill = screen.getAllByTestId('home-deal-price')[0]
    expect(pill.className).toContain('self-start')
    expect(pill.className).not.toContain('self-center')
  })

  it('לפס המבצעים אין סרגל גלילה בשום רוחב', () => {
    for (const deals of [[d(1)], [d(1), d(2)], [d(1), d(2), d(3)]]) {
      cleanup()
      render(<HomeDealsSection deals={deals} />)
      const list = screen.getByTestId('home-deals-list')
      expect(list.className).toContain('[scrollbar-width:none]')
      expect(list.className).toContain('[&::-webkit-scrollbar]:hidden')
    }
  })

  it('בלי GSAP ובלי duration/delay שרירותיים', () => {
    const src = source('HomeDealsSection')
    expect(src).not.toMatch(/from '@?gsap/)
    expect(src).not.toMatch(/\b(duration|delay)-\[/)
  })

  // ── שתי טענות שעברו לכאן מ-tests/home-deals-section (TICKET-069D §4) ──
  // הקובץ ההוא בדק את NewDealsSection, שנמחק בהרכבה. רוב טענותיו כבר נעולות כאן
  // (עד 3, dealPath, מחיר, נפילת תמונה, אזור ריק); שתי אלה לא היו, ולכן הן נוסעות.

  it('כותרת המבצע מרונדרת — ולא רק «הרביעי לא מוצג»', () => {
    render(<HomeDealsSection deals={[d(1), d(2)]} />)
    // «עד 3 מבצעים» שולל את מבצע 4; זו הטענה החיובית המשלימה, שרכיב שהפסיק
    // לרנדר כותרות בכלל היה עובר בלעדיה.
    expect(screen.getByRole('heading', { name: 'מבצע 1' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'מבצע 2' })).toBeInTheDocument()
  })

  it('רכיב שרת שניזון מ-prop: אין fetch ואין קריאת Firestore', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      render(<HomeDealsSection deals={[d(1), d(2), d(3)]} />)
      expect(screen.getAllByTestId('home-deal')).toHaveLength(3)
      // הטענה המקורית מ-home-deals-section: המבצעים נקראים פעם אחת ב-app/page.tsx,
      // והאזור עצמו אינו פונה לרשת ואינו קורא את settings/deals. getDocument הוא
      // ה-mock של @/lib/db שבראש הקובץ — §6 משתמש בו, §5 אסור לו.
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(getDocument).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('§6 HomePrintsSection', () => {
  let showModal: ReturnType<typeof vi.fn>
  let close: ReturnType<typeof vi.fn>

  beforeAll(() => {
    showModal = vi.fn(function (this: HTMLDialogElement) {
      this.open = true
    })
    close = vi.fn(function (this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    })
    Object.assign(HTMLDialogElement.prototype, { showModal, close })
  })
  afterAll(() => {
    const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>
    delete proto.showModal
    delete proto.close
  })

  beforeEach(() => {
    getDocument.mockReset()
    showModal.mockClear()
    close.mockClear()
  })

  const videoButton = () => screen.getByRole('button', { name: /סרטון ההדפסה/ })
  const poster = () => videoButton().querySelector('img')!

  /** פירוק ה-src לטוקנים ולא חיפוש תת-מחרוזת. `toContain('rel=0')` היה עובר גם על
   *  `correl=0`, ו-`not.toContain('start')` גם על `autostart` — זה בדיוק הכשל של 069C,
   *  שם טענה על גובה עברה כי המחרוזת הופיעה במחלקת הרוחב. `getAll` ולא `get`, כדי
   *  שפרמטר כפול (`rel=1&rel=0`) ייראה כאן ולא יתחבא מאחורי «הראשון מנצח». */
  function srcParts(el: Element | null) {
    const u = new URL(el!.getAttribute('src')!)
    return {
      origin: u.origin,
      pathname: u.pathname,
      params: Object.fromEntries(u.searchParams.entries()),
      rels: u.searchParams.getAll('rel'),
      starts: u.searchParams.getAll('start'),
    }
  }

  async function mount(settings: Record<string, string> | null) {
    getDocument.mockResolvedValue(settings)
    const view = render(<HomePrintsSection />)
    await waitFor(() => expect(getDocument).toHaveBeenCalled())
    return view
  }

  it('קורא את ההגדרות פעם אחת מ-settings/homepage', async () => {
    await mount({ why_videoUrl: DEFAULT_VIDEO })
    expect(getDocument).toHaveBeenCalledTimes(1)
    expect(getDocument).toHaveBeenCalledWith('settings', 'homepage')
  })

  it('ה-iframe נטען רק בלחיצה, עם הכתובת מהאדמין, ומוסר בסגירה', async () => {
    const custom = 'https://www.youtube.com/embed/AbCdEf12345?start=5&autoplay=1&mute=1'
    const { container } = await mount({ why_videoUrl: custom })

    expect(container.querySelectorAll('iframe')).toHaveLength(0)

    fireEvent.click(videoButton())
    const frames = container.querySelectorAll('iframe')
    expect(frames).toHaveLength(1)
    // ההכרעה שנבדקת כאן לא השתנתה — הכתובת מגיעה מההגדרות ולא מהקוד — אבל מאז 069E
    // ה-src נגזר מהכתובת השמורה ואינו זהה לה, ולכן הטענה נבדקת על המזהה.
    const fromAdmin = srcParts(frames[0])
    expect(fromAdmin.pathname).toBe('/embed/AbCdEf12345')
    expect(fromAdmin.pathname).not.toBe('/embed/ZBnLtKpF3l8')
    expect(showModal).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'סגירה' }))
    expect(close).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('iframe')).toHaveLength(0)
  })

  it('כתובת שונה מברירת המחדל ⇒ הפוסטר הוא תמונת YouTube של אותו מזהה', async () => {
    await mount({ why_videoUrl: 'https://www.youtube.com/embed/AbCdEf12345?start=5' })
    await waitFor(() =>
      expect(poster()).toHaveAttribute('src', 'https://img.youtube.com/vi/AbCdEf12345/hqdefault.jpg')
    )
    expect(poster().getAttribute('src')).not.toContain('video-poster')
  })

  it('כתובת השווה לברירת המחדל ⇒ הפוסטר הוא video-poster.webp', async () => {
    await mount({ why_videoUrl: DEFAULT_VIDEO })
    await waitFor(() => expect(poster()).toHaveAttribute('src', DEFAULT_POSTER))
    expect(poster().getAttribute('src')).not.toContain('img.youtube.com')
  })

  it('בלי הגדרות כלל ⇒ ברירת המחדל: הפוסטר המקומי וכתובת ברירת המחדל ב-iframe', async () => {
    const { container } = await mount(null)
    expect(poster()).toHaveAttribute('src', DEFAULT_POSTER)
    fireEvent.click(videoButton())
    // הייתה כאן השוואה ל-DEFAULT_VIDEO המלאה; מאז 069E ה-src נגזר, והטענה «ברירת המחדל
    // היא שמגיעה ל-iframe» נבדקת על המזהה. הגזירה עצמה נבדקת בבדיקה הייעודית שמתחתיה.
    expect(srcParts(container.querySelector('iframe')).pathname).toBe('/embed/ZBnLtKpF3l8')
  })

  it('ברירת המחדל: start מוסר, rel=0 נוסף פעם אחת, ושאר הפרמטרים נשמרים', async () => {
    const { container } = await mount(null)
    fireEvent.click(videoButton())
    const s = srcParts(container.querySelector('iframe'))
    expect(s.origin).toBe('https://www.youtube.com')
    expect(s.pathname).toBe('/embed/ZBnLtKpF3l8')
    // `start=64` על סרטון באורך 64.8 שניות: נמדד בדפדפן על ca92c91 שהנגן מקבל ~0.3 שניות
    // ואז `loop=1` מחזיר אותו ל-0 (390: 64.5 → 64.75 → 0.05), ובדסקטופ נתקע על
    // readyState=0 ב-3/3 ריצות. כלומר הפרמטר לא השיג את מטרתו גם כשלא נתקע.
    expect(s.starts).toEqual([])
    expect(s.rels).toEqual(['0'])
    expect(s.params).toEqual({ autoplay: '1', mute: '1', loop: '1', playlist: 'ZBnLtKpF3l8', rel: '0' })
  })

  it('מזהה זהה לברירת המחדל אך מחרוזת שונה ⇒ הפוסטר המקומי, לא img.youtube.com', async () => {
    // הפיקסצ'ר שמבחין בין «שוויון מחרוזות» ל«שוויון מזהה»: אותו סרטון בדיוק, כתובת שאינה
    // זהה בייט-בבייט. תחת השוואת מחרוזות זה נופל ל-img.youtube.com — דומיין שאינו
    // ב-remotePatterns, כלומר פוסטר שבור. כתובת זהה-בייט עוברת גם בלי התיקון ולכן אינה ראיה.
    await mount({ why_videoUrl: 'https://www.youtube.com/embed/ZBnLtKpF3l8?autoplay=1&mute=1&loop=1&playlist=ZBnLtKpF3l8' })
    await waitFor(() => expect(poster()).toHaveAttribute('src', DEFAULT_POSTER))
    expect(poster().getAttribute('src')).not.toContain('img.youtube.com')
  })

  it('סרטון אחר: הפוסטר שלו, start מוסר, rel=0, וכל שאר הפרמטרים נשמרים', async () => {
    const { container } = await mount({ why_videoUrl: 'https://www.youtube.com/embed/AbCdEf12345?start=5&end=30&autoplay=1' })
    await waitFor(() =>
      expect(poster()).toHaveAttribute('src', 'https://img.youtube.com/vi/AbCdEf12345/hqdefault.jpg')
    )
    fireEvent.click(videoButton())
    const s = srcParts(container.querySelector('iframe'))
    expect(s.pathname).toBe('/embed/AbCdEf12345')
    expect(s.starts).toEqual([])
    // `end=30` אינו פרמטר שהרכיב מכיר — הוא כאן כדי לנעול «כל השאר נשמר» ולא רק השלושה המוכרים.
    expect(s.params).toEqual({ end: '30', autoplay: '1', rel: '0' })
  })

  it('rel=1 שמור מוחלף ב-rel=0 יחיד ולא מצטרף אליו', async () => {
    const { container } = await mount({ why_videoUrl: 'https://www.youtube.com/embed/ZBnLtKpF3l8?rel=1&mute=1' })
    fireEvent.click(videoButton())
    expect(srcParts(container.querySelector('iframe')).rels).toEqual(['0'])
  })

  it('ה-dialog נושא data-lenis-prevent', async () => {
    // מה שנבדק כאן הוא נוכחות המאפיין בלבד. ההתנהגות עצמה אינה ניתנת לבדיקה ב-jsdom:
    // Lenis לא רץ כאן, ואין top-layer. הראיה להתנהגות נמדדה בפלייווייט על ca92c91 —
    // גלגלת מעל הרקע ומעל הכיתוב הזיזה את הדף 600px, ועם המאפיין 0, וכשהוסר חזרה ל-600.
    // (גלגלת מעל ה-iframe עצמו מראה 0 גם בלי המאפיין — אירוע מעל מסגרת חוצת-מקור אינו
    // מגיע ל-Lenis של ההורה — ולכן אותה עמדה אינה גלאי ולא נספרת כראיה.)
    const { container } = await mount(null)
    expect(container.querySelector('dialog')).toHaveAttribute('data-lenis-prevent')
  })

  it('לחיצה על תמונה פותחת תצוגה מוגדלת עם אותו כיתוב, ובלי iframe', async () => {
    const { container } = await mount(null)
    const photo = screen.getByRole('button', { name: /הדפס כיתוב לבן על גב חולצה שחורה/ })
    fireEvent.click(photo)
    const dialog = container.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(container.querySelectorAll('iframe')).toHaveLength(0)
    const big = within(dialog as HTMLElement).getByRole('img')
    expect(big).toHaveAttribute('alt', 'הדפס כיתוב לבן על גב חולצה שחורה')
    expect(dialog.querySelector('p')).toHaveTextContent('הדפס כיתוב לבן על גב חולצה שחורה')
  })

  it('שתי תמונות הפס עוברות באופטימייזר, בלי priority', async () => {
    await mount(null)
    const back = screen.getByRole('button', { name: /גב חולצה שחורה/ }).querySelector('img')!
    const gray = screen.getByRole('button', { name: /חולצה אפורה/ }).querySelector('img')!
    expectOptimized(back, 'src', '/assets/work-back.webp')
    expectOptimized(gray, 'src', '/assets/work-greatest.webp')
    for (const img of [back, gray]) {
      expect(img).toHaveAttribute('loading', 'lazy')
      expect(img).not.toHaveAttribute('fetchpriority', 'high')
      expect(img.getAttribute('sizes')).toBeTruthy()
    }
    // סקירת איתן: גם הפוסטר — הוא `<img>` רגיל ולכן lazy הוא כתיבה מפורשת שלנו
    expect(poster()).toHaveAttribute('loading', 'lazy')
    expect(poster()).not.toHaveAttribute('fetchpriority', 'high')
  })

  // סקירת איתן (חוסם): הרכיב מסנן `startsWith('https://www.youtube.com/')` לפני שהוא
  // מזין את ה-iframe. בלי אותו שער, ערך שרירותי ב-settings/homepage — שנערך באדמין —
  // נכנס ישר ל-iframe ולפוסטר, בניגוד ל-HTTPS-בלבד שב-CLAUDE.md §1 ו-§4. השער הזה הוא
  // נסיגת האבטחה שנתפסה בסקירה של 069C ותוקנה לפני המיזוג; הבדיקה הזו היא מה ששומר עליו.
  it('כתובת שאינה https של יוטיוב נדחית: ברירת המחדל ב-iframe והפוסטר המקומי', async () => {
    const rejected = [
      'http://example.com/embed/x', // איתן
      'https://evil.example/embed/x', // איתן
      'http://www.youtube.com/embed/x', // אותו דומיין, סכימה לא בטוחה
    ]
    for (const bad of rejected) {
      cleanup()
      getDocument.mockReset()
      const { container } = await mount({ why_videoUrl: bad })
      expect(poster()).toHaveAttribute('src', DEFAULT_POSTER)
      fireEvent.click(videoButton())
      const frame = container.querySelector('iframe')!
      // הטענה לא השתנתה — ערך שנדחה בשער אינו מגיע ל-iframe — רק צורת הבדיקה, כי
      // מאז 069E ה-src נגזר. חשוב שהנפילה כאן תהיה על הטענה: `new URL` על ברירת המחדל
      // לעולם לא זורק, ולכן מוטציית «הסרת השער» מגיעה עד ההשוואה.
      const rejectedSrc = srcParts(frame)
      expect(rejectedSrc.pathname).toBe('/embed/ZBnLtKpF3l8')
      expect(rejectedSrc.pathname).not.toBe('/embed/x')
      fireEvent.click(screen.getByRole('button', { name: 'סגירה' }))
    }
  })

  // ORCH מדד מול הסקיצה: הסרטון עומד (הפוסטר 720×1280, והאזור שקדם לפס הזה בדף הבית
  // הציג אותו במסגרת עומדת), ולכן 16:9 נותן רצועה צרה עם שחור מהצדדים ב-390. המסגרת היא 9:16 שנכנסת
  // במסך: גובה עד 80dvh, והרוחב נגזר מהיחס ולא יותר מ-92vw. **אין זיהוי יחס** — הכתובת
  // ניתנת לעריכה באדמין, וסרטון רוחבי עתידי יוצג במסגרת עומדת. כך גם היום.
  it('מסגרת הסרטון עומדת ומוגבלת למסך, ולא 16:9', async () => {
    const { container } = await mount(null)
    fireEvent.click(videoButton())
    const frame = container.querySelector('iframe')!
    expect(frame.className).not.toContain('aspect-video')
    // סקירת איתן: `toContain('80dvh')` על המחרוזת כולה שורד הסרה של תקרת הגובה, כי
    // `80dvh` נשאר בתוך מחלקת הרוחב. הטענה נבדקת על **טוקנים שלמים**, כל אחד בנפרד.
    const classes = frame.className.split(/\s+/)
    expect(classes).toContain('h-[min(80dvh,calc(92vw*16/9))]')
    expect(classes).toContain('w-[calc(min(80dvh,calc(92vw*16/9))*9/16)]')
  })

  // הסקיצה סוגרת גם בלחיצה על הרקע (שורות 803–805: `e.target === viewer`).
  it('לחיצה על הרקע סוגרת ומסירה את ה-iframe; לחיצה בתוך התיבה לא', async () => {
    const { container } = await mount(null)
    const dialog = container.querySelector('dialog')!
    fireEvent.click(videoButton())
    expect(container.querySelectorAll('iframe')).toHaveLength(1)

    fireEvent.click(dialog.querySelector('p')!) // בתוך התיבה — לא סוגר
    expect(close).not.toHaveBeenCalled()
    expect(container.querySelectorAll('iframe')).toHaveLength(1)

    fireEvent.click(dialog) // ה-target הוא ה-dialog עצמו = הרקע
    expect(close).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('iframe')).toHaveLength(0)
  })

  it('גלילת הדף ננעלת כשהתצוגה פתוחה וחוזרת בסגירה', async () => {
    await mount(null)
    expect(document.documentElement.style.overflow).toBe('')
    fireEvent.click(videoButton())
    expect(document.documentElement.style.overflow).toBe('hidden')
    fireEvent.click(screen.getByRole('button', { name: 'סגירה' }))
    expect(document.documentElement.style.overflow).toBe('')
  })

  it('בלי GSAP ובלי duration/delay שרירותיים', () => {
    const src = source('HomePrintsSection')
    expect(src).not.toMatch(/from '@?gsap/)
    expect(src).not.toMatch(/\b(duration|delay)-\[/)
  })
})
