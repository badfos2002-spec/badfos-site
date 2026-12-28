import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Deal } from '@/lib/types'

// TICKET-066 §5 + §D — the hero copy follows the slide that is SHOWING, by
// identity and not by index range.
//
// `defaultActive = slide >= dealStates.length` is true exactly while the deals
// occupy 0..k-1. The moment a deal sits in slot 3, that test makes the deal copy
// active over a product photo and the default copy active over the deal — the
// copy and the image come apart, which is the one failure §5 exists to prevent.
//
// Two more things ride on the same mapping:
//   - the page must OPEN in the default copy when slot 0 holds a product photo,
//     and the deal's wording must appear only on its own slide;
//   - the three GSAP refs are pinned to `k === 0`. When slot 0 is a product
//     photo they have to land on the DEFAULT block, or the mount entrance
//     animates an invisible sizer — exactly what the comments in the component
//     forbid. `useGSAP` is a no-op in tests/home-hero-deal.test.tsx, so nothing
//     there can see this; here the callback really runs and gsap.from is spied.
//
// The mapping must also be computed during RENDER, not in an effect: SSR paints
// slot 0, so a client-only computation is a hydration mismatch in the very
// place the component's comments warn about.

const { gsapFrom } = vi.hoisted(() => ({ gsapFrom: vi.fn() }))
vi.mock('gsap', () => ({ gsap: { from: gsapFrom } }))
vi.mock('@gsap/react', async () => {
  const { useEffect } = await vi.importActual<typeof import('react')>('react')
  return { useGSAP: (cb: () => void) => useEffect(() => { cb() }, []) }
})
vi.mock('@/components/common/useTilt', () => ({ useTilt: () => ({ current: null }) }))
vi.mock('@/components/common/GoogleRatingBadge', () => ({ default: () => <span>rating</span> }))
vi.mock('@/components/home/ProductRiver', () => ({ ProductRiver: () => <div data-testid="product-river" /> }))
vi.mock('@/components/common/RevealText', () => ({
  default: ({ text, as: Tag = 'h2', className }: { text: string; as?: any; className?: string }) => <Tag className={className}>{text}</Tag>,
}))
vi.mock('@/lib/db', () => ({ getDocument: async () => null }))
vi.mock('@/lib/tracking', () => ({ trackWhatsAppClick: vi.fn(), trackPhoneClick: vi.fn() }))
vi.mock('next/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/image')>()),
  default: ({ fill, priority, ...props }: Record<string, unknown>) => (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img data-product="true" data-priority={String(!!priority)} {...(props as Record<string, string>)} />
  ),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

import NewHeroSection from '@/components/home/NewHeroSection'

const DEAL: Deal = {
  id: 'a', slug: 'מבצע-חורף', title: 'מבצע חורף', shortText: 'סווטשרטים במחיר מיוחד', priceText: '20% הנחה',
  imageSquare: '/images/deals/s.jpg', isActive: true, sortOrder: 0,
  hero: { enabled: true }, createdAt: '', updatedAt: '',
}
const DEAL_B: Deal = {
  id: 'b', slug: 'מבצע-קבוצות', title: 'מבצע קבוצות', shortText: '10 חולצות ו-10 קפוצ׳ונים לכל הקבוצה', priceText: '₪1500',
  imageSquare: '/images/deals/b-s.jpg', isActive: true, sortOrder: 1,
  hero: { enabled: true }, createdAt: '', updatedAt: '',
}
const at = (deal: Deal, position: number): Deal => ({ ...deal, hero: { ...deal.hero!, position } })

const DEFAULT_TITLE = 'הפכו את הרעיונות שלכם'
const enc = encodeURIComponent

beforeEach(() => {
  gsapFrom.mockClear()
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const adv = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
/** Every h1 that is NOT inside an aria-hidden sizer — there must be exactly one. */
const visibleTitles = (root: ParentNode = document) =>
  Array.from(root.querySelectorAll('h1')).filter((h) => !h.closest('[aria-hidden="true"]'))
const carouselImg = () => document.querySelector('.aspect-square img')
/** What the carousel is showing: «product» or the deal's own alt. */
const shownSlide = () => {
  const el = carouselImg()
  if (!el) return 'placeholder'
  return el.hasAttribute('data-product') ? 'product' : el.getAttribute('alt')!
}
/** The hrefs of the visible (non-sizer) mobile action buttons. */
const visibleActionHrefs = () =>
  Array.from(screen.getByTestId('hero-deal-mobile-actions').children)
    .filter((b) => !b.hasAttribute('aria-hidden'))
    .flatMap((b) => Array.from(b.querySelectorAll('a')).map((a) => a.getAttribute('href')))

/** Walk every slide the way a visitor does and pair the image with the copy. */
const walk = (count: number) => {
  const dots = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-label')?.startsWith('עבור לתמונה'))
  expect(dots).toHaveLength(count)
  const pairs: { slide: string; title: string }[] = []
  for (let i = 0; i < count; i++) {
    if (i > 0) { act(() => { dots[i].click() }); adv(500) }
    const titles = visibleTitles()
    expect(titles).toHaveLength(1) // never two visible copies, never none
    pairs.push({ slide: shownSlide(), title: titles[0].textContent! })
  }
  return pairs
}

describe('the copy follows the slide, by identity', () => {
  it('a deal in slot 3: its wording shows on its own slide and nowhere else', () => {
    vi.useFakeTimers()
    render(<NewHeroSection heroDeals={[at(DEAL, 3)]} />)
    const pairs = walk(6)
    expect(pairs).toHaveLength(6) // the walk really visited all six slots
    expect(pairs).toEqual([
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'מבצע חורף', title: 'מבצע חורף' },
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'product', title: DEFAULT_TITLE },
    ])
  })

  it('two deals in their own slots: each owns exactly its slide', () => {
    vi.useFakeTimers()
    render(<NewHeroSection heroDeals={[at(DEAL, 4), at(DEAL_B, 2)]} />)
    const pairs = walk(7)
    expect(pairs).toHaveLength(7)
    expect(pairs).toEqual([
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'מבצע קבוצות', title: 'מבצע קבוצות' },
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'מבצע חורף', title: 'מבצע חורף' },
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'product', title: DEFAULT_TITLE },
      { slide: 'product', title: DEFAULT_TITLE },
    ])
  })

  it('the buttons follow the slide too, not only the text (§5)', () => {
    vi.useFakeTimers()
    render(<NewHeroSection heroDeals={[at(DEAL, 2)]} />)
    expect(visibleActionHrefs()).toEqual(['/designer'])
    const dots = screen.getAllByRole('button').filter((b) => b.getAttribute('aria-label')?.startsWith('עבור לתמונה'))
    act(() => { dots[1].click() })
    adv(500)
    expect(shownSlide()).toBe('מבצע חורף')
    expect(visibleActionHrefs()[0]).toBe(`/deals/${enc('מבצע-חורף')}`)
    expect(visibleActionHrefs()[1]).toContain(enc('«מבצע חורף»'))
  })
})

describe('§5 — a deal that is not first leaves the page opening in the usual wording', () => {
  it('at mount the default copy is the visible one and the deal’s is the sizer', () => {
    render(<NewHeroSection heroDeals={[at(DEAL, 3)]} />)
    expect(visibleTitles()).toHaveLength(1)
    expect(visibleTitles()[0]).toHaveTextContent(DEFAULT_TITLE)
    expect(screen.getByText('סווטשרטים במחיר מיוחד').closest('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /התחילו לעצב/ })[0]).toHaveAttribute('href', '/designer')
    expect(shownSlide()).toBe('product')
  })

  // The mapping must happen during render: SSR paints slot 0, so the markup the
  // visitor is served must already carry the default copy as the visible one.
  it('the server markup already shows slot 0’s copy — no client-only flip', () => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(<NewHeroSection heroDeals={[at(DEAL, 3)]} />)
    const titles = visibleTitles(host)
    expect(titles).toHaveLength(1)
    expect(titles[0].textContent).toBe(DEFAULT_TITLE)
    // and with no position at all the server still paints the deal, as today
    const asToday = document.createElement('div')
    asToday.innerHTML = renderToStaticMarkup(<NewHeroSection heroDeals={[DEAL]} />)
    expect(visibleTitles(asToday).map((h) => h.textContent)).toEqual(['מבצע חורף'])
  })

  it('position 1 renders exactly the markup of no position at all', () => {
    const withOne = render(<NewHeroSection heroDeals={[at(DEAL, 1)]} />).container.innerHTML
    cleanup()
    const without = render(<NewHeroSection heroDeals={[DEAL]} />).container.innerHTML
    expect(withOne).toBe(without)
  })
})

describe('§D — the mount entrance animates what the visitor sees', () => {
  /** The fade-up targets gsap was handed (the carousel card comes as a single element). */
  const fadeUpTargets = (): HTMLElement[] => {
    const call = gsapFrom.mock.calls.find((c) => Array.isArray(c[0]))
    expect(call, 'gsap.from was never called with a list of copy elements').toBeTruthy()
    return call![0] as HTMLElement[]
  }

  it('a product photo in slot 0: the refs land on the DEFAULT block, never on a sizer', () => {
    render(<NewHeroSection heroDeals={[at(DEAL, 3)]} />)
    const targets = fadeUpTargets()
    expect(targets).toHaveLength(3) // badge + subtitle + description, all found
    for (const el of targets) {
      expect(el).toBeTruthy()
      expect(el.closest('[aria-hidden="true"]')).toBeNull()
    }
    const text = targets.map((el) => el.textContent).join('|')
    expect(text).toContain('עיצובים אישיים ייחודיים')
    expect(text).toContain('דיוק • איכות • מיתוג')
    expect(text).toContain('חולצות, קפוצ׳ונים, כובעים')
  })

  it('a deal in slot 0: the refs land on that deal’s own block, as today', () => {
    render(<NewHeroSection heroDeals={[DEAL, DEAL_B]} />)
    const targets = fadeUpTargets()
    expect(targets).toHaveLength(3)
    for (const el of targets) expect(el.closest('[aria-hidden="true"]')).toBeNull()
    const text = targets.map((el) => el.textContent).join('|')
    expect(text).toContain('20% הנחה') // the first deal's price line
    expect(text).toContain('סווטשרטים במחיר מיוחד')
    expect(text).not.toContain('₪1500') // never the second deal's, which is a sizer
  })

  it('the deal that OWNS slot 0 gets them, even when it is not the first deal', () => {
    // deal A asks for slot 4, deal B for slot 1 → B is the one SSR paints.
    render(<NewHeroSection heroDeals={[at(DEAL, 4), at(DEAL_B, 1)]} />)
    const targets = fadeUpTargets()
    expect(targets).toHaveLength(3)
    for (const el of targets) expect(el.closest('[aria-hidden="true"]')).toBeNull()
    const text = targets.map((el) => el.textContent).join('|')
    expect(text).toContain('₪1500')
    expect(text).toContain('10 חולצות ו-10 קפוצ׳ונים לכל הקבוצה')
    expect(text).not.toContain('20% הנחה')
  })
})
