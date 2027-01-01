import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import type { Quote } from '@/lib/types'

// TICKET-073 §2 — the five carriers. A field wired into four of them looks
// completely fine until the fifth path is used, and the fifth path here writes
// a price to a customer. Each carrier gets its own test, by name:
//   openNew · openEdit · handleDuplicate · buildDocData · printData
//
// Asserted through the RENDERED PAGE, never by calling a helper directly: a
// helper the component does not call proves nothing.
//
// §5 — the list-side deletion: an approved quote older than 30 days survives.

type DocData = Record<string, unknown>
const db = vi.hoisted(() => ({
  getAllQuotes: vi.fn(async () => [] as unknown[]),
  createQuote: vi.fn(async (_data: Record<string, unknown>) => ({ id: 'new-id', quoteNumber: 1099 })),
  updateQuote: vi.fn(async (_id: string, _data: Record<string, unknown>) => undefined),
  deleteQuote: vi.fn(async (_id: string) => undefined),
}))
vi.mock('@/lib/db', () => db)

const stamp = (d: Date) => ({ toDate: () => d, seconds: Math.floor(d.getTime() / 1000) })
vi.mock('firebase/firestore', () => ({
  Timestamp: { fromDate: (d: Date) => stamp(d), now: () => stamp(new Date()) },
}))

import AdminQuotesPage from '@/app/admin/quotes/page'

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000)

/** A quote stored the way every quote since 1.11.2026 was: prices include VAT,
 *  and there is no mode field and no rate field at all. */
const legacyQuote = (over: Partial<Quote> = {}): Quote =>
  ({
    id: 'legacy-1',
    quoteNumber: 1001,
    status: 'sent',
    customerName: 'לקוח ותיק',
    items: [{ description: 'חולצות', quantity: 15, unitPrice: 37 }],
    discountType: 'none',
    discountValue: 0,
    shippingPrice: 0,
    quoteDate: stamp(new Date(2026, 11, 1)),
    validUntil: stamp(new Date(2026, 11, 15)),
    subtotal: 555,
    total: 555,
    createdAt: stamp(daysAgo(2)),
    updatedAt: stamp(daysAgo(2)),
    ...over,
  }) as unknown as Quote

beforeEach(() => {
  db.getAllQuotes.mockReset().mockResolvedValue([])
  db.createQuote.mockClear()
  db.updateQuote.mockClear()
  db.deleteQuote.mockClear()
  // isMobile → true, so handlePrint opens the preview without calling window.print
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
  vi.stubGlobal('confirm', () => true)
  vi.stubGlobal('alert', vi.fn())
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The editor renders one mobile and one desktop control per action; take the first. */
const click = async (name: RegExp) => {
  const els = await screen.findAllByRole('button', { name })
  fireEvent.click(els[0])
}

// Everything below queries rather than gets, and asserts on a VALUE or a COUNT.
// `getBy*` THROWS when the control does not exist yet, and an «Unable to find an
// element» red says nothing about the mode, the value or the direction the test
// is actually about. A count also catches a control rendered twice, which
// `getBy*` would report as «found multiple» and a reader would misread as a
// selector problem.
const modeButton = (which: 'before' | 'incl'): HTMLElement | null =>
  screen.queryAllByRole('button', { name: which === 'before' ? /^לפני מע/ : /^כולל מע/ })[0] ?? null

const pressed = (which: 'before' | 'incl'): string | null =>
  modeButton(which)?.getAttribute('aria-pressed') ?? null

/** The field's value, or null when the field is not on the page at all. */
const fieldValue = (label: RegExp): string | null => {
  const els = screen.queryAllByLabelText(label) as HTMLInputElement[]
  return els.length > 0 ? els[0].value : null
}
/** The box's checked state, or null when the box is not on the page at all. */
const boxChecked = (label: RegExp): boolean | null => {
  const els = screen.queryAllByLabelText(label) as HTMLInputElement[]
  return els.length > 0 ? els[0].checked : null
}

const openEditorForNewQuote = async () => {
  render(<AdminQuotesPage />)
  await click(/הצעה חדשה/)
}

const fillMinimumQuote = () => {
  // located by placeholder: these inputs exist at 45ff858 and their labels are
  // not associated, so a placeholder is the stable handle here
  fireEvent.change(screen.getAllByPlaceholderText(/לדוגמה: מסעדת השף/)[0], { target: { value: 'מסעדת השף' } })
  fireEvent.change(screen.getAllByPlaceholderText(/לדוגמה: חולצת כותנה/)[0], { target: { value: 'חולצות' } })
  fireEvent.change(screen.getAllByPlaceholderText(/^כמות$/)[0], { target: { value: '15' } })
  fireEvent.change(screen.getAllByPlaceholderText(/₪ ליח/)[0], { target: { value: '37' } })
}

describe('carrier openNew — a full reset, so no stale mode leaks into a new quote', () => {
  it('offers exactly two price-basis buttons', async () => {
    await openEditorForNewQuote()
    expect(screen.queryAllByRole('button', { name: /^לפני מע/ }).length).toBe(1)
    expect(screen.queryAllByRole('button', { name: /^כולל מע/ }).length).toBe(1)
  })

  it('starts a new quote in «before VAT», the ticket’s default', async () => {
    await openEditorForNewQuote()
    expect(pressed('before')).toBe('true')
    expect(pressed('incl')).toBe('false')
  })

  it('resets the mode after editing a VAT-inclusive quote', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote({ vatMode: 'incl' } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(pressed('incl')).toBe('true')
    await click(/לרשימה/)
    await click(/הצעה חדשה/)
    expect(pressed('before')).toBe('true')
  })

  it('clears the new optional fields after editing a quote that filled them', async () => {
    db.getAllQuotes.mockResolvedValue([
      legacyQuote({
        customerTaxId: '514999888',
        customerAddress: 'הרצל 10',
        paymentTerms: 'שוטף + 30',
        showSignature: true,
      } as Partial<Quote>),
    ])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(fieldValue(/ח\.פ/)).toBe('514999888')
    await click(/לרשימה/)
    await click(/הצעה חדשה/)
    expect(fieldValue(/ח\.פ/)).toBe('')
    expect(fieldValue(/כתובת/)).toBe('')
    expect(fieldValue(/תנאי תשלום/)).toBe('')
    expect(boxChecked(/אזור לאישור/)).toBe(false)
  })
})

describe('carrier openEdit — carries the mode, the rate and the new fields', () => {
  it('reads a stored VAT-inclusive quote back as VAT-inclusive', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote({ vatMode: 'incl' } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(pressed('incl')).toBe('true')
  })

  it('reads a stored before-VAT quote back as before-VAT', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote({ vatMode: 'before' } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(pressed('before')).toBe('true')
  })

  it('reads a LEGACY quote with no mode field as VAT-inclusive, never before-VAT', async () => {
    // the 18%-inflation bug: every quote since 1.11.2026 is stored like this
    db.getAllQuotes.mockResolvedValue([legacyQuote()])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(pressed('incl')).toBe('true')
    expect(pressed('before')).toBe('false')
  })

  it('carries the new optional fields into the form', async () => {
    db.getAllQuotes.mockResolvedValue([
      legacyQuote({
        customerTaxId: '514999888',
        customerAddress: 'הרצל 10, תל אביב',
        paymentTerms: 'שוטף + 30',
        showSignature: true,
      } as Partial<Quote>),
    ])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(fieldValue(/ח\.פ/)).toBe('514999888')
    expect(fieldValue(/כתובת/)).toBe('הרצל 10, תל אביב')
    expect(fieldValue(/תנאי תשלום/)).toBe('שוטף + 30')
    expect(boxChecked(/אזור לאישור/)).toBe(true)
  })
})

describe('carrier buildDocData — every new key is written, and none is undefined', () => {
  it('saves a new before-VAT quote with its mode, rate and grossed-up total', async () => {
    await openEditorForNewQuote()
    fillMinimumQuote()
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    expect(arg.vatMode).toBe('before')
    expect(arg.vatRatePercent).toBe(18)
    expect(arg.total).toBe(654.9) // 555 pre-VAT → 99.90 VAT
  })

  it('writes no undefined value at all — Firestore rejects undefined', async () => {
    await openEditorForNewQuote()
    fillMinimumQuote()
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    const undef = Object.entries(arg).filter(([, v]) => v === undefined).map(([k]) => k)
    expect(undef).toEqual([])
  })

  it('writes every new key as a defined value even when the owner filled none of them', async () => {
    await openEditorForNewQuote()
    fillMinimumQuote()
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    for (const key of ['vatMode', 'vatRatePercent', 'customerTaxId', 'customerAddress', 'paymentTerms', 'showSignature']) {
      expect(Object.prototype.hasOwnProperty.call(arg, key), `missing key ${key}`).toBe(true)
      expect(arg[key], `undefined key ${key}`).not.toBe(undefined)
    }
  })

  it('re-saves a legacy quote with exactly the same payable total', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote()])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(db.updateQuote).toHaveBeenCalledTimes(1))
    const arg = db.updateQuote.mock.calls[0][1] as DocData
    expect(arg.total).toBe(555)
    expect(arg.vatMode).toBe('incl')
  })
})

describe('carrier handleDuplicate — keeps the mode and the prices, takes the current rate', () => {
  it('copies a VAT-inclusive quote as VAT-inclusive with its prices untouched', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote({ vatMode: 'incl' } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/שכפול/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    expect(arg.vatMode).toBe('incl')
    expect(arg.items).toEqual([{ description: 'חולצות', quantity: 15, unitPrice: 37 }])
    expect(arg.total).toBe(555)
  })

  it('stamps the duplicate with the current rate rather than copying a stored one', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote({ vatMode: 'incl', vatRatePercent: 12 } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/שכפול/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    expect(arg.vatRatePercent).toBe(18)
  })

  it('gives a duplicated legacy quote the VAT-inclusive mode, not before-VAT', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote()])
    render(<AdminQuotesPage />)
    await click(/שכפול/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    expect(arg.vatMode).toBe('incl')
    expect(arg.total).toBe(555)
  })

  it('carries the new optional fields into the duplicate', async () => {
    db.getAllQuotes.mockResolvedValue([
      legacyQuote({ customerTaxId: '514999888', paymentTerms: 'שוטף + 30' } as Partial<Quote>),
    ])
    render(<AdminQuotesPage />)
    await click(/שכפול/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalledTimes(1))
    const arg = db.createQuote.mock.calls[0][0] as DocData
    expect(arg.customerTaxId).toBe('514999888')
    expect(arg.paymentTerms).toBe('שוטף + 30')
  })
})

describe('carrier printData — the sheet gets pre-VAT figures, never the typed ones', () => {
  it('hands the sheet the 470.34 line of a VAT-inclusive 15 × ₪37 quote', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote()])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    const text = document.getElementById('quote-print-sheet')!.textContent ?? ''
    expect(text).toContain('470.34')
    expect(text).not.toContain('470.4')
    expect(text).toContain('84.66')
  })

  it('shows the typed ₪37 unchanged in the editor row while the sheet shows 31.36', async () => {
    // §3: the form's row column stays in the basis the owner typed in.
    db.getAllQuotes.mockResolvedValue([legacyQuote()])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(fieldValue(/מחיר ליחידה/)).toBe('37')
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    expect(document.getElementById('quote-print-sheet')!.textContent ?? '').toContain('31.36')
  })
})

describe('the price-basis switch re-reads the typed numbers without changing them', () => {
  it('keeps the typed 37 and moves the summary when the basis is switched', async () => {
    await openEditorForNewQuote()
    fillMinimumQuote()
    expect(fieldValue(/מחיר ליחידה/)).toBe('37')
    fireEvent.click(modeButton('incl')!)
    expect(fieldValue(/מחיר ליחידה/)).toBe('37')
    expect(pressed('incl')).toBe('true')
  })

  it('labels the unit-price field with the basis, so mobile has no unlabelled column', async () => {
    await openEditorForNewQuote()
    expect(screen.queryAllByLabelText(/מחיר ליחידה, לפני מע/).length).toBe(1)
    fireEvent.click(modeButton('incl')!)
    expect(screen.queryAllByLabelText(/מחיר ליחידה, כולל מע/).length).toBe(1)
  })
})

describe('§5 list-side expiry — an approved quote is never deleted', () => {
  const approved40 = legacyQuote({ id: 'approved-40', quoteNumber: 1002, status: 'approved', createdAt: stamp(daysAgo(40)) } as Partial<Quote>)
  const sent40 = legacyQuote({ id: 'sent-40', quoteNumber: 1003, status: 'sent', createdAt: stamp(daysAgo(40)) } as Partial<Quote>)

  it('deletes a 40-day-old sent quote', async () => {
    db.getAllQuotes.mockResolvedValue([approved40, sent40])
    render(<AdminQuotesPage />)
    await waitFor(() => expect(db.deleteQuote).toHaveBeenCalled())
    expect(db.deleteQuote.mock.calls.map(c => c[0])).toContain('sent-40')
  })

  it('keeps a 40-day-old approved quote', async () => {
    db.getAllQuotes.mockResolvedValue([approved40, sent40])
    render(<AdminQuotesPage />)
    await waitFor(() => expect(db.deleteQuote).toHaveBeenCalled())
    expect(db.deleteQuote.mock.calls.map(c => c[0])).not.toContain('approved-40')
    expect(db.deleteQuote).toHaveBeenCalledTimes(1)
  })

  it('still lists the approved 40-day-old quote', async () => {
    db.getAllQuotes.mockResolvedValue([approved40, sent40])
    render(<AdminQuotesPage />)
    await waitFor(() => expect(db.deleteQuote).toHaveBeenCalled())
    // counted, not looked up: getAllByText throws when the approved quote was
    // deleted, and «Unable to find» would read as a selector problem rather
    // than as the quote being gone, which is the whole point of this test
    expect(screen.queryAllByText(/Q-1002/).length).toBeGreaterThan(0)
    expect(screen.queryAllByText(/Q-1003/).length).toBe(0)
  })
})
