'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { Tag } from 'lucide-react'
import { dealImageAttrs } from '@/lib/deal-image-props'
import { HERO_PRODUCT_SLIDES, arrangeHeroSlots, type HeroSlide } from '@/lib/hero-slides'

// The slides and the slot rule live in lib/hero-slides.ts (TICKET-066) so the
// deals admin can derive N from the same array without importing this
// `'use client'` component. Re-exported here because that is where the hero and
// the tests have always imported the type from.
export type { HeroSlide }

/**
 * The slide box, for the optimizer: on phones the viewport minus the hero
 * container's px-4 (2×16) and the card's own p-3 (2×12) = 56 px; from md it is
 * the fixed 550 px card. Asking for 100vw made every slide land one width
 * bucket too high (750 px for a 356 px box — TICKET-037). Both branches below
 * share it because they share the box; a change to either padding belongs here.
 */
export const SLIDE_SIZES = '(max-width: 768px) calc(100vw - 56px), 550px'

type Props = {
  /** TICKET-029: every deal marked «בהירו» joins the rotation, in the admin's
      sort order, each with its own dwell (8000 ms) and its own alt/link/image,
      and the 5 product photos fill the rest.
      Their Storage graphics go through the image optimizer like `DealPicture`
      (TICKET-037) on their own `<img>` rather than the `next/image` component;
      only slide 0 is the eager fetchPriority="high" LCP candidate, whatever
      sits there. Empty or missing → today's 5-photo hero, unchanged.
      TICKET-066: each one may ask for a slot through `position` (absent = the
      first), so these are no longer necessarily the opening slides. */
  leadSlides?: HeroSlide[]
  /** Fires with the new index when the active slide starts changing, so the
      hero copy can crossfade together with the image. */
  onChange?: (index: number) => void
}

export default function HeroCarousel({ leadSlides, onChange }: Props = {}) {
  const [current, setCurrent] = useState(0)
  const [next, setNext] = useState<number | null>(null)
  const [fading, setFading] = useState(false)

  // TICKET-066: who sits in each slot — the deal that claimed it, or the next
  // product photo in its own order. With no deal (or none asking for a slot)
  // this is today's array, slide for slide.
  const lead = leadSlides ?? []
  let photo = 0
  const filled = arrangeHeroSlots(lead.map((s) => s.position)).map((deal) =>
    deal === null ? { slide: HERO_PRODUCT_SLIDES[photo++], isDeal: false } : { slide: lead[deal], isDeal: true }
  )
  const slides = filled.map((f) => f.slide)

  // onChange lives in a ref so the auto-advance clock below restarts only when
  // the slide really changes — never because the parent re-rendered with a
  // fresh callback (the hero re-renders on every slide change).
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const goTo = useCallback((i: number) => {
    if (i === current || fading) return
    setNext(i)
    setFading(true)
    onChangeRef.current?.(i)
    setTimeout(() => {
      setCurrent(i)
      setNext(null)
      setFading(false)
    }, 500)
  }, [current, fading])

  const count = slides.length
  const dwellMs = slides[current].dwellMs
  useEffect(() => {
    // Respect prefers-reduced-motion — skip auto-advance for users who opt out of motion
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const id = setTimeout(() => {
      goTo((current + 1) % count)
    }, dwellMs)
    return () => clearTimeout(id)
  }, [current, count, dwellMs, goTo])

  const slide = slides[current]
  const nextSlide = next !== null ? slides[next] : null
  /** Only a deal slide is a remote deal graphic; the products stay on
      next/image. A PROPERTY of the slot, never the index range
      `i < leadSlides.length` — that range stops being true the moment a deal
      asks for a later slot (TICKET-066 §D). */
  const isLead = (i: number) => filled[i].isDeal

  return (
    <div
      className="w-full md:w-fit md:mx-auto bg-white p-3 rounded-[2.5rem] relative"
      style={{ boxShadow: '0 10px 40px -10px rgba(0, 0, 0, 0.08)' }}
    >
      <div className="relative w-full md:w-[550px] aspect-square mx-auto overflow-hidden rounded-[2rem]">
        {/* Current slide — keyed by slide id so React never mutates the src of a
            mounted <img> (a src swap on the painted LCP element pushes the LCP
            timestamp to the slide-rotation time and tanks Core Web Vitals) */}
        <SlideImage
          key={slide.id}
          slide={slide}
          plain={isLead(current)}
          className={`transition-opacity duration-500 ${fading ? 'opacity-0' : 'opacity-100'}`}
          priority={current === 0}
        />

        {/* Next slide (fades in on top) */}
        {nextSlide && (
          <SlideImage
            key={nextSlide.id}
            slide={nextSlide}
            plain={isLead(next!)}
            className={`transition-opacity duration-500 ${fading ? 'opacity-100' : 'opacity-0'}`}
            priority={false}
          />
        )}
      </div>

      {/* The visible dot stays 10×10, inside a 44×44 tap target (TICKET-025
          Addendum B). The row itself passes taps through, so only the targets
          take clicks away from the slide's link. */}
      <div className="absolute bottom-[15px] left-0 right-0 flex justify-center gap-1.5 z-20 pointer-events-none">
        {slides.map((_, i) => (
          <button
            key={i}
            onClick={() => goTo(i)}
            className="w-11 h-11 flex items-center justify-center pointer-events-auto"
            aria-label={`עבור לתמונה ${i + 1}`}
          >
            <span
              className={`transition-all duration-300 rounded-full ${
                i === current
                  ? 'bg-white w-2.5 h-2.5 scale-110 shadow-sm'
                  : 'bg-white/50 w-2.5 h-2.5'
              }`}
            />
          </button>
        ))}
      </div>
    </div>
  )
}

function SlideImage({ slide, plain, className, priority }: { slide: HeroSlide; plain: boolean; className: string; priority: boolean }) {
  // The deal's Storage graphic, through the optimizer at the slide's own size
  // (TICKET-037). `null` = a URL the optimizer cannot serve; then the branch
  // below renders exactly the plain <img> it rendered before this ticket.
  const dealAttrs = plain && slide.image
    ? dealImageAttrs({ src: slide.image, alt: slide.alt, sizes: SLIDE_SIZES, eager: priority })
    : null

  const img = !slide.image ? (
    // A hero deal with no image at all — the same placeholder box the deal components use.
    <div className={`absolute inset-0 bg-gradient-to-br from-yellow-100 to-orange-100 flex items-center justify-center ${className}`}>
      <Tag className="h-12 w-12 text-yellow-500/60" aria-hidden="true" />
    </div>
  ) : plain ? (
    // One URL for every breakpoint — the hero shows the deal's SQUARE shape
    // (NewHeroSection) — so there is no <source> to art-direct here, just the
    // <img> this branch always rendered.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...(dealAttrs?.img ?? {
        src: slide.image,
        alt: slide.alt,
        loading: priority ? 'eager' : 'lazy',
        fetchPriority: priority ? 'high' : undefined,
        decoding: 'async',
      })}
      className={`object-cover rounded-[1.5rem] absolute inset-0 h-full w-full ${className}`}
    />
  ) : (
    <Image
      src={slide.image}
      alt={slide.alt}
      fill
      sizes={SLIDE_SIZES}
      className={`object-cover rounded-[1.5rem] absolute inset-0 ${className}`}
      priority={priority}
    />
  )

  if (slide.link) {
    return <Link href={slide.link} className="block absolute inset-0 z-10">{img}</Link>
  }
  return <div className="absolute inset-0">{img}</div>
}
