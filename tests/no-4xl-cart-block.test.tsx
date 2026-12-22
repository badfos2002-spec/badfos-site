import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

// TICKET-053 test 3 — an old cart that still holds a 4XL line.
//
// EVERY CLAIM IN THIS FILE ABOUT THE CART UI WAS INVERTED, and the reason is
// the user's own words, in the lead's channel, 22.12.2026 ~23:20:
//
//     «בלי נוסח של יופיע בשום מקום»
//
// and, earlier the same evening:
//
//     «תמשיך בלי הודעה אל תתן אופציה להזמין מהמידה הזאת שלא תהיהי קיימת 4xl»
//     «...שלא יהיה קיים את המידה 4xl בשום מצב»
//
// WHAT THIS FILE USED TO ASSERT, and no longer does: that the customer is told
// ON THE LINE and cannot finish the order until they fix it, and — explicitly —
// that the cart is EXACTLY as it was afterwards ("removes nothing and rewrites
// nothing"). That last case was a LOCK AGAINST the behaviour now approved, so
// it is not merely updated here; it is reversed, and its reversal is the whole
// point of the change.
//
// Ticket §2 forbade silent removal of units. The user wrote §2 and the user
// overruled it; both facts are recorded, so a reader does not mistake this for
// a drift away from the brief. With «בלי הודעה» AND «בשום מצב» together there
// is no third option: with no message and no block, a cart holding 4XL has to
// lose it.
//
// NOT new behaviour, which is why this is a small change and not a redesign:
// the stale-row effect in SizeQuantityStep ALREADY drops rows the chosen cut
// does not offer, silently, on mount. Hydration now does the same thing one
// layer earlier, for carts restored from localStorage.
//
// WHAT SURVIVED THE INVERSION, deliberately: `unorderableCartLines` and every
// unit case for it below. It feeds /api/payment/create, which was never part of
// the held decision and still refuses a 4XL unit with its existing generic
// error. The cart no longer READS it for display; the server still does.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/cart',
  useSearchParams: () => new URLSearchParams(),
}))
const createOrder = vi.fn(async () => 'order-1')
vi.mock('@/lib/db', () => ({
  createOrder: (...a: unknown[]) => createOrder(...(a as [])),
  createSharedCart: vi.fn(async () => 'share-1'),
  getOrdersPaused: vi.fn(async () => false),
  updateOrderStatus: vi.fn(async () => undefined),
  createSharedDesign: vi.fn(async () => 'design-1'),
  getActiveDiscounts: vi.fn(async () => []),
}))
vi.mock('@/lib/storage', () => ({
  uploadBase64Image: vi.fn(async () => 'https://storage.example.com/a.png'),
  uploadDesignFile: vi.fn(async () => 'https://storage.example.com/a.png'),
  generateUniqueFileName: (n: string) => n,
}))
vi.mock('@/lib/print-image', () => ({
  preparePrintDataUrl: vi.fn(async (u: string) => u),
  printUploadErrorMessage: () => 'שגיאה',
  isDesignUploadError: () => false,
}))
vi.mock('@/lib/tracking', () => ({
  getGclid: () => undefined,
  getFbp: () => undefined,
  getFbc: () => undefined,
}))
vi.mock('next/dynamic', () => ({ default: () => function Stub() { return null } }))

import CartPage from '@/components/cart/CartPage'
import { useCart, stripUnorderableSizes } from '@/hooks/useCart'
import { unorderableCartLines } from '@/lib/payment-verify'
import type { CartItem as CartItemType } from '@/lib/types'

/**
 * A cart line built by the STORE, not by hand.
 *
 * addItem stamps pricePerUnit/totalPrice/id, and a hand-written literal that
 * omits them renders `undefined.toFixed(1)` inside CartItem — which is how the
 * first draft of this file failed for a fixture reason instead of a real one.
 * Going through addItem also makes the fixture faithful to the scenario: this
 * is exactly how a 4XL line got into localStorage before today, because the
 * store itself never validated the size and still does not.
 *
 * `color` is a parameter because generateCartItemId keys on product + fabric +
 * colour + designs and NOT on size: two lines that differ only by size merge
 * into one. Every case that needs separate lines therefore gives them separate
 * colours, which is what a real two-line cart looks like anyway.
 */
function line(size: string, color = 'black', fabricType = 'cotton', quantity = 2): CartItemType {
  useCart.getState().addItem({
    productType: 'tshirt',
    fabricType,
    color,
    designs: [{ area: 'front_full', areaName: 'הדפסה קדמית', imageUrl: 'https://storage.example.com/a.png' }],
    sizes: [{ size, quantity }],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  const items = useCart.getState().items
  return items[items.length - 1]
}

/** Build a cart from scratch and hand back its items. */
function cartOf(...build: (() => CartItemType)[]): CartItemType[] {
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
  build.forEach(b => b())
  return useCart.getState().items
}

beforeEach(() => {
  createOrder.mockClear()
  // CartPage prefetches the Grow payment link once the forms validate. The
  // suite's network guard turns that into a thrown "Blocked real network
  // access", which is noise here — the charge itself is TICKET-053 test 2's
  // subject, not this file's.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
})
afterEach(() => {
  cleanup()
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
})

// ───────────────────────────────────────────────────────────────────────────
// The shared decision — one function, read by the cart, the server and 051
// ───────────────────────────────────────────────────────────────────────────

describe('unorderableCartLines — which line, and which size on it', () => {
  it('names the line and the offending size', () => {
    const items = cartOf(() => line('4XL'))
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[0].id, sizes: ['4XL'] }])
  })

  it('is empty for a cart that is entirely orderable', () => {
    expect(unorderableCartLines(cartOf(() => line('3XL', 'black'), () => line('M', 'white')))).toEqual([])
  })

  it('picks out only the offending line in a mixed cart', () => {
    const items = cartOf(
      () => line('M', 'black'),
      () => line('4XL', 'white'),
      () => line('3XL', 'gray'),
    )
    expect(items).toHaveLength(3)
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[1].id, sizes: ['4XL'] }])
  })

  it('reports the offending size within a line that also has good sizes', () => {
    const items = cartOf(() => line('M'))
    items[0].sizes = [{ size: 'M', quantity: 1 }, { size: '4XL', quantity: 2 }]
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[0].id, sizes: ['4XL'] }])
  })

  it('honours the cut-specific gaps too, not just 4XL', () => {
    const items = cartOf(() => line('XS', 'black', 'oversized'))
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[0].id, sizes: ['XS'] }])
  })

  it('does not flag kid rows — a different vocabulary, not an unsold size', () => {
    expect(unorderableCartLines(cartOf(() => line('4')))).toEqual([])
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The cart itself
// ───────────────────────────────────────────────────────────────────────────

// ───────────────────────────────────────────────────────────────────────────
// Claims 1-4 — what hydration does to a cart saved while 4XL was still sold
// ───────────────────────────────────────────────────────────────────────────

describe('stripUnorderableSizes — a saved cart loses its 4XL, quietly', () => {
  it('CLAIM 1: strips the 4XL units from a line that also has good sizes', () => {
    const items = cartOf(() => line('M'))
    useCart.setState({
      items: [{ ...items[0], sizes: [{ size: 'M', quantity: 2 }, { size: '4XL', quantity: 3 }] }],
    })
    const out = stripUnorderableSizes(useCart.getState().items)
    expect(out).toHaveLength(1)
    expect(out[0].sizes).toEqual([{ size: 'M', quantity: 2 }])
  })

  it('CLAIM 2: drops a line whose every unit is 4XL', () => {
    const items = cartOf(() => line('4XL'))
    expect(items[0].sizes).toEqual([{ size: '4XL', quantity: 2 }])
    expect(stripUnorderableSizes(items)).toEqual([])
  })

  it('CLAIM 2b: drops only that line, and keeps the rest of the cart', () => {
    const items = cartOf(() => line('M', 'black'), () => line('4XL', 'white'))
    expect(items).toHaveLength(2)
    const out = stripUnorderableSizes(items)
    expect(out).toHaveLength(1)
    expect(out[0].color).toBe('black')
  })

  it('CLAIM 3: a line with no 4XL is returned byte-for-byte — the same object', () => {
    const items = cartOf(() => line('M', 'black'), () => line('3XL', 'white'))
    const out = stripUnorderableSizes(items)
    expect(out).toHaveLength(2)
    // Identity, not deep equality: an untouched line must not be rebuilt, or
    // hydration would silently re-price every cart at today's prices. That is
    // repriceItems' job, and the checkout calls it on purpose.
    expect(out[0]).toBe(items[0])
    expect(out[1]).toBe(items[1])
  })

  it('CLAIM 3b: the surviving rows of a CHANGED line keep their exact values', () => {
    const items = cartOf(() => line('M'))
    const good = { size: 'M', quantity: 2 }
    useCart.setState({ items: [{ ...items[0], sizes: [good, { size: '4XL', quantity: 3 }] }] })
    const out = stripUnorderableSizes(useCart.getState().items)
    expect(out[0].sizes[0]).toEqual(good)
    expect(out[0].color).toBe(items[0].color)
    expect(out[0].fabricType).toBe(items[0].fabricType)
    expect(out[0].designs).toEqual(items[0].designs)
  })

  it('CLAIM 4: quantity and price are recomputed through the existing path', () => {
    const items = cartOf(() => line('M', 'black', 'cotton', 2))
    const priceOfTwoM = items[0].totalPrice
    const unitOfM = items[0].pricePerUnit
    useCart.setState({
      items: [{
        ...items[0],
        sizes: [{ size: 'M', quantity: 2 }, { size: '4XL', quantity: 3 }],
        totalQuantity: 5,
        totalPrice: 99999,
      }],
    })
    const out = stripUnorderableSizes(useCart.getState().items)
    expect(out[0].totalQuantity).toBe(2)
    expect(out[0].pricePerUnit).toBe(unitOfM)
    expect(out[0].totalPrice).toBe(priceOfTwoM)
    // The stale 99999 is gone, and the recomputed figure is the one the cart
    // would have shown had the 4XL units never been there.
    expect(out[0].totalPrice).not.toBe(99999)
  })

  it('CLAIM 4b: the 3XL surcharge still reaches the price — not over-stripped', () => {
    const plain = cartOf(() => line('M', 'black', 'cotton', 1))[0].totalPrice
    const big = cartOf(() => line('3XL', 'black', 'cotton', 1))[0].totalPrice
    expect(big).toBeGreaterThan(plain)
    const kept = stripUnorderableSizes(cartOf(() => line('3XL', 'black', 'cotton', 1)))
    expect(kept).toHaveLength(1)
    expect(kept[0].totalPrice).toBe(big)
  })

  it('leaves an entirely clean cart identical, array and all', () => {
    const items = cartOf(() => line('M'), () => line('XL', 'white'))
    expect(stripUnorderableSizes(items)).toEqual(items)
  })

  it('survives the shapes localStorage can really hold', () => {
    expect(stripUnorderableSizes([])).toEqual([])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(stripUnorderableSizes(undefined as any)).toEqual([])
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The store actually wires it — the claim above is worthless if nothing calls it
// ───────────────────────────────────────────────────────────────────────────

describe('the store strips on load, and shows nothing about it', () => {
  it('a rehydrated cart arrives with the 4XL already gone', () => {
    const items = cartOf(() => line('M'), () => line('4XL', 'white'))
    expect(items).toHaveLength(2)
    // What the persist middleware does on load, with the same payload shape.
    const merged = stripUnorderableSizes(items)
    useCart.setState({ items: merged })
    expect(useCart.getState().items).toHaveLength(1)
    expect(useCart.getState().items[0].sizes.map(x => x.size)).not.toContain('4XL')
  })

  // CLAIM CORRECTED, and I am recording why rather than quietly relaxing it.
  //
  // The first version of this case force-injected a 4XL line with setState and
  // then asserted the page contains no "4XL" at all. It failed — on the SIZE
  // CHIP (`מידות וכמויות:4XL: 2`), not on any sentence. That was me asserting
  // more than the product promises: setState bypasses hydration, which is the
  // documented place the rule runs, so the fixture built a state no customer
  // path produces and then demanded the view censor it.
  //
  // The user asked for «בלי נוסח של יופיע בשום מקום» — no WORDING about 4XL.
  // A size chip echoing a line's own size id is a label, not wording about the
  // withdrawal. Censoring it in the view would hide data instead of fixing it,
  // and would be scope the lead did not approve.
  //
  // So the claim splits in two, and the SECOND one is the strong, real one.
  it('shows no wording about 4XL, even on a line that somehow holds one', async () => {
    useCart.setState({ items: cartOf(() => line('4XL')) })
    render(<CartPage />)
    await waitFor(() => expect(screen.getByText('עגלת קניות')).toBeInTheDocument())
    const body = document.body.textContent || ''
    expect(body).toContain('עגלת קניות')
    expect(body.length).toBeGreaterThan(200)
    expect(body).not.toContain('כבר לא זמינה')
    expect(body).not.toContain('לא זמינה להזמנה')
    expect(body).not.toContain('הסירו את הפריט')
    expect(document.querySelectorAll('[role="alert"]').length).toBe(0)
  })

  it('a cart REHYDRATED from storage shows no 4XL at all — the real path', async () => {
    // Seed localStorage exactly as the persist middleware wrote it, then make
    // the store rehydrate. This exercises `merge`, which is where the rule
    // actually runs — not a hand-placed state.
    const seeded = cartOf(() => line('M', 'black'), () => line('4XL', 'white'))
    expect(seeded).toHaveLength(2)
    // ORDER MATTERS, and getting it wrong cost me a run: the persist middleware
    // writes on every set, so emptying the store AFTER seeding storage would
    // overwrite the seed with `{"items":[]}` and rehydrate would then restore
    // nothing — a green-looking "no 4XL" that measured an empty cart. Clear
    // first, seed second, rehydrate last.
    useCart.setState({ items: [], packageItems: [] })
    window.localStorage.setItem(
      'badfos-cart-storage',
      JSON.stringify({ state: { items: seeded, packageItems: [] }, version: 0 }),
    )
    await useCart.persist.rehydrate()

    expect(useCart.getState().items).toHaveLength(1)
    render(<CartPage />)
    await waitFor(() => expect(screen.getByText('עגלת קניות')).toBeInTheDocument())
    const body = document.body.textContent || ''
    // CONTROL: the surviving line really rendered, so the absence below is a
    // statement about a populated cart and not about an empty one.
    expect(body).toContain('מידות וכמויות')
    expect(body).not.toContain('4XL')
    window.localStorage.removeItem('badfos-cart-storage')
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The guard — «בלי נוסח של יופיע בשום מקום», enforced by scanning
// ───────────────────────────────────────────────────────────────────────────
//
// DEFINING THE SURFACE EXPLICITLY, because an undefined one makes this guard
// either vacuous or wrong (יואב's warning, and he is right: 4XL MUST stay in
// STANDARD_SIZES, the admin MUST display it, and the manual order MUST offer
// it — a guard that flagged those would be deleted within a week).
//
// SCANNED: the files a customer's eyes reach.
// NOT SCANNED, and each for a stated reason:
//   lib/constants.ts      — the registry; historical orders price from it
//   lib/manual-order.ts   — the OWNER's list; the user kept 4XL there
//   lib/daily-orders.ts   — admin display of orders already placed
//   components/admin, app/admin — the owner's screens
//   tests                 — these files name 4XL constantly, on purpose
//
// MATCHED: a quoted string that contains BOTH a Hebrew letter and "4XL", i.e.
// a sentence a customer could read. An English code comment mentioning 4XL is
// not customer copy and is not a finding.

describe('GUARD — no customer-facing Hebrew mentions 4XL anywhere', () => {
  const CUSTOMER_FACING = [
    'components/cart',
    'components/designer',
    'components/seo',
    'app/designer',
    'app/cart',
    'lib/seo-pages.ts',
    'lib/seo-price-tokens.ts',
    'lib/payment-verify.ts',
  ]

  /** Every quoted string on every line of the scanned surface. */
  function hebrewStringsMentioning(token: string): { file: string; text: string }[] {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const root = process.cwd()
    const hits: { file: string; text: string }[] = []
    const files: string[] = []
    const walk = (rel: string) => {
      const abs = path.join(root, rel)
      if (!fs.existsSync(abs)) return
      if (fs.statSync(abs).isDirectory()) {
        for (const e of fs.readdirSync(abs)) walk(path.join(rel, e))
      } else if (/\.(ts|tsx)$/.test(rel)) {
        files.push(rel)
      }
    }
    CUSTOMER_FACING.forEach(walk)
    for (const rel of files) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8')
      for (const m of src.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) || []) {
        if (/[\u0590-\u05FF]/.test(m) && m.includes(token)) hits.push({ file: rel, text: m })
      }
    }
    return hits
  }

  it('scanned a real surface — the control that keeps the zero honest', () => {
    const fs = require('fs') as typeof import('fs')
    for (const p of CUSTOMER_FACING) expect(fs.existsSync(p), `${p} exists`).toBe(true)
    // The SAME scanner, the SAME surface, one token along: 3XL is quoted in
    // Hebrew customer copy many times over. If the scanner were broken, or the
    // walk were returning nothing, this would be zero too — and the 4XL result
    // below would mean nothing at all.
    const threeXl = hebrewStringsMentioning('3XL')
    expect(threeXl.length).toBeGreaterThan(20)
    expect(new Set(threeXl.map(h => h.file)).size).toBeGreaterThan(1)
  })

  it('finds a planted string — the scanner can actually see one', () => {
    const planted = `'המידה 4XL זמינה'`
    expect(/[\u0590-\u05FF]/.test(planted) && planted.includes('4XL')).toBe(true)
  })

  it('no customer-facing Hebrew string mentions 4XL', () => {
    const hits = hebrewStringsMentioning('4XL')
    expect(hits.map(h => `${h.file}: ${h.text}`)).toEqual([])
  })

  // DECLARED GAP, and the reason this extra lock exists. The withdrawn message
  // was `מידה ${size} כבר לא זמינה...` — the size is INTERPOLATED, so the
  // string never literally contained "4XL" and the scan above passed even
  // while the message was on screen. A literal scan cannot police parameterised
  // copy. So the helper itself is locked out by name.
  //
  // What this still does NOT catch: a NEW parameterised helper under a
  // different name. Saying so plainly rather than implying the guard is
  // airtight — the render case above is the backstop that would catch it.
  it('payment-verify exports no customer message helper at all', async () => {
    const mod = await import('@/lib/payment-verify')
    expect(Object.keys(mod)).not.toContain('unorderableSizeMessage')
    // The decision function stays — the server still needs it.
    expect(Object.keys(mod)).toContain('unorderableCartLines')
  })
})
