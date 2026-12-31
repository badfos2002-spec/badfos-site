import Link from 'next/link'

// TICKET-069B §4 — «מעצבים לבד בכמה דקות»: three ink drawings on warm paper and one
// button to the designer. Deliberately a SERVER component with no state: nothing here
// reacts to anything, so shipping it as a client component would add JS to the home page
// for a static block.
//
// Sizes, colours, spacing and copy come from the approved sketch
// (/Users/mac/Desktop/badfos-home-redesign/final/index.html, lines 586–636). Its
// breakpoint here is 820px, not Tailwind's md/lg — hence `min-[820px]:`.
//
// The sketch links to https://badfos.co.il/designer; CLAUDE.md §5 wants the internal
// path, so this is `/designer` through next/link.

// The dashed arc between steps is the sketch's `.steps li::after`. Tailwind can express
// it only as a pile of `after:` arbitrary variants, and it is three declarations, so it
// lives here — the same local-<style> pattern as ProductRiver.tsx. Not global CSS:
// app/globals.css is shared with the other tickets in this round.
//
// It is injected with dangerouslySetInnerHTML, NOT as `<style>{GUIDE_CSS}</style>`, and
// that is not a style preference: React escapes a text child, so `content: ""` reaches
// the browser as `content: &quot;&quot;` from the server and as a raw quote from the
// client. Measured on this file: «Text content did not match» followed by «the server
// HTML was replaced with client content in #document» — React threw the whole SSR tree
// away and re-rendered the page on the client. ProductRiver gets away with a text child
// only because its CSS happens to contain no quote, & or angle bracket.
const GUIDE_CSS = `
@media (min-width: 820px) {
  .dg-step:not(:first-child)::after {
    content: "";
    position: absolute;
    right: -30%;
    width: 43%;
    height: 40px;
    top: 56px;
    border-top: 2px dashed #a79060;
    border-radius: 50%;
    transform: rotate(8deg);
  }
  .dg-step:last-child::after { transform: rotate(173deg); top: 69px }
}
`

const DRAWING_CLASS =
  'w-full max-w-[200px] fill-none stroke-[#1e293b] stroke-[3.6] [stroke-linecap:round] [stroke-linejoin:round] min-[820px]:mx-auto min-[820px]:mb-[18px]'

const STEPS = [
  {
    title: 'בוחרים מוצר וצבע',
    text: <>טי־שירט, קפוצ׳ון, כובע או תיק.</>,
    drawing: (
      <svg viewBox="0 0 200 158" aria-hidden className={DRAWING_CLASS}>
        <path
          fill="#ffedbd"
          stroke="none"
          d="M45 129C-21 78 64 11 120 22c65 13 87 109 10 117-29 3-62 6-85-10"
        />
        <g transform="rotate(-8 92 80)">
          <path d="m44 108 1-35-14 6-14-31 39-18h39l38 18-13 30-15-6v50H44z" fill="#fff" />
          <path d="M44 70V56m61 16V56M55 31q21 41 41 0M62 31q14 27 27 0M44 113h61" fill="none" />
          <path d="M29 44l12 30m82-30-11 29" strokeDasharray="4 5" strokeWidth="2" />
        </g>
        <g transform="rotate(10 135 113)">
          <rect x="80" y="95" width="106" height="42" rx="21" fill="#fff" />
          <circle cx="102" cy="116" r="11" fill="#ffc32e" />
          <circle cx="133" cy="116" r="11" fill="#90bdcf" />
          <circle cx="164" cy="116" r="11" fill="#1e293b" />
        </g>
        <path d="m135 24 5-13m5 20 15-10m-8 19 12-1" />
      </svg>
    ),
  },
  {
    title: 'מעלים את העיצוב',
    text: (
      <>
        מסובבים את המוצר <span className="whitespace-nowrap">בתלת־ממד</span> ורואים את ההדפס{' '}
        <span className="whitespace-nowrap">
          ב־<bdi dir="ltr">360°</bdi>.
        </span>
      </>
    ),
    drawing: (
      <svg viewBox="0 0 200 158" aria-hidden className={DRAWING_CLASS}>
        <path
          fill="#ffedbd"
          stroke="none"
          d="M32 118C0 72 34 8 104 13c74 6 101 103 40 121-40 12-98 4-112-16"
        />
        <rect x="49" y="26" width="102" height="87" rx="3" fill="white" />
        <circle cx="100" cy="61" r="17" fill="#ffc32e" />
        <path d="m100 37v-5m24 29h6m-54 0h-6m12-17-5-5m41 5 5-5" />
        <path fill="#a6ced7" d="m61 99 31-29 12 11 15-18 18 36z" />
        <path fill="#fff" d="M43 20h12v12H43zm102 0h12v12h-12zM43 107h12v12H43z" />
        <path d="M32 94c-57 47 145 55 149 14q1-9-16-16m4-4-5 4 2 10" />
        <path d="m123 81 13 44 8-12 13 14 10-10-14-13 13-7z" fill="#ffc32e" />
      </svg>
    ),
  },
  {
    title: 'בוחרים מידות וכמויות',
    text: <>מזמינים עם משלוח עד הבית או איסוף מראשון לציון.</>,
    drawing: (
      <svg viewBox="0 0 200 158" aria-hidden className={DRAWING_CLASS}>
        <path
          fill="#ffedbd"
          stroke="none"
          d="M34 116C-7 70 55 23 88 17c51-10 106 30 87 85-16 46-111 47-141 14"
        />
        <path fill="#fff" d="m32 65 45-36 91 24-43 37z" />
        <path fill="#fff" d="m32 65 89 24v56l-89-23z" />
        <path fill="#ffc32e" d="m121 89 47-36v55l-47 37z" />
        <path fill="#ffc32e" d="M67 74l44-36 21 5-46 36v24l-19-5z" />
        <path d="m44 104 14 4m-14 4 28 8" />
        <circle cx="145" cy="40" r="26" fill="#fff" />
        <path d="m133 40 9 9 16-18" strokeWidth="5" />
        <path d="M27 51 13 40m29-2-6-15m21 4v-9" />
      </svg>
    ),
  },
]

export default function DesignGuideSection() {
  return (
    <section
      dir="rtl"
      aria-labelledby="guide-title"
      className="bg-[#fff9eb] py-12 text-center text-[#1e293b] min-[820px]:py-[78px]"
    >
      <style dangerouslySetInnerHTML={{ __html: GUIDE_CSS }} />
      <div className="mx-auto w-[calc(100%-32px)] max-w-[530px] min-[700px]:w-[calc(100%-64px)] min-[820px]:max-w-[1120px]">
        <h2
          id="guide-title"
          className="text-[clamp(26px,7.65vw,40px)] font-black leading-[1.12] tracking-[-0.02em] [text-wrap:balance] min-[820px]:text-[clamp(38px,4vw,49px)]"
        >
          מעצבים לבד בכמה דקות
        </h2>
        <ol className="mx-auto my-[30px] grid list-none gap-5 p-0 min-[820px]:mx-0 min-[820px]:mb-[42px] min-[820px]:mt-10 min-[820px]:grid-cols-3 min-[820px]:gap-[5%]">
          {STEPS.map((step) => (
            <li
              key={step.title}
              className="dg-step relative grid grid-cols-[34%_1fr] items-center gap-3.5 text-start min-[820px]:block min-[820px]:text-center"
            >
              {step.drawing}
              <div>
                <h3 className="text-[clamp(18px,5vw,21px)] font-extrabold leading-[1.12] tracking-[-0.02em] min-[820px]:text-[clamp(20px,2vw,25px)]">
                  {step.title}
                </h3>
                <p className="mt-1.5 text-[clamp(16px,3.8vw,18px)] leading-[1.45] text-[#52606f] [text-wrap:pretty] min-[820px]:mx-auto min-[820px]:max-w-[290px] min-[820px]:[text-wrap:balance]">
                  {step.text}
                </p>
              </div>
            </li>
          ))}
        </ol>
        <Link
          href="/designer"
          className="inline-flex min-h-[58px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#ffc32e] px-8 py-2.5 text-[20px] font-extrabold text-[#3b2600] shadow-[0_10px_24px_-10px_#be7d008c] hover:bg-[#ffcf50] min-[820px]:w-auto min-[820px]:min-w-[254px]"
        >
          התחילו לעצב
          <svg
            viewBox="0 0 24 24"
            aria-hidden
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-5"
          >
            <path d="M20 12H4m7-7-7 7 7 7" />
          </svg>
        </Link>
      </div>
    </section>
  )
}
