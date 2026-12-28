import { describe, it, expect } from 'vitest'
import { HERO_PRODUCT_SLIDES, arrangeHeroSlots, heroListPosition, heroSlotCount } from '@/lib/hero-slides'

// TICKET-066: the owner wants to choose WHERE a deal sits in the hero carousel
// («איפה הוא מופיע בהירו באיזה סדר»), and the admin must offer exactly the
// slots that exist («שלא ייתן לי אופציה לשים מקום 8 כשיש 5 תמונות»).
//
// This file owns the rule itself — one pure function shared by the carousel,
// the hero copy and the admin list, so the three can never disagree:
//
//   - «no value» is slot 1, which is why «no value = first» and «today exactly
//     as yesterday» are one rule and not two;
//   - the deals are placed in sortDeals order, each taking the first free slot
//     AT OR AFTER its position, and otherwise the nearest free slot BEFORE it;
//   - the product photos fill the rest in their own order;
//   - the length is always N, and no deal and no product photo is ever lost or
//     shown twice.
//
// N is derived from the product-slide array — the count and the array are one
// thing. HOME_CAROUSEL_ITEMS (14 items) is the product river, NOT the hero.
//
// PRECONDITION, not a defence: a stored position is an integer ≥ 1 or absent,
// because `toDeal` is the data boundary that drops anything else (0, -1, 2.5 —
// a hand-edited Firestore document). `arrangeHeroSlots` therefore carries no
// clamp of its own: an upper bound is unobservable here (a position past the
// end finds nothing free at or after it and falls back to the last free slot —
// exactly what clamping to N would have produced), and a lower bound is the
// boundary's job. The admin list is the one place a clamp IS observable, and
// `heroListPosition` is that clamp.

/** One slot-table row: a letter per deal (A = first in sortDeals), «·» = a product photo. */
const row = (positions: (number | undefined)[]) =>
  arrangeHeroSlots(positions)
    .map((deal) => (deal === null ? '·' : 'ABCDE'[deal]))
    .join('')

/** Holds for every row: the length is N, and nothing is lost or doubled. */
const invariants = (positions: (number | undefined)[]) => {
  const slots = arrangeHeroSlots(positions)
  expect(slots).toHaveLength(HERO_PRODUCT_SLIDES.length + positions.length)
  positions.forEach((_, i) => expect(slots.filter((s) => s === i)).toHaveLength(1))
  expect(slots.filter((s) => s === null)).toHaveLength(HERO_PRODUCT_SLIDES.length)
}

describe('N — derived from the product slides, never a literal', () => {
  it('the five product photos are the hero’s own array, each with an image, alt and dwell', () => {
    expect(HERO_PRODUCT_SLIDES).toHaveLength(5)
    for (const slide of HERO_PRODUCT_SLIDES) {
      expect(slide.image).toMatch(/^\/assets\/.+\.webp$/)
      expect(slide.alt).toBe('בדפוס - הדפסת חולצות בעיצוב אישי')
      expect(slide.dwellMs).toBe(5000)
      expect(slide.position).toBeUndefined()
    }
    expect(new Set(HERO_PRODUCT_SLIDES.map((s) => s.id)).size).toBe(5)
  })

  it('N is the array plus the live hero deals — 5 with none, 6 with one, 8 with three', () => {
    expect(heroSlotCount(0)).toBe(HERO_PRODUCT_SLIDES.length)
    expect(heroSlotCount(0)).toBe(5)
    expect(heroSlotCount(1)).toBe(6)
    expect(heroSlotCount(3)).toBe(8)
  })
})

// The value the admin list shows for a stored field. «Absent» is a value here —
// the list shows 1, never an empty option.
describe('heroListPosition — what the admin list shows', () => {
  it('an absent field shows 1, not an empty choice', () => {
    // Paired with a stored value on purpose: «1» alone is also what a function
    // that answers 1 to everything returns, and that is not the claim.
    expect([heroListPosition(undefined, 6), heroListPosition(3, 6)]).toEqual([1, 3])
  })
  it('a value inside the range is itself', () => {
    expect(heroListPosition(1, 6)).toBe(1)
    expect(heroListPosition(4, 6)).toBe(4)
    expect(heroListPosition(6, 6)).toBe(6)
  })
  it('a value past N shows N — «מיקום 8 כשיש 5 תמונות» is the last slot, never an 8th', () => {
    expect(heroListPosition(8, 6)).toBe(6)
    expect(heroListPosition(99, 6)).toBe(6)
  })
  it('N shrinking under a stored value pulls the shown value down with it', () => {
    expect(heroListPosition(6, 5)).toBe(5)
  })
})

// The slot table of §A. The tail row is the decisive one: placing forward and
// placing backward give opposite results exactly there.
describe('the slot table', () => {
  it('a single deal with no value — exactly today’s order', () => {
    expect(row([undefined])).toBe('A·····')
    invariants([undefined])
  })

  it('several deals, all with no value — exactly today’s order (the «DTF does not move» detector)', () => {
    expect(row([undefined, undefined, undefined])).toBe('ABC·····')
    invariants([undefined, undefined, undefined])
  })

  it('two deals on the same middle slot — the earlier in sortDeals takes it, the second follows', () => {
    expect(row([3, 3])).toBe('··AB···')
    invariants([3, 3])
  })

  // DECLARED (§A asks for it): both sit in the tail and the EARLIER deal in
  // sortDeals is LAST, the later one directly before it. A takes the last slot;
  // B finds nothing free at or after 7 and falls back to the nearest free slot
  // before it.
  it('two deals at N or beyond — both in the tail, the earlier in sortDeals LAST', () => {
    expect(row([7, 7])).toBe('·····BA')
    // 9 finds nothing free at or after it either, so it lands on the same slot 7
    expect(row([9, 7])).toBe('·····BA')
    invariants([7, 7])
    invariants([9, 7])
  })

  it('slot 1 together with a deal with no value — both claim 1, sortDeals breaks it', () => {
    expect(row([1, undefined])).toBe('AB·····')
    expect(row([undefined, 1])).toBe('AB·····')
    invariants([1, undefined])
  })

  it('a deal past N with 5 photos — the last slot, and every photo still shown once', () => {
    expect(row([8])).toBe('·····A')
    invariants([8])
  })

  it('the product photos fill the gaps in their own order', () => {
    const slots = arrangeHeroSlots([3])
    expect(slots).toEqual([null, null, 0, null, null, null])
  })

  it('deals in the middle and the tail keep their own slots', () => {
    expect(row([4, 2])).toBe('·B·A···')
    expect(row([2, 4])).toBe('·A·B···')
    invariants([4, 2])
  })

  it('three deals crowding one slot run forward from it', () => {
    expect(row([6, 6, 6])).toBe('·····ABC')
    invariants([6, 6, 6])
  })

  it('no deals at all — the five product photos, nothing else', () => {
    expect(row([])).toBe('·····')
    expect(arrangeHeroSlots([])).toEqual([null, null, null, null, null])
  })
})
