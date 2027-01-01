import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import QuotePrintSheet, { type QuotePrintData } from '@/app/admin/quotes/QuotePrintSheet'

// TICKET-073 §4 — the customer document. The owner sends it to production
// without opening a PDF first, so the sheet is the last place a wrong figure
// could be caught, and nothing is watching.
//
// Two rules this file exists to hold:
//  1. The sheet NEVER multiplies the unit price by the quantity. In incl mode
//     the printed unit price is a rounded display value; 31.36 × 15 = 470.40,
//     and the line is 470.34. The sheet prints the line sum it is handed.
//  2. The עוסק פטור switch is the DATE and nothing else. A quote dated before
//     1.11.2026 shows no VAT rows and prints the typed amounts undivided.

afterEach(cleanup)

const RECENT = new Date(2026, 11, 15) // 15.12.2026 — עוסק מורשה era
const EXEMPT = new Date(2026, 9, 1) //  1.10.2026 — עוסק פטור era

const data = (over: Partial<QuotePrintData> = {}): QuotePrintData => ({
  quoteNumber: 1042,
  quoteDate: RECENT,
  validUntil: new Date(2026, 11, 29),
  customerName: 'מסעדת השף בע״מ',
  items: [{ description: 'חולצת כותנה', quantity: 15, unitPrice: 31.36, lineTotal: 470.34 }],
  subtotal: 470.34,
  discountLabel: '',
  discountAmount: 0,
  shippingPrice: 0,
  net: 470.34,
  vat: 84.66,
  vatRatePercent: 18,
  total: 555,
  ...over,
})

const sheetText = (): string =>
  document.getElementById('quote-print-sheet')?.textContent ?? ''

describe('QuotePrintSheet — the line sum is handed in, never multiplied', () => {
  it('prints the 470.34 line of a 15 × ₪37 VAT-inclusive quote', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).toContain('470.34')
  })

  it('never prints 470.40, the number multiplying the rounded unit price would give', () => {
    render(<QuotePrintSheet quote={data()} />)
    // covers ₪470.4 and ₪470.40 both: '470.34' does not contain '470.4'
    expect(sheetText()).not.toContain('470.4')
  })

  it('prints the rounded unit price itself', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).toContain('31.36')
  })
})

describe('QuotePrintSheet — the table says which basis it is in', () => {
  it('marks both money columns as before VAT', () => {
    render(<QuotePrintSheet quote={data()} />)
    const headers = document.querySelectorAll('#quote-print-sheet thead th')
    const text = Array.from(headers).map(h => h.textContent ?? '')
    expect(text.some(t => t.includes('מחיר ליחידה') && t.includes('לפני מע'))).toBe(true)
    expect(text.some(t => t.includes('סה') && t.includes('לפני מע'))).toBe(true)
  })
})

describe('QuotePrintSheet — the VAT summary', () => {
  it('shows a total-before-VAT row', () => {
    render(<QuotePrintSheet quote={data()} />)
    // the sheet may use ״ or " as the gershayim; accept either
    expect(sheetText()).toMatch(/סה.{0,2}כ לפני מע.{0,2}מ/)
  })

  it('names the VAT row with the quote’s own rate', () => {
    render(<QuotePrintSheet quote={data({ vatRatePercent: 18 })} />)
    expect(sheetText()).toMatch(/מע.{0,2}מ 18%/)
  })

  it('names the VAT row with a non-default stored rate', () => {
    render(<QuotePrintSheet quote={data({ vatRatePercent: 17 })} />)
    expect(sheetText()).toMatch(/מע.{0,2}מ 17%/)
  })

  it('prints the VAT amount and the payable total', () => {
    render(<QuotePrintSheet quote={data()} />)
    const t = sheetText()
    expect(t).toContain('84.66')
    expect(t).toContain('555')
  })

  it('drops the fixed «המחירים כוללים מע״מ» line once VAT is itemised', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).not.toMatch(/המחירים כוללים מע/)
  })

  it('hides the intermediate rows when there is neither discount nor shipping', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).not.toContain('סכום ביניים')
  })

  it('shows the intermediate rows when there is a discount', () => {
    render(
      <QuotePrintSheet
        quote={data({ discountLabel: 'הנחה 5%', discountAmount: 39.91, net: 430.43, vat: 77.48, total: 507.91 })}
      />
    )
    const t = sheetText()
    expect(t).toContain('סכום ביניים')
    expect(t).toContain('39.91')
  })

  it('shows the intermediate rows when there is shipping', () => {
    render(<QuotePrintSheet quote={data({ shippingPrice: 29.66, net: 500, vat: 90, total: 590 })} />)
    const t = sheetText()
    expect(t).toContain('סכום ביניים')
    expect(t).toContain('29.66')
  })
})

describe('QuotePrintSheet — amounts print with two decimals or none', () => {
  it('prints a fractional total as ₪450.90, never ₪450.9', () => {
    render(<QuotePrintSheet quote={data({ net: 2505, vat: 450.9, total: 2955.9 })} />)
    const t = sheetText()
    expect(t).toContain('₪450.90')
    expect(t).toContain('₪2,955.90')
  })

  it('prints a whole total bare', () => {
    render(<QuotePrintSheet quote={data({ net: 5000, vat: 900, total: 5900 })} />)
    const t = sheetText()
    expect(t).toContain('₪5,900')
    expect(t).not.toContain('₪5,900.00')
  })
})

describe('QuotePrintSheet — the עוסק פטור switch is the date alone', () => {
  const exempt = data({
    quoteDate: EXEMPT,
    items: [{ description: 'חולצת כותנה', quantity: 15, unitPrice: 37, lineTotal: 555 }],
    subtotal: 555,
    net: 555,
    vat: 0,
    total: 555,
    businessNumber: '123456789',
  })

  it('shows no VAT row at all on a quote dated before 1.11.2026', () => {
    render(<QuotePrintSheet quote={exempt} />)
    expect(sheetText()).not.toMatch(/מע.{0,2}מ 18%/)
  })

  it('prints the typed amounts undivided on an exempt quote', () => {
    render(<QuotePrintSheet quote={exempt} />)
    const t = sheetText()
    expect(t).toContain('555')
    expect(t).not.toContain('470.34')
  })

  it('keeps the historical עוסק פטור identity line on an exempt quote', () => {
    render(<QuotePrintSheet quote={exempt} />)
    expect(sheetText()).toContain('עוסק פטור')
  })

  it('keeps showing VAT on a recent quote even though the mode field never reaches the sheet', () => {
    render(<QuotePrintSheet quote={data()} />)
    const t = sheetText()
    expect(t).toMatch(/מע.{0,2}מ 18%/)
    expect(t).not.toContain('עוסק פטור')
  })
})

describe('QuotePrintSheet — the business identity is not invented', () => {
  it('prints עוסק מורשה 558650545 on a recent quote', () => {
    render(<QuotePrintSheet quote={data()} />)
    const t = sheetText()
    expect(t).toContain('עוסק מורשה')
    expect(t).toContain('558650545')
  })

  it('never prints a ח.פ for the business when the customer has none', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).not.toContain('ח.פ')
  })
})

describe('QuotePrintSheet — new fields print only once filled', () => {
  it('prints the customer’s ח.פ / ע.מ when given', () => {
    render(<QuotePrintSheet quote={data({ customerTaxId: '514999888' })} />)
    const t = sheetText()
    expect(t).toContain('ח.פ')
    expect(t).toContain('514999888')
  })

  it('writes the customer’s ח.פ number left-to-right', () => {
    render(<QuotePrintSheet quote={data({ customerTaxId: '514999888' })} />)
    // Counted, not looked up: `getByText` THROWS when the field is not rendered
    // at all, and an «Unable to find an element» red says nothing about the
    // direction this test is actually about. A count fails on a value instead,
    // and asserting exactly one also catches the number being printed twice.
    const ltr = Array.from(document.querySelectorAll('#quote-print-sheet [dir="ltr"]')).filter(el =>
      (el.textContent ?? '').includes('514999888')
    )
    expect(ltr.length).toBe(1)
  })

  it('prints the customer address when given', () => {
    render(<QuotePrintSheet quote={data({ customerAddress: 'הרצל 10, תל אביב' })} />)
    expect(sheetText()).toContain('הרצל 10, תל אביב')
  })

  it('prints no address label when the address is empty', () => {
    render(<QuotePrintSheet quote={data({ customerAddress: '' })} />)
    expect(sheetText()).not.toContain('כתובת')
  })

  it('prints the payment terms when given', () => {
    render(<QuotePrintSheet quote={data({ paymentTerms: 'שוטף + 30' })} />)
    const t = sheetText()
    expect(t).toContain('תנאי תשלום')
    expect(t).toContain('שוטף + 30')
  })

  it('prints no payment-terms label when empty', () => {
    render(<QuotePrintSheet quote={data({ paymentTerms: '' })} />)
    expect(sheetText()).not.toContain('תנאי תשלום')
  })

  it('prints no signature block by default', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).not.toContain('אישור הלקוח')
  })

  it('prints the signature block with its four fields when ticked', () => {
    render(<QuotePrintSheet quote={data({ showSignature: true })} />)
    const t = sheetText()
    expect(t).toContain('אישור הלקוח')
    expect(t).toContain('שם')
    expect(t).toContain('תאריך')
    expect(t).toContain('חתימה')
    expect(t).toContain('חותמת')
  })

  it('shows no empty labels on a quote with no extras at all', () => {
    render(<QuotePrintSheet quote={data()} />)
    const t = sheetText()
    expect(t).not.toContain('ח.פ')
    expect(t).not.toContain('כתובת')
    expect(t).not.toContain('תנאי תשלום')
    expect(t).not.toContain('אישור הלקוח')
  })
})

describe('QuotePrintSheet — html2canvas RTL constraint', () => {
  // Recorded in the file from a previous incident: html2canvas drops
  // inline-block text in RTL, so the PDF loses it silently while the screen
  // looks right. Nothing new may reintroduce the class.
  it('uses no inline-block anywhere in the sheet', () => {
    render(<QuotePrintSheet quote={data({ customerTaxId: '514999888', customerAddress: 'הרצל 10', paymentTerms: 'שוטף + 30', showSignature: true })} />)
    const sheet = document.getElementById('quote-print-sheet')!
    const offenders = Array.from(sheet.querySelectorAll('*')).filter(el =>
      (el.getAttribute('class') ?? '').split(/\s+/).includes('inline-block')
    )
    expect(offenders.map(el => el.getAttribute('class'))).toEqual([])
  })
})

// ─── ORCH findings 2 + 3, on d924917 ──────────────────────────────────────
describe('ORCH #3 — the customer document prints Hebrew words, not escape codes', () => {
  it('prints the word כתובת above the address', () => {
    render(<QuotePrintSheet quote={data({ customerAddress: 'הרצל 10, תל אביב' })} />)
    expect(sheetText()).toContain('כתובת')
  })

  it('never prints a literal \\u escape to the customer', () => {
    // The real defect: line 125 held `כת...` as raw JSX TEXT, which
    // React prints verbatim. Counted as a substring of the rendered document,
    // not read off the source, so it fails on what the customer would see.
    render(<QuotePrintSheet quote={data({ customerAddress: 'הרצל 10, תל אביב', customerTaxId: '514999888' })} />)
    expect(sheetText()).not.toContain('\\u05')
  })

  it('still prints the address itself', () => {
    // positive control: without it, a sheet that dropped the address entirely
    // would satisfy both assertions above
    render(<QuotePrintSheet quote={data({ customerAddress: 'הרצל 10, תל אביב' })} />)
    expect(sheetText()).toContain('הרצל 10, תל אביב')
  })
})

describe('ORCH #2 — a עוסק פטור quote prints the typed figures, undivided', () => {
  // 10 × ₪40 typed on a quote dated before 1.11.2026. Measured on d924917 the
  // document printed 33.90 / 338.98 / 400: the column did not add up AND the
  // unit price the customer agreed to had changed. The saved number and the
  // printed number must be the same number.
  const exempt = data({
    quoteDate: EXEMPT,
    items: [{ description: 'חולצות', quantity: 10, unitPrice: 40, lineTotal: 400 }],
    subtotal: 400,
    net: 400,
    vat: 0,
    total: 400,
  })

  it('prints the typed unit price', () => {
    render(<QuotePrintSheet quote={exempt} />)
    expect(sheetText()).toContain('₪40')
  })

  it('prints a line sum that equals quantity × the printed unit price', () => {
    render(<QuotePrintSheet quote={exempt} />)
    expect(sheetText()).toContain('₪400')
  })

  it('never prints the VAT-divided figures on an exempt-date quote', () => {
    render(<QuotePrintSheet quote={exempt} />)
    const t = sheetText()
    expect(t).not.toContain('33.9')
    expect(t).not.toContain('338.98')
  })

  it('does not caption the table columns «לפני מע״מ» when no VAT is shown', () => {
    render(<QuotePrintSheet quote={exempt} />)
    expect(sheetText()).not.toContain('לפני מע״מ')
    expect(sheetText()).not.toContain('לפני מע"מ')
  })

  it('still captions them on a מורשה-era quote — positive control', () => {
    render(<QuotePrintSheet quote={data()} />)
    expect(sheetText()).toContain('לפני מע')
  })
})
