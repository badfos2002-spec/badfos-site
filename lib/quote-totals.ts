/**
 * TICKET-073 — the ONE place quote money is computed.
 * The editor page, the print sheet, saving and duplication all call this;
 * there is no VAT arithmetic anywhere else.
 *
 * SKELETON STATE (first commit of the ticket): every function below returns
 * today's pre-ticket behaviour in the ticket's final SHAPE, so that the tests
 * committed next fail on their own assertions (a value mismatch) instead of on
 * a missing module. The placeholder answers are deliberately the pre-ticket
 * ones — including the two dangerous defaults the ticket exists to remove
 * (a missing mode read as «before», a missing rate read from the live
 * constant). Those placeholders are what the back-compat tests must kill.
 */

import { round2 } from './order-sanitize'
import { QUOTE_VAT_PERCENT } from './constants'
import type { QuoteDiscountType, QuoteStatus } from './types'

/** Which basis the typed-in prices are expressed in. */
export type QuoteVatMode = 'before' | 'incl'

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
}

/** Mirrors the page's historic `num()`: junk and non-positive values are 0. */
function amount(n: number): number {
  return typeof n === 'number' && isFinite(n) && n > 0 ? n : 0
}

export function computeQuoteTotals(input: QuoteTotalsInput): QuoteTotals {
  const { items, discountType, discountValue, shippingPrice } = input

  const subtotal = round2(
    items.reduce((sum, it) => sum + amount(it.quantity) * amount(it.unitPrice), 0)
  )
  const dv = amount(discountValue)
  let discountAmount = 0
  if (discountType === 'percent') discountAmount = round2((subtotal * Math.min(dv, 100)) / 100)
  if (discountType === 'amount') discountAmount = round2(Math.min(dv, subtotal))
  const shipping = round2(amount(shippingPrice))
  const total = round2(subtotal - discountAmount + shipping)

  return {
    lines: items.map(it => ({
      unitPrice: round2(amount(it.unitPrice)),
      lineTotal: round2(amount(it.quantity) * amount(it.unitPrice)),
      enteredLineTotal: round2(amount(it.quantity) * amount(it.unitPrice)),
    })),
    subtotal,
    discountAmount,
    shippingPrice: shipping,
    net: total,
    vat: 0,
    total,
    enteredTotal: total,
  }
}

export function quoteVatMode(quote: { vatMode?: QuoteVatMode | null }): QuoteVatMode {
  return quote.vatMode ?? 'before'
}

export function quoteVatRatePercent(quote: { vatRatePercent?: number | null }): number {
  return quote.vatRatePercent ?? QUOTE_VAT_PERCENT
}

/**
 * Quote amounts print with two decimals or none: ₪450.90, never ₪450.9; ₪555,
 * never ₪555.00. Neither formatter in lib/pricing.ts can do that, so this is a
 * third one on purpose — a reader will ask, so both answers are here:
 *   • `formatPrice`         — ONE-decimal rule for shelf prices (₪38.5); it would
 *                            print an agora-exact quote total as ₪450.9.
 *   • `formatPriceDetailed` — plain `toFixed(2)`; it would print ₪555.00, and the
 *                            ticket wants whole amounts bare.
 * SKELETON: the body below is still the pre-ticket `fmt()` (max 2 digits, so
 * ₪450.9). The two-decimal rule arrives with the implementation.
 */
export function formatQuoteAmount(n: number): string {
  return `₪${n.toLocaleString('he-IL', { maximumFractionDigits: 2 })}`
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
 *
 * SKELETON: today nothing survives, so this returns false for every status.
 */
export function quoteSurvivesExpiry(_status: QuoteStatus): boolean {
  return false
}
