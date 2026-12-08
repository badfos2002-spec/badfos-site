import { describe, it, expect } from 'vitest'
import { VARIANTS, angleForArea } from '@/components/designer/three/placements'
import type { ShirtVariant } from '@/components/designer/three/placements'
import {
  APRON_COLORS,
  BABY_COLORS,
  BUFF_COLORS,
  CAP_AREA_FILTER,
  CAP_COLORS,
  SWEATSHIRT_AREA_FILTER,
  SWEATSHIRT_COLORS,
  TOTE_AREA_FILTER,
  TOTE_COLORS,
  TSHIRT_COLORS,
  VEST_COLORS,
  getColorHex,
  getDesignAreasByProductType,
  getModel3D,
  getTshirtAreaIds,
} from '@/lib/constants'
import type { ProductType } from '@/lib/types'

// TICKET-039 — the admin order-card 3D viewer stops being shirts-only, so the
// two hand-written lists it now leans on get a guard each:
//
//  1. `VARIANTS[variant].areas` is written by hand per model, and
//     `Tshirt3DModel`'s decal loop drops a design whose area is missing from it
//     (`effByArea[d.area]` is undefined → `return null`). An area added on the
//     DESIGNER side and forgotten on the placement side therefore never shows
//     up on the admin's model — silently, with no error anywhere.
//  2. `anglesForItem` turns the variant's own placement keys into buttons via
//     `angleForArea`, and the only labels that exist are «קדימה» (0) and «גב»
//     (π). A future side-facing placement would get no button at all, which is
//     the same class of bug.
//
// Both tests read the real tables — there is no second mapping here to drift.

/** Every product / sub-type pair a real order can carry, and the model it
 *  resolves to: 16 rows over the 15 reachable variants — cotton and dri-fit
 *  share the `tshirt` model. The flat `tote` variant is the one `VARIANTS` key
 *  no product/sub-type reaches: `getModel3D('tote')` serves `totevolume`. */
const PRODUCTS: readonly {
  label: string
  productType: ProductType
  fabricType?: string
  variant: ShirtVariant
}[] = [
  { label: 'חולצת כותנה', productType: 'tshirt', fabricType: 'cotton', variant: 'tshirt' },
  { label: 'חולצת דרייפיט', productType: 'tshirt', fabricType: 'dri-fit', variant: 'tshirt' },
  { label: 'פולו', productType: 'tshirt', fabricType: 'polo', variant: 'polo' },
  { label: 'אוברסייז', productType: 'tshirt', fabricType: 'oversized', variant: 'oversized' },
  { label: 'שרוול ארוך', productType: 'tshirt', fabricType: 'long-sleeve', variant: 'longsleeve' },
  { label: 'פוטר', productType: 'sweatshirt', fabricType: 'putter', variant: 'sweatshirt' },
  { label: 'קפוצ׳ון קנגרו', productType: 'sweatshirt', fabricType: 'kangaroo', variant: 'hoodie' },
  { label: 'קפוצ׳ון רוכסן', productType: 'sweatshirt', fabricType: 'zip', variant: 'ziphoodie' },
  { label: 'כובע טמבל', productType: 'cap', fabricType: 'tembel', variant: 'cap' },
  { label: 'כובע רשת', productType: 'cap', fabricType: 'mesh', variant: 'meshcap' },
  { label: 'תיק קנבס', productType: 'tote', fabricType: 'volume', variant: 'totevolume' },
  { label: 'תיק שרוכים', productType: 'tote', fabricType: 'drawstring', variant: 'dsbag' },
  { label: 'באף', productType: 'buff', variant: 'buff' },
  { label: 'סינר', productType: 'apron', variant: 'apron' },
  { label: 'בגד גוף', productType: 'baby', variant: 'baby' },
  { label: 'וסט', productType: 'vest', variant: 'vest' },
]

/**
 * The area ids the DESIGNER side offers for this product / sub-type — read
 * from the very helpers and filters the designer pages read:
 * `getTshirtAreaIds` (DesignStep / TshirtDesigner), `SWEATSHIRT_AREA_FILTER`
 * (app/designer/sweatshirt), `CAP_AREA_FILTER` (app/designer/cap),
 * `TOTE_AREA_FILTER` (app/designer/tote). Buff / apron / baby / vest have no
 * sub-type and no filter, so they offer their whole area table.
 */
function designerAreaIds(productType: ProductType, subType?: string): string[] {
  const all = getDesignAreasByProductType(productType).map(a => a.id as string)
  switch (productType) {
    case 'tshirt':
      return getTshirtAreaIds(subType)
    case 'sweatshirt':
      return SWEATSHIRT_AREA_FILTER[subType ?? ''] ?? all
    case 'cap':
      return CAP_AREA_FILTER[subType ?? ''] ?? all
    case 'tote':
      return TOTE_AREA_FILTER[subType ?? ''] ?? all
    default:
      return all
  }
}

const SHOULDERS = ['shoulder_right', 'shoulder_left']

describe('every area the designer offers has a placement on the model the admin sees', () => {
  it('the table reaches every VARIANTS entry except the flat tote — 15 of 16', () => {
    // EQUALITY, not a subset: a variant added to `VARIANTS` with no `getModel3D`
    // row (or a row added with no table entry here) goes red, instead of staying
    // silently uncovered by every assertion below.
    const reached = new Set(PRODUCTS.map(p => p.variant))
    const expected = Object.keys(VARIANTS).filter(v => v !== 'tote')

    expect([...reached].sort()).toEqual([...expected].sort())
    expect(reached.size).toBe(15)
  })

  it.each(PRODUCTS)('$label: $productType/$fabricType → $variant', ({ productType, fabricType, variant }) => {
    expect(getModel3D(productType, fabricType)).toEqual({
      variant,
      url: expect.stringMatching(/^\/models\/.+\.glb$/),
    })

    const placements = Object.keys(VARIANTS[variant].areas)
    const offered = designerAreaIds(productType, fabricType)

    expect(offered.length).toBeGreaterThan(0)
    expect(offered.filter(a => !placements.includes(a))).toEqual([])
  })
})

describe('every placement the viewer can turn to has a button label', () => {
  // `anglesForItem` only knows «קדימה» (0) and «גב» (π); a placement at any
  // other yaw would get no button, so the producer could never face it.
  it.each(Object.keys(VARIANTS) as ShirtVariant[])(
    '%s: every non-shoulder placement faces 0 or π',
    variant => {
      const odd = Object.keys(VARIANTS[variant].areas)
        .filter(a => !SHOULDERS.includes(a))
        .filter(a => {
          const angle = angleForArea(variant, a)
          return angle !== 0 && angle !== Math.PI
        })

      expect(odd).toEqual([])
    }
  )

  it('the shoulders are the quarter turns, and mirror each other', () => {
    // Pinned here too, because the derivation above deliberately skips them:
    // a shoulder gets a button from the item's designs, not from the table.
    expect(angleForArea('tshirt', 'shoulder_right')).toBeCloseTo(Math.PI / 2, 10)
    expect(angleForArea('tshirt', 'shoulder_left')).toBeCloseTo(-Math.PI / 2, 10)
  })
})

// TICKET-039 §3 — the viewer passes `getColorHex(item.color, item.productType)`
// to the stage for EVERY product now, not just shirts. This documents that each
// product's own palette resolves against its own hex: color ids are not
// globally unique ('red' is #A81C22 on a shirt and #8A0303 on a buff), so a
// missing `PRODUCT_COLOR_PALETTES` entry would silently serve another product's
// shade. Nothing here is a change — `getColorHex` is global and stays untouched.
const PALETTES: readonly { productType: ProductType; palette: readonly { id: string; hex: string }[] }[] = [
  { productType: 'tshirt', palette: TSHIRT_COLORS },
  { productType: 'sweatshirt', palette: SWEATSHIRT_COLORS },
  { productType: 'cap', palette: CAP_COLORS },
  { productType: 'buff', palette: BUFF_COLORS },
  { productType: 'apron', palette: APRON_COLORS },
  { productType: 'baby', palette: BABY_COLORS },
  { productType: 'tote', palette: TOTE_COLORS },
  { productType: 'vest', palette: VEST_COLORS },
]

describe('getColorHex resolves every product own palette', () => {
  it.each(PALETTES)('$productType', ({ productType, palette }) => {
    expect(palette.length).toBeGreaterThan(0)
    for (const color of palette) {
      expect(getColorHex(color.id, productType)).toBe(color.hex)
    }
  })

  it('a palette id never falls back to black by accident', () => {
    const blacks = PALETTES.flatMap(({ productType, palette }) =>
      palette
        .filter(c => c.hex.toUpperCase() !== '#000000')
        .filter(c => getColorHex(c.id, productType) === '#000000')
        .map(c => `${productType}/${c.id}`)
    )

    expect(blacks).toEqual([])
  })
})
