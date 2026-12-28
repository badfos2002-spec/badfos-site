import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

// TICKET-066, §D — the carousel side of «מיקום בהירו».
//
// Once a deal can sit anywhere, «which slide is a deal» is a property OF THE
// SLIDE and no longer the index range `i < leadSlides.length`. Two things break
// the moment a deal is not first, and both are measured here:
//
//   - the render branch: a deal graphic goes through the optimizer on its own
//     <img> (TICKET-037), a product photo through the next/image COMPONENT. An
//     index range would send the product photo in slot 0 down the deal branch.
//   - the LCP candidate: `priority` belongs to slot 0, whatever sits there —
//     the product through next/image, the deal through fetchPriority="high".
//     There is never more than one candidate.
//
// The stub mock mirrors tests/hero-carousel.test.tsx: the Next-only props land
// as data-* so a slide rendered through the next/image COMPONENT is told apart
// from a deal slide's own <img>.
vi.mock('next/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/image')>()),
  default: ({ fill, priority, ...props }: Record<string, unknown>) => (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img data-fill={String(!!fill)} data-priority={String(!!priority)} {...(props as Record<string, string>)} />
  ),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

import HeroCarousel, { type HeroSlide } from '@/components/home/HeroCarousel'
import { useProjectImageConfig } from './helpers/next-image-config'

/** The five product photos, in their own order — written out, not read from the
    module under test, so a reordering of the array shows up here as a diff. */
const PRODUCTS = [
  '/assets/17c316b38_a3e2972a-35b1-4c08-a15d-c61ebe4f68712.webp',
  '/assets/64ab08d41_IMG_3252.webp',
  '/assets/a189e74e3_IMG_0490.webp',
  '/assets/c4660170b_IMG_6179.webp',
  '/assets/fdd643e9f_D747B5AC-1217-4D1F-A7B1-61C6EDE52659.webp',
]
const [PRODUCT_1, PRODUCT_2] = PRODUCTS

const DEAL_SLIDE: HeroSlide = {
  id: 'deal-winter',
  image: 'https://firebasestorage.googleapis.com/v0/b/badfos-28b67.firebasestorage.app/o/site-images%2Fdeals%2F1-square.jpg',
  alt: 'מבצע חורף',
  link: '/deals/winter',
  dwellMs: 8000,
}
const DEAL_SLIDE_B: HeroSlide = {
  id: 'deal-group',
  image: 'https://firebasestorage.googleapis.com/v0/b/badfos-28b67.firebasestorage.app/o/site-images%2Fdeals%2F2-square.jpg',
  alt: 'מבצע קבוצות',
  link: '/deals/group',
  dwellMs: 8000,
}

useProjectImageConfig()

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false })) as unknown as typeof window.matchMedia
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const adv = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const dots = () => screen.getAllByRole('button')
const img = () => document.querySelector('img')
/** Jump to a slide the way a visitor does, and let the 500 ms crossfade finish. */
const goToSlide = (i: number) => { act(() => { dots()[i].click() }); adv(500) }
/** What slide `i` shows: the product photo's path, or «deal:<alt>» for a deal graphic. */
const slideFace = (i: number): string => {
  goToSlide(i)
  const el = img()
  if (!el) return 'placeholder'
  const src = el.getAttribute('src')!
  const optimized = src.match(/\/_next\/image\?url=([^&]+)/)
  const original = optimized ? decodeURIComponent(optimized[1]) : src
  return el.hasAttribute('data-fill') ? original : `deal:${el.getAttribute('alt')}`
}

describe('a deal that is not first — the slide it sits in is the deal slide', () => {
  const AT_THIRD: HeroSlide[] = [{ ...DEAL_SLIDE, position: 3 }]

  it('6 slides: the deal in slot 3, the five photos in their own order around it', () => {
    render(<HeroCarousel leadSlides={AT_THIRD} />)
    expect(dots()).toHaveLength(6)
    const faces = [0, 1, 2, 3, 4, 5].map(slideFace)
    expect(faces).toHaveLength(6) // the walk really visited every slot, not none
    expect(faces).toEqual([PRODUCTS[0], PRODUCTS[1], 'deal:מבצע חורף', PRODUCTS[2], PRODUCTS[3], PRODUCTS[4]])
  })

  // The killer for «isLead by index range»: slot 0 holds a product photo, so it
  // must render through the next/image COMPONENT (data-fill), and the deal in
  // slot 3 must NOT — it is the optimizer's own <img>.
  it('slot 0 renders through next/image and the deal’s slot through its own <img>', () => {
    render(<HeroCarousel leadSlides={AT_THIRD} />)
    expect(img()).toHaveAttribute('data-fill', 'true')
    expect(img()).toHaveAttribute('src', PRODUCT_1)
    goToSlide(2)
    expect(img()).not.toHaveAttribute('data-fill')
    expect(img()).toHaveAttribute('alt', 'מבצע חורף')
    expect(img()!.closest('a')).toHaveAttribute('href', '/deals/winter')
  })

  // One LCP candidate, and it is slot 0 — here a product photo through
  // next/image. The deal, no longer first, must be lazy and carry no
  // fetchPriority, so it never competes with the painted hero image.
  it('the LCP candidate is slot 0’s product photo; the deal later on is lazy', () => {
    render(<HeroCarousel leadSlides={AT_THIRD} />)
    expect(img()).toHaveAttribute('data-priority', 'true')
    goToSlide(2)
    const deal = img()!
    expect(deal).toHaveAttribute('loading', 'lazy')
    expect(deal).not.toHaveAttribute('fetchpriority')
    expect(deal).not.toHaveAttribute('data-priority')
  })

  it('the deal keeps its own 8000 ms dwell in slot 3, and the photos keep 5000 ms', () => {
    render(<HeroCarousel leadSlides={AT_THIRD} />)
    adv(5000) // slot 0 is a photo: 5000 ms
    adv(500)
    expect(img()).toHaveAttribute('src', PRODUCT_2)
    adv(5000)
    adv(500)
    expect(img()).toHaveAttribute('alt', 'מבצע חורף') // the deal's slot
    adv(5000) // the deal rests 8000 ms, not 5000 — nothing moved yet
    expect(img()).toHaveAttribute('alt', 'מבצע חורף')
    adv(3000)
    adv(500)
    expect(img()).toHaveAttribute('src', PRODUCTS[2])
  })
})

describe('a deal still first — today’s hero, byte for byte', () => {
  it('no position at all: the deal opens the rotation exactly as before', () => {
    render(<HeroCarousel leadSlides={[DEAL_SLIDE]} />)
    expect(dots()).toHaveLength(6)
    expect(img()).not.toHaveAttribute('data-fill')
    expect(img()).toHaveAttribute('fetchpriority', 'high')
    expect(img()).toHaveAttribute('alt', 'מבצע חורף')
  })

  it('position 1 is the same hero as no position at all', () => {
    const withOne = render(<HeroCarousel leadSlides={[{ ...DEAL_SLIDE, position: 1 }]} />).container.innerHTML
    cleanup()
    const without = render(<HeroCarousel leadSlides={[DEAL_SLIDE]} />).container.innerHTML
    expect(withOne).toBe(without)
  })

  it('leadSlides={[]} still renders exactly the markup of no props at all', () => {
    const empty = render(<HeroCarousel leadSlides={[]} />).container.innerHTML
    cleanup()
    const none = render(<HeroCarousel />).container.innerHTML
    expect(empty).toBe(none)
    expect(dots()).toHaveLength(5)
  })
})

describe('two deals with positions', () => {
  it('each sits in its own slot and every photo is still shown once', () => {
    render(
      <HeroCarousel leadSlides={[{ ...DEAL_SLIDE, position: 4 }, { ...DEAL_SLIDE_B, position: 2 }]} />
    )
    expect(dots()).toHaveLength(7)
    const faces = [0, 1, 2, 3, 4, 5, 6].map(slideFace)
    expect(faces).toHaveLength(7)
    expect(faces).toEqual([
      PRODUCTS[0], 'deal:מבצע קבוצות', PRODUCTS[1], 'deal:מבצע חורף', PRODUCTS[2], PRODUCTS[3], PRODUCTS[4],
    ])
  })

  it('a position past N puts the deal last, and nothing disappears', () => {
    render(<HeroCarousel leadSlides={[{ ...DEAL_SLIDE, position: 8 }]} />)
    expect(dots()).toHaveLength(6)
    const faces = [0, 1, 2, 3, 4, 5].map(slideFace)
    expect(faces).toEqual([...PRODUCTS, 'deal:מבצע חורף'])
  })
})
