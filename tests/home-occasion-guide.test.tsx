import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within, act } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SEO_PAGES } from '@/lib/seo-pages'


// TICKET-069B — §3 «מה בתכנון?» (client) and §4 «מעצבים לבד בכמה דקות» (server, static).
//
// §3 replaces EventLinksSection, so the six internal links it carried must survive
// in the SERVER HTML — all six, not only the active panel's. That is the whole point
// of rendering all six figures and hiding five with the `hidden` attribute instead of
// rendering one: a crawler reads the markup, it does not click. Test 1 is the detector
// for that and it asserts the EXACT list, because `/חולצות-למסיבת-רווקים` is also a
// real slug in lib/seo-pages.ts, one letter away from `/חולצות-למסיבת-רווקות`.
//
// Two claims hide inside «a click swaps the panel»: the aria state and WHICH figure is
// shown. They are asserted (and broken) separately — aria-pressed toggling over a frozen
// stage looks identical to a working picker in every count-free assertion.

const SCENES = [
  { key: 'trip', label: 'טיול משפחתי', slug: 'חולצות-משפחתיות', caption: 'שם המשפחה, היעד ואיור של כולכם יחד.', img: '/assets/cut-family-purple.webp' },
  { key: 'bride', label: 'מסיבת רווקות', slug: 'חולצות-למסיבת-רווקות', caption: 'בדיחה שרק החברות של הכלה מבינות.', img: '/assets/cut-bachelorette-he.webp' },
  { key: 'party', label: 'יום הולדת', slug: 'חולצות-ליום-הולדת', caption: 'שם הילד או הילדה ואיור של החגיגה.', img: '/assets/cut-birthday-boy.webp' },
  { key: 'team', label: 'צוות בעבודה', slug: 'הדפסת-חולצות-לעסקים', caption: 'הלוגו של העסק בגודל שאי אפשר לפספס.', img: '/assets/cut-business.webp' },
  { key: 'unit', label: 'חיילים ויחידות', slug: 'חולצות-לחיילים', caption: 'סמל שעיצבתם במיוחד לצוות שלכם.', img: '/assets/hoodie.webp' },
  { key: 'class', label: 'סוף שנת לימודים', slug: 'חולצות-לסוף-שנה', caption: 'משפט שכולם בכיתה חיכו להגיד.', img: '/assets/oversized.webp' },
] as const

import OccasionPickerSection from '@/components/home/OccasionPickerSection'
import DesignGuideSection from '@/components/home/DesignGuideSection'

/** The one figure the reader can actually see: `hidden` is the only switch in the markup. */
function visiblePanels(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll('figure[data-panel]')].filter(
    (f) => !(f as HTMLElement).hidden
  ) as HTMLElement[]
}

function optionButtons(): HTMLElement[] {
  return SCENES.map((s) => screen.getByRole('button', { name: s.label }))
}

// IntersectionObserver does not exist in jsdom. The stub keeps the callback so a test
// can fire the intersection itself — without it «the five warm up» has no detector.
let intersect: (() => void) | null = null
beforeEach(() => {
  intersect = null
  class FakeIO {
    constructor(private cb: IntersectionObserverCallback) {
      intersect = () =>
        this.cb(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        )
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
    root = null
    rootMargin = ''
    thresholds = []
  }
  vi.stubGlobal('IntersectionObserver', FakeIO)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('§3 «מה בתכנון?» — OccasionPickerSection', () => {
  it('carries all six «עוד רעיונות ל…» links in the server HTML, in scene order', () => {
    const markup = renderToStaticMarkup(<OccasionPickerSection />)
    const doc = new DOMParser().parseFromString(markup, 'text/html')

    const ideaLinks = [...doc.querySelectorAll('a')].filter((a) =>
      (a.textContent ?? '').startsWith('עוד רעיונות ל')
    )
    expect(ideaLinks).toHaveLength(6)
    expect(ideaLinks.map((a) => a.getAttribute('href'))).toEqual(
      SCENES.map((s) => `/${s.slug}`)
    )
    expect(ideaLinks.map((a) => a.textContent)).toEqual(
      SCENES.map((s) => `עוד רעיונות ל${s.label}`)
    )
    // A one-letter slug typo still renders a link. Only a real page keeps the SEO value.
    for (const scene of SCENES) {
      expect(SEO_PAGES.map((p) => p.slug)).toContain(scene.slug)
    }
  })

  it('opens on «טיול משפחתי»: aria-pressed true on it, false on the other five', () => {
    render(<OccasionPickerSection />)
    const buttons = optionButtons()
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
    ])
  })

  it('opens on the «טיול משפחתי» panel — exactly one figure is not hidden', () => {
    const { container } = render(<OccasionPickerSection />)
    const shown = visiblePanels(container)
    expect(shown).toHaveLength(1)
    expect(shown[0].dataset.panel).toBe('trip')
  })

  it('a click swaps aria-pressed to the clicked option alone', () => {
    render(<OccasionPickerSection />)
    const buttons = optionButtons()
    SCENES.forEach((scene, i) => {
      fireEvent.click(buttons[i])
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(
        SCENES.map((_, j) => String(i === j))
      )
    })
  })

  it('a click swaps the shown panel, its caption, its own link and «הדמיה»', () => {
    const { container } = render(<OccasionPickerSection />)
    const buttons = optionButtons()
    SCENES.forEach((scene, i) => {
      fireEvent.click(buttons[i])
      const shown = visiblePanels(container)
      expect(shown).toHaveLength(1)
      expect(shown[0].dataset.panel).toBe(scene.key)
      expect(within(shown[0]).getByText(scene.caption)).toBeInTheDocument()
      expect(within(shown[0]).getByText('הדמיה')).toBeInTheDocument()
      expect(
        within(shown[0]).getByRole('link', { name: `עוד רעיונות ל${scene.label}` })
      ).toHaveAttribute('href', `/${scene.slug}`)
    })
  })

  it('«הדמיה» rides with every panel: the assets are simulations, not past orders', () => {
    const markup = renderToStaticMarkup(<OccasionPickerSection />)
    const doc = new DOMParser().parseFromString(markup, 'text/html')
    const labels = [...doc.querySelectorAll('figcaption span')].filter(
      (s) => s.textContent === 'הדמיה'
    )
    expect(labels).toHaveLength(6)
  })

  it('loads only the default garment image at first, and never with priority', () => {
    const markup = renderToStaticMarkup(<OccasionPickerSection />)
    const doc = new DOMParser().parseFromString(markup, 'text/html')
    const imgs = [...doc.querySelectorAll('figure[data-panel] img')]
    expect(imgs).toHaveLength(6)

    const eager = imgs.filter((i) => i.getAttribute('loading') === 'eager')
    expect(eager).toHaveLength(1)
    // Not expectOptimized(): jest-dom rejects a node from a DOMParser document
    // ("value must be an HTMLElement", its defaultView is null), so the optimizer
    // route is asserted on the attribute string itself.
    expect(eager[0].getAttribute('src')).toContain(
      `/_next/image?url=${encodeURIComponent(SCENES[0].img)}`
    )
    expect(
      imgs.filter((i) => i.getAttribute('loading') === 'lazy')
    ).toHaveLength(5)

    // The hero already owns priority; a second high-priority image competes with it.
    expect(markup).not.toMatch(/fetchpriority="high"/i)
  })

  it('warms the other five when the section comes into view, so a click never flashes', () => {
    const { container } = render(<OccasionPickerSection />)
    expect(
      [...container.querySelectorAll('figure[data-panel] img')].filter(
        (i) => i.getAttribute('loading') === 'eager'
      )
    ).toHaveLength(1)

    expect(intersect).toBeTypeOf('function')
    act(() => intersect!())

    expect(
      [...container.querySelectorAll('figure[data-panel] img')].filter(
        (i) => i.getAttribute('loading') === 'eager'
      )
    ).toHaveLength(6)
  })
})

describe('§4 «מעצבים לבד בכמה דקות» — DesignGuideSection', () => {
  it('its button points at the internal /designer route', () => {
    render(<DesignGuideSection />)
    const cta = screen.getByRole('link', { name: /התחילו לעצב/ })
    // The sketch hard-codes https://badfos.co.il/designer; CLAUDE.md §5 wants the
    // internal path, so an exact match is the assertion, not `toContain`.
    expect(cta.getAttribute('href')).toBe('/designer')
  })

  it('renders the three steps of the sketch as one ordered list', () => {
    const { container } = render(<DesignGuideSection />)
    const items = container.querySelectorAll('ol > li')
    expect(items).toHaveLength(3)
    expect(screen.getByRole('heading', { name: 'בוחרים מוצר וצבע' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'מעלים את העיצוב' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'בוחרים מידות וכמויות' })).toBeInTheDocument()
  })

  it('is static: no client directive, no state', () => {
    const markup = renderToStaticMarkup(<DesignGuideSection />)
    expect(markup).toContain('מעצבים לבד בכמה דקות')
    expect(markup).not.toContain('aria-pressed')
  })
})
