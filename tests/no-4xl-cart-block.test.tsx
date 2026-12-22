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
import CartItemView from '@/components/cart/CartItem'
import { useCart, stripUnorderableSizes } from '@/hooks/useCart'
import { getSizeSurcharge } from '@/lib/constants'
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

// TICKET-055 item 3 — the title used to read «the store strips on load», which
// claimed the WIRING. The first case below calls stripUnorderableSizes directly,
// so it only exercises THE RULE: a mutant that unhooks the strip from `merge`
// passes it. איתן caught that, and my own comment convicted it — it said «what
// the persist middleware does», i.e. simulates rather than runs. The wiring has
// exactly one detector, the `persist.rehydrate()` case at the end, and the
// titles now say which is which so nobody reads false comfort off the first.
describe('the rule, and then the wiring that actually invokes it', () => {
  it('THE RULE ONLY (direct call, no wiring): a stripped list loses the 4XL', () => {
    const items = cartOf(() => line('M'), () => line('4XL', 'white'))
    expect(items).toHaveLength(2)
    // Direct call. This does NOT prove the store calls it — see the rehydrate
    // case below, which is the only test that does.
    const merged = stripUnorderableSizes(items)
    useCart.setState({ items: merged })
    expect(useCart.getState().items).toHaveLength(1)
    expect(useCart.getState().items[0].sizes.map(x => x.size)).not.toContain('4XL')
  })

  // TICKET-055 item 1 — THE DIFFERENTIAL, and why it replaced a phrase list.
  //
  // The case that stood here forbade three specific phrases of the message that
  // TICKET-053 removed, plus role="alert". איתן showed that was not a guard
  // against «a message» but against THAT message: a mutant adding a
  // differently-worded parameterised line (`מידה ${s.size} הוסרה מהקטלוג`, with
  // no literal "4XL" inside any Hebrew string) passed 32/32. I reproduced it
  // word for word and got the same result before this ticket was opened.
  //
  // So the assertion is no longer a list. The SAME line is rendered twice,
  // differing only in the size token, and the two renders must be identical
  // once the token is normalised. Any text that appears only in the 4XL render
  // survives that normalisation and fails the comparison — whatever its wording,
  // and whether or not it ever says "4XL" in a string.
  //
  // WHAT IT STILL DOES NOT CATCH, said plainly rather than left for the next
  // reviewer: copy added to BOTH renders. That is not 4XL-specific wording, and
  // a literal mention would be caught by the Hebrew-string scan below.
  it('DIFFERENTIAL: a 4XL line renders exactly what the same 3XL line renders', () => {
    // Precondition, asserted so it cannot silently become the cause: the two
    // sizes carry the SAME surcharge today, so any difference in rendered text
    // is wording and not money. Change 4XL's surcharge and THIS line fails
    // first, naming the reason, instead of the comparison failing opaquely.
    expect(getSizeSurcharge('3XL')).toBe(getSizeSurcharge('4XL'))

    const renderOne = (size: string) => {
      useCart.setState({ items: [], packageItems: [], editingItemId: null })
      const item = line(size, 'black')
      const { container } = render(<CartItemView item={item} />)
      const out = {
        text: container.textContent || '',
        alerts: container.querySelectorAll('[role="alert"]').length,
      }
      cleanup()
      return out
    }

    const three = renderOne('3XL')
    const four = renderOne('4XL')

    // CONTROL: both renders really happened and really carry the size, so the
    // comparison below is between two populated rows and not two empty strings.
    expect(three.text).toContain('3XL')
    expect(four.text).toContain('4XL')
    expect(three.text.length).toBeGreaterThan(40)

    expect(four.text.split('4XL').join('3XL')).toBe(three.text)
    // An empty alert element adds no text, so the token swap alone would miss
    // it; this keeps that one case covered.
    expect(four.alerts).toBe(three.alerts)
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
  // TICKET-055 item 4 — three paths a customer's eyes reach were outside the
  // scan: app/share (a shared cart or design opened from a link), app/packages
  // and the home page. All three measured clean when they were added (0/0/0),
  // so this widening PREVENTS rather than repairs — which is the only reason it
  // could be added without a behaviour change alongside it.
  const CUSTOMER_FACING = [
    'components/cart',
    'components/designer',
    'components/seo',
    'app/designer',
    'app/cart',
    'app/share',
    'app/packages',
    'app/page.tsx',
    'lib/seo-pages.ts',
    'lib/seo-price-tokens.ts',
    'lib/payment-verify.ts',
  ]

  /**
   * Every quoted string on the scanned surface that is Hebrew AND names `token`.
   *
   * `surface` is a parameter so the scanner itself can be tested on a seeded
   * positive (TICKET-055 item 2). Entries go through path.resolve, so an
   * absolute path — a temp directory — works as well as a repo-relative one.
   */
  function hebrewStringsMentioning(
    token: string,
    surface: string[] = CUSTOMER_FACING,
  ): { file: string; text: string }[] {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const root = process.cwd()
    const hits: { file: string; text: string }[] = []
    const files: string[] = []
    const walk = (rel: string) => {
      const abs = path.resolve(root, rel)
      if (!fs.existsSync(abs)) return
      if (fs.statSync(abs).isDirectory()) {
        for (const e of fs.readdirSync(abs)) walk(path.join(rel, e))
      } else if (/\.(ts|tsx)$/.test(rel)) {
        files.push(rel)
      }
    }
    surface.forEach(walk)
    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(root, rel), 'utf8')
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

  // TICKET-055 item 2 — this case used to assert a regex against a literal and
  // never touched the scanner, so it could not fail: a tautology wearing a
  // control's clothes. It now RUNS the scanner over a seeded file and demands
  // the hit, because a scanner never exercised on a positive is the same kind
  // of emptiness this suite just finished removing.
  //
  // The fixture is seeded in a temp directory OUTSIDE the repo, on purpose: a
  // seed written into components/cart would break the real guard below if
  // cleanup ever failed, and a stray .tsx in the tree could reach a build. The
  // real surface's walk is proven separately by the 3XL control above; what is
  // proven here is that a positive is actually matched.
  it('RUNS the scanner on a seeded file and finds the string', () => {
    const fs = require('fs') as typeof import('fs')
    const os = require('os') as typeof import('os')
    const path = require('path') as typeof import('path')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-scan-'))
    try {
      fs.writeFileSync(
        path.join(dir, 'seeded.tsx'),
        "export const copy = 'המידה 4XL זמינה להזמנה'\n",
        'utf8',
      )
      const hits = hebrewStringsMentioning('4XL', [dir])
      expect(hits).toHaveLength(1)
      expect(hits[0].text).toContain('4XL')
      expect(hits[0].text).toContain('המידה')

      // NEGATIVES, so the hit above is a match and not a blanket yes: English
      // naming the token, and Hebrew without it, are both ignored.
      fs.writeFileSync(path.join(dir, 'english.tsx'), "export const a = 'size 4XL available'\n", 'utf8')
      fs.writeFileSync(path.join(dir, 'hebrew.tsx'), "export const b = 'המידה 3XL זמינה'\n", 'utf8')
      expect(hebrewStringsMentioning('4XL', [dir])).toHaveLength(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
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
