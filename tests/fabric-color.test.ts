import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { stageFabricColor, DARK_FLOOR, BLACK_STAGE_RGB } from '@/components/designer/three/fabric-color'
import {
  TSHIRT_COLORS,
  SWEATSHIRT_COLORS,
  BUFF_COLORS,
  APRON_COLORS,
  CAP_COLORS,
  BABY_COLORS,
  TOTE_COLORS,
  VEST_COLORS,
} from '@/lib/constants'

// TICKET-034 (user: «רשום ירוק בקבוק ומוצג בכלל שחור»). The stage memo used to
// flatten every colour whose brightest LINEAR channel was under 0.12 to one
// fixed charcoal, so bottle green #1B4D3E (linear max 0.0742) rendered as
// black. Option (a): the palette hex stays, the stage lifts a dark colour that
// has a hue to the same floor, keeping hue + saturation; only true black keeps
// the charcoal.

const TOL = 1e-6
const HUE_TOL = 0.005

const PALETTES: Record<string, readonly { id: string; hex: string }[]> = {
  TSHIRT_COLORS,
  SWEATSHIRT_COLORS,
  BUFF_COLORS,
  APRON_COLORS,
  CAP_COLORS,
  BABY_COLORS,
  TOTE_COLORS,
  VEST_COLORS,
}

const hsl = (c: THREE.Color) => {
  const out = { h: 0, s: 0, l: 0 }
  c.getHSL(out)
  return out
}

/** The pre-existing, out-of-scope off-white rule: all channels > 0.92 are
 *  rewritten to (0.95, 0.95, 0.96), which moves the hue on purpose (apron
 *  white #F9FAFB: 0.5836 → 0.6667). Those colours are asserted explicitly
 *  below, so the hue clause of the palette guard skips them by predicate. */
const hitsWhiteRule = (hex: string) => {
  const c = new THREE.Color(hex)
  return c.r > 0.92 && c.g > 0.92 && c.b > 0.92
}

describe('stageFabricColor — unchanged rules', () => {
  // Every other expectation derives from DARK_FLOOR, so the constant itself
  // needs pinning: a floor anywhere in (0.0742, 0.125] would keep the whole
  // suite green while quietly changing what the stage renders.
  it('DARK_FLOOR is the threshold the ticket names', () => {
    expect(DARK_FLOOR).toBe(0.12)
  })

  it('true black #000000 keeps the fixed charcoal', () => {
    const c = stageFabricColor('#000000', 'tshirt')
    expect(c.r).toBeCloseTo(BLACK_STAGE_RGB[0], 10)
    expect(c.g).toBeCloseTo(BLACK_STAGE_RGB[1], 10)
    expect(c.b).toBeCloseTo(BLACK_STAGE_RGB[2], 10)
  })

  it('#FFFFFF → off-white (0.95, 0.95, 0.96)', () => {
    const c = stageFabricColor('#FFFFFF', 'tshirt')
    expect(c.r).toBeCloseTo(0.95, 10)
    expect(c.g).toBeCloseTo(0.95, 10)
    expect(c.b).toBeCloseTo(0.96, 10)
  })

  it('apron white #F9FAFB → off-white (0.95, 0.95, 0.96)', () => {
    const c = stageFabricColor('#F9FAFB', 'apron')
    expect(c.r).toBeCloseTo(0.95, 10)
    expect(c.g).toBeCloseTo(0.95, 10)
    expect(c.b).toBeCloseTo(0.96, 10)
  })
})

describe('stageFabricColor — bottle green keeps its hue', () => {
  const swatch = new THREE.Color('#1B4D3E')
  const staged = stageFabricColor('#1B4D3E', 'sweatshirt')

  it('lands exactly on the dark floor', () => {
    expect(Math.max(staged.r, staged.g, staged.b)).toBeCloseTo(DARK_FLOOR, 6)
  })

  it('still reads green: g > b > r', () => {
    expect(staged.g).toBeGreaterThan(staged.b)
    expect(staged.b).toBeGreaterThan(staged.r)
  })

  it('preserves the channel ratios of the swatch', () => {
    const k = DARK_FLOOR / Math.max(swatch.r, swatch.g, swatch.b)
    expect(staged.r).toBeCloseTo(swatch.r * k, 6)
    expect(staged.g).toBeCloseTo(swatch.g * k, 6)
    expect(staged.b).toBeCloseTo(swatch.b * k, 6)
  })

  it('preserves hue and saturation', () => {
    expect(hsl(staged).h).toBeCloseTo(hsl(swatch).h, 3)
    expect(Math.abs(hsl(staged).h - hsl(swatch).h)).toBeLessThan(HUE_TOL)
    expect(hsl(staged).s).toBeCloseTo(hsl(swatch).s, 6)
  })

  it('is not the black charcoal any more', () => {
    const black = stageFabricColor('#000000', 'sweatshirt')
    expect(staged.g - black.g).toBeGreaterThan(0.02)
  })
})

describe('palette regression guard — no colour is flattened', () => {
  for (const [name, palette] of Object.entries(PALETTES)) {
    for (const col of palette) {
      // black's charcoal max is 0.10 < the floor, by design.
      if (col.id === 'black') continue
      it(`${name}.${col.id} (${col.hex}) stays at or above the floor`, () => {
        const staged = stageFabricColor(col.hex, 'tshirt')
        expect(Math.max(staged.r, staged.g, staged.b)).toBeGreaterThanOrEqual(DARK_FLOOR - TOL)
      })
      // The off-white rule moves the hue of #FFFFFF / #F9FAFB on purpose
      // (out of scope); those two are asserted channel-for-channel above.
      const swatch = new THREE.Color(col.hex)
      if (hsl(swatch).s > 0.1 && !hitsWhiteRule(col.hex)) {
        it(`${name}.${col.id} (${col.hex}) keeps its hue`, () => {
          const staged = stageFabricColor(col.hex, 'tshirt')
          expect(Math.abs(hsl(staged).h - hsl(swatch).h)).toBeLessThan(HUE_TOL)
        })
      }
    }
  }
})

describe('unchanged-colour guard — nothing but bottle green moves', () => {
  for (const [name, palette] of Object.entries(PALETTES)) {
    for (const col of palette) {
      const swatch = new THREE.Color(col.hex)
      const mx = Math.max(swatch.r, swatch.g, swatch.b)
      if (mx < DARK_FLOOR || hitsWhiteRule(col.hex)) continue
      it(`${name}.${col.id} (${col.hex}) is byte-identical`, () => {
        const staged = stageFabricColor(col.hex, 'tshirt')
        expect(staged.r).toBe(swatch.r)
        expect(staged.g).toBe(swatch.g)
        expect(staged.b).toBe(swatch.b)
      })
    }
  }

  it('only bottle green is lifted across all palettes', () => {
    const lifted: string[] = []
    for (const palette of Object.values(PALETTES)) {
      for (const col of palette) {
        const swatch = new THREE.Color(col.hex)
        const mx = Math.max(swatch.r, swatch.g, swatch.b)
        if (mx > 0 && mx < DARK_FLOOR) lifted.push(col.hex)
      }
    }
    expect(lifted).toEqual(['#1B4D3E'])
  })
})

describe('cap saturation boost still applies after the lift', () => {
  it('cap bottle green = tshirt lift with s × 1.12, same h and l', () => {
    const tshirt = hsl(stageFabricColor('#1B4D3E', 'tshirt'))
    const cap = hsl(stageFabricColor('#1B4D3E', 'cap'))
    expect(cap.s).toBeCloseTo(Math.min(1, tshirt.s * 1.12), 6)
    expect(cap.h).toBeCloseTo(tshirt.h, 6)
    expect(cap.l).toBeCloseTo(tshirt.l, 6)
  })

  it('cap black keeps the charcoal, boosted exactly as today', () => {
    const c = new THREE.Color().setRGB(...BLACK_STAGE_RGB)
    const base = hsl(c)
    c.setHSL(base.h, Math.min(1, base.s * 1.12), base.l)
    const staged = stageFabricColor('#000000', 'cap')
    expect(staged.r).toBeCloseTo(c.r, 10)
    expect(staged.g).toBeCloseTo(c.g, 10)
    expect(staged.b).toBeCloseTo(c.b, 10)
  })
})
