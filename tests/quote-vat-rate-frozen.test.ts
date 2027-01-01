import { describe, it, expect, vi } from 'vitest'

// TICKET-073 §4 — every quote carries the VAT rate it was made with, so moving
// the constant must not move a single figure on a quote already saved.
//
// This file exists separately because it has to LIE about the constant: it
// mocks QUOTE_VAT_PERCENT to 17 for the whole module graph. If the helper reads
// the live constant for a quote that has no stored rate, an old quote silently
// re-prices the day the rate changes — which is the thing §4 forbids.
vi.mock('@/lib/constants', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/constants')>()
  return { ...actual, QUOTE_VAT_PERCENT: 17 }
})

const mod = () => import('@/lib/quote-totals')

describe('quoteVatRatePercent — a saved quote keeps its own rate', () => {
  it('confirms the constant really is mocked to 17 in this file', async () => {
    // positive control: without this, every assertion below could be passing
    // against an unmocked 18 and prove nothing.
    const { QUOTE_VAT_PERCENT } = await import('@/lib/constants')
    expect(QUOTE_VAT_PERCENT).toBe(17)
  })

  it('reads a quote with no stored rate as 18, NOT as the changed constant', async () => {
    const { quoteVatRatePercent } = await mod()
    expect(quoteVatRatePercent({})).toBe(18)
  })

  it('reads an explicitly null rate as 18', async () => {
    const { quoteVatRatePercent } = await mod()
    expect(quoteVatRatePercent({ vatRatePercent: null })).toBe(18)
  })

  it('keeps a stored rate of 18 when the constant has moved to 17', async () => {
    const { quoteVatRatePercent } = await mod()
    expect(quoteVatRatePercent({ vatRatePercent: 18 })).toBe(18)
  })

  it('keeps a stored rate that is neither 18 nor the constant', async () => {
    const { quoteVatRatePercent } = await mod()
    expect(quoteVatRatePercent({ vatRatePercent: 17.5 })).toBe(17.5)
  })

  it('re-prices a saved before-VAT quote identically after the constant moves to 17', async () => {
    const { computeQuoteTotals, quoteVatRatePercent } = await mod()
    // saved at 18%: 100 × ₪50 pre-VAT → vat 900, payable 5,900
    const saved = { vatRatePercent: 18 }
    const t = computeQuoteTotals({
      items: [{ quantity: 100, unitPrice: 50 }],
      discountType: 'none',
      discountValue: 0,
      shippingPrice: 0,
      vatMode: 'before',
      vatRatePercent: quoteVatRatePercent(saved),
    })
    expect(t.vat).toBe(900)
    expect(t.total).toBe(5900)
  })

  it('re-prices a legacy quote with NO stored rate identically after the constant moves to 17', async () => {
    const { computeQuoteTotals, quoteVatRatePercent, quoteVatMode } = await mod()
    const legacy = {} as { vatMode?: 'before' | 'incl' | null; vatRatePercent?: number | null }
    const t = computeQuoteTotals({
      items: [{ quantity: 15, unitPrice: 37 }],
      discountType: 'none',
      discountValue: 0,
      shippingPrice: 0,
      vatMode: quoteVatMode(legacy),
      vatRatePercent: quoteVatRatePercent(legacy),
    })
    // unchanged from the ticket's row 3 — a rate change must not touch it
    expect(t.net).toBe(470.34)
    expect(t.vat).toBe(84.66)
    expect(t.total).toBe(555)
  })

  it('uses the changed constant only for a quote that asks for it explicitly', async () => {
    // The constant is still the rate for NEW quotes — it must not be dead.
    const { computeQuoteTotals } = await mod()
    const { QUOTE_VAT_PERCENT } = await import('@/lib/constants')
    const t = computeQuoteTotals({
      items: [{ quantity: 100, unitPrice: 50 }],
      discountType: 'none',
      discountValue: 0,
      shippingPrice: 0,
      vatMode: 'before',
      vatRatePercent: QUOTE_VAT_PERCENT,
    })
    expect(t.vat).toBe(850)
    expect(t.total).toBe(5850)
  })
})
