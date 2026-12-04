import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import { useProjectImageConfig, expectOptimized } from './helpers/next-image-config'

// TICKET-037 A2: deal graphics (hero slide and deal cards) used to be plain
// <img> tags pointing straight at Firebase Storage — 741 KB and 822 KB for a
// 356 px box, and the LCP element of both the home page and /deals. They now go
// through the Next image optimizer with a `sizes` that matches the real box,
// while the art direction (mobile shape < 768 px, desktop shape ≥ 768 px) stays
// a <picture> + <source>, and the eager/lazy semantics stay exactly as they were.
//
// The guard is tested too, and the two fallback cases stub NODE_ENV on purpose:
// next/dist/shared/lib/image-loader.js only validates the host when NODE_ENV is
// neither 'production' (line 13) nor 'test' (line 46), so under plain vitest the
// throw CANNOT happen and a fallback test would pass while exercising the
// optimizer path instead — coverage that does not exist. With 'development' the
// real loader really throws, which is the environment that matters: this
// project's mandatory pre-production Playwright pass runs against `next dev`,
// where one malformed Firestore URL would 500 the home page and /deals.

vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
  usePathname: () => '/deals',
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/tracking', () => ({ trackWhatsAppClick: vi.fn(), trackPhoneClick: vi.fn() }))

import DealPicture from '@/components/deals/DealPicture'
import DealsGrid from '@/components/deals/DealsGrid'
import HeroCarousel, { type HeroSlide } from '@/components/home/HeroCarousel'
import type { Deal } from '@/lib/types'

const STORAGE = 'https://firebasestorage.googleapis.com/v0/b/badfos-28b67.firebasestorage.app/o/site-images%2Fdeals%2F1-square.jpg'
const SQUARE = '/images/deals/s.jpg'
const MOBILE = '/images/deals/m.jpg'
const DESKTOP = '/images/deals/d.jpg'

const deal = (over: Partial<Deal> = {}): Deal => ({
  id: '1', slug: 'winter', title: 'מבצע חורף', shortText: 'טקסט',
  imageSquare: SQUARE, imageMobile: MOBILE, imageDesktop: DESKTOP,
  isActive: true, sortOrder: 0,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
})

beforeEach(() => useProjectImageConfig())
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('DealPicture — through the optimizer, art direction kept', () => {
  it('the <img> and the ≥768px <source> both point at /_next/image', () => {
    const { container } = render(<DealPicture deal={deal()} />)
    const source = container.querySelector('picture source')
    expect(source).toHaveAttribute('media', '(min-width: 768px)')
    expectOptimized(source, 'srcset', DESKTOP)
    const img = container.querySelector('picture img')
    expectOptimized(img, 'src', MOBILE)
    expectOptimized(img, 'srcset', MOBILE)
  })

  it('asks the optimizer for quality 75', () => {
    const { container } = render(<DealPicture deal={deal()} />)
    expect(container.querySelector('picture img')).toHaveAttribute('src', expect.stringContaining('q=75'))
    expect(container.querySelector('picture source')).toHaveAttribute('srcset', expect.stringContaining('q=75'))
  })

  it('carries a sizes that matches the deals grid column, on the img and on the source', () => {
    const { container } = render(<DealPicture deal={deal()} />)
    const expected = '(max-width: 767px) calc(100vw - 32px), (max-width: 1023px) calc(50vw - 36px), (max-width: 1279px) calc(33.3vw - 38px), 389px'
    expect(container.querySelector('picture img')).toHaveAttribute('sizes', expected)
    expect(container.querySelector('picture source')).toHaveAttribute('sizes', expected)
  })

  it('a caller can give it the box it really renders in', () => {
    const { container } = render(<DealPicture deal={deal()} sizes="96px" />)
    expect(container.querySelector('picture img')).toHaveAttribute('sizes', '96px')
  })

  it('lazy by default: loading=lazy and no fetchpriority', () => {
    const { container } = render(<DealPicture deal={deal()} />)
    const img = container.querySelector('picture img')!
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).not.toHaveAttribute('fetchpriority')
  })

  it('eager: fetchpriority=high and never loading=lazy', () => {
    const { container } = render(<DealPicture deal={deal()} eager />)
    const img = container.querySelector('picture img')!
    expect(img).toHaveAttribute('fetchpriority', 'high')
    expect(img).not.toHaveAttribute('loading', 'lazy')
  })

  it('one shape everywhere (admin preview): no <source>, still optimized', () => {
    const { container } = render(<DealPicture deal={deal()} variant="square" />)
    expect(container.querySelector('picture source')).toBeNull()
    expectOptimized(container.querySelector('picture img'), 'src', SQUARE)
  })

  it('a Storage URL on the allowed host is optimized (not passed through)', () => {
    const { container } = render(<DealPicture deal={deal({ imageSquare: STORAGE, imageMobile: STORAGE, imageDesktop: STORAGE })} />)
    expectOptimized(container.querySelector('picture img'), 'src', STORAGE)
  })

  it('a deal with no graphic still shows the placeholder box, no empty <img>', () => {
    const { container } = render(<DealPicture deal={deal({ imageSquare: '', imageMobile: '', imageDesktop: '' })} />)
    expect(container.querySelector('img')).toBeNull()
  })

  it('the fallback is EXACTLY the markup from before the ticket, <source> included (dev)', () => {
    vi.stubEnv('NODE_ENV', 'development')
    const m = 'https://cdn.example.com/legacy-m.jpg'
    const d = 'https://cdn.example.com/legacy-d.jpg'
    const { container } = render(<DealPicture deal={deal({ imageMobile: m, imageDesktop: d })} />)
    const img = container.querySelector('picture img')!
    expect(img.getAttribute('src')).toBe(m)
    expect(img.getAttribute('loading')).toBe('lazy')
    expect(img.getAttribute('decoding')).toBe('async')
    expect(img).not.toHaveAttribute('srcset')
    expect(img).not.toHaveAttribute('sizes')
    expect(img).not.toHaveAttribute('style')
    expect(img.className).toBe('absolute inset-0 h-full w-full object-cover object-center')
    const source = container.querySelector('picture source')!
    expect(source.getAttribute('srcset')).toBe(d)
    expect(source).toHaveAttribute('media', '(min-width: 768px)')
    expect(source).not.toHaveAttribute('sizes')
  })

  it('an off-whitelist host falls back to the plain <img> instead of throwing (dev)', () => {
    vi.stubEnv('NODE_ENV', 'development')
    const rogue = 'https://cdn.example.com/legacy-deal.jpg'
    const { container } = render(<DealPicture deal={deal({ imageSquare: rogue, imageMobile: rogue, imageDesktop: rogue })} eager />)
    const img = container.querySelector('picture img')!
    expect(img).toHaveAttribute('src', rogue)
    expect(img).not.toHaveAttribute('srcset')
    expect(img).toHaveAttribute('fetchpriority', 'high')
  })
})

describe('DealsGrid — only the first card is the LCP', () => {
  const deals = [deal(), deal({ id: '2', slug: 'b', title: 'מבצע ב' }), deal({ id: '3', slug: 'c', title: 'מבצע ג' })]

  it('card 1 is eager/high, the rest stay lazy', () => {
    render(<DealsGrid deals={deals} />)
    const cards = screen.getAllByTestId('deal-card')
    expect(cards).toHaveLength(3)
    const img = (i: number) => within(cards[i]).getByRole('img', { hidden: true })
    expect(img(0)).toHaveAttribute('fetchpriority', 'high')
    expect(img(0)).not.toHaveAttribute('loading', 'lazy')
    for (const i of [1, 2]) {
      expect(img(i)).toHaveAttribute('loading', 'lazy')
      expect(img(i)).not.toHaveAttribute('fetchpriority')
    }
  })
})

describe('HeroCarousel — the deal slide is optimized too', () => {
  const slide = (over: Partial<HeroSlide> = {}): HeroSlide => ({
    id: 'deal-1', image: STORAGE, alt: 'מבצע חורף', link: '/deals/winter', dwellMs: 8000, ...over,
  })

  // Reduced motion keeps the slide still (no auto-advance clock) — this suite is
  // about the image attributes, and the rotation has its own tests.
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({ matches: q.includes('prefers-reduced-motion'), media: q, addEventListener() {}, removeEventListener() {} }),
    })
  })

  it('slide 0 goes through the optimizer, eager and high priority', () => {
    const { container } = render(<HeroCarousel leadSlides={[slide()]} />)
    const img = container.querySelector('img')!
    expectOptimized(img, 'src', STORAGE)
    expect(img).toHaveAttribute('fetchpriority', 'high')
    expect(img).not.toHaveAttribute('loading', 'lazy')
  })

  it('the deal slide and the product slides share one sizes string — they share the box', () => {
    const { container } = render(<HeroCarousel leadSlides={[slide()]} />)
    expect(container.querySelector('img')).toHaveAttribute('sizes', '(max-width: 768px) calc(100vw - 56px), 550px')
  })

  it('an off-whitelist slide graphic still renders a plain <img> (dev)', () => {
    vi.stubEnv('NODE_ENV', 'development')
    const rogue = 'https://cdn.example.com/legacy-hero.jpg'
    const { container } = render(<HeroCarousel leadSlides={[slide({ image: rogue })]} />)
    const img = container.querySelector('img')!
    expect(img).toHaveAttribute('src', rogue)
    expect(img).toHaveAttribute('fetchpriority', 'high')
  })
})
