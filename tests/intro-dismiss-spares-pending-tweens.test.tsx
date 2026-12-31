import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react'
import { gsap } from 'gsap'

// TICKET-071: skipping the intro splash (wheel / click / touch, ~4 s, once per
// session) left whole sections of the home page blank — the contact form
// «אל תתקשרו אלינו, אנחנו נתקשר אליכם» rendered as bare black. `dismiss()` called
// `gsap.killTweensOf('*')`, which kills every tween of every element in the
// document, including the entrance tweens of `Reveal` / `RevealText` that are
// still waiting on their ScrollTrigger. Their `gsap.set(opacity: 0)` has already
// run by then, so the content stays transparent forever. The fix stops the
// intro's own timeline instead; this file is the detector for that.
//
// Real gsap, on purpose — a mock cannot show a tween dying. Three notes on the
// instruments, each of which looks wrong to a reader who has not measured it:
//
// 1. Real timers, never fake ones. gsap drives itself from its own rAF ticker,
//    so `vi.useFakeTimers()` does not advance a tween, it freezes it — and a
//    frozen tween never reaches the value these tests wait for.
// 2. «The timeline is stopped» is asserted as «its progress does not advance
//    across ticks», NOT as `isActive() === false`. Measured on gsap 3.15 in this
//    repo: after `tl.kill()` the timeline still reports `isActive() === true`
//    (only its `parent` link is dropped), so an `isActive()` assertion passes on
//    the broken base and fails on nothing. Each such test first proves, in the
//    same run, that the timeline it is watching is one that MOVES.
// 3. «The overlay comes down» is bounded at 2 s. The intro also carries a safety
//    timeout (4350 ms mobile / 4600 ms desktop) that drops the overlay on its
//    own, so a longer bound would be satisfied with no dismissal at all.
//
// The pending foreign tween waits on a `delay`, not on a real ScrollTrigger:
// jsdom reports a zero-size viewport, so ScrollTrigger fires its tween at once,
// and a tween that has already started is not the casualty this ticket is about.
// `killTweensOf('*')` kills a delayed tween and a ScrollTrigger-held tween alike
// (measured: the delayed fixture below dies on the base, and the live-site runs
// in the ticket are the ScrollTrigger case).

// next/image is stubbed so jsdom renders a plain <img> without the App Router
// context Next 14 expects — the same stub the hero tests use.
vi.mock('next/image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/image')>()),
  default: ({ fill, priority, ...props }: Record<string, unknown>) => (
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img data-fill={String(!!fill)} {...(props as Record<string, string>)} />
  ),
}))

import IntroOverlay from '@/components/home/IntroOverlay'

/** The overlay as the QA harness identifies it on the live page. */
const OVERLAY = 'div[aria-hidden="true"].fixed.inset-0.cursor-pointer'
const overlayEl = () => document.querySelector<HTMLElement>(OVERLAY)

/** A real-time step inside act(), so gsap's ticker runs and React flushes. */
const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

let isMobileViewport = false

/**
 * The two compositions, each with its own timeline and its own
 * `tlRef.current =` assignment: a desktop-only test would leave the mobile
 * assignment with no detector. All three handlers (onClick / onWheel /
 * onTouchMove) call the same `dismiss()`, so one gesture per layout is enough
 * here; the five gesture×viewport states are the browser harness's job.
 */
const LAYOUTS = [
  {
    name: 'desktop',
    mobile: false,
    marker: '[data-intro-tile]',
    fire: (el: HTMLElement) => fireEvent.click(el),
  },
  {
    name: 'mobile',
    mobile: true,
    marker: '[data-intro-card-m]',
    fire: (el: HTMLElement) => fireEvent.touchMove(el),
  },
] as const

beforeEach(() => {
  isMobileViewport = false
  sessionStorage.clear()
  delete window.__badfosIntroActive
  // jsdom has no matchMedia; the intro reads it for reduced motion (always
  // false here — a reduced-motion run never shows the intro at all) and for the
  // 639px layout split.
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('max-width: 639px') ? isMobileViewport : false,
  })) as unknown as typeof window.matchMedia
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  // Leave no tween running into the next test: a leaked intro timeline fires
  // another `badfos:intro-done` and another setShow(false) mid-run.
  gsap.globalTimeline.clear()
})

/**
 * Mount the intro with a foreign element left exactly as `Reveal` leaves one on
 * the home page — `opacity: 0` applied, the tween back to 1 not started — and
 * prove, in this run, that the intro actually played: the intro is skipped
 * entirely once per session and under reduced motion, and in a run where it
 * never appears every assertion below is trivially green.
 */
async function setup(layout: (typeof LAYOUTS)[number]) {
  isMobileViewport = layout.mobile

  // Records the intro's timeline WITHOUT replacing gsap: the real factory runs,
  // inside useGSAP's context, and its return value is what the component keeps
  // in `tlRef` — so what the assertions watch is the component's own timeline.
  const timelines: gsap.core.Timeline[] = []
  const realTimeline = gsap.timeline.bind(gsap)
  vi.spyOn(gsap, 'timeline').mockImplementation((vars?: gsap.TimelineVars) => {
    const tl = realTimeline(vars)
    timelines.push(tl)
    return tl
  })

  render(
    <div>
      <IntroOverlay />
      <p data-testid="foreign">חזרו אלי עם הצעה</p>
    </div>
  )
  await tick(30)

  const overlay = overlayEl()
  expect(overlay).not.toBeNull()
  expect(window.__badfosIntroActive).toBe(true)
  expect(document.querySelectorAll(layout.marker)).toHaveLength(6)
  expect(timelines).toHaveLength(1)
  const tl = timelines[0]
  expect(tl.progress()).toBeLessThan(1)

  const foreign = screen.getByTestId('foreign')
  gsap.set(foreign, { opacity: 0 })
  const pending = gsap.to(foreign, { opacity: 1, duration: 0.2, delay: 0.4 })
  expect(pending.progress()).toBe(0)
  expect(foreign.style.opacity).toBe('0')

  return {
    tl,
    foreign,
    dismiss: () => act(async () => { layout.fire(overlay!) }),
  }
}

describe.each(LAYOUTS)('dismissing the intro ($name)', (layout) => {
  it('leaves a pending foreign tween alive, and it still reaches opacity 1', async () => {
    const { foreign, dismiss } = await setup(layout)

    await dismiss()

    await waitFor(() => expect(foreign.style.opacity).toBe('1'), { timeout: 3000 })
  }, 30000)

  it('stops the intro timeline', async () => {
    const { tl, dismiss } = await setup(layout)

    // Control, same run: the timeline being watched is one that moves.
    const beforeDismiss = tl.progress()
    await tick(200)
    expect(tl.progress()).toBeGreaterThan(beforeDismiss)

    await dismiss()

    const atDismiss = tl.progress()
    await tick(400)
    expect(tl.progress()).toBe(atDismiss)
  }, 30000)

  it('takes the overlay down', async () => {
    const { dismiss } = await setup(layout)

    await dismiss()

    await waitFor(() => expect(overlayEl()).toBeNull(), { timeout: 2000 })
  }, 30000)
})
