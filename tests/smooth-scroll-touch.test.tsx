import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

// TICKET-037: Lenis plus a permanent gsap.ticker rAF cost 12.5 s of main thread
// on the slowed mobile profile, on every phone, for a smoothing nobody asked
// for on a touch screen. On a coarse pointer the provider now returns before
// Lenis exists — native scroll, and ScrollTrigger keeps listening to `scroll`
// itself. The fine-pointer case is pinned here too, so removing the guard or
// removing Lenis from the desktop both show up as a red.

const spy = vi.hoisted(() => ({
  ctor: vi.fn(),
  on: vi.fn(),
  destroy: vi.fn(),
  tickerAdd: vi.fn(),
  tickerRemove: vi.fn(),
  lagSmoothing: vi.fn(),
  registerPlugin: vi.fn(),
  queries: [] as string[],
}))

vi.mock('lenis', () => ({
  default: class Lenis {
    constructor(options: unknown) { spy.ctor(options) }
    on = spy.on
    raf = vi.fn()
    destroy = spy.destroy
  },
}))

vi.mock('gsap', () => ({
  gsap: {
    registerPlugin: spy.registerPlugin,
    ticker: { add: spy.tickerAdd, remove: spy.tickerRemove, lagSmoothing: spy.lagSmoothing },
  },
}))

vi.mock('gsap/ScrollTrigger', () => ({ ScrollTrigger: { update: vi.fn() } }))

import SmoothScrollProvider from '@/components/common/SmoothScrollProvider'

function stubMatchMedia({ coarse, reduced }: { coarse: boolean; reduced: boolean }) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (q: string) => {
      spy.queries.push(q)
      const matches = q.includes('pointer: coarse') ? coarse : q.includes('prefers-reduced-motion') ? reduced : false
      return { matches, media: q, addEventListener() {}, removeEventListener() {} }
    },
  })
}

beforeEach(() => {
  spy.ctor.mockClear(); spy.on.mockClear(); spy.destroy.mockClear()
  spy.tickerAdd.mockClear(); spy.tickerRemove.mockClear(); spy.lagSmoothing.mockClear()
  spy.queries.length = 0
})

describe('SmoothScrollProvider', () => {
  it('coarse pointer (phone): no Lenis, no gsap ticker, no lagSmoothing', () => {
    stubMatchMedia({ coarse: true, reduced: false })
    render(<SmoothScrollProvider><p>תוכן</p></SmoothScrollProvider>)
    expect(spy.ctor).not.toHaveBeenCalled()
    expect(spy.tickerAdd).not.toHaveBeenCalled()
    expect(spy.lagSmoothing).not.toHaveBeenCalled()
    expect(screen.getByText('תוכן')).toBeInTheDocument()
  })

  it('asks for the pointer with the exact media query', () => {
    stubMatchMedia({ coarse: true, reduced: false })
    render(<SmoothScrollProvider><p>תוכן</p></SmoothScrollProvider>)
    expect(spy.queries).toContain('(pointer: coarse)')
  })

  it('fine pointer (desktop): Lenis still runs, on the gsap ticker, and is torn down on unmount', () => {
    stubMatchMedia({ coarse: false, reduced: false })
    const view = render(<SmoothScrollProvider><p>תוכן</p></SmoothScrollProvider>)
    expect(spy.ctor).toHaveBeenCalledTimes(1)
    expect(spy.ctor).toHaveBeenCalledWith({ duration: 1.1, smoothWheel: true })
    expect(spy.tickerAdd).toHaveBeenCalledTimes(1)
    expect(spy.lagSmoothing).toHaveBeenCalledWith(0)
    view.unmount()
    expect(spy.tickerRemove).toHaveBeenCalledTimes(1)
    expect(spy.destroy).toHaveBeenCalledTimes(1)
  })

  it('reduced motion on a fine pointer: still no Lenis', () => {
    stubMatchMedia({ coarse: false, reduced: true })
    render(<SmoothScrollProvider><p>תוכן</p></SmoothScrollProvider>)
    expect(spy.ctor).not.toHaveBeenCalled()
    expect(spy.tickerAdd).not.toHaveBeenCalled()
  })

  it('coarse pointer and reduced motion together: no Lenis', () => {
    stubMatchMedia({ coarse: true, reduced: true })
    render(<SmoothScrollProvider><p>תוכן</p></SmoothScrollProvider>)
    expect(spy.ctor).not.toHaveBeenCalled()
    expect(spy.tickerAdd).not.toHaveBeenCalled()
  })
})
