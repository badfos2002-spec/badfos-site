import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { areaOptions, sizeOptions } from '@/lib/manual-order'
import { isCustomerOrderableSize } from '@/lib/constants'
import { buildOrderEdit } from '@/lib/order-edit'

// TICKET-051 — the editor form itself.
//
// Until now the form's contract lived only in its own comments, which is worth
// nothing: a comment cannot fail. The claim under test is the one the ticket
// turns on — the request the form actually sends carries `index`, `sizes` and
// explicit area operations, and NEVER whole item objects. Money lives inside
// `items[i]`, and `persistDesignImageUrl` rewrites `imageUrl` server-side, so a
// form that echoed a whole item back would hand the server a dead URL and a
// price the admin's browser happened to be holding.
//
// So the test does not stop at the payload's shape: it feeds the captured body
// to `buildOrderEdit` — the real server decision function — and asserts the
// server reaches the intended result from it. Shape plus acceptance; either
// alone would let the two drift apart.
const BUCKET = 'badfos-test.appspot.com'
const storageUrl = (file: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(`designs/order-1/${file}`)}?alt=media&token=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`

const h = vi.hoisted(() => ({
  adminFetch: vi.fn(),
  uploaded: [] as string[],
}))

vi.mock('@/lib/admin-fetch', () => ({ adminFetch: h.adminFetch }))
vi.mock('@/lib/print-image', () => ({
  preparePrintFile: async (file: File) => file,
  printUploadErrorMessage: () => 'העלאה נכשלה',
}))
vi.mock('@/lib/storage', () => ({
  uploadDesignFile: async (_f: File, orderId: string, name: string) => {
    // The real signature is (file, orderId, fileName) -> designs/<orderId>/<name>.
    // Recorded so the test can prove the form passes the ORDER id, not a
    // throwaway session id as the manual form does.
    h.uploaded.push(`designs/${orderId}/${name}`)
    return storageUrl('front-new.png')
  },
  generateUniqueFileName: (n: string) => `u-${n}`,
}))

import OrderEditForm from '@/components/admin/OrderEditForm'

/**
 * An area the order prints today but the catalogue no longer offers. It is
 * deliberately outside `DesignAreaType`: that is the whole point of the case,
 * and it is what an order from before a catalogue change really looks like.
 * Comparisons against it go through String() so the test says what it means
 * instead of asserting a union member that cannot occur.
 */
const LEGACY_AREA = 'sleeve_left'

const order = () => ({
  id: 'order-1',
  orderNumber: 1601,
  status: 'paid',
  customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: '' },
  shipping: { method: 'pickup', cost: 0 },
  items: [{
    productType: 'tshirt',
    fabricType: 'cotton',
    color: 'white',
    sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }],
    designs: [
      { area: 'front_full', areaName: 'קידמי מלא', imageUrl: storageUrl('front-old.png'), fileName: 'front-old.png', enlarge: 2 },
      { area: LEGACY_AREA, areaName: 'שרוול שמאל', imageUrl: storageUrl('sleeve.png'), fileName: 'sleeve.png' },
    ],
    pricePerUnit: 37,
    totalQuantity: 10,
    totalPrice: 370,
  }],
  subtotal: 370,
  discount: 0,
  total: 370,
}) as never

const sent = () => JSON.parse((h.adminFetch.mock.calls[0]![1] as { body: string }).body)

beforeEach(() => {
  h.adminFetch.mockReset().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
  h.uploaded.length = 0
})
afterEach(cleanup)

describe('the payload the form sends', () => {
  it('carries index, sizes and nothing else — never a whole item', async () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))
    await waitFor(() => expect(h.adminFetch).toHaveBeenCalled())

    const body = sent()
    expect(body.id).toBe('order-1')
    // The exact key set, not a spot check: a key added here later is a key the
    // server might start trusting.
    expect(Object.keys(body.items[0]).sort()).toEqual(['index', 'sizes'])
    expect(body.items[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }])

    // The money fields of the stored item are not in the request at all. This
    // is the property, stated as the ticket states it: not "rejected", but
    // never sent — a field the payload does not carry cannot be trusted.
    const asText = JSON.stringify(body)
    for (const field of ['pricePerUnit', 'totalPrice', 'totalQuantity', 'subtotal', 'total', 'discount']) {
      expect(asText).not.toContain(field)
    }
  })

  it('is accepted by the real server function, which moves sizes and rebuilds money from the document', () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))

    return waitFor(() => expect(h.adminFetch).toHaveBeenCalled()).then(() => {
      const stored = order() as unknown as Record<string, unknown>
      const result = buildOrderEdit(stored, sent(), BUCKET)

      // The two halves meeting: the form's own body, through the server's own
      // decision function.
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.changed).toBe(true)
      expect(result.items[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }])
      expect(result.items[0].totalPrice).toBe(370)
      expect(result.items[0].totalQuantity).toBe(10)
    })
  })
})

describe('areas', () => {
  it('sends a replacement as an explicit set op, and uploads under the ORDER id', async () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    const row = screen.getByText('קידמי מלא').closest('div')!
    const input = row.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'new.png', { type: 'image/png' })] } })
    await waitFor(() => expect(h.uploaded).toHaveLength(1))

    // designs/<orderId>/… — the order's own folder. ManualOrderForm uploads
    // under `manual-<timestamp>` because a new order has no id yet; here one
    // exists, and the files belong with it.
    expect(h.uploaded[0]).toBe('designs/order-1/u-design.png')

    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))
    await waitFor(() => expect(h.adminFetch).toHaveBeenCalled())

    const body = sent()
    expect(body.items[0].areas).toEqual([
      { area: 'front_full', op: 'set', imageUrl: storageUrl('front-new.png'), fileName: 'new.png' },
    ])
    // Untouched areas are absent: every area named in the payload loses its
    // upscale record, so naming one needlessly would discard a good 4x render.
    expect(JSON.stringify(body)).not.toContain(LEGACY_AREA)
  })

  it('keeps the paid-for enlarge through a file swap', async () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)
    const row = screen.getByText('קידמי מלא').closest('div')!
    fireEvent.change(row.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['x'], 'new.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(h.uploaded).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))
    await waitFor(() => expect(h.adminFetch).toHaveBeenCalled())

    const result = buildOrderEdit(order() as unknown as Record<string, unknown>, sent(), BUCKET)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // enlarge is what the customer paid for and the form never touches it.
    expect(result.items[0].designs.find(d => d.area === 'front_full')?.enlarge).toBe(2)
  })

  it('offers an area the catalogue dropped, and the server accepts it — the two agree', async () => {
    // Self-verifying: the premise is asserted, not assumed.
    expect(areaOptions('tshirt', 'cotton').some(a => a.id === LEGACY_AREA)).toBe(false)

    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)
    const row = screen.getByText('שרוול שמאל').closest('div')!
    fireEvent.change(row.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['x'], 'sleeve2.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(h.uploaded).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))
    await waitFor(() => expect(h.adminFetch).toHaveBeenCalled())

    const result = buildOrderEdit(order() as unknown as Record<string, unknown>, sent(), BUCKET)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Grandfathering, both ends: the screen shows what the order already
    // prints, and the server accepts a `set` on it because it is stored. An old
    // order does not become uneditable, and its area keeps its Hebrew name.
    expect(result.items[0].designs.find(d => String(d.area) === LEGACY_AREA)?.areaName).toBe('שרוול שמאל')
  })

  it('removes an area as an explicit remove op', async () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הסרת העיצוב קידמי מלא' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))
    await waitFor(() => expect(h.adminFetch).toHaveBeenCalled())

    expect(sent().items[0].areas).toEqual([{ area: 'front_full', op: 'remove' }])
    const result = buildOrderEdit(order() as unknown as Record<string, unknown>, sent(), BUCKET)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.items[0].designs.some(d => d.area === 'front_full')).toBe(false)
  })
})

describe('what the form refuses to do', () => {
  it('shows the server\'s own message instead of inventing one', async () => {
    h.adminFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'invalid', message: 'מידה לא חוקית למוצר הזה' }),
    })
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))

    // The server is the one that validates; the admin must see what it said,
    // not a generic failure that hides which size was wrong.
    expect(await screen.findByText('מידה לא חוקית למוצר הזה')).toBeInTheDocument()
  })

  it('falls back to the admin\'s existing failure sentence, not a truncation of it', async () => {
    // R35: «השמירה נכשלה» is a SHORTENING of the shipped string, and a
    // shortening is a new string. ManualOrderForm:268 says «השמירה נכשלה, נסו
    // שוב» — the same situation, in the same panel, already worded.
    h.adminFetch.mockResolvedValue({ ok: false, json: async () => ({ error: 'server_error' }) })
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))

    expect(await screen.findByText('השמירה נכשלה, נסו שוב')).toBeInTheDocument()
  })

  it.each([401, 403])('tells the admin to sign in again on %i, instead of blaming the save', async (status) => {
    // Not a string question but a functional one: an admin whose session
    // expired would read «השמירה נכשלה» and go hunting for a fault, while the
    // form beside it on the same screen tells them to re-authenticate.
    h.adminFetch.mockResolvedValue({ ok: false, status, json: async () => ({}) })
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))

    expect(await screen.findByText('נדרשת התחברות מחדש')).toBeInTheDocument()
  })

  it('tells the admin to sign in again when adminFetch THROWS not_signed_in', async () => {
    // The branch the lead actually asked for, and the one that shipped without
    // a detector. `admin-fetch.ts:6` throws `new Error('not_signed_in')` when
    // there is no token — so an expired session never reaches a 401 response;
    // it never gets sent at all. Every other case here resolves the promise,
    // which is why the whole catch block had no cover.
    h.adminFetch.mockRejectedValue(new Error('not_signed_in'))
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))

    expect(await screen.findByText('נדרשת התחברות מחדש')).toBeInTheDocument()
  })

  it('and says the save failed for any OTHER thrown error', async () => {
    // The pair: without it, «always show re-authenticate» would pass the case
    // above. A network blip is not an expired session.
    h.adminFetch.mockRejectedValue(new Error('network down'))
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'הוספה L' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמירת שינויים' }))

    expect(await screen.findByText('השמירה נכשלה, נסו שוב')).toBeInTheDocument()
    expect(screen.queryByText('נדרשת התחברות מחדש')).toBeNull()
  })

  it('has no money field anywhere on screen', () => {
    const { container } = render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)
    // §2.3 — the price does not change, so there is nothing here to change it
    // with. Also the clearest reading of the form: no ₪, no total, no inputs
    // beyond the file pickers.
    expect(container.textContent).not.toContain('₪')
    expect(container.querySelectorAll('input:not([type="file"])')).toHaveLength(0)
  })

  it('only offers sizes the catalogue allows, plus those the order already carries', () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)
    // TICKET-062 — the owner's catalogue, MINUS the sizes no longer sold to
    // customers. `sizeOptions` is still the catalogue (it alone knows the kid,
    // baby and one-size rows); `isCustomerOrderableSize` is the gate. The
    // 4XL-specific cases live in tests/order-edit-no-4xl.test.tsx.
    const allowed = sizeOptions('tshirt', 'cotton', 'white')
      .filter(s => isCustomerOrderableSize(s.id, 'tshirt', 'cotton'))
      .map(s => s.name)

    for (const name of allowed) {
      expect(screen.getByRole('button', { name: `הוספה ${name}` })).toBeInTheDocument()
    }
    // And nothing beyond that set: the screen must not invite an admin to add a
    // size the server will then refuse.
    const steppers = screen.getAllByRole('button', { name: /^הוספה / })
    expect(steppers).toHaveLength(allowed.length)
  })
})

describe('the touch targets', () => {
  it('gives every control in the form a 44px class', () => {
    render(<OrderEditForm order={order()} onClose={() => {}} onSaved={() => {}} />)

    // Class-level only. The real check is a boundingBox measurement at 390px,
    // where flex may shrink a w-11 button below 44px — that runs in Playwright
    // and this case does not stand in for it.
    // «סגירה» is in this list because Playwright caught it at 36x36 (p-2 + a
    // 20px icon) at BOTH widths. It was copied from ManualOrderForm, where 36px
    // is the existing row — but here it is a NEW control in a new component, and
    // a pattern copied from another file is checked against the file it was
    // copied TO.
    for (const label of ['הוספה M', 'הפחתה M', 'הסרת העיצוב קידמי מלא', 'סגירה']) {
      expect(screen.getByRole('button', { name: label }).className).toMatch(/\bh-11\b/)
    }
    const save = screen.getByRole('button', { name: 'שמירת שינויים' })
    expect(save.className).toMatch(/min-h-\[48px\]/)
  })
})
