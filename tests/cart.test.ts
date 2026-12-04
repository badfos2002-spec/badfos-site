import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { useCart } from '@/hooks/useCart'
import { applyPricingOverrides } from '@/lib/constants'
import type { DesignArea, DesignAreaType, PackageCartItem, ProductConfig } from '@/lib/types'

// TICKET-002: characterization tests for the cart store. These pin the
// behaviour the store has TODAY — they were green on the first run and no
// production file was touched to make them pass.
//
// Every expected number is a literal computed by hand from lib/constants.ts,
// with the arithmetic written next to it. Nothing here calls
// calculateItemPrice / calculateTotalPrice / generateCartItemId to obtain an
// expectation: a test that asks the implementation what it expects proves
// nothing. The ids are therefore asserted only by their readable shape (their
// FORMAT is already pinned in tests/enlarge-cart-id.test.ts and
// tests/pricing.test.ts) — here they exist to show which line the store merged
// into, split off, or kept.
//
// The constants behind the literals:
//   BASE_PRICES.tshirt 37, BASE_PRICES.sweatshirt 53
//   FABRIC_TYPES cotton surcharge 0
//   TSHIRT/SWEATSHIRT_DESIGN_AREAS: front_full 10, back 10, chest_logo 5
//   STANDARD_SIZES: XS..XXL 0, 3XL 12, 4XL 12
// The admin can override all of them at runtime (a module-level
// _pricingOverrides inside lib/constants.ts), so every test resets the
// overrides — with them empty the literals above are the live prices.

beforeEach(() => {
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
  localStorage.clear()
  applyPricingOverrides({})
})

afterEach(() => {
  applyPricingOverrides({})
})

function design(
  area: DesignAreaType,
  fileName: string,
  imageUrl: string
): DesignArea {
  return { area, areaName: area, imageUrl, fileName }
}

// A FUNCTION, not a shared constant: addItem stores config.sizes by reference
// and the merge path mutates a size object in place, so a shared fixture would
// carry a previous test's quantities.
function fixtureA(sizes: { size: string; quantity: number }[] = [
  { size: 'M', quantity: 2 },
  { size: 'L', quantity: 3 },
]): ProductConfig {
  return {
    productType: 'tshirt',
    fabricType: 'cotton',
    color: 'black',
    designs: [design('chest_logo', 'logo.png', 'https://example.com/logo.png')],
    sizes,
  }
}

// Fixture A priced by hand: 37 (tshirt) + 0 (cotton) + 5 (chest_logo)
// + 0 (M and L carry no surcharge) + 0 (chest_logo cannot be enlarged) = 42.
// 2 + 3 = 5 units → 42 × 5 = 210.
const A_PRICE_PER_UNIT = 42
const A_ID = /^tshirt-cotton-black-chest_logo:logo\.png:[0-9a-z]+$/

// The same t-shirt, white, with a full-front print instead — used for
// replaceItem, where the id must stay the one the line was born with.
function fixtureB(): ProductConfig {
  return {
    productType: 'tshirt',
    fabricType: 'cotton',
    color: 'white',
    designs: [design('front_full', 'art.png', 'https://example.com/art.png')],
    sizes: [
      { size: 'L', quantity: 1 },
      { size: '3XL', quantity: 1 },
    ],
  }
}

function pkg(
  overrides: Partial<Omit<PackageCartItem, 'id' | 'totalPrice'>> = {}
): Omit<PackageCartItem, 'id' | 'totalPrice'> {
  return {
    packageId: 'p1',
    packageName: 'חבילת 10 חולצות',
    quantity: 10,
    pricePerUnit: 40,
    graphicDesignerCost: 150,
    ...overrides,
  }
}

describe('addItem — a new line', () => {
  it('prices a t-shirt with a chest logo at 37 + 5 = 42 per unit, 210 for 5 units', () => {
    useCart.getState().addItem(fixtureA())

    const { items } = useCart.getState()
    expect(items).toHaveLength(1)
    expect(items[0].pricePerUnit).toBe(42)
    expect(items[0].totalQuantity).toBe(5)
    expect(items[0].totalPrice).toBe(210)
    expect(items[0].id).toMatch(A_ID)
    expect(items[0].color).toBe('black')
    expect(items[0].sizes).toEqual([
      { size: 'M', quantity: 2 },
      { size: 'L', quantity: 3 },
    ])
  })

  it('keeps a zero-quantity size on a NEW line — only the merge path drops it', () => {
    // The new-item branch does no validation at all; `if (newSize.quantity < 1)
    // return` lives in the merge branch only. So the M:0 row survives.
    useCart.getState().addItem(
      fixtureA([
        { size: 'M', quantity: 0 },
        { size: 'L', quantity: 2 },
      ])
    )

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([
      { size: 'M', quantity: 0 },
      { size: 'L', quantity: 2 },
    ])
    // 0 + 2 = 2 units, and the surcharge averages over 2: (0×0 + 0×2) / 2 = 0.
    expect(item.totalQuantity).toBe(2)
    expect(item.pricePerUnit).toBe(42)
    expect(item.totalPrice).toBe(84)
  })

  it('keeps a NEGATIVE quantity on a new line, and keeps it BY VALUE', () => {
    // Same missing validation as the row above, one step uglier: a negative
    // quantity reaches the line and is subtracted from the total. Asserted on
    // the numbers, not on the array identity — a clamp applied in place would
    // leave the array reference intact (so the aliasing test below would still
    // pass) and only these three values would move.
    useCart.getState().addItem(
      fixtureA([
        { size: 'M', quantity: -1 },
        { size: 'L', quantity: 3 },
      ])
    )

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([
      { size: 'M', quantity: -1 },
      { size: 'L', quantity: 3 },
    ])
    // -1 + 3 = 2 units; the surcharge averages to (0×-1 + 0×3) / 2 = 0 → 42
    // per unit → 84. Clamping the -1 to 0 would give 3 units → 126.
    expect(item.totalQuantity).toBe(2)
    expect(item.pricePerUnit).toBe(42)
    expect(item.totalPrice).toBe(84)
  })

  it('averages the size surcharge by quantity: 3 M + 1 3XL is 45, not 54', () => {
    // 37 + 5 + (0×3 + 12×1) / (3 + 1) = 37 + 5 + 3 = 45. Summing the
    // surcharges would give 54, charging the largest would give 49.
    useCart.getState().addItem(
      fixtureA([
        { size: 'M', quantity: 3 },
        { size: '3XL', quantity: 1 },
      ])
    )

    const [item] = useCart.getState().items
    expect(item.pricePerUnit).toBe(45)
    expect(item.totalQuantity).toBe(4)
    expect(item.totalPrice).toBe(180)
  })

  it('leaves the weighted average fractional when it is: 6 M + 1 3XL is 48.714…', () => {
    // 37 + 10 (front_full) + (12×1) / 7 = 47 + 1.714285… = 48.714285…
    // and 7 units × that = 341. Nothing rounds it on the way into the cart.
    useCart.getState().addItem({
      productType: 'tshirt',
      fabricType: 'cotton',
      color: 'black',
      designs: [design('front_full', 'art.png', 'https://example.com/art.png')],
      sizes: [
        { size: 'M', quantity: 6 },
        { size: '3XL', quantity: 1 },
      ],
    })

    const [item] = useCart.getState().items
    expect(item.pricePerUnit).toBeCloseTo(48.714286, 5)
    expect(item.totalQuantity).toBe(7)
    expect(item.totalPrice).toBeCloseTo(341, 5)
  })

  it('prices a sweatshirt from its own base: 53 + 10 (back) = 63', () => {
    useCart.getState().addItem({
      productType: 'sweatshirt',
      fabricType: 'kangaroo',
      color: 'black',
      designs: [design('back', 'art.png', 'https://example.com/art.png')],
      sizes: [{ size: 'L', quantity: 2 }],
    })

    const [item] = useCart.getState().items
    expect(item.pricePerUnit).toBe(63)
    expect(item.totalPrice).toBe(126)
    expect(item.id).toMatch(/^sweatshirt-kangaroo-black-back:art\.png:[0-9a-z]+$/)
  })
})

describe('addItem — merging into an identical line', () => {
  it('adds to a size already there, appends one that is not, and skips a quantity below 1', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem(
      fixtureA([
        { size: 'M', quantity: 1 }, // 2 + 1 = 3
        { size: 'XL', quantity: 4 }, // appended
        { size: 'S', quantity: 0 }, // skipped — never becomes a row
      ])
    )

    const { items } = useCart.getState()
    expect(items).toHaveLength(1)
    expect(items[0].sizes).toEqual([
      { size: 'M', quantity: 3 },
      { size: 'L', quantity: 3 },
      { size: 'XL', quantity: 4 },
    ])
    // 3 + 3 + 4 = 10 units, all without a surcharge → 42 × 10 = 420.
    expect(items[0].totalQuantity).toBe(10)
    expect(items[0].pricePerUnit).toBe(42)
    expect(items[0].totalPrice).toBe(420)
  })

  it('skips a quantity below 1 for a size that is already in the line', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem(fixtureA([{ size: 'M', quantity: 0 }]))

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([
      { size: 'M', quantity: 2 },
      { size: 'L', quantity: 3 },
    ])
    expect(item.totalQuantity).toBe(5)
    expect(item.totalPrice).toBe(210)
  })

  it('skips a NEGATIVE quantity for a size already in the line', () => {
    // The guard reads `quantity < 1`, and for a size already in the line only
    // a negative delta can show that: adding 0 to 2 is numerically a no-op, so
    // the test above would pass even with the guard gone. This one would not.
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem(fixtureA([{ size: 'M', quantity: -1 }]))

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([
      { size: 'M', quantity: 2 },
      { size: 'L', quantity: 3 },
    ])
    // Without the guard M would be 2 + (-1) = 1 → 4 units → 42 × 4 = 168.
    expect(item.totalQuantity).toBe(5)
    expect(item.totalPrice).toBe(210)
  })

  it('caps an existing size at 999: 2 + 1000 becomes 999', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem(fixtureA([{ size: 'M', quantity: 1000 }]))

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([
      { size: 'M', quantity: 999 },
      { size: 'L', quantity: 3 },
    ])
    // 999 + 3 = 1002 units → 42 × 1002 = 42084.
    expect(item.totalQuantity).toBe(1002)
    expect(item.totalPrice).toBe(42084)
  })

  it('caps an appended size at 999 too: 1500 arrives as 999', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem(fixtureA([{ size: 'XL', quantity: 1500 }]))

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([
      { size: 'M', quantity: 2 },
      { size: 'L', quantity: 3 },
      { size: 'XL', quantity: 999 },
    ])
    // 2 + 3 + 999 = 1004 units → 42 × 1004 = 42168.
    expect(item.totalQuantity).toBe(1004)
    expect(item.totalPrice).toBe(42168)
  })
})

describe('addItem — the merge writes through to the caller (recorded, not endorsed)', () => {
  it('rewrites the quantity inside the object the caller passed to the FIRST add', () => {
    // The new-line branch spreads the config ({ ...config }), so the stored
    // line holds the caller's very sizes array; the merge branch then copies
    // that array shallowly and assigns into the size object in place. The
    // config object a caller still holds therefore changes under it. This is
    // why every fixture in this file is a factory — a shared one would carry a
    // previous test's quantities, and useCart.setState would not undo it.
    const config = fixtureA()
    useCart.getState().addItem(config)
    expect(useCart.getState().items[0].sizes).toBe(config.sizes)

    useCart.getState().addItem(fixtureA([{ size: 'M', quantity: 1 }]))

    // 2 + 1 = 3, written into the caller's own object.
    expect(config.sizes[0]).toEqual({ size: 'M', quantity: 3 })
  })
})

describe('addItem — what must NOT merge', () => {
  it('a different artwork on the same product, colour and area is its own line', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem({
      ...fixtureA(),
      designs: [design('chest_logo', 'logo.png', 'https://example.com/logo2.png')],
    })

    const { items } = useCart.getState()
    expect(items).toHaveLength(2)
    expect(items[0].id).not.toBe(items[1].id)
    expect(items[0].totalPrice).toBe(210)
    expect(items[1].totalPrice).toBe(210)
    expect(useCart.getState().getCartItemCount()).toBe(2)
    expect(useCart.getState().getCartTotal()).toBe(420)
  })
})

describe('replaceItem', () => {
  it('keeps the ORIGINAL id while replacing the configuration, and reprices', () => {
    useCart.getState().addItem(fixtureA())
    const originalId = useCart.getState().items[0].id

    useCart.getState().replaceItem(originalId, fixtureB())

    const { items } = useCart.getState()
    expect(items).toHaveLength(1)
    expect(items[0].id).toBe(originalId)
    // The id is deliberately stale: it still describes the black chest-logo
    // shirt while the line now holds the white full-front one.
    expect(items[0].id).toMatch(A_ID)
    expect(items[0].color).toBe('white')
    expect(items[0].designs[0].area).toBe('front_full')
    // 37 + 10 (front_full) + (0×1 + 12×1) / (1 + 1) = 47 + 6 = 53, 2 units → 106.
    expect(items[0].pricePerUnit).toBe(53)
    expect(items[0].totalQuantity).toBe(2)
    expect(items[0].totalPrice).toBe(106)
  })

  it('clears editingItemId', () => {
    useCart.getState().addItem(fixtureA())
    const originalId = useCart.getState().items[0].id
    useCart.getState().setEditingItem(originalId)
    expect(useCart.getState().editingItemId).toBe(originalId)

    useCart.getState().replaceItem(originalId, fixtureB())

    expect(useCart.getState().editingItemId).toBeNull()
  })

  it('falls back to addItem on an unknown id — a new line with its own id', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().setEditingItem('ghost-id')

    useCart.getState().replaceItem('ghost-id', fixtureB())

    const { items } = useCart.getState()
    expect(items).toHaveLength(2)
    expect(items[0].totalPrice).toBe(210)
    expect(items[1].id).not.toBe('ghost-id')
    expect(items[1].id).toMatch(/^tshirt-cotton-white-front_full:art\.png:[0-9a-z]+$/)
    expect(items[1].pricePerUnit).toBe(53)
    expect(items[1].totalPrice).toBe(106)
    // The fallback returns straight after addItem, so editingItemId is NOT
    // cleared on this path — only on the path that found the line.
    expect(useCart.getState().editingItemId).toBe('ghost-id')
  })
})

describe('updateItemQuantity', () => {
  it('recomputes the price for the new sizes', () => {
    useCart.getState().addItem(fixtureA())
    const id = useCart.getState().items[0].id

    useCart.getState().updateItemQuantity(id, [
      { size: 'M', quantity: 2 },
      { size: '3XL', quantity: 2 },
    ])

    const [item] = useCart.getState().items
    // 37 + 5 + (0×2 + 12×2) / (2 + 2) = 42 + 6 = 48, 4 units → 192.
    expect(item.pricePerUnit).toBe(48)
    expect(item.totalQuantity).toBe(4)
    expect(item.totalPrice).toBe(192)
  })

  it('removes the line entirely when the new total quantity is 0', () => {
    useCart.getState().addItem(fixtureA())
    const id = useCart.getState().items[0].id

    useCart.getState().updateItemQuantity(id, [
      { size: 'M', quantity: 0 },
      { size: 'L', quantity: 0 },
    ])

    expect(useCart.getState().items).toHaveLength(0)
  })

  it('does nothing for an id that is not in the cart', () => {
    useCart.getState().addItem(fixtureA())

    useCart.getState().updateItemQuantity('ghost-id', [{ size: 'XL', quantity: 9 }])

    const { items } = useCart.getState()
    expect(items).toHaveLength(1)
    expect(items[0].pricePerUnit).toBe(42)
    expect(items[0].totalPrice).toBe(210)
  })
})

describe('repriceItems', () => {
  it('is idempotent on an unchanged cart', () => {
    useCart.getState().addItem(fixtureA())

    useCart.getState().repriceItems()
    useCart.getState().repriceItems()

    const [item] = useCart.getState().items
    expect(item.pricePerUnit).toBe(42)
    expect(item.totalPrice).toBe(210)
  })

  it('repairs a stale price carried in from localStorage', () => {
    useCart.getState().addItem(fixtureA())
    const [stored] = useCart.getState().items
    useCart.setState({ items: [{ ...stored, pricePerUnit: 1, totalPrice: 5 }] })

    useCart.getState().repriceItems()

    const [item] = useCart.getState().items
    expect(item.pricePerUnit).toBe(42)
    expect(item.totalPrice).toBe(210)
  })

  it('multiplies by the STORED totalQuantity, not by the sizes it holds', () => {
    useCart.getState().addItem(fixtureA())
    const [stored] = useCart.getState().items
    // A line whose sizes and totalQuantity disagree — what a cart written by
    // an older build can look like in localStorage. repriceItems takes the
    // per-unit price from the sizes but the quantity from the stored field.
    useCart.setState({ items: [{ ...stored, sizes: [{ size: 'M', quantity: 1 }] }] })

    useCart.getState().repriceItems()

    const [item] = useCart.getState().items
    // 37 + 5 + 0 = 42 per unit, × the STORED 5 = 210. Taking the quantity from
    // the sizes instead would have given 42 × 1 = 42.
    expect(item.pricePerUnit).toBe(42)
    expect(item.totalQuantity).toBe(5)
    expect(item.totalPrice).toBe(210)
  })

  it('picks up the admin price that loaded after the item was added', () => {
    useCart.getState().addItem(fixtureA())
    expect(useCart.getState().items[0].pricePerUnit).toBe(42)

    // A cotton tee at 50 instead of 37. The print prices are untouched by this
    // document, so chest_logo stays at the code default 5.
    applyPricingOverrides({ products: { tshirt: { base: { cotton: 50 } } } })
    useCart.getState().repriceItems()

    const [item] = useCart.getState().items
    // 50 + 5 = 55 per unit, 5 units → 275.
    expect(item.pricePerUnit).toBe(55)
    expect(item.totalPrice).toBe(275)
  })
})

describe('packages', () => {
  it('addPackage builds the id from the package id and prices quantity × unit + designer', () => {
    useCart.getState().addPackage(pkg())

    const { packageItems } = useCart.getState()
    expect(packageItems).toHaveLength(1)
    expect(packageItems[0].id).toBe('package-p1')
    // 10 × 40 + 150 = 550.
    expect(packageItems[0].totalPrice).toBe(550)
    expect(packageItems[0].quantity).toBe(10)
  })

  it('re-adding the same packageId REPLACES it instead of merging', () => {
    useCart.getState().addPackage(pkg())
    useCart.getState().addPackage(pkg({ quantity: 3 }))

    const { packageItems } = useCart.getState()
    expect(packageItems).toHaveLength(1)
    expect(packageItems[0].quantity).toBe(3)
    // 3 × 40 + 150 = 270. Merging the quantities would have given 13 → 670.
    expect(packageItems[0].totalPrice).toBe(270)
  })

  it('two different packageIds live side by side', () => {
    useCart.getState().addPackage(pkg())
    useCart.getState().addPackage(pkg({ packageId: 'p2', quantity: 2, pricePerUnit: 60, graphicDesignerCost: 0 }))

    const { packageItems } = useCart.getState()
    expect(packageItems.map((p) => p.id)).toEqual(['package-p1', 'package-p2'])
    // 2 × 60 + 0 = 120.
    expect(packageItems[1].totalPrice).toBe(120)
  })

  it('updatePackageQuantity reprices with the designer cost still added once', () => {
    useCart.getState().addPackage(pkg())

    useCart.getState().updatePackageQuantity('package-p1', 5)

    const [item] = useCart.getState().packageItems
    // 5 × 40 + 150 = 350.
    expect(item.quantity).toBe(5)
    expect(item.totalPrice).toBe(350)
  })

  it('updatePackageQuantity with 0 or a negative number removes the package', () => {
    useCart.getState().addPackage(pkg())
    useCart.getState().updatePackageQuantity('package-p1', 0)
    expect(useCart.getState().packageItems).toHaveLength(0)

    useCart.getState().addPackage(pkg())
    useCart.getState().updatePackageQuantity('package-p1', -2)
    expect(useCart.getState().packageItems).toHaveLength(0)
  })

  it('updatePackageQuantity does nothing for an unknown id', () => {
    useCart.getState().addPackage(pkg())

    useCart.getState().updatePackageQuantity('package-ghost', 7)

    const { packageItems } = useCart.getState()
    expect(packageItems).toHaveLength(1)
    expect(packageItems[0].quantity).toBe(10)
    expect(packageItems[0].totalPrice).toBe(550)
  })

  it('removePackage removes it', () => {
    useCart.getState().addPackage(pkg())

    useCart.getState().removePackage('package-p1')

    expect(useCart.getState().packageItems).toHaveLength(0)
  })
})

describe('removeItem', () => {
  it('removes only the line with that id', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addItem({
      ...fixtureA(),
      designs: [design('chest_logo', 'logo.png', 'https://example.com/logo2.png')],
    })
    const survivorId = useCart.getState().items[1].id

    useCart.getState().removeItem(useCart.getState().items[0].id)

    const { items } = useCart.getState()
    expect(items).toHaveLength(1)
    expect(items[0].id).toBe(survivorId)
  })

  it('leaves editingItemId pointing at the line it just removed', () => {
    // Same shape as the clearCart pin: removeItem touches the items array
    // only, so the editing marker outlives the line it refers to.
    useCart.getState().addItem(fixtureA())
    const id = useCart.getState().items[0].id
    useCart.getState().setEditingItem(id)

    useCart.getState().removeItem(id)

    expect(useCart.getState().items).toHaveLength(0)
    expect(useCart.getState().editingItemId).toBe(id)
  })
})

describe('getters', () => {
  it('getCartTotal and getCartSubtotal both sum items and packages', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addPackage(pkg())

    // 210 (the shirts) + 550 (the package) = 760. The two getters are currently
    // the SAME implementation — both are pinned here on purpose.
    expect(useCart.getState().getCartTotal()).toBe(760)
    expect(useCart.getState().getCartSubtotal()).toBe(760)
  })

  it('getCartItemCount counts lines, not units', () => {
    useCart.getState().addItem(fixtureA()) // 5 shirts on one line
    useCart.getState().addPackage(pkg()) // a package of 10

    // One item line + one package = 2, not the 15 units in them.
    expect(useCart.getState().getCartItemCount()).toBe(2)
  })

  it('an empty cart is 0 everywhere', () => {
    expect(useCart.getState().getCartTotal()).toBe(0)
    expect(useCart.getState().getCartSubtotal()).toBe(0)
    expect(useCart.getState().getCartItemCount()).toBe(0)
  })
})

describe('clearCart', () => {
  it('empties the items and the packages', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addPackage(pkg())

    useCart.getState().clearCart()

    expect(useCart.getState().items).toHaveLength(0)
    expect(useCart.getState().packageItems).toHaveLength(0)
    expect(useCart.getState().getCartItemCount()).toBe(0)
  })

  it('leaves editingItemId alone — clearCart touches the two arrays only', () => {
    useCart.getState().addItem(fixtureA())
    const id = useCart.getState().items[0].id
    useCart.getState().setEditingItem(id)

    useCart.getState().clearCart()

    expect(useCart.getState().editingItemId).toBe(id)
  })
})

describe('persistence', () => {
  function persisted(): { items: unknown[]; packageItems: unknown[] } {
    const raw = localStorage.getItem('badfos-cart-storage')
    expect(raw).not.toBeNull()
    return JSON.parse(raw as string).state
  }

  it('writes the cart to localStorage under badfos-cart-storage', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().addPackage(pkg())

    const state = persisted()
    expect(state.items).toHaveLength(1)
    expect(state.packageItems).toHaveLength(1)
    expect((state.items[0] as { totalPrice: number }).totalPrice).toBe(210)
    expect((state.packageItems[0] as { id: string }).id).toBe('package-p1')
  })

  it('never persists editingItemId (partialize)', () => {
    useCart.getState().addItem(fixtureA())
    useCart.getState().setEditingItem(useCart.getState().items[0].id)

    const state = persisted()
    expect('editingItemId' in state).toBe(false)
    expect('items' in state).toBe(true)
    expect('packageItems' in state).toBe(true)
  })
})
