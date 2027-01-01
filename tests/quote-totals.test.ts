import { describe, it, expect } from 'vitest'
import {
  computeQuoteTotals,
  quoteVatMode,
  formatQuoteAmount,
  type QuoteTotalsInput,
  type QuoteVatMode,
} from '@/lib/quote-totals'
import { round2 } from '@/lib/order-sanitize'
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
        // HALF-STEP QUANTITIES ARE THE POINT. With whole quantities and a
        // one-decimal price, q x p always has one decimal, so per-line and
        // once-rounding coincide and the rounding split NEVER OCCURS — every
        // property assertion that depends on it is blind, including the
        // negative-net one below. That blindness hid a negative payable total
        // in before mode through 140 tests and ~60 mutations.
        quantity: 1 + rnd(120) + (rnd(2) ? 0.5 : 0),
        // Some prices carry TWO decimals. A half-step quantity times a
        // one-decimal price is still exact to the agora, so one-decimal prices
        // alone leave the split unreachable — measured: 0 splitting cases.
        unitPrice: rnd(2) ? (10 + rnd(19990)) / 10 : (100 + rnd(199900)) / 100,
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
    let zeroNet = 0
    let checked = 0
    for (const c of cases()) {
      if (c.vatMode !== 'before') continue
      const base = baseComputeTotals(c.items, c.discountType, c.discountValue, c.shippingPrice)
      const t = computeQuoteTotals(c)
      // NOT `base.total`: before mode sums the rows AS PRINTED, and on a
      // fractional quantity that differs from the once-rounded base by an
      // agora — deliberately, because §1 requires the customer's column to add
      // up and no SAVED quote is in before mode. The invariant here is the
      // column, so that is what is asserted.
      const column = round2(
        round2(t.lines.reduce((sum, l) => sum + l.lineTotal, 0)) - t.discountAmount + t.shippingPrice
      )
      expect(agorot(t.net)).toBe(agorot(column))
      // computed the module's own way, not by scaling to agorot and taking 18%
      // of that: the two differ by an agora in floating point on large sums,
      // which asserts a rounding artefact rather than the rule.
      expect(t.vat).toBe(round2((t.net * 18) / 100))
      // A quote discounted down to nothing grosses up to nothing, so it is the
      // one family where before mode and the entered sum legitimately agree.
      // Counted separately rather than tolerated, so the control stays exact.
      if (agorot(base.total) === 0) zeroNet++
      else if (agorot(t.total) !== agorot(base.total)) differed++
      checked++
    }
    expect(checked).toBeGreaterThan(1000)
    // positive control: every non-zero case really does disagree with the
    // entered sum — if before mode silently returned it, differed would be 0
    expect(differed).toBe(checked - zeroNet)
    expect(differed).toBeGreaterThan(1000)
  })
})

describe('computeQuoteTotals — a discount that cancels the quote never prints negative VAT', () => {
  // MEASURED, and named in no part of the ticket: in incl mode the displayed
  // lines are each rounded on their own, while the payable total is anchored on
  // the sum rounded ONCE. The two sides disagree by a residue, and when a
  // discount cancels the quote the residue is all that is left — net ₪0.01 or
  // ₪0.02 against a total of ₪0 — so `vat = total − net` prints
  // «מע״מ 18%: -₪0.01» on a customer document.
  //
  // The residue falls on EITHER side, so the displayed discount is clamped from
  // both ends and NEITHER HALF IS REDUNDANT. Each has its own failure and its
  // own reproducer, named here because a reader who tests only one direction
  // will delete the other:
  //   sumL > D  →  net above total  →  NEGATIVE VAT. Needs the FLOOR.
  //       pair A: sumL 17,334.33  D 17,334.32  → net 0.01, vat -0.01
  //       a cap alone is INERT here: D is already the smaller of the two, so
  //       `min(D, sumL + S)` changes nothing. Measured, not assumed.
  //   sumL < D  →  NEGATIVE NET. Needs the CAP.
  //       [(1, 273.1), (31, 81.51)]: sumL 2,372.80  D 2,372.81 → net -0.01
  //       the floor is inert here for the mirror reason.
  // Measured over 600,000 full-discount samples: floor alone leaves net < 0 on
  // 56,597 of them; both halves together leave neither sign negative.
  //
  // WHY NO CONSTANT PATCH CAN WORK — this is a derivation, not an observation,
  // and it is the real argument for the general clamp: each line's pre-VAT
  // rounding residue is at most half an agora, so n lines admit up to n/2
  // agorot, plus half an agora for the single rounding of the discount. The
  // bound GROWS WITH THE LINE COUNT and no fixed number covers it. A ±0.01
  // patch is therefore wrong by construction, not merely wrong on a sample.
  // Measured alongside it: residue of ±0.03 observed at 2–8 lines, not probed
  // beyond 8; the clamp bound 47,617 times in a 1,500,000-sample sweep, EVERY
  // one at an anchored total of ₪0 and none above it. Observed, not proved.
  // Instrument limit: the negative-NET direction was swept on FULL discounts
  // only; partial discounts are unmeasured for it and nothing is claimed.
  const pairA = [
    { quantity: 70, unitPrice: 165.5 },
    { quantity: 45, unitPrice: 197.1 },
  ]
  const pairB = [
    { quantity: 4, unitPrice: 116.4 },
    { quantity: 98, unitPrice: 25.9 },
  ]
  // Two-agora residue in each direction, 4 lines each. These are the cases that
  // a fixed ±0.01 patch leaves half-corrected, which is why they are here.
  // floor direction: sumL 28,590.71 against D 28,590.69, gap +0.02
  const twoAgora = [
    { quantity: 39, unitPrice: 90.37 },
    { quantity: 27, unitPrice: 138.93 },
    { quantity: 71, unitPrice: 188.13 },
    { quantity: 115, unitPrice: 113.95 },
  ]
  // cap direction: sumL 20,905.50 against D 20,905.52, gap −0.02
  const twoAgoraCapDirection = [
    { quantity: 76, unitPrice: 178.56 },
    { quantity: 29, unitPrice: 24.91 },
    { quantity: 32, unitPrice: 140.63 },
    { quantity: 116, unitPrice: 50.65 },
  ]
  // the other direction: sumL lands BELOW the rounded discount, so without the
  // cap the document shows a negative total-before-VAT
  const capDirection = [
    { quantity: 1, unitPrice: 273.1 },
    { quantity: 31, unitPrice: 81.51 },
  ]
  const capDirectionB = [
    { quantity: 15, unitPrice: 61.56 },
    { quantity: 46, unitPrice: 143.73 },
  ]

  it('prices pair A normally when nothing is discounted', () => {
    // positive control: without it, the zeroing tests below could be passing
    // against a function that returns zeroes for this input.
    const t = computeQuoteTotals(input({ items: pairA, vatMode: 'incl' }))
    expect(t.total).toBe(20454.5)
    expect(t.vat).toBeGreaterThan(3000)
  })

  it('zeroes pair A cleanly instead of printing minus one agora of VAT', () => {
    const t = computeQuoteTotals(
      input({ items: pairA, discountType: 'amount', discountValue: 999999, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('zeroes pair B cleanly instead of printing minus one agora of VAT', () => {
    const t = computeQuoteTotals(
      input({ items: pairB, discountType: 'percent', discountValue: 100, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('zeroes a two-agora floor-direction case — the residue is not always one agora', () => {
    const t = computeQuoteTotals(
      input({ items: twoAgora, discountType: 'amount', discountValue: 9_999_999, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('zeroes a two-agora cap-direction case', () => {
    const t = computeQuoteTotals(
      input({ items: twoAgoraCapDirection, discountType: 'amount', discountValue: 9_999_999, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('zeroes the cap-direction case instead of printing a negative total before VAT', () => {
    const t = computeQuoteTotals(
      input({ items: capDirection, discountType: 'amount', discountValue: 999999, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('zeroes the second cap-direction case too', () => {
    const t = computeQuoteTotals(
      input({ items: capDirectionB, discountType: 'amount', discountValue: 999999, vatMode: 'incl' })
    )
    expect(t.total).toBe(0)
    expect(t.net).toBe(0)
    expect(t.vat).toBe(0)
  })

  it('never reports a negative total before VAT when every case is discounted to nothing', () => {
    // the cap's own property assertion; the floor's is the vat >= 0 one below
    let checked = 0
    for (const c of cases()) {
      const t = computeQuoteTotals({ ...c, discountType: 'amount', discountValue: 9_999_999 })
      expect(t.net).toBeGreaterThanOrEqual(0)
      checked++
    }
    expect(checked).toBe(3000)
  })

  it('leaves a full discount in before mode at net = shipping with positive VAT', () => {
    // the floor is a display concern of incl mode only: before mode grosses up
    // from net, so its VAT cannot go negative in the first place.
    const t = computeQuoteTotals(
      input({ items: pairA, discountType: 'percent', discountValue: 100, shippingPrice: 35, vatMode: 'before' })
    )
    expect(t.net).toBe(35)
    expect(t.vat).toBe(6.3)
    expect(t.total).toBe(41.3)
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

  it('never reports negative VAT when every case is discounted to nothing', () => {
    let checked = 0
    let zeroed = 0
    for (const c of cases()) {
      const t = computeQuoteTotals({ ...c, discountType: 'percent', discountValue: 100 })
      expect(t.vat).toBeGreaterThanOrEqual(0)
      if (t.total === 0) zeroed++
      checked++
    }
    expect(checked).toBe(3000)
    // positive control: the discount really did cancel most of the cases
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

describe('the sweep can actually SEE the rounding split', () => {
  // Without this count the generator can drift back to whole quantities and
  // every split-dependent property silently goes blind again — which is exactly
  // how a negative payable total survived 140 tests and ~60 mutations. Counted,
  // not assumed: it asserts that the cases which DISTINGUISH the two roundings
  // are actually produced.
  it('produces cases where per-line and once-rounding disagree', () => {
    let fractional = 0
    let splitting = 0
    for (const c of cases()) {
      if (c.items.some(it => !Number.isInteger(it.quantity))) fractional++
      const once = round2(c.items.reduce((s, it) => s + it.quantity * it.unitPrice, 0))
      const perLine = round2(c.items.reduce((s, it) => s + round2(it.quantity * it.unitPrice), 0))
      if (once !== perLine) splitting++
    }
    expect(fractional).toBeGreaterThan(1000)
    expect(splitting).toBeGreaterThan(200)
  })
})

describe('before mode never prints a negative payable — the cap applies in BOTH modes', () => {
  // The clamp ran only in incl mode. In before mode the discount is capped at
  // `enteredSubtotal` (the sum rounded ONCE) while the printed subtotal is the
  // per-line sum, which can be an agora lower — so a fully discounted quote
  // printed `net -0.01` AND `total -0.01` on the customer's document.
  // Measured through the module: [[4.5, 6.18], [5.5, 19.15]] gave lines
  // [27.81, 105.32] = 133.13 against a discount of 133.14.
  const full = { discountType: 'amount' as const, discountValue: 9_999_999, shippingPrice: 0, vatMode: 'before' as const, vatRatePercent: 18 }
  const reproducers: [string, { quantity: number; unitPrice: number }[]][] = [
    ['two lines', [{ quantity: 4.5, unitPrice: 6.18 }, { quantity: 5.5, unitPrice: 19.15 }]],
    ['three lines', [{ quantity: 2.5, unitPrice: 7.81 }, { quantity: 1.5, unitPrice: 2.51 }, { quantity: 4.5, unitPrice: 3.73 }]],
    ['three more', [{ quantity: 4.5, unitPrice: 8.77 }, { quantity: 8.5, unitPrice: 3.54 }, { quantity: 10.5, unitPrice: 2.61 }]],
    ['five lines', [{ quantity: 10.5, unitPrice: 11.29 }, { quantity: 10.5, unitPrice: 2.24 }, { quantity: 5.5, unitPrice: 19.16 }, { quantity: 2.5, unitPrice: 8.6 }, { quantity: 5.5, unitPrice: 14.92 }]],
  ]

  for (const [label, items] of reproducers) {
    it(`zeroes ${label} instead of printing a negative payable`, () => {
      const t = computeQuoteTotals({ items, ...full })
      expect(t.net).toBe(0)
      expect(t.total).toBe(0)
    })
  }

  it('leaves a partial discount untouched — the cap must not fire early', () => {
    // positive control: without it, a cap that clamped everything to zero would
    // satisfy all four assertions above
    const t = computeQuoteTotals({
      items: [{ quantity: 15, unitPrice: 37 }],
      discountType: 'percent', discountValue: 5, shippingPrice: 0,
      vatMode: 'before', vatRatePercent: 18,
    })
    expect(t.discountAmount).toBe(27.75)
    expect(t.net).toBe(527.25)
  })
})

describe('which rounding each mode owes the customer — same input, two answers', () => {
  // ORCH's ruling, and it corrects an inverted assertion of mine. The two modes
  // owe the customer DIFFERENT things on the very same input, and 1.5 × ₪0.33
  // is where they separate (the property sweep cannot reach it: whole
  // quantities × one-decimal prices make per-line and once-rounding identical).
  //
  //   before: the document shows a line per row, so net MUST equal the sum of
  //           the rows as printed — ₪0.50 + ₪0.50 = ₪1.00. Asserting 0.99 here
  //           would print a column that does not add up, which is finding 2's
  //           defect in the opposite direction. No stored quote is in this mode
  //           (every quote saved to date is VAT-inclusive), so nothing moves.
  //   incl:   the payable total is anchored on the sum rounded ONCE, which is
  //           exactly the 45ff858 calculation — ₪0.99. The frozen-copy anchor
  //           belongs here and only here.
  const rows = (q: number, p: number, n: number) => Array.from({ length: n }, () => ({ quantity: q, unitPrice: p }))
  const at = (vatMode: QuoteVatMode) => ({ discountType: 'none' as const, discountValue: 0, shippingPrice: 0, vatMode, vatRatePercent: 18 })

  it('before mode: two lines of 1.5 × ₪0.33 give a net of ₪1.00', () => {
    const t = computeQuoteTotals({ items: rows(1.5, 0.33, 2), ...at('before') })
    expect(t.net).toBe(1)
  })

  it('before mode: the net equals the sum of the lines AS PRINTED', () => {
    // the real invariant — the column on the customer's page must add up
    const t = computeQuoteTotals({ items: rows(1.5, 0.33, 2), ...at('before') })
    expect(t.lines.map(l => l.lineTotal)).toEqual([0.5, 0.5])
    expect(round2(t.lines.reduce((s, l) => s + l.lineTotal, 0))).toBe(t.net)
  })

  it('before mode: three lines of 1.5 × ₪0.01 give a net of ₪0.06', () => {
    const t = computeQuoteTotals({ items: rows(1.5, 0.01, 3), ...at('before') })
    expect(t.net).toBe(0.06)
  })

  it('incl mode: the same input is anchored on the once-rounded ₪0.99', () => {
    const t = computeQuoteTotals({ items: rows(1.5, 0.33, 2), ...at('incl') })
    expect(t.total).toBe(0.99)
  })

  it('incl mode: and ₪0.05 for the three-line case', () => {
    const t = computeQuoteTotals({ items: rows(1.5, 0.01, 3), ...at('incl') })
    expect(t.total).toBe(0.05)
  })

  it('incl mode: that anchor IS the frozen 45ff858 calculation', () => {
    // positive control tying the pin to what the base actually computed, so it
    // cannot drift to whatever the new code happens to produce
    const items = rows(1.5, 0.33, 2)
    const base = baseComputeTotals(items, 'none', 0, 0)
    expect(base.total).toBe(0.99)
    expect(computeQuoteTotals({ items, ...at('incl') }).total).toBe(base.total)
  })

  it('the two modes really do disagree on this input — positive control', () => {
    const items = rows(1.5, 0.33, 2)
    expect(computeQuoteTotals({ items, ...at('before') }).net)
      .not.toBe(computeQuoteTotals({ items, ...at('incl') }).total)
  })
})
