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

/**
 * Counts the summary's VAT rows. A textContent scan, NOT getByText: the row
 * renders `מע"מ {vatRatePercent}%` as three sibling text nodes, and getByText
 * compares direct text nodes only — it reports «Unable to find» on a row that
 * is plainly on screen, which says nothing about VAT being shown or hidden.
 */
const vatRowCount = (): number =>
  Array.from(document.querySelectorAll('span')).filter(el => /מע.{0,2}מ\s*18%/.test(el.textContent ?? '')).length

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

// ─── ORCH findings on d924917 ─────────────────────────────────────────────
describe('ORCH #1 — saving twice must not shave the shipping off the total', () => {
  // A REGRESSION 073 introduced. At 45ff858 the saved basis was the entered one
  // (`const shippingPrice = round2(num(shipping))`), so every pre-073 quote
  // holds entered figures — which makes «store what was typed» the
  // back-compatible direction, not a preference.
  //
  // The loop: save divides by 1.18 → stores → page.tsx:246 loads it straight
  // back into the ENTERED field → divides again. Measured 929.71 → 924.37 →
  // 919.85. Asserted THROUGH THE SHEET as well as the saved object, because a
  // fix to the save alone would leave the customer's document wrong.
  const setUpThreeLineQuote = () => {
    fireEvent.change(screen.getAllByPlaceholderText(/לדוגמה: מסעדת השף/)[0], { target: { value: 'מסעדת השף' } })
    const rows: [string, string][] = [['15', '37'], ['7', '49.9'], ['3', '12.5']]
    rows.forEach(([q, p], i) => {
      if (i > 0) fireEvent.click(screen.getAllByRole('button', { name: /הוספת שורה/ })[0])
      fireEvent.change(screen.getAllByPlaceholderText(/לדוגמה: חולצת כותנה/)[i], { target: { value: `פריט ${i}` } })
      fireEvent.change(screen.getAllByPlaceholderText(/^כמות$/)[i], { target: { value: q } })
      fireEvent.change(screen.getAllByPlaceholderText(/₪ ליח/)[i], { target: { value: p } })
    })
    // The shipping field carries neither placeholder nor label at 45ff858, so it
    // is taken positionally as the LAST number input. Chosen because it resolves
    // identically before and after the fix — a label-based query would make
    // these four tests fail on «Unable to find» instead of on an amount.
    const numbers = screen.getAllByRole('spinbutton')
    fireEvent.change(numbers[numbers.length - 1], { target: { value: '35' } })
  }

  it('stores the shipping the owner typed, not the VAT-divided one', async () => {
    await openEditorForNewQuote()
    setUpThreeLineQuote()
    fireEvent.click(modeButton('incl')!)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    const saved = db.createQuote.mock.calls[0][0] as DocData
    expect(saved.shippingPrice).toBe(35)
  })

  it('stores a subtotal in the same basis as the stored total', async () => {
    // Its only quote-side readers are the sheet and the duplicate, and until
    // today it was the entered basis too. Mixing bases inside one stored record
    // is what makes the reload divide a second time.
    await openEditorForNewQuote()
    setUpThreeLineQuote()
    fireEvent.click(modeButton('incl')!)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    const saved = db.createQuote.mock.calls[0][0] as DocData
    // 15×37 + 7×49.9 + 3×12.5 = 555 + 349.30 + 37.50 = 941.80 as typed
    expect(saved.subtotal).toBe(941.8)
  })

  it('survives THREE save-reload rounds without the total drifting', async () => {
    // A loop, not a second save: the drift compounds (929.71 → 924.37 → 919.85),
    // so a single round understates it and a two-round test would still pass a
    // fix that only halved the division.
    await openEditorForNewQuote()
    setUpThreeLineQuote()
    fireEvent.click(modeButton('incl')!)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    const first = db.createQuote.mock.calls[0][0] as DocData
    const seen: { total: unknown; shippingPrice: unknown }[] = [
      { total: first.total, shippingPrice: first.shippingPrice },
    ]
    let carried = first

    for (let round = 0; round < 2; round++) {
      cleanup()
      db.updateQuote.mockClear()
      db.getAllQuotes.mockResolvedValue([legacyQuote({ id: `rt-${round}`, ...carried } as Partial<Quote>)])
      render(<AdminQuotesPage />)
      await click(/עריכה/)
      await click(/הורדה כ-PDF|הדפסה/)
      await waitFor(() => expect(db.updateQuote).toHaveBeenCalled())
      carried = db.updateQuote.mock.calls[0][1] as DocData
      seen.push({ total: carried.total, shippingPrice: carried.shippingPrice })
    }

    // every round identical to the first — reported as the whole series, so a
    // failure names the drift rather than one mismatched pair
    expect(seen).toEqual([seen[0], seen[0], seen[0]])
  })

  it('prints the same numbers on the document after a second save', async () => {
    // The lead's point: a fix to the save alone would satisfy the assertions
    // above while the customer's page shows a VAT-inclusive number sitting in
    // a pre-VAT column. The document is the thing that reaches the customer.
    await openEditorForNewQuote()
    setUpThreeLineQuote()
    fireEvent.click(modeButton('incl')!)
    // One click saves AND opens the preview — the editor has no separate save
    // button, so the document rendered here is the first save's.
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    const before = document.getElementById('quote-print-sheet')!.textContent ?? ''
    const first = db.createQuote.mock.calls[0][0] as DocData
    cleanup()

    db.getAllQuotes.mockResolvedValue([legacyQuote({ id: 'rt2', ...first } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    const after = document.getElementById('quote-print-sheet')!.textContent ?? ''
    // The quote NUMBER legitimately differs between the two fixtures, so it is
    // stripped; every amount must be byte-identical. Stripping one known-variable
    // token is not the same as loosening the comparison — the whole rest of the
    // document, amounts included, is still compared exactly.
    const money = (t: string) => t.replace(/Q-\d+/g, 'Q-N')
    expect(money(after)).toBe(money(before))
  })
})

describe('ORCH #2 — an exempt-date quote is printed and summarised without VAT', () => {
  const exemptQuote = legacyQuote({
    id: 'exempt-1',
    quoteDate: stamp(new Date(2026, 9, 1)), // 1.10.2026, before the switch
    items: [{ description: 'חולצות', quantity: 10, unitPrice: 40 }],
    subtotal: 400,
    total: 400,
  } as Partial<Quote>)

  it('prints the typed ₪40 and a ₪400 line, not 33.90 / 338.98', async () => {
    db.getAllQuotes.mockResolvedValue([exemptQuote])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הדפסה|PDF/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    const t = document.getElementById('quote-print-sheet')!.textContent ?? ''
    expect(t).not.toContain('33.9')
    expect(t).not.toContain('338.98')
  })

  it('stores the same total it prints — not the grossed-up one', async () => {
    // ORCH: buildDocData kept `totals.total`, so a 10 × ₪40 quote dated before
    // 1.11.2026 was STORED as 472 (400 + 18% VAT it may not charge) while the
    // document printed 400. The saved number and the printed number must be one
    // number. No difference in incl mode, where total IS enteredTotal.
    db.getAllQuotes.mockResolvedValue([exemptQuote])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    fireEvent.click(modeButton('before')!)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(db.updateQuote).toHaveBeenCalled())
    expect((db.updateQuote.mock.calls[0][1] as DocData).total).toBe(400)
    expect(document.getElementById('quote-print-sheet')!.textContent ?? '').toContain('₪400')
  })

  it('shows no VAT rows in the editor summary for an exempt-date quote', async () => {
    db.getAllQuotes.mockResolvedValue([exemptQuote])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(vatRowCount()).toBe(0)
  })

  it('still shows VAT rows for a מורשה-era quote — positive control', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote()])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(vatRowCount()).toBe(1)
  })
})

describe('ORCH #6 — on mobile the basis is a visible label, not an aria-label', () => {
  // aria-label is invisible and the placeholder disappears on the first
  // keystroke, so at 390px the owner had no text at all telling them which
  // basis they were typing in. Desktop is unchanged.
  it('renders a mobile-only label carrying the basis above the price field', async () => {
    await openEditorForNewQuote()
    const labels = screen.queryAllByText(/^מחיר ליחידה, לפני מע״מ$/)
    expect(labels.length).toBe(1)
    expect(labels[0].className).toContain('sm:hidden')
  })

  it('switches that label with the basis', async () => {
    await openEditorForNewQuote()
    fireEvent.click(modeButton('incl')!)
    expect(screen.queryAllByText(/^מחיר ליחידה, כולל מע״מ$/).length).toBe(1)
  })

  it('renders a mobile-only כמות label so the row stays aligned', async () => {
    await openEditorForNewQuote()
    const labels = screen.queryAllByText(/^כמות$/)
    expect(labels.some(l => l.className.includes('sm:hidden'))).toBe(true)
  })
})

describe('§4 a saved quote keeps ITS rate — reviewer mutations C2b, C1c, C5b', () => {
  // Every fixture until now carried rate 18, which is exactly QUOTE_VAT_PERCENT,
  // so «reads the stored rate» and «reads the live constant» were
  // indistinguishable and three mutations stayed green. 17 separates them.
  const oldRate = legacyQuote({ id: 'rate-17', quoteNumber: 1077, vatRatePercent: 17 } as Partial<Quote>)

  it('opens a 17% quote at 17%, not at the current constant', async () => {
    db.getAllQuotes.mockResolvedValue([oldRate])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    expect(vatRowCount()).toBe(0) // the 18% row must NOT be there
    expect(Array.from(document.querySelectorAll('span')).some(el => /17%/.test(el.textContent ?? ''))).toBe(true)
  })

  it('saves a 17% quote back at 17%', async () => {
    db.getAllQuotes.mockResolvedValue([oldRate])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(db.updateQuote).toHaveBeenCalled())
    expect((db.updateQuote.mock.calls[0][1] as DocData).vatRatePercent).toBe(17)
  })

  it('prints 17% on the document of a 17% quote', async () => {
    db.getAllQuotes.mockResolvedValue([oldRate])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    const t = document.getElementById('quote-print-sheet')!.textContent ?? ''
    expect(t).toContain('17%')
    expect(t).not.toContain('18%')
  })

  it('does not leak the 17% rate into a brand-new quote', async () => {
    db.getAllQuotes.mockResolvedValue([oldRate])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/לרשימה/)
    await click(/הצעה חדשה/)
    expect(vatRowCount()).toBe(1) // back to the current 18%
  })

  it('gives a duplicate the CURRENT rate, not the original 17%', async () => {
    db.getAllQuotes.mockResolvedValue([oldRate])
    render(<AdminQuotesPage />)
    await click(/שכפול|שכפל/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    expect((db.createQuote.mock.calls[0][0] as DocData).vatRatePercent).toBe(18)
  })
})

describe('duplicate carries the money fields — reviewer mutation C3d', () => {
  const withShipping = legacyQuote({
    id: 'dup-src', quoteNumber: 1088, shippingPrice: 35, showSignature: true,
    total: 99999, // deliberately stale: a duplicate must recompute, never copy
  } as Partial<Quote>)

  it('recomputes the total instead of copying the stored one', async () => {
    db.getAllQuotes.mockResolvedValue([withShipping])
    render(<AdminQuotesPage />)
    await click(/שכפול|שכפל/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    expect((db.createQuote.mock.calls[0][0] as DocData).total).not.toBe(99999)
  })

  it('carries the shipping the original was saved with', async () => {
    db.getAllQuotes.mockResolvedValue([withShipping])
    render(<AdminQuotesPage />)
    await click(/שכפול|שכפל/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    expect((db.createQuote.mock.calls[0][0] as DocData).shippingPrice).toBe(35)
  })

  it('carries the signature flag', async () => {
    db.getAllQuotes.mockResolvedValue([withShipping])
    render(<AdminQuotesPage />)
    await click(/שכפול|שכפל/)
    await waitFor(() => expect(db.createQuote).toHaveBeenCalled())
    expect((db.createQuote.mock.calls[0][0] as DocData).showSignature).toBe(true)
  })
})

describe('the signature area reaches the document through printData — mutation C5c', () => {
  it('prints the approval block when the quote carries the flag', async () => {
    // The sheet tests feed the prop directly, so they never exercised the path
    // from the editor to the document. This one goes through printData.
    db.getAllQuotes.mockResolvedValue([legacyQuote({ id: 'sig', showSignature: true } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    expect(document.getElementById('quote-print-sheet')!.textContent ?? '').toContain('אישור הלקוח')
  })

  it('omits it when the flag is off — positive control', async () => {
    db.getAllQuotes.mockResolvedValue([legacyQuote({ id: 'nosig', showSignature: false } as Partial<Quote>)])
    render(<AdminQuotesPage />)
    await click(/עריכה/)
    await click(/הורדה כ-PDF|הדפסה/)
    await waitFor(() => expect(document.getElementById('quote-print-sheet')).not.toBeNull())
    expect(document.getElementById('quote-print-sheet')!.textContent ?? '').not.toContain('אישור הלקוח')
  })
})
