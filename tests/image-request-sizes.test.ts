import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SLIDE_SIZES } from '@/components/home/HeroCarousel'

// TICKET-037 D: `sizes` is what the browser picks a width from, so an inflated
// `sizes` costs bytes on every device. The Lighthouse run (412 px viewport, DPR
// 1.75) caught two cases, and these pin the arithmetic behind the fix so a
// padding or box change shows up as a test diff rather than as a blurry or
// oversized image:
//
//   - the five hero product photos asked for 100vw (412 → 721 → the 750 bucket)
//     for a box that is 356 px wide: 100vw minus the hero container's px-4 (32)
//     and the card's own p-3 (24) = 56 px → 623 → the 640 bucket;
//   - the intro logo asked for sizes="336px" at quality 95 and downloaded a
//     640×640 PNG (64 KB) for a 96×96 render.
//
// Read from the source on purpose: both are static JSX props, there is no
// behaviour to drive, and the intro's gsap timeline is out of scope.

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

describe('the hero slide box', () => {
  it('both branches share one sizes string — they share one box', () => {
    const src = read('components/home/HeroCarousel.tsx')
    expect(SLIDE_SIZES).toBe('(max-width: 768px) calc(100vw - 56px), 550px')
    // the deal branch (optimizer attrs) and the product branch (next/image)
    expect(src.split('SLIDE_SIZES').length - 1).toBeGreaterThanOrEqual(3)
    expect(src).toContain('sizes={SLIDE_SIZES}')
    expect(src).not.toContain('sizes="(max-width: 768px) 100vw, 550px"')
  })

  it('the 56 px is traceable to the padding it comes from', () => {
    const src = read('components/home/HeroCarousel.tsx')
    expect(src).toMatch(/px-4 \(2×16\)/)
    expect(src).toMatch(/p-3 \(2×12\)/)
  })
})

describe('the intro logo', () => {
  const src = read('components/home/IntroOverlay.tsx')
  const logos = src.split('\n').filter((l) => l.includes('src="/logo.png"'))

  it('has two instances, and neither asks for 336px or a custom quality', () => {
    expect(logos).toHaveLength(2)
    for (const line of logos) {
      expect(line).not.toContain('sizes="336px"')
      expect(line).not.toContain('quality=')
    }
  })

  it('each asks for the box it actually renders in', () => {
    // the portrait overlay's logo sits in h-24 w-24
    expect(logos.some((l) => l.includes('sizes="96px"'))).toBe(true)
    // the wide overlay's logo is h-20 w-20, sm:h-28 sm:w-28
    expect(logos.some((l) => l.includes('sizes="(max-width: 640px) 80px, 112px"'))).toBe(true)
  })
})
