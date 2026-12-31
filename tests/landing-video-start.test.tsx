import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'

// TICKET-070 — the video on /landing stayed black.
//
// Both frames pointed at `?start=64` on a clip that is ~65s long, so the player opened
// on the last half-second (069E, same bug, same clip). The fix removes `start=64&` and
// nothing else, so every assertion below is on the WHOLE `src`: `not.toContain('start')`
// would also pass for `start=0`, and it would pass for a src that quietly lost `loop=1`.
//
// The two frames carry a byte-identical `src` and differ only by the CSS that hides one
// of them, so `.some(...)` / `.first()` / "the string appears in the markup" are all
// blind to a fix applied to one frame alone. Each frame is therefore asserted BY INDEX,
// and the index→frame identity is pinned by its own test off the wrapper's class tokens.

// `next/dynamic` is stubbed so the lazily-loaded NewTestimonialsSection neither drags gsap
// into jsdom nor resolves after the test ends. It carries no iframe of its own (measured:
// `git grep -c iframe` on it returns nothing while `div` returns 28), so stubbing it cannot
// hide a third frame from the count below.
vi.mock('next/dynamic', () => ({
  default: () => {
    const Dyn = () => <div data-testid="dynamic-child" />
    return Dyn
  },
}))

import LandingPage from '@/app/landing/page'

/** The one `src` both frames must carry: host, path and every parameter, in order. */
const EXPECTED_SRC =
  'https://www.youtube.com/embed/ZBnLtKpF3l8?autoplay=1&mute=1&loop=1&playlist=ZBnLtKpF3l8&controls=0&modestbranding=1&rel=0'

/** Nearest ancestor (self included) carrying a Tailwind class token, colons and all. */
function ancestorWithClass(el: Element, token: string): Element | null {
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.classList.contains(token)) return n
  }
  return null
}

function renderFrames(): HTMLIFrameElement[] {
  const { container } = render(<LandingPage />)
  return [...container.querySelectorAll('iframe')] as HTMLIFrameElement[]
}

beforeEach(() => {
  // jsdom has no IntersectionObserver (useCountUp / useReveal construct one per section).
  class NoopIO {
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
  vi.stubGlobal('IntersectionObserver', NoopIO)
  vi.stubGlobal('scrollTo', vi.fn())
  // `useGoogleRating` fetches /api/google-business from an effect. Its promise chain ends
  // in `.catch(() => null)`, but that catch never runs here: tests/setup.ts replaces `fetch`
  // with a function that THROWS synchronously, so the error escapes `loadGoogleRating`
  // before any handler is attached and React unmounts the tree — measured, 21 of them, all
  // four tests failing with zero frames found. Hence a stub that returns a promise instead
  // of throwing. It never settles on purpose: a settling one would call `setData` outside
  // `act()` after the test body ended. Nothing is mocked away here — the page's real data
  // path runs, it just stays pending, exactly as it does on a slow network.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('TICKET-070 — /landing opens the video at its beginning', () => {
  it('renders exactly two video frames', () => {
    // Exactly two, never `>= 2`: a third frame would be a second place to regress, and
    // a render that produced nothing would give 0 here instead of passing vacuously.
    expect(renderFrames()).toHaveLength(2)
  })

  it('frame 0 is the mobile-only frame and frame 1 the desktop-only frame', () => {
    // Without this, "frame 0" and "frame 1" are just positions and the two tests below
    // could both be satisfied while the mobile frame is the broken one.
    const [mobile, desktop] = renderFrames()

    expect(ancestorWithClass(mobile, 'lg:hidden')).not.toBeNull()
    expect(ancestorWithClass(mobile, 'lg:block')).toBeNull()

    const desktopWrapper = ancestorWithClass(desktop, 'lg:block')
    expect(desktopWrapper).not.toBeNull()
    expect(desktopWrapper!.classList.contains('hidden')).toBe(true)
    expect(ancestorWithClass(desktop, 'lg:hidden')).toBeNull()
  })

  it('the mobile frame carries the exact src, with no start offset', () => {
    expect(renderFrames()[0].getAttribute('src')).toBe(EXPECTED_SRC)
  })

  it('the desktop frame carries the exact src, with no start offset', () => {
    expect(renderFrames()[1].getAttribute('src')).toBe(EXPECTED_SRC)
  })
})
