import { describe, it, expect } from 'vitest'
import {
  computeQuoteTotals,
  quoteVatMode,
  formatQuoteAmount,
  type QuoteTotalsInput,
  type QuoteVatMode,
} from '@/lib/quote-totals'
import type { QuoteDiscountType } from '@/lib/types'

// TICKET-073 — quotes in עוסק מורשה format.
//
// The owner ships this to production the moment it passes, WITHOUT looking at a
// PDF first. Nothing downstream catches a wrong figure: it reaches a customer as
// a quote. Every number below is load-bearing.
//
// THE CENTRAL GUARANTEE, and the one thing that must never be "tidied":
// the two modes are NOT one formula.
//   before: net = lines − discount + shipping ; vat = round2(net × rate) ; total = net + vat
//   incl:   total = the entered sum, EXACT    ; net = Σ of the DISPLAYED parts ; vat = total − net
// In incl mode VAT is NOT 18% of net — it is whatever is left over once the
// payable amount is pinned to the agora.

const agorot = (n: number) => Math.round(n * 100)

const input = (over: Partial<QuoteTotalsInput> = {}): QuoteTotalsInput => ({
  items: [],
  discountType: 'none',
  discountValue: 0,
  shippingPrice: 0,
  vatMode: 'before',
  vatRatePercent: 18,
  ...over,
})

/**
 * FROZEN COPY of app/admin/quotes/page.tsx computeTotals() as it stands at
 * 45ff858 — the calculation every quote since 1.11.2026 was stored with.
 * Deliberately NOT imported: if the page's version changes, this copy must not
 * follow, because its whole job is to say what the stored totals already are.
 * Note line 1: it rounds the SUM ONCE over unrounded q × p — it does NOT round
 * per line. That is why incl mode's anchor cannot be built from rounded lines.
 */
function baseComputeTotals(
  items: { quantity: number; unitPrice: number }[],
  discountType: QuoteDiscountType,
  discountValue: number,
  shipping: number
) {
  const r2 = (n: number) => Math.round(n * 100) / 100
  const pos = (n: number) => (isFinite(n) && n > 0 ? n : 0)
  const subtotal = r2(items.reduce((s, it) => s + pos(it.quantity) * pos(it.unitPrice), 0))
  const dv = pos(discountValue)
  let discountAmount = 0
  if (discountType === 'percent') discountAmount = r2((subtotal * Math.min(dv, 100)) / 100)
  if (discountType === 'amount') discountAmount = r2(Math.min(dv, subtotal))
  const shippingPrice = r2(pos(shipping))
  return { subtotal, discountAmount, shippingPrice, total: r2(subtotal - discountAmount + shippingPrice) }
}

describe('computeQuoteTotals — the seven binding examples', () => {
  it('before mode, 100 × ₪50: net 5,000 · vat 900 · payable 5,900', () => {
    const t = computeQuoteTotals(input({ items: [{ quantity: 100, unitPrice: 50 }], vatMode: 'before' }))
    expect(t.subtotal).toBe(5000)
    expect(t.net).toBe(5000)
    expect(t.vat).toBe(900)
    expect(t.total).toBe(5900)
  })

  it('before mode, two lines with 5% off and ₪35 shipping: net 2,505 · vat 450.90 · payable 2,955.90', () => {
    const t = computeQuoteTotals(
      input({
        items: [
          { quantity: 30, unitPrice: 45 },
          { quantity: 20, unitPrice: 62.5 },
        ],
        discountType: 'percent',
        discountValue: 5,
        shippingPrice: 35,
        vatMode: 'before',
      })
    )
    expect(t.subtotal).toBe(2600)
    expect(t.discountAmount).toBe(130)
    expect(t.shippingPrice).toBe(35)
    expect(t.net).toBe(2505)
    expect(t.vat).toBe(450.9)
    expect(t.total).toBe(2955.9)
  })

  it('incl mode, 15 × ₪37: line 470.34 at ₪31.36/unit · vat 84.66 · payable exactly 555', () => {
    const t = computeQuoteTotals(input({ items: [{ quantity: 15, unitPrice: 37 }], vatMode: 'incl' }))
    expect(t.lines[0].lineTotal).toBe(470.34)
    expect(t.lines[0].unitPrice).toBe(31.36)
    expect(t.net).toBe(470.34)
    expect(t.vat).toBe(84.66)
    expect(t.total).toBe(555)
  })

  it('incl mode, 100 × ₪50: line 4,237.29 at ₪42.37/unit · vat 762.71 · payable exactly 5,000', () => {
    const t = computeQuoteTotals(input({ items: [{ quantity: 100, unitPrice: 50 }], vatMode: 'incl' }))
    expect(t.lines[0].lineTotal).toBe(4237.29)
    expect(t.lines[0].unitPrice).toBe(42.37)
    expect(t.net).toBe(4237.29)
    expect(t.vat).toBe(762.71)
    expect(t.total).toBe(5000)
  })

  it('incl mode, 15 × ₪37 less a ₪50 discount: discount shows 42.37 · net 427.97 · payable exactly 505', () => {
    const t = computeQuoteTotals(
      input({
        items: [{ quantity: 15, unitPrice: 37 }],
        discountType: 'amount',
        discountValue: 50,
        vatMode: 'incl',
      })
    )
    expect(t.lines[0].lineTotal).toBe(470.34)
    expect(t.discountAmount).toBe(42.37)
    expect(t.net).toBe(427.97)
    expect(t.vat).toBe(77.03)
    expect(t.total).toBe(505)
  })

  it('incl mode, three lines with 5% off and ₪35 shipping: net 787.89 · vat 141.82 · payable exactly 929.71', () => {
    const t = computeQuoteTotals(
      input({
        items: [
          { quantity: 15, unitPrice: 37 },
          { quantity: 7, unitPrice: 49.9 },
          { quantity: 3, unitPrice: 12.5 },
        ],
        discountType: 'percent',
        discountValue: 5,
        shippingPrice: 35,
        vatMode: 'incl',
      })
    )
    expect(t.lines.map(l => l.lineTotal)).toEqual([470.34, 296.02, 31.78])
    expect(t.discountAmount).toBe(39.91)
    expect(t.shippingPrice).toBe(29.66)
    expect(t.net).toBe(787.89)
    expect(t.vat).toBe(141.82)
    expect(t.total).toBe(929.71)
  })

  // ROW 7 — the only one of the seven that kills the unification.
  // On all six rows above, round2(net × 0.18) happens to EQUAL total − net, so a
  // single unified formula passes the whole ticket table. Measured by exhaustive
  // scan: the two disagree on 305,085 of 2,000,000 entered totals up to ₪20,000,
  // and on 1,946 of 12,831 realistic quantity × unit-price shapes. This is one of
  // them, and it is the cheapest to check by hand.
  it('incl mode, 10 × ₪23: vat is 35.08 and payable stays 230 — NOT the 35.09/230.01 a unified formula gives', () => {
    const t = computeQuoteTotals(input({ items: [{ quantity: 10, unitPrice: 23 }], vatMode: 'incl' }))
    expect(t.net).toBe(194.92)
    expect(t.vat).toBe(35.08)
    expect(t.total).toBe(230)
    // the unified answer, spelled out so nobody reintroduces it
    expect(t.vat).not.toBe(35.09)
    expect(t.total).not.toBe(230.01)
  })
})

// Deterministic pseudo-random sweep, shared by every property test below: a
// property test has to be reproducible, so a failing case can be pasted
// straight into a regression row.
function* cases(): Generator<QuoteTotalsInput> {
    // mulberry32, and it takes the HIGH bits. A plain LCG's low bit is almost
    // periodic, and `seed % 2` off one gave 5 incl cases out of 3000 — a sweep
    // that counted 3000 and looked at one mode. The per-mode counts are
    // asserted below so a skewed generator can never pass as a broad sweep again.
    let seed = 20730101
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) >>> 0
      let t = seed
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const modes: QuoteVatMode[] = ['before', 'incl']
    const types: QuoteDiscountType[] = ['none', 'percent', 'amount']
    for (let i = 0; i < 3000; i++) {
      const items = Array.from({ length: 1 + rnd(5) }, () => ({
        quantity: 1 + rnd(120),
        unitPrice: (10 + rnd(19990)) / 10, // one decimal, like the form's step
      }))
      yield {
        items,
        discountType: types[rnd(3)],
        discountValue: rnd(2) ? rnd(40) : rnd(5000) / 10,
        shippingPrice: rnd(2) ? 0 : rnd(600) / 10,
        vatMode: modes[rnd(2)],
        vatRatePercent: 18,
      }
    }
}

describe('computeQuoteTotals — the column always adds up, on many inputs', () => {
  it('the sweep really covers both modes and all three discount kinds', () => {
    const modeCount = { before: 0, incl: 0 }
    const typeCount = { none: 0, percent: 0, amount: 0 }
    let total = 0
    for (const c of cases()) {
      modeCount[c.vatMode]++
      typeCount[c.discountType]++
      total++
    }
    expect(total).toBe(3000)
    expect(modeCount.before).toBeGreaterThan(1200)
    expect(modeCount.incl).toBeGreaterThan(1200)
    expect(typeCount.none).toBeGreaterThan(800)
    expect(typeCount.percent).toBeGreaterThan(800)
    expect(typeCount.amount).toBeGreaterThan(800)
  })

  it('net is exactly subtotal − discount + shipping, and total is exactly net + vat, in both modes', () => {
    let checked = 0
    for (const c of cases()) {
      const t = computeQuoteTotals(c)
      expect(agorot(t.subtotal) - agorot(t.discountAmount) + agorot(t.shippingPrice)).toBe(agorot(t.net))
      expect(agorot(t.net) + agorot(t.vat)).toBe(agorot(t.total))
      checked++
    }
    expect(checked).toBe(3000)
  })

  it('subtotal is exactly the sum of the printed line totals, in both modes', () => {
    let checked = 0
    for (const c of cases()) {
      const t = computeQuoteTotals(c)
      const summed = t.lines.reduce((s, l) => s + agorot(l.lineTotal), 0)
      expect(summed).toBe(agorot(t.subtotal))
      checked++
    }
    expect(checked).toBe(3000)
  })

  it('in incl mode the payable total is to the agora what the base calculation stored, on every case', () => {
    let checked = 0
    for (const c of cases()) {
      if (c.vatMode !== 'incl') continue
      const base = baseComputeTotals(c.items, c.discountType, c.discountValue, c.shippingPrice)
      const t = computeQuoteTotals(c)
      expect(agorot(t.total)).toBe(agorot(base.total))
      checked++
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('in before mode the payable total is the pre-VAT net grossed up, never the entered sum', () => {
    let differed = 0
    let checked = 0
    for (const c of cases()) {
      if (c.vatMode !== 'before') continue
      const base = baseComputeTotals(c.items, c.discountType, c.discountValue, c.shippingPrice)
      const t = computeQuoteTotals(c)
      expect(agorot(t.net)).toBe(agorot(base.total))
      expect(agorot(t.vat)).toBe(Math.round(agorot(base.total) * 0.18))
      if (agorot(t.total) !== agorot(base.total)) differed++
      checked++
    }
    expect(checked).toBeGreaterThan(1000)
    // positive control: the two modes really do disagree on these inputs
    expect(differed).toBe(checked)
  })
})

describe('computeQuoteTotals — a discount that cancels the quote never prints negative VAT', () => {
  // MEASURED while writing this file, and named in no part of the ticket:
  // in incl mode the displayed lines are each rounded on their own, while the
  // payable total is anchored on the sum rounded ONCE. When a discount cancels
  // the whole subtotal the two sides land a cent apart — net ₪0.01 against a
  // total of ₪0 — and `vat = total − net` then prints «מע״מ 18%: -₪0.01» on a
  // customer document. Found by sweeping multi-line quotes whose amount
  // discount hits the clamp; 5 cases in the first 300k draws, e.g. three lines
  // summing to ₪15,749.70 discounted in full.
  //
  // The guard is on the DISPLAYED discount, not on net or vat: capping it at
  // what there is to discount keeps «subtotal − discount + shipping = net»
  // exactly true, which capping net or flooring vat would both break.
  const threeLines = [
    { quantity: 47, unitPrice: 13.97 },
    { quantity: 62, unitPrice: 13.84 },
    { quantity: 119, unitPrice: 119.7 },
  ]

  it('prices the three-line quote normally when nothing is discounted', () => {
    // positive control: without this, the clamp test below could be passing
    // against a function that returns zeroes for this input.
    const t = computeQuoteTotals(input({ items: threeLines, vatMode: 'incl' }))
    expect(t.total).toBeGreaterThan(14000)
    expect(t.vat).toBeGreaterThan(2000)
  })

  it('zeroes the quote cleanly when an amount discount cancels the whole subtotal', () => {
    const t = computeQuoteTotals(
      input({ items: threeLines, discountType: 'amount', discountValue: 999999, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('zeroes the quote cleanly on a 100% discount', () => {
    const t = computeQuoteTotals(
      input({ items: threeLines, discountType: 'percent', discountValue: 100, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('never reports negative VAT on any swept input', () => {
    let checked = 0
    for (const c of cases()) {
      const t = computeQuoteTotals(c)
      expect(t.vat).toBeGreaterThanOrEqual(0)
      checked++
    }
    expect(checked).toBe(3000)
  })

  it('never reports negative VAT when the discount is pushed to the clamp', () => {
    let checked = 0
    let zeroed = 0
    for (const c of cases()) {
      const t = computeQuoteTotals({ ...c, discountType: 'amount', discountValue: 9_999_999 })
      expect(t.vat).toBeGreaterThanOrEqual(0)
      if (t.total === 0) zeroed++
      checked++
    }
    expect(checked).toBe(3000)
    // positive control: the clamp really was reached on shipping-free cases
    expect(zeroed).toBeGreaterThan(500)
  })
})

describe('computeQuoteTotals — never convert the unit price and multiply', () => {
  it('prints the unit price rounded but keeps the line sum derived from the entered total', () => {
    const t = computeQuoteTotals(input({ items: [{ quantity: 15, unitPrice: 37 }], vatMode: 'incl' }))
    // 31.36 × 15 = 470.40, and 470.40 × 1.18 = 555.07 — an agora-and-seven over
    // what was agreed. The printed unit price is for the eye only.
    expect(t.lines[0].unitPrice * 15).toBeCloseTo(470.4, 2)
    expect(t.lines[0].lineTotal).toBe(470.34)
    expect(t.total).toBe(555)
  })
})

describe('computeQuoteTotals — flipping the switch re-reads the same numbers', () => {
  const items = [{ quantity: 15, unitPrice: 37 }]

  it('does not mutate the caller’s input', () => {
    const c = input({ items, vatMode: 'incl', discountType: 'amount', discountValue: 50 })
    const before = JSON.stringify(c)
    computeQuoteTotals(c)
    expect(JSON.stringify(c)).toBe(before)
  })

  it('reads ₪37 as pre-VAT in before mode and as VAT-inclusive in incl mode, from identical input', () => {
    const asBefore = computeQuoteTotals(input({ items, vatMode: 'before' }))
    const asIncl = computeQuoteTotals(input({ items, vatMode: 'incl' }))
    expect(asBefore.net).toBe(555)
    expect(asBefore.total).toBe(654.9)
    expect(asIncl.net).toBe(470.34)
    expect(asIncl.total).toBe(555)
  })
})

describe('quoteVatMode — a missing mode means VAT-inclusive, never «before»', () => {
  // Every quote stored since 1.11.2026 has VAT-inclusive prices and no mode
  // field. Reading a missing field as «before» would re-quote all of them 18%
  // higher. This is a separate switch from the exempt-date one in the sheet.
  it('reads a quote with no mode field as incl', () => {
    expect(quoteVatMode({})).toBe('incl')
  })

  it('reads an explicitly null mode as incl', () => {
    expect(quoteVatMode({ vatMode: null })).toBe('incl')
  })

  it('keeps an explicit before', () => {
    expect(quoteVatMode({ vatMode: 'before' })).toBe('before')
  })

  it('keeps an explicit incl', () => {
    expect(quoteVatMode({ vatMode: 'incl' })).toBe('incl')
  })

  it('a legacy quote re-read through the mode helper keeps its stored payable total', () => {
    const legacy = {
      items: [
        { quantity: 15, unitPrice: 37 },
        { quantity: 7, unitPrice: 49.9 },
      ],
      discountType: 'percent' as QuoteDiscountType,
      discountValue: 5,
      shippingPrice: 35,
    }
    const stored = baseComputeTotals(legacy.items, legacy.discountType, legacy.discountValue, legacy.shippingPrice)
    const reread = computeQuoteTotals({
      ...legacy,
      vatMode: quoteVatMode({}), // no mode field, exactly as stored
      vatRatePercent: 18,
    })
    expect(agorot(reread.total)).toBe(agorot(stored.total))
  })
})

describe('formatQuoteAmount — two decimals or none', () => {
  it('prints a fractional amount with exactly two decimals', () => {
    expect(formatQuoteAmount(450.9)).toBe('₪450.90')
  })

  it('prints a whole amount with no decimals', () => {
    expect(formatQuoteAmount(555)).toBe('₪555')
  })

  it('prints an agora-precise amount in full', () => {
    expect(formatQuoteAmount(929.71)).toBe('₪929.71')
  })

  it('keeps the thousands separator', () => {
    expect(formatQuoteAmount(5900)).toBe('₪5,900')
  })

  it('prints a thousands amount with decimals in full', () => {
    expect(formatQuoteAmount(2955.9)).toBe('₪2,955.90')
  })
})
