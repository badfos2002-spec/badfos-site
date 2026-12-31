import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// TICKET-022: app/page.tsx (server) reads the live deals ONCE, passes the hero deal to
// NewHeroSection (Addendum A) and the deals to the home deals section (review H4).
// TICKET-029: the hero takes the ARRAY of every live deal marked «בהירו», in the
// read's order (already sortDeals order) — `data-hero-count` records the array's
// length, so «none» (the prop missing) is told apart from an empty array.
//
// TICKET-069D §1: this file also pins the ORDER of the assembled page. The four
// sections of 069B/069C were built but wired to nothing; from here on the order below
// is what a customer sees, so it is an assertion and not a comment.
//
// Why the order is pinned TWICE — once rendered, once read from the source:
// `NewTestimonialsSection` and `NewContactFormSection` are `next/dynamic` imports, and
// `dynamic` is mocked away here (resolving a loader needs RSC support jsdom has not).
// The rendered pass therefore sees only the five statically imported sections; the
// source pass is what covers all seven, the two dynamic ones included. Dropping either
// pass leaves a hole: the rendered one alone cannot see Testimonials move, and the
// source one alone passes against a page that renders nothing at all.

const h = vi.hoisted(() => ({ getLiveDeals: vi.fn() }))
vi.mock('@/lib/deals-server', () => ({ getLiveDeals: h.getLiveDeals }))
vi.mock('@/components/home/NewHeroSection', () => ({
  default: ({ heroDeals }: { heroDeals?: { title: string }[] }) => (
    <div data-testid="hero" data-hero-count={heroDeals ? String(heroDeals.length) : 'none'}>
      {heroDeals?.length ? heroDeals.map((d) => d.title).join(',') : 'default'}
    </div>
  ),
}))
// 069C contract: HomeDealsSection cuts to 3 ITSELF. The page hands it every live deal,
// so this stub records the full array it was given — a page that cuts to 3 on the way in
// is the mutation this catches.
vi.mock('@/components/home/HomeDealsSection', () => ({
  default: ({ deals }: { deals: { id: string }[] }) => <div data-testid="deals">{deals.map((d) => d.id).join(',')}</div>,
}))
vi.mock('@/components/home/OccasionPickerSection', () => ({ default: () => <div data-testid="occasion" /> }))
vi.mock('@/components/home/DesignGuideSection', () => ({ default: () => <div data-testid="guide" /> }))
vi.mock('@/components/home/HomePrintsSection', () => ({ default: () => <div data-testid="prints" /> }))
vi.mock('@/components/home/IntroOverlay', () => ({ default: () => null }))
vi.mock('@/components/common/SmoothScrollProvider', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
// Still mocked only because today's page imports them: they are the four statically
// imported sections §2 retires. Without these the page CRASHES here (MouseImageTrail
// reaches for window.matchMedia), and a crash is red for any reason at all — it would
// hide whether the order assertions below actually detect anything. They come out in
// the commit that deletes the components, once nothing imports them.
vi.mock('@/components/home/NewWhyChooseSection', () => ({ default: () => null }))
vi.mock('@/components/home/NewPackagesSection', () => ({ default: () => null }))
vi.mock('@/components/home/EventLinksSection', () => ({ default: () => null }))
vi.mock('@/components/home/NewDealsSection', () => ({ default: () => null }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))

import RootPage, { revalidate } from '@/app/page'

afterEach(() => {
  cleanup()
  h.getLiveDeals.mockReset()
})

const deal = (id: string, hero = false) => ({ id, title: `t-${id}`, ...(hero ? { hero: { enabled: true } } : {}) })

describe('home page deals loader', () => {
  it('passes the hero deal and every live deal, from one read', async () => {
    h.getLiveDeals.mockResolvedValueOnce([deal('a'), deal('b', true), deal('c'), deal('d')])
    render(await RootPage())
    expect(screen.getByTestId('hero')).toHaveTextContent('t-b')
    // uncut on the way in — the cut to 3 is HomeDealsSection's own (home-deals-prints:81)
    expect(screen.getByTestId('deals')).toHaveTextContent('a,b,c,d')
    expect(h.getLiveDeals).toHaveBeenCalledTimes(1)
    expect(revalidate).toBe(60)
  })
  it('renders the default hero and no deals when there are none', async () => {
    h.getLiveDeals.mockResolvedValueOnce([])
    render(await RootPage())
    expect(screen.getByTestId('hero')).toHaveTextContent('default')
    expect(screen.getByTestId('deals')).toHaveTextContent('')
  })

  // TICKET-029: every deal marked «בהירו» reaches the hero, not just the first.
  it('passes every deal marked «בהירו», in the read’s order, from the same single read', async () => {
    h.getLiveDeals.mockResolvedValueOnce([deal('a'), deal('b', true), deal('c'), deal('d', true)])
    render(await RootPage())
    expect(screen.getByTestId('hero')).toHaveTextContent('t-b,t-d')
    expect(screen.getByTestId('hero')).toHaveAttribute('data-hero-count', '2')
    expect(screen.getByTestId('deals')).toHaveTextContent('a,b,c,d')
    expect(h.getLiveDeals).toHaveBeenCalledTimes(1)
    expect(revalidate).toBe(60)
  })

  it('one marked deal → an array of one', async () => {
    h.getLiveDeals.mockResolvedValueOnce([deal('a'), deal('b', true), deal('c')])
    render(await RootPage())
    expect(screen.getByTestId('hero')).toHaveAttribute('data-hero-count', '1')
    expect(screen.getByTestId('hero')).toHaveTextContent('t-b')
  })

  it('no marked deal → an empty array, not undefined, and the default hero', async () => {
    h.getLiveDeals.mockResolvedValueOnce([deal('a'), deal('b'), deal('c')])
    render(await RootPage())
    expect(screen.getByTestId('hero')).toHaveAttribute('data-hero-count', '0')
    expect(screen.getByTestId('hero')).toHaveTextContent('default')
    expect(screen.getByTestId('deals')).toHaveTextContent('a,b,c')
  })
})

// ── TICKET-069D §1: the assembled page ──
describe('§1 the assembled home page', () => {
  it('renders the five statically imported sections in the sketch’s order, each a direct child', async () => {
    h.getLiveDeals.mockResolvedValueOnce([deal('a')])
    const { container } = render(await RootPage())
    const root = container.firstElementChild!
    // Direct children only: a section wrapped in a padding/background div would be
    // absent from this list. 069C: HomeDealsSection brings its own <section>, its own
    // yellow and its own padding, and returns null with no live deal — a wrapper in the
    // page would leave an empty yellow box behind.
    const ids = Array.from(root.children).map((n) => n.getAttribute('data-testid'))
    expect(ids).toEqual(['hero', 'occasion', 'guide', 'deals', 'prints'])
  })

  it('the seven sections stand in the sketch’s order in the source, the two dynamic ones included', () => {
    const src = readFileSync(join(process.cwd(), 'app/page.tsx'), 'utf8')
    const body = src.slice(src.indexOf('<SmoothScrollProvider>'))
    const order = [
      'NewHeroSection',
      'OccasionPickerSection',
      'DesignGuideSection',
      'HomeDealsSection',
      'HomePrintsSection',
      'NewTestimonialsSection',
      'NewContactFormSection',
    ]
    const found = order.map((name) => ({ name, at: body.indexOf(`<${name}`) }))
    found.forEach(({ name, at }) => expect(at, `<${name} /> is not rendered`).toBeGreaterThan(-1))
    expect(found.map((f) => f.name)).toEqual(
      [...found].sort((a, b) => a.at - b.at).map((f) => f.name),
    )
  })

  it('keeps Testimonials and the contact form split out of the first load', () => {
    const src = readFileSync(join(process.cwd(), 'app/page.tsx'), 'utf8')
    expect(src).toMatch(/dynamic\(\(\) => import\('@\/components\/home\/NewTestimonialsSection'\)/)
    expect(src).toMatch(/dynamic\(\(\) => import\('@\/components\/home\/NewContactFormSection'\)/)
  })

  // §2: seven components were orphaned by the assembly and deleted. The page must not
  // reach for them again — a re-import is how a deleted section creeps back.
  it('imports none of the seven sections the assembly retired', () => {
    const src = readFileSync(join(process.cwd(), 'app/page.tsx'), 'utf8')
    for (const gone of [
      'NewWhyChooseSection',
      'MouseImageTrail',
      'NewPackagesSection',
      'NewHowItWorksSection',
      'EventLinksSection',
      'NewFinalCTASection',
      'NewDealsSection',
    ]) {
      expect(src, `${gone} is back on the home page`).not.toContain(gone)
    }
  })
})
