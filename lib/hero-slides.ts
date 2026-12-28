/**
 * The home hero carousel's slides and the rule that orders them (TICKET-066).
 *
 * One module for the five fixed product photos AND the placement rule, because
 * N and the array are the same one thing: the admin list, the carousel and the
 * hero copy all derive the slot count from `HERO_PRODUCT_SLIDES` and must never
 * disagree. Plain data and pure functions on purpose — the admin imports the
 * count without pulling a `'use client'` component (and `next/image` with it).
 *
 * Not to be confused with HOME_CAROUSEL_ITEMS (lib/home-carousel.ts, 14 items):
 * that is the product river below the hero, not the hero.
 */

export interface HeroSlide {
  id: string
  /** Missing (a hero deal with no graphic at all) → the deal placeholder box. */
  image?: string
  alt: string
  link?: string
  /** How long this slide stays before the crossfade starts. */
  dwellMs: number
  /**
   * The 1-based slot a DEAL asks for; absent means the first one. A product
   * photo never carries it — the photos fill whatever the deals leave.
   */
  position?: number
}

const PRODUCT_ALT = 'בדפוס - הדפסת חולצות בעיצוב אישי'
const PRODUCT_DWELL_MS = 5000

export const HERO_PRODUCT_SLIDES: HeroSlide[] = [
  { id: '1', image: '/assets/17c316b38_a3e2972a-35b1-4c08-a15d-c61ebe4f68712.webp', alt: PRODUCT_ALT, dwellMs: PRODUCT_DWELL_MS },
  { id: '2', image: '/assets/64ab08d41_IMG_3252.webp', alt: PRODUCT_ALT, dwellMs: PRODUCT_DWELL_MS },
  { id: '3', image: '/assets/a189e74e3_IMG_0490.webp', alt: PRODUCT_ALT, dwellMs: PRODUCT_DWELL_MS },
  { id: '4', image: '/assets/c4660170b_IMG_6179.webp', alt: PRODUCT_ALT, dwellMs: PRODUCT_DWELL_MS },
  { id: '5', image: '/assets/fdd643e9f_D747B5AC-1217-4D1F-A7B1-61C6EDE52659.webp', alt: PRODUCT_ALT, dwellMs: PRODUCT_DWELL_MS },
]

/** How many slides the hero shows: the fixed photos plus one per live hero deal. */
export function heroSlotCount(heroDealCount: number): number {
  return HERO_PRODUCT_SLIDES.length + heroDealCount
}

/**
 * The slot the admin list shows for a stored field. «Absent» is a value here —
 * the list shows 1, never an empty choice — and a value past the end shows the
 * last slot, so the owner can never pick «8» when there are only 6 slides.
 *
 * There is deliberately no lower bound: `toDeal` is the data boundary and keeps
 * a position only when it is an integer ≥ 1, so a `Math.max(1, …)` here would be
 * unreachable — dead code with no test able to kill it. Sanitise at the
 * boundary, not twice.
 */
export function heroListPosition(stored: number | undefined, slotCount: number): number {
  return stored === undefined ? 1 : Math.min(stored, slotCount)
}

/**
 * Who sits in each slot: the index of the deal that claimed it, or `null` for a
 * product photo. `positions` is one entry per hero deal, in `sortDeals` order.
 *
 * Each deal takes the first free slot AT OR AFTER the one it asks for, and
 * otherwise the nearest free slot BEFORE it. Two deals in the tail therefore
 * come out with the earlier one LAST (it takes the final slot, and the next
 * falls back in front of it) — declared in TICKET-066 §A and pinned in
 * tests/hero-slots.test.ts.
 *
 * No clamping happens here, and none is missing: a position past the end finds
 * nothing free at or after it and falls back to the last free slot, which is
 * exactly what clamping to N would have produced — an upper bound here cannot
 * be observed, so it cannot be tested either. The precondition (an integer ≥ 1,
 * or absent) is held by `toDeal`; a smaller value would simply land on the
 * first free slot, which is «first» anyway.
 */
export function arrangeHeroSlots(positions: (number | undefined)[]): (number | null)[] {
  const slots: (number | null)[] = Array.from({ length: heroSlotCount(positions.length) }, () => null)
  /** Still-free slot indices, ascending. Never empty while deals remain: there
      is one slot per deal on top of the product photos. */
  const free = slots.map((_, i) => i)

  positions.forEach((position, deal) => {
    const wanted = (position ?? 1) - 1
    const atOrAfter = free.findIndex((slot) => slot >= wanted)
    const [slot] = free.splice(atOrAfter === -1 ? free.length - 1 : atOrAfter, 1)
    slots[slot] = deal
  })

  return slots
}
