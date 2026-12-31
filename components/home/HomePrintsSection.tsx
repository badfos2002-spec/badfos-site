'use client'

import { useEffect, useRef, useState } from 'react'
import Image from 'next/image'

/**
 * §6 «מהדפוס שלנו» — פס אלכסוני של שתי תמונות וסרטון (TICKET-069C).
 * לחיצה פותחת `<dialog>` מודאלי: תמונה גדולה, או הסרטון עצמו.
 *
 * למה `showModal()` ולא ניהול `open` ביד: רק המודאל הנייטיב נותן top-layer,
 * מלכודת פוקוס, Esc והחזרת פוקוס לאלמנט הפותח — בחינם ובלי קוד. jsdom 29 לא
 * מממש את showModal, ולכן בדיקת ה-vitest מחליפה אותו ב-stub ומוכיחה רק את
 * המטפל (iframe נטען בלחיצה ומוסר בסגירה); Esc והפוקוס נבדקים בפלייווייט.
 *
 * נקודת השבירה 800px ולא `md`(768) — זו הנקודה בסקיצה.
 */

/** ברירת המחדל: מה שמוצג כשאין כתובת ב-settings/homepage, או כשהיא נדחית בשער שלמטה. */
const DEFAULT_VIDEO_URL =
  'https://www.youtube.com/embed/ZBnLtKpF3l8?start=64&autoplay=1&mute=1&loop=1&playlist=ZBnLtKpF3l8'
/** המזהה של ברירת המחדל. הפוסטר המקומי נבחר לפיו ולא לפי שוויון מחרוזות: אותו סרטון
 *  יכול להגיע מ-settings/homepage בכתובת שאינה זהה בייט-בבייט (פרמטר שהוסר, סדר אחר),
 *  ואז השוואת מחרוזות הייתה מפילה אותו ל-img.youtube.com — דומיין שאינו ב-remotePatterns
 *  שב-next.config.js, כלומר פוסטר שבור. */
const DEFAULT_VIDEO_ID = 'ZBnLtKpF3l8'
/** תמונת הפתיחה של הסרטון המקורי. מזהה אחר = סרטון אחר, ואז הפוסטר הזה כבר לא מתאים לו. */
const DEFAULT_POSTER = '/assets/video-poster.webp'

/**
 * ה-src של ה-iframe נגזר מהכתובת **אחרי** שהיא עברה את השער שבתוך הרכיב, ולכן הגזירה
 * חלה גם על ברירת המחדל וגם על ערך שמור ב-settings/homepage — תיקון של DEFAULT_VIDEO_URL
 * לבדו לא היה מספיק, כי הערך השמור הוא כנראה אותה כתובת עם `start=64`.
 *
 * `start` מוסר: נמדד בדפדפן על ca92c91 שהסרטון באורך 64.8 שניות ו-`start=64` נותן לנגן
 * ~0.3 שניות לפני ש-`loop=1` מחזיר אותו לאפס (390: 64.5 → 64.75 → 0.05), ובדסקטופ הוא
 * נתקע על readyState=0 ב-3/3 ריצות. כלומר הפרמטר לא הראה את השנייה ה-64 לאף אחד גם
 * כשלא נתקע — הוא רק סיכן את הטעינה.
 *
 * `rel=0` נכפה: מאז 2018 הוא **מגביל** את ההמלצות בסוף הסרטון לאותו ערוץ ואינו מבטל
 * אותן. הכוונה כאן היא שלא יופיעו המלצות מערוצים זרים, לא «בלי המלצות».
 *
 * כל שאר הפרמטרים נשמרים כפי שהם — autoplay, mute, loop, playlist וכל מה שייערך באדמין
 * בעתיד. `set` ולא `append`, כדי ש-`rel=1` שמור יוחלף ולא יצטרף.
 */
function toEmbedSrc(url: string) {
  const u = new URL(url)
  u.searchParams.delete('start')
  u.searchParams.set('rel', '0')
  return u.toString()
}

const ICON = {
  zoom: 'M9 4H4v5m11-5h5v5m0 6v5h-5M4 15v5h5',
  play: 'M6 3v18l15-9z',
  close: 'm5 5 14 14M5 19 19 5',
}

const PHOTOS = {
  back: { src: '/assets/work-back.webp', alt: 'הדפס כיתוב לבן על גב חולצה שחורה', width: 768, height: 1024 },
  greatest: { src: '/assets/work-greatest.webp', alt: 'איור לבן מפורט על חולצה אפורה', width: 800, height: 898 },
}

type Photo = (typeof PHOTOS)[keyof typeof PHOTOS]
type View = { kind: 'photo'; photo: Photo } | { kind: 'video' }

const BADGE = 'grid place-items-center rounded-full group-hover:bg-[#ffc32e] group-hover:text-[#1e293b]'
/** המסגרת פנימה: `clip-path` חותך כל outline חיצוני, ואז הפוקוס פשוט נעלם (שורה 74 בסקיצה). */
const FOCUS =
  'focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[5px] focus-visible:outline-[#ffc32e] focus-visible:shadow-[inset_0_0_0_7px_#1e293b]'
const PHOTO_BUTTON = `group absolute block overflow-hidden bg-[#101827] ${FOCUS}`
const IMG = 'object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.04]'

export default function HomePrintsSection() {
  const [videoUrl, setVideoUrl] = useState(DEFAULT_VIDEO_URL)
  const [view, setView] = useState<View | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    import('@/lib/db').then(({ getDocument }) => {
      getDocument<Record<string, string>>('settings', 'homepage')
        .then((data) => {
          // שער כתובת הסרטון — אל תסירו אותו. מ-settings/homepage מתקבלות אך ורק
          // כתובות שמתחילות ב-https://www.youtube.com/ ; כל ערך אחר (http://, דומיין
          // אחר, כתובת ריקה) נדחה והמסגרת נשארת על ברירת המחדל. הערך הזה נערך באדמין
          // ומגיע ישירות ל-src של ה-iframe, ולכן בלי התנאי הזה ערך שרירותי מ-Firestore
          // נכנס לדף — הפרה של HTTPS-בלבד שב-CLAUDE.md §1 ו-§4. התנאי יושב לפני
          // setVideoUrl, ולכן הוא מגן בבת אחת גם על ה-iframe וגם על הפוסטר, שנגזר
          // מאותה מחרוזת; אין ולידציה שנייה על הפוסטר.
          if (data?.why_videoUrl?.startsWith('https://www.youtube.com/')) setVideoUrl(data.why_videoUrl)
        })
        .catch(() => {})
    })
  }, [])

  // נעילת גלילת הדף כל עוד התצוגה פתוחה (`html:has(.viewer[open])` בסקיצה).
  useEffect(() => {
    if (!view) return
    const html = document.documentElement
    const previous = html.style.overflow
    html.style.overflow = 'hidden'
    return () => {
      html.style.overflow = previous
    }
  }, [view])

  function open(next: View) {
    setView(next)
    dialogRef.current?.showModal()
  }

  const videoId = videoUrl.match(/embed\/([^?]+)/)?.[1] || DEFAULT_VIDEO_ID
  const videoPoster = videoId === DEFAULT_VIDEO_ID ? DEFAULT_POSTER : `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
  const embedSrc = toEmbedSrc(videoUrl)

  return (
    <>
      <section
        id="prints"
        aria-labelledby="prints-title"
        className="relative isolate mx-auto h-[min(148vw,780px)] max-w-[1920px] min-[800px]:h-[clamp(378px,36vw,610px)]"
      >
        <h2
          id="prints-title"
          className="pointer-events-none absolute bottom-[calc(42%+21px)] right-[18px] z-[1] text-[clamp(34px,8vw,50px)] font-black leading-[1.12] tracking-[-0.02em] text-white min-[800px]:bottom-8 min-[800px]:right-[3.3%] min-[800px]:text-[clamp(36px,3.65vw,62px)]"
        >
          מהדפוס שלנו
        </h2>

        <button
          type="button"
          onClick={() => open({ kind: 'photo', photo: PHOTOS.back })}
          aria-haspopup="dialog"
          aria-label={`הגדלה של ${PHOTOS.back.alt}`}
          className={`${PHOTO_BUTTON} right-0 top-0 h-[calc(58%-5px)] w-full after:absolute after:inset-x-0 after:bottom-0 after:top-1/2 after:bg-[linear-gradient(transparent,#080f1ed9_76%)] after:content-[''] min-[800px]:h-full min-[800px]:w-[calc(40%-6px)] min-[800px]:[clip-path:polygon(15.2%_0,100%_0,100%_100%,0_100%)]`}
        >
          <Image
            src={PHOTOS.back.src}
            alt={PHOTOS.back.alt}
            fill
            sizes="(max-width: 799px) 100vw, 40vw"
            className={`${IMG} [object-position:50%_36%] min-[800px]:[object-position:33%_40%]`}
          />
          <span className={`${BADGE} absolute bottom-[18px] left-[18px] z-[1] h-[42px] w-[42px] bg-[#0e1828bf] text-white min-[800px]:bottom-[34px] min-[800px]:left-[10%]`}>
            <svg viewBox="0 0 24 24" className="h-[19px] w-[19px] fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]" aria-hidden="true">
              <path d={ICON.zoom} />
            </svg>
          </span>
        </button>

        <button
          type="button"
          onClick={() => open({ kind: 'photo', photo: PHOTOS.greatest })}
          aria-haspopup="dialog"
          aria-label={`הגדלה של ${PHOTOS.greatest.alt}`}
          className={`${PHOTO_BUTTON} bottom-0 right-0 h-[42%] w-[calc(61%-5px)] [clip-path:polygon(12%_0,100%_0,100%_100%,0_100%)] min-[800px]:left-[calc(27%+6px)] min-[800px]:right-auto min-[800px]:h-full min-[800px]:w-[calc(39%-6px)] min-[800px]:[clip-path:polygon(15.6%_0,100%_0,84.4%_100%,0_100%)]`}
        >
          <Image
            src={PHOTOS.greatest.src}
            alt={PHOTOS.greatest.alt}
            fill
            sizes="(max-width: 799px) 61vw, 39vw"
            className={`${IMG} [object-position:48%_45%]`}
          />
          <span className={`${BADGE} absolute bottom-[18px] left-[18px] z-[1] h-[42px] w-[42px] bg-[#0e1828bf] text-white min-[800px]:bottom-[34px] min-[800px]:left-[10%]`}>
            <svg viewBox="0 0 24 24" className="h-[19px] w-[19px] fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]" aria-hidden="true">
              <path d={ICON.zoom} />
            </svg>
          </span>
        </button>

        <button
          type="button"
          onClick={() => open({ kind: 'video' })}
          aria-haspopup="dialog"
          aria-label="תצוגה מקדימה של סרטון ההדפסה"
          className={`${PHOTO_BUTTON} bottom-0 left-0 h-[42%] w-[46%] [clip-path:polygon(0_0,100%_0,84.8%_100%,0_100%)] min-[800px]:h-full min-[800px]:w-[33%] min-[800px]:[clip-path:polygon(0_0,100%_0,81.8%_100%,0_100%)]`}
        >
          {/* תמונה רגילה ולא next/image, בכוונה: הכתובת דינמית, ו-`img.youtube.com` אינו
              ב-remotePatterns שב-next.config.js (שם רק firebasestorage.googleapis.com
              ו-*.googleusercontent.com) — האופטימייזר היה זורק עליה. הוספת דומיין
              ל-remotePatterns היא החלטה של הבעלים, לא של הרכיב הזה. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={videoPoster}
            alt="הדפס קוברה מתוך סרטון ההדפסה"
            loading="lazy"
            decoding="async"
            className={`absolute inset-0 h-full w-full ${IMG} [object-position:50%_62%] min-[800px]:[object-position:50%_40%]`}
          />
          <span className={`${BADGE} absolute inset-0 right-[7%] m-auto h-[clamp(54px,5vw,80px)] w-[clamp(54px,5vw,80px)] bg-white text-[#1e293b] shadow-[0_2px_12px_#0004]`}>
            <svg viewBox="0 0 24 24" className="h-[42%] w-[42%] fill-current stroke-none" aria-hidden="true">
              <path d={ICON.play} />
            </svg>
          </span>
        </button>
      </section>

      <dialog
        ref={dialogRef}
        // Lenis גולל את הדף מאחורי המודאל בדסקטופ: הוא אינו מסתמך על גלילה נייטיבית,
        // ולכן `html{overflow:hidden}` שלמעלה — שכן נדרש ונשאר — אינו עוצר אותו. המאפיין
        // הזה הוא ממשק של lenis 1.3.23: הוא בודק את composedPath של האירוע עד rootElement
        // (html) ומדלג כשהוא מוצא אותו. נמדד: בלעדיו גלגלת מעל הרקע ומעל הכיתוב מזיזה
        // את הדף 600px, איתו 0, ובהסרה חוזר ל-600. **לא לפתור ע"י שינוי SmoothScrollProvider**
        // — הוא משותף לכל הדף, וזו הייתה התקלה של 069D.
        data-lenis-prevent
        onClose={() => setView(null)}
        // לחיצה על הרקע סוגרת (סקיצה 803–805). ברקע של מודאל נייטיב ה-target הוא
        // ה-dialog עצמו, ולכן לחיצה בתוך התיבה לא מגיעה לכאן.
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current.close()
        }}
        aria-labelledby="prints-caption"
        className="max-h-[94dvh] w-fit max-w-[min(92vw,780px)] rounded-2xl border-0 bg-[#121b2c] p-0 text-white backdrop:bg-[#0a1223d9]"
      >
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="סגירה"
          className="absolute right-[10px] top-[10px] z-[1] grid h-[46px] w-[46px] place-items-center rounded-full bg-white text-[#1e293b]"
        >
          <svg viewBox="0 0 24 24" className="h-[22px] w-[22px] fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]" aria-hidden="true">
            <path d={ICON.close} />
          </svg>
        </button>

        {view?.kind === 'video' ? (
          <iframe
            src={embedSrc}
            title="סרטון ההדפסה"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            // הסרטון עומד (הפוסטר 720×1280). המסגרת 9:16 ונכנסת במסך: הגובה עד 80dvh,
            // והרוחב נגזר ממנו ולא עובר 92vw. אין כאן זיהוי יחס בכוונה — הכתובת נערכת
            // באדמין, וסרטון רוחבי עתידי יוצג במסגרת עומדת, כמו שקורה היום.
            className="h-[min(80dvh,calc(92vw*16/9))] w-[calc(min(80dvh,calc(92vw*16/9))*9/16)]"
          />
        ) : (
          view && (
            <Image
              src={view.photo.src}
              alt={view.photo.alt}
              width={view.photo.width}
              height={view.photo.height}
              sizes="min(92vw, 780px)"
              className="mx-auto max-h-[74dvh] w-auto object-contain"
            />
          )
        )}

        <p id="prints-caption" className="mx-auto max-w-[440px] px-[18px] py-3.5 text-center text-base">
          {view ? (view.kind === 'video' ? 'סרטון ההדפסה' : view.photo.alt) : ''}
        </p>
      </dialog>
    </>
  )
}
