/**
 * TICKET-073 — the ONE place quote money is computed.
 * The editor page, the print sheet, saving and duplication all call this;
 * there is no VAT arithmetic anywhere else.
 *
 * The two modes are NOT one formula, and unifying them is the likeliest way
 * this file goes wrong:
 *   before: net = lines − discount + shipping ; vat = round2(net × rate) ; total = net + vat
 *   incl:   total = the entered sum, EXACT    ; net = Σ of the DISPLAYED parts ; vat = total − net
 * In incl mode VAT is NOT rate% of net — it is the remainder once the payable
 * amount is pinned to the agora, which is what the customer actually agreed to.
 * Rounded to agorot the two happen to coincide on every example in the ticket,
 * so the table is NOT a detector for the unification; 10 × ₪23 is
 * (net 194.92, vat 35.08, total 230 — a unified formula gives 35.09 / 230.01).
 */

import { round2 } from './order-sanitize'
import { QUOTE_VAT_PERCENT } from './constants'
import type { QuoteDiscountType, QuoteStatus, QuoteVatMode } from './types'

/** Which basis the typed-in prices are expressed in. Declared in lib/types.ts
 *  beside the Quote it is stored on, and re-exported here because this module
 *  is where it is given meaning. */
export type { QuoteVatMode } from './types'

export interface QuoteTotalsInput {
  items: { quantity: number; unitPrice: number }[]
  discountType: QuoteDiscountType
  discountValue: number
  shippingPrice: number
  vatMode: QuoteVatMode
  vatRatePercent: number
}

/**
 * One table row. `unitPrice`/`lineTotal` are always BEFORE VAT — that is all the
 * customer document shows. `enteredLineTotal` is the same row in the basis it
 * was TYPED in, and it has two callers that must not be merged with the other
 * two: the editor's own row column (§3: «the row sum in the form is what was
 * typed, in the same basis») and a pre-1.11.2026 עוסק פטור quote, which has no
 * VAT at all and must print the typed figures undivided.
 */
export interface QuoteLineTotals {
  unitPrice: number
  lineTotal: number
  enteredLineTotal: number
}

export interface QuoteTotals {
  lines: QuoteLineTotals[]
  /** Sum of the displayed pre-VAT line totals. */
  subtotal: number
  discountAmount: number
  shippingPrice: number
  /** subtotal − discount + shipping, always exactly. */
  net: number
  vat: number
  /** Payable, VAT included. */
  total: number
  /**
   * The payable as typed. In incl mode this IS `total`. It is a separate field
   * because an exempt-dated quote prints it instead of `total`: grossing such a
   * quote up would invent VAT the business could not charge at the time.
   */
  enteredTotal: number
  /**
   * The line sum in the basis the owner TYPED, rounded once over the whole sum
   * exactly as 45ff858 did. THIS is the figure that gets STORED, never the
   * pre-VAT `subtotal`: every quote saved before 073 holds the entered basis
   * (45ff858 page.tsx:101, `const shippingPrice = round2(num(shipping))`), and
   * a stored record that mixes bases is divided a second time on the next load.
   */
  enteredSubtotal: number
  /** The discount and the shipping as typed. Printed on an exempt-dated quote. */
  enteredDiscountAmount: number
  enteredShippingPrice: number
}

/** Mirrors the page's historic `num()`: junk and non-positive values are 0. */
function amount(n: number): number {
  return typeof n === 'number' && isFinite(n) && n > 0 ? n : 0
}

export function computeQuoteTotals(input: QuoteTotalsInput): QuoteTotals {
  const { items, discountType, discountValue, shippingPrice, vatMode, vatRatePercent } = input
  const rate = amount(vatRatePercent)
  const factor = 1 + rate / 100

  // THE ENTERED BASIS — byte-for-byte the calculation this page shipped with at
  // 45ff858. It rounds the SUM ONCE over unrounded q × p; it does NOT round per
  // line. Do not rebuild it from the rounded lines below: on a fractional
  // quantity or a three-decimal price the two differ by an agora, and THIS one
  // is what the stored `total` of every quote since 1.11.2026 already equals.
  const enteredSubtotal = round2(
    items.reduce((sum, it) => sum + amount(it.quantity) * amount(it.unitPrice), 0)
  )
  const dv = amount(discountValue)
  let enteredDiscount = 0
  if (discountType === 'percent') enteredDiscount = round2((enteredSubtotal * Math.min(dv, 100)) / 100)
  if (discountType === 'amount') enteredDiscount = round2(Math.min(dv, enteredSubtotal))
  const enteredShipping = round2(amount(shippingPrice))
  const enteredTotal = round2(enteredSubtotal - enteredDiscount + enteredShipping)

  /**
   * In incl mode the typed figures carry VAT, so the document divides them out.
   *
   * THE TWO MODES ROUND DIFFERENTLY ON PURPOSE AND MUST NOT BE UNIFIED. On
   * 1.5 × ₪0.33 twice: incl anchors the payable total on the sum rounded ONCE
   * (₪0.99, the 45ff858 figure), while before sums the rows AS PRINTED
   * (₪0.50 + ₪0.50 = ₪1.00), because §1 requires the customer's column to add
   * up. Both are right, each for its own mode.
   *
   * Why before does NOT inherit the frozen anchor: the anchor exists to stop a
   * SAVED quote's total from moving, and no saved quote is in before mode —
   * `vatMode` did not exist before 073 and a missing mode resolves to incl (see
   * quoteVatMode). There is nothing in before mode that can move. Without this
   * paragraph the next reader sees two bases for one sum and unifies them.
   */
  const preVat = (v: number) => (vatMode === 'incl' ? round2(v / factor) : round2(v))

  const lines = items.map(it => {
    const quantity = amount(it.quantity)
    const enteredLineTotal = round2(quantity * amount(it.unitPrice))
    const lineTotal = preVat(enteredLineTotal)
    return {
      // Display only. Multiplying it back by the quantity does NOT give
      // `lineTotal`: 31.36 × 15 = 470.40 where the line is 470.34, and grossing
      // that up reaches 555.07 against an agreed 555.
      unitPrice: quantity > 0 ? round2(lineTotal / quantity) : preVat(amount(it.unitPrice)),
      lineTotal,
      enteredLineTotal,
    }
  })

  const subtotal = round2(lines.reduce((sum, l) => sum + l.lineTotal, 0))
  const shipping = preVat(enteredShipping)
  let discountAmount = preVat(enteredDiscount)

  // THE CAP APPLIES IN BOTH MODES. A discount may never exceed the column it is
  // subtracted from, and in before mode it could: it is capped at
  // `enteredSubtotal` (the sum rounded ONCE) while `subtotal` is the per-line
  // sum, which runs an agora lower. [[4.5, 6.18], [5.5, 19.15]] fully
  // discounted printed net -0.01 and total -0.01 on the customer's document.
  // The FLOOR stays incl-only: before mode has no anchored total to floor
  // against. Measured inert on partial discounts (D 27.75 against 555).
  const available = round2(subtotal + shipping)
  discountAmount = Math.min(discountAmount, available)

  if (vatMode === 'incl') {
    // THE DISPLAYED DISCOUNT ABSORBS THE ROUNDING RESIDUE, so the displayed
    // column sums to the anchored total. Without this the customer's document
    // can show a negative VAT line or a negative total-before-VAT.
    //
    // Why: the lines are each rounded on their own while the payable total is
    // anchored on the sum rounded once, so Σ lines lands either side of the
    // once-rounded discount. BOTH BOUNDS ARE LOAD-BEARING and each has its own
    // measured reproducer — delete either and one sign goes negative:
    //   Σ lines > discount → net above total → NEGATIVE VAT. The lower bound.
    //       [(70, 165.5), (45, 197.1)] fully discounted: Σ 17,334.33 against
    //       17,334.32 → net 0.01, vat −0.01. An upper bound alone is INERT
    //       here, because the discount is already the smaller of the two.
    //   Σ lines < discount → NEGATIVE NET. The upper bound.
    //       [(1, 273.1), (31, 81.51)] fully discounted: Σ 2,372.80 against
    //       2,372.81 → net −0.01. The lower bound is inert here, mirror-wise.
    //
    // And it must stay a general clamp, never a ±0.01 correction: each line's
    // residue is at most half an agora, so n lines admit up to n/2 agorot plus
    // half for the discount's own rounding — the bound GROWS WITH THE LINE COUNT
    // and no constant covers it. (±0.03 has been observed at 2–8 lines.)
    // Observed, not proved: it has only ever been reached at an anchored total
    // of zero, over a 1,500,000-sample sweep.
    const residueFloor = round2(available - enteredTotal)
    discountAmount = Math.min(Math.max(discountAmount, residueFloor), available)
  }

  const net = round2(subtotal - discountAmount + shipping)
  // incl: vat is the remainder, so the payable total never moves off the agora
  // that was typed. before: vat is charged on the net and the total grows by it.
  const vat = vatMode === 'incl' ? round2(enteredTotal - net) : round2((net * rate) / 100)

  return {
    lines,
    subtotal,
    discountAmount,
    shippingPrice: shipping,
    net,
    vat,
    total: vatMode === 'incl' ? enteredTotal : round2(net + vat),
    enteredTotal,
    enteredSubtotal,
    enteredDiscountAmount: enteredDiscount,
    enteredShippingPrice: enteredShipping,
  }
}

/**
 * A MISSING MODE MEANS VAT-INCLUSIVE, NEVER «before». Every quote stored since
 * 1.11.2026 has VAT-inclusive prices and no mode field; reading those as
 * «before» would re-quote all of them 18% higher. Separate switch from
 * `quoteShowsVat`, which is about the date.
 */
export function quoteVatMode(quote: { vatMode?: QuoteVatMode | null }): QuoteVatMode {
  return quote.vatMode ?? 'incl'
}

/**
 * The rate a saved quote was made with. A quote stored before the field existed
 * gets the FROZEN literal 18 — deliberately NOT `QUOTE_VAT_PERCENT`, which is the
 * rate for NEW quotes. Reading the live constant here would silently re-price
 * every old quote the day the rate changes, which is what §4 forbids.
 */
export function quoteVatRatePercent(quote: { vatRatePercent?: number | null }): number {
  return quote.vatRatePercent ?? 18
}

/**
 * Quote amounts print with two decimals or none: ₪450.90, never ₪450.9; ₪555,
 * never ₪555.00. Neither formatter in lib/pricing.ts can do that, so this is a
 * third one on purpose — a reader will ask, so both answers are here:
 *   • `formatPrice`         — ONE-decimal rule for shelf prices (₪38.5); it would
 *                            print an agora-exact quote total as ₪450.9.
 *   • `formatPriceDetailed` — plain `toFixed(2)`; it would print ₪555.00, and the
 *                            ticket wants whole amounts bare.
 */
export function formatQuoteAmount(n: number): string {
  const digits = Number.isInteger(n) ? 0 : 2
  return `₪${n.toLocaleString('he-IL', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

/**
 * Registered as עוסק מורשה from this date. Lifted verbatim from
 * QuotePrintSheet.tsx, where it has always lived, so that ONE date decides it.
 */
export const OSEK_MURSHE_SINCE = new Date(2026, 10, 1)

/**
 * Does this quote carry VAT at all? This is the עוסק פטור switch, and it is a
 * SEPARATE switch from `quoteVatMode`. It takes a date and nothing else, on
 * purpose: conflating the two adds VAT rows to old exempt quotes or strips them
 * from recent ones, and a function that cannot see the mode cannot conflate it.
 */
export function quoteShowsVat(quoteDate: Date): boolean {
  return quoteDate >= OSEK_MURSHE_SINCE
}

/**
 * Quotes expire 30 days after creation and are deleted — except approved ones,
 * which the owner keeps (§5). Used by BOTH deletion sites: the admin list and
 * the nightly cron. It is a status filter applied INSIDE the delete loop, never
 * a second `where` on the Firestore query: that query needs a composite index,
 * and without one the nightly job throws in production instead of over-deleting.
 */
export function quoteSurvivesExpiry(status: QuoteStatus): boolean {
  return status === 'approved'
}
