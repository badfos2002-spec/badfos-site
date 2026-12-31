'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Image from 'next/image'
import Link from 'next/link'

// TICKET-069B §3 — «מה בתכנון?»: six occasions, one shirt idea each.
//
// All six panels are in the markup and five carry the `hidden` attribute. That is
// not a convenience: this section replaces EventLinksSection, and the six
// «עוד רעיונות ל…» links are the internal links to the SEO landing pages. A crawler
// reads the server HTML and does not click, so rendering only the active panel
// would silently drop five links that the site is ranked on. tests/home-occasion-guide
// pins all six in `renderToStaticMarkup`.
//
// The pictures are SIMULATIONS, not photographs of delivered orders — hence the
// «הדמיה» label in every caption. It is not decoration; do not drop it.
//
// Sizes, colours, spacing and copy come from the approved sketch
// (/Users/mac/Desktop/badfos-home-redesign/final/index.html, lines 466–584). Its
// breakpoint here is 800px, not Tailwind's md/lg — hence `min-[800px]:`.

// Injected with dangerouslySetInnerHTML, not as `<style>{OCCASION_CSS}</style>`:
// React escapes a text child, so a quote, `&` or angle bracket anywhere in this string
// would reach the browser escaped from the server and raw from the client, and React
// answers that mismatch by throwing the whole SSR tree away and re-rendering the page
// («the server HTML was replaced with client content in #document»). Measured on
// DesignGuideSection, whose `content: ""` did exactly that. This CSS happens to contain
// none of those characters today, which is precisely why the form — and not today's
// content — is what the test pins: the next edit here must not have to know.
const OCCASION_CSS = `
@keyframes oc-appear { from { opacity: .7; translate: 0 8px } }
.oc-garment { animation: oc-appear .25s ease-out }
`

/** The shirt in the sketch is purple, a colour the shop does not sell. Shift it to the
 *  burgundy it does. Kept as CSS on purpose: baking it into the .webp would change the
 *  byte count the ticket verifies the copied asset by. */
const PURPLE_FIX = { filter: 'hue-rotate(22deg)' } as const
const GARMENT_SHADOW = { filter: 'drop-shadow(3px 18px 11px #19263730)' } as const

/** Shared drawing parts. The sketch keeps `#mountains`/`#streamers`/`#cloud` inside the
 *  first two panels and `<use>`s them from the others, so panels 3–6 paint nothing once
 *  a panel is dropped. One hidden <defs> for the whole section is the same picture with
 *  no cross-panel dependency. The ids are prefixed because they are document-global
 *  once 069D puts this section on the page. */
function OccasionDefs() {
  return (
    <svg width="0" height="0" aria-hidden className="absolute" fill="none">
      <defs>
        <g id="occasion-fir" fill="currentColor">
          <path d="M2 63 14 43H7l11-17h-6L24 2l11 24h-5l10 17h-7l12 20H27v12h-6V63z" />
        </g>
        <g id="occasion-cloud" fill="white">
          <path d="M0 30c0-9 11-15 18-12C21 0 51-9 62 15c9-4 21 3 21 9 7-3 15-1 17 6Z" />
        </g>
        <path
          id="occasion-glint"
          d="M20 1Q20 19 39 20 21 21 20 39 19 19 1 20 19 19 20 1"
          fill="currentColor"
        />
        <g id="occasion-balloon">
          <path
            d="M51 121c8 34-61 66-20 103 53 41 16 55 13 92"
            stroke="#655361"
            strokeWidth="2.5"
          />
          <path
            d="M50 114C-29 57-1 2 27 2 41 2 48 12 50 18 75-32 145 33 50 114l6 8H44Z"
            fill="currentColor"
          />
          <path d="M15 40C10 31 14 22 21 19" stroke="white" strokeWidth="6" strokeLinecap="round" />
        </g>
        <g id="occasion-mountains">
          <circle cx="121" cy="123" r="76" fill="#ffbe66" />
          <use href="#occasion-cloud" transform="translate(10 117) scale(1.24)" />
          <use href="#occasion-cloud" transform="translate(419 71) scale(1.3)" />
          <use href="#occasion-cloud" transform="translate(520 168) scale(.86)" />
          <path
            d="M403 48q10-6 21 6 3-14 16-15m6 18q8-3 14 6 5-11 13-9M35 94q9-6 20 3 2-12 14-14"
            fill="none"
            stroke="#24435a"
            strokeWidth="3.3"
            strokeLinecap="round"
          />
          <path
            d="m3 355 67-98 19 7 60-93 141 200 91-143 35 16 62-86 130 191c-102 44-195 61-319 59S68 393 3 355Z"
            fill="#b0cedc"
          />
          <path
            d="m411 253 67-95 72 105-53-40-7 21-25-38-28 43 2-23Zm-315 1 53-83 60 86-45-31 3 23-23-38-21 30 1-16Z"
            fill="#fff"
          />
          <path
            d="m24 372 99-108 74 73 105-82 108 79 56-60 28 13 46-46 78 114q-188 105-594 17Z"
            fill="#76a7b8"
          />
          <path
            d="M3 378q94-99 202-31t168 5c73-54 181-46 235 26-94 65-479 97-605 0Z"
            fill="#4b8690"
          />
          <g color="#325f72">
            <use href="#occasion-fir" transform="translate(21 291) scale(1.11)" />
            <use href="#occasion-fir" transform="translate(52 278) scale(1.6)" />
            <use href="#occasion-fir" transform="translate(104 319) scale(.8)" />
            <use href="#occasion-fir" transform="translate(505 288) scale(1.15)" />
            <use href="#occasion-fir" transform="translate(530 235) scale(1.9)" />
            <use href="#occasion-fir" transform="translate(576 302) scale(.9)" />
          </g>
          <path
            d="M26 395q184-11 311-14t251-10q-53 61-293 60T26 395"
            fill="#91c2cc"
          />
          <path
            d="M57 386h62m45 16h50m265-4h49"
            stroke="white"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <path
            d="M16 405c48 28 119 21 106 45s-63-9-11-13l47-2m322 3c83 24 120-32 89-27-20 3-7 20 22 21"
            stroke="#466881"
            strokeWidth="2.5"
            strokeDasharray="6 7"
            strokeLinecap="round"
          />
        </g>
        <g id="occasion-streamers">
          <ellipse cx="308" cy="250" rx="242" ry="196" fill="#ffffff75" />
          <use href="#occasion-balloon" transform="translate(2 166) rotate(-12)" color="#ffa689" />
          <use
            href="#occasion-balloon"
            transform="translate(76 29) rotate(10) scale(.84)"
            color="#e65b90"
          />
          <use
            href="#occasion-balloon"
            transform="translate(489 89) rotate(3) scale(1.25)"
            color="#ed87a3"
          />
          <path
            d="m70 378-22 24m139-285-27-4m334-51 12-17m19 309 1 29m53-3 16 7M397 70l10-30"
            stroke="#705292"
            strokeWidth="10"
          />
          <g color="#ef9d2c">
            <use href="#occasion-glint" x="20" y="77" />
            <use href="#occasion-glint" x="480" y="282" />
            <use href="#occasion-glint" x="105" y="318" />
            <use href="#occasion-glint" x="553" y="41" />
          </g>
          <path
            d="M139 443q-32-42-1-39t-5 18q-32 2-23-22m381 40q-25-11-11-28t14 3q-4 19-36 12"
            stroke="#e15d7f"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </g>
      </defs>
    </svg>
  )
}

const ICON_PROPS = {
  viewBox: '0 0 32 32',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const

const ICONS: Record<string, ReactNode> = {
  trip: (
    <>
      <path d="m2 27 11-19 11 19Zm16-11 4-6 8 17h-6m-17-9 4 1 2-3 3 3 3-1" />
      <circle cx="23" cy="5" r="2.5" />
    </>
  ),
  bride: (
    <path d="m7 8 3-5h12l3 5-9 7Zm0 0h18m-11-5-2 5 4 7 4-7-2-5M8 13a10 10 0 1 0 16 0M10 16a7 7 0 1 0 12 0" />
  ),
  party: (
    <path d="M4 18q12-5 24 0v10H4Zm0 3q3 5 6 0 3 5 6 0 3 5 6 0 3 5 6 0M9 16v-5m7 4V9m7 7v-5M9 7V5m7 0V3m7 4V5" />
  ),
  team: (
    <>
      <circle cx="16" cy="10" r="5" />
      <path d="M7 27c0-13 18-13 18 0ZM7 8a4 4 0 0 0 0 8m-4 8q0-5 4-5m18-11a4 4 0 0 1 0 8m4 8q0-5-4-5" />
    </>
  ),
  unit: (
    <>
      <path d="M4 7q6 0 12-4 6 4 12 4 0 16-12 22Q4 23 4 7Z" />
      <path d="m16 9 2 4 4 .5-3 3 .7 4.5-3.7-2-3.7 2 .7-4.5-3-3 4-.5Z" />
    </>
  ),
  class: <path d="m2 12 14-7 14 7-14 7Zm6 4v7q8 5 16 0v-7m5-3v9" />,
}

type Scene = {
  key: string
  label: string
  /** Existing SEO landing page. Verified one-to-one against lib/seo-pages.ts. */
  slug: string
  caption: string
  background: string
  art: ReactNode
  image: { src: string; alt: string; width: number; height: number }
  /** hoodie/oversized are product photos, not shirt cut-outs: square box, contain. */
  original?: boolean
  purple?: boolean
  overlay?: ReactNode
}

const SCENES: Scene[] = [
  {
    key: 'trip',
    label: 'טיול משפחתי',
    slug: 'חולצות-משפחתיות',
    caption: 'שם המשפחה, היעד ואיור של כולכם יחד.',
    background: 'bg-[#e3f3f9]',
    art: <use href="#occasion-mountains" />,
    purple: true,
    image: {
      src: '/assets/cut-family-purple.webp',
      alt: 'חולצת בורדו עם איור של המשפחה מול ההרים',
      width: 1100,
      height: 1333,
    },
  },
  {
    key: 'bride',
    label: 'מסיבת רווקות',
    slug: 'חולצות-למסיבת-רווקות',
    caption: 'בדיחה שרק החברות של הכלה מבינות.',
    background: 'bg-[#fce7ef]',
    art: <use href="#occasion-streamers" />,
    image: {
      src: '/assets/cut-bachelorette-he.webp',
      alt: 'חולצה למסיבת רווקות עם הכיתוב היא מתחתנת אנחנו מתפרקות',
      width: 1100,
      height: 1333,
    },
  },
  {
    key: 'party',
    label: 'יום הולדת',
    slug: 'חולצות-ליום-הולדת',
    caption: 'שם הילד או הילדה ואיור של החגיגה.',
    background: 'bg-[#fff1d8]',
    art: <use href="#occasion-streamers" transform="translate(620) scale(-1 1)" />,
    image: {
      src: '/assets/cut-birthday-boy.webp',
      alt: 'חולצת יום הולדת מאוירת לעמרי',
      width: 1100,
      height: 1333,
    },
  },
  {
    key: 'team',
    label: 'צוות בעבודה',
    slug: 'הדפסת-חולצות-לעסקים',
    caption: 'הלוגו של העסק בגודל שאי אפשר לפספס.',
    background: 'bg-[#e6edf8]',
    art: (
      <>
        <circle cx="465" cy="160" r="98" fill="#ffcb67" />
        <use href="#occasion-cloud" transform="translate(30 85) scale(1.8)" />
        <use href="#occasion-cloud" transform="translate(481 157) scale(1.2)" />
        <path fill="#b3c5dc" d="M46 390V174h80v78h49v119h258V174h82v106h83v110Z" />
        <path fill="#7e9dbb" d="M22 396V240h50v58h26V194h102v175h225v-97h62v-59h57v128h71v55Z" />
        <path
          stroke="white"
          strokeWidth="15"
          strokeDasharray="12 17"
          d="M34 263h40m40-47h62m-62 36h62m319-21h35m-35 29h35M29 321h80m-80 37h80m388-25h38m-38 27h88"
        />
        <path
          stroke="#4d6682"
          strokeWidth="5"
          strokeLinecap="round"
          d="M10 397h600M66 417h125m267-2h99"
        />
      </>
    ),
    image: {
      src: '/assets/cut-business.webp',
      alt: 'הלוגו שלנו על חולצה שחורה',
      width: 760,
      height: 921,
    },
  },
  {
    key: 'unit',
    label: 'חיילים ויחידות',
    slug: 'חולצות-לחיילים',
    caption: 'סמל שעיצבתם במיוחד לצוות שלכם.',
    background: 'bg-[#e8efde]',
    art: <use href="#occasion-mountains" transform="translate(620) scale(-1 1)" />,
    original: true,
    image: {
      src: '/assets/hoodie.webp',
      alt: 'קפוצ׳ון בורדו עם איור כנפיים וכוכב',
      width: 400,
      height: 331,
    },
    overlay: (
      <svg
        aria-hidden
        viewBox="0 0 200 100"
        fill="#f7e6b8"
        className="absolute left-[33%] top-[33%] w-[34%]"
      >
        <path d="m100 8 8 22 24 1-19 15 6 24-19-14-19 14 6-24-19-15 24-1Z" />
        <path
          id="occasion-wing"
          d="M1 19Q31 27 56 26L70 38Q5 40 1 19m15 22Q39 46 75 44L73 54Q29 58 16 41m20 18 36 2-2 8Q47 67 36 59"
        />
        <use href="#occasion-wing" transform="translate(200) scale(-1 1)" />
        <path d="m70 79 30 10 30-10-30 17Z" />
      </svg>
    ),
  },
  {
    key: 'class',
    label: 'סוף שנת לימודים',
    slug: 'חולצות-לסוף-שנה',
    caption: 'משפט שכולם בכיתה חיכו להגיד.',
    background: 'bg-[#f2ebfc]',
    art: <use href="#occasion-streamers" />,
    original: true,
    image: {
      src: '/assets/oversized.webp',
      alt: 'טי־שירט בצבע שמנת עם איור כובע בוגרים והכיתוב סוף סוף',
      width: 400,
      height: 400,
    },
    overlay: (
      <svg
        aria-hidden
        viewBox="0 0 220 155"
        fill="#273858"
        className="absolute left-[30%] top-[25%] w-[40%]"
      >
        <g transform="rotate(-12 110 60)">
          <path d="m42 39 68-29 68 29-68 29zM68 57v28q42 24 84 0V57l-42 18Z" />
          <path
            d="M110 39l59 8v34m-6 8 6-10 6 10"
            stroke="#bc4a27"
            strokeWidth="6"
            fill="none"
          />
          <path
            d="m31 47-14-3m10 18-13 3m175-32 14-7m-10 24 13-2"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="5"
          />
        </g>
        <text x="110" y="138" textAnchor="middle" fontSize="44" fontWeight="900">
          סוף סוף!
        </text>
      </svg>
    ),
  },
]

/** The garment box is 68% of the stage: ~257px at 390, ~411px from 1180 up. */
const GARMENT_SIZES = '(min-width: 1180px) 420px, (min-width: 800px) 34vw, 66vw'

export default function OccasionPickerSection() {
  const [active, setActive] = useState(0)
  // Only the default garment is fetched with the page; the other five stay `lazy` and
  // would therefore load on the CLICK that reveals them — a visible blank box. Flipping
  // them to `eager` once the section nears the viewport loads them while the reader is
  // still choosing, which is why the IntersectionObserver is here and not an effect that
  // fires on mount: on mount it would fetch six images during the initial page load,
  // which is exactly what the ticket's «only the default loads at first» forbids.
  const [warm, setWarm] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (warm) return
    const el = sectionRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    // No rootMargin on purpose. The section sits directly under a hero that fills the
    // viewport, so ANY bottom margin makes it intersect while the page is still loading
    // and all six images are fetched up front — measured at 390×844 with rootMargin
    // '200px': six /_next/image requests before a single scroll.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setWarm(true)
        observer.disconnect()
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [warm])

  const scene = SCENES[active]

  return (
    <section
      ref={sectionRef}
      dir="rtl"
      data-scene={scene.key}
      aria-labelledby="occasion-title"
      className={`overflow-clip text-[#1e293b] transition-colors duration-300 ${scene.background}`}
    >
      <style dangerouslySetInnerHTML={{ __html: OCCASION_CSS }} />
      <OccasionDefs />
      <div className="mx-auto grid w-[calc(100%-32px)] max-w-[510px] grid-cols-[minmax(0,1fr)] gap-3.5 pb-8 pt-11 min-[700px]:w-[calc(100%-64px)] min-[800px]:max-w-[1120px] min-[800px]:grid-cols-[44%_54%] min-[800px]:items-center min-[800px]:gap-[2%] min-[800px]:pb-[54px] min-[800px]:pt-12">
        <div className="text-center min-[800px]:text-start">
          <h2
            id="occasion-title"
            className="text-[clamp(38px,10vw,50px)] font-black leading-[1.12] tracking-[-0.02em] [text-wrap:balance] min-[800px]:text-[clamp(48px,5.5vw,72px)]"
          >
            מה בתכנון?
          </h2>
          <p className="mt-1.5 text-[18px] min-[800px]:text-[clamp(20px,2vw,25px)]">
            בחרו אירוע וקבלו רעיון לחולצה.
          </p>
          <div
            role="group"
            aria-label="בחירת אירוע"
            className="mt-5 grid grid-cols-2 gap-2.5 min-[800px]:mt-8 min-[800px]:gap-3.5"
          >
            {SCENES.map((option, index) => {
              const pressed = index === active
              return (
                <button
                  key={option.key}
                  type="button"
                  data-choice={option.key}
                  aria-pressed={pressed}
                  onClick={() => setActive(index)}
                  className={`flex min-h-[52px] items-center justify-start gap-2 rounded-[13px] border border-[#485d7538] px-[11px] py-2 text-start text-[clamp(15px,4vw,18px)] font-bold leading-[1.2] min-[800px]:min-h-[clamp(59px,5.5vw,75px)] min-[800px]:gap-[clamp(8px,1vw,16px)] min-[800px]:rounded-2xl min-[800px]:px-[clamp(10px,1.55vw,20px)] min-[800px]:py-2.5 min-[800px]:text-[clamp(16px,1.6vw,20px)] ${
                    pressed
                      ? 'bg-[#1e293b] text-white'
                      : 'bg-white text-[#1e293b] hover:border-[#1e293b]'
                  }`}
                >
                  <svg
                    {...ICON_PROPS}
                    className={`h-6 w-6 min-[800px]:aspect-square min-[800px]:h-auto min-[800px]:w-[clamp(26px,2.7vw,34px)] ${
                      pressed ? 'text-[#ffc32e]' : ''
                    }`}
                  >
                    {ICONS[option.key]}
                  </svg>
                  {option.label}
                </button>
              )
            })}
          </div>
        </div>

        <div aria-live="polite" className="-mx-[10px] min-[800px]:mx-0">
          {SCENES.map((panel, index) => (
            <figure
              key={panel.key}
              data-panel={panel.key}
              hidden={index !== active}
              className="relative"
            >
              <svg viewBox="0 0 620 480" fill="none" aria-hidden className="h-auto w-full">
                {panel.art}
              </svg>
              <div
                style={GARMENT_SHADOW}
                className={`oc-garment absolute top-0 ${
                  panel.original
                    ? 'left-[14.5%] w-[71%] translate-y-[1%]'
                    : 'left-[16%] w-[68%] -translate-y-[6%]'
                } -rotate-6`}
              >
                <Image
                  src={panel.image.src}
                  alt={panel.image.alt}
                  width={panel.image.width}
                  height={panel.image.height}
                  sizes={GARMENT_SIZES}
                  loading={index === active || warm ? 'eager' : 'lazy'}
                  style={panel.purple ? PURPLE_FIX : undefined}
                  className={`w-full ${
                    panel.original ? 'aspect-square object-contain' : 'aspect-[1100/1333]'
                  }`}
                />
                {panel.overlay}
              </div>
              <figcaption className="mx-auto mt-[5px] w-[calc(100%-16px)] text-center text-[16px] font-medium leading-[1.45] text-[#263c53] [text-wrap:balance] min-[800px]:text-[clamp(16px,1.65vw,20px)]">
                <span className="me-[9px] inline-block border-e border-[#65788b] pe-[9px] text-[.87em] font-bold">
                  הדמיה
                </span>
                {panel.caption}
              </figcaption>
              <div className="text-center">
                <Link
                  href={`/${panel.slug}`}
                  className="inline-flex min-h-[44px] items-center justify-center font-bold text-[#8f5300] underline underline-offset-[5px] hover:text-[#3b2600]"
                >
                  {`עוד רעיונות ל${panel.label}`}
                </Link>
              </div>
            </figure>
          ))}
        </div>
      </div>
    </section>
  )
}
