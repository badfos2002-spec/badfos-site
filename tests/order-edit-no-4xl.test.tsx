import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { sizeOptions } from '@/lib/manual-order'
import { buildOrderEdit } from '@/lib/order-edit'
import { STANDARD_SIZES, KIDS_SIZES, isCustomerOrderableSize } from '@/lib/constants'
import { ONE_SIZE } from '@/lib/daily-orders'

// TICKET-062 — the admin's SITE-order editor stops offering 4XL.
//
// TICKET-053 took 4XL off every customer surface and wrote, in the header of
// `customerSizes`, that the order-edit route and form of 051 read that same
// list. They never did: both read `sizeOptions` from lib/manual-order.ts — the
// OWNER's catalogue, which still sells 4XL by hand. The decision evaporated
// with nobody the wiser, because no test ever pinned WHICH LIST each side
// reads. That absence is the reason this ticket exists, so the identity claim
// below is the point of the file and not a flourish.
//
// The fix is a FILTER, not a swap. `sizeOptions(productType, fabricType, color)`
// takes a colour and answers for kid sizes (cotton white/black), baby sizes and
// the one-size row; `customerSizes(productType, fabricType)` answers only for
// STANDARD_SIZES. Swapping one for the other — the original brief's wording —
// would delete the kid, baby and one-size rows from the editor and take the
// kids' tee, the bodysuit and the buff down with them. `isCustomerOrderableSize`
// is shaped for exactly this: it can only refuse a STANDARD size, and every
// other vocabulary passes straight through.
//
// Grandfathering is untouched. A size the order ALREADY carries — 4XL included
// — stays visible and its quantity stays editable; only a new 4XL from zero is
// refused, with the server's existing «מידה … לא קיימת» wording and no new
// Hebrew string. The owner's own manual orders keep offering 4XL; that is
// locked in tests/no-4xl-customer-sizes.test.tsx (COMPLEMENT LOCK) and not
// restated here.

const BUCKET = 'badfos-test.appspot.com'
const storageUrl = (file: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(`designs/order-1/${file}`)}?alt=media&token=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`

vi.mock('@/lib/admin-fetch', () => ({ adminFetch: vi.fn() }))
vi.mock('@/lib/print-image', () => ({
  preparePrintFile: async (file: File) => file,
  printUploadErrorMessage: () => 'העלאה נכשלה',
}))
vi.mock('@/lib/storage', () => ({
  uploadDesignFile: async () => storageUrl('front-new.png'),
  generateUniqueFileName: (n: string) => `u-${n}`,
}))

import OrderEditForm from '@/components/admin/OrderEditForm'

afterEach(cleanup)

/** A paid SITE order on the one cut where the owner's catalogue still lists
 *  4XL: a plain cotton tee. Oversized/dri-fit/long-sleeve/kangaroo have no 4XL
 *  of their own, so a case on any of those would pass unchanged and prove
 *  nothing — cotton is the detector. White, so the kid rows are in the grid. */
const cottonOrder = (sizes: { size: string; quantity: number }[] = [
  { size: 'M', quantity: 6 },
  { size: 'L', quantity: 4 },
]) => ({
  id: 'order-1',
  orderNumber: 1601,
  status: 'paid',
  customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: '' },
  shipping: { method: 'pickup', cost: 0 },
  items: [{
    productType: 'tshirt',
    fabricType: 'cotton',
    color: 'white',
    sizes,
    designs: [{ area: 'front_full', areaName: 'קידמי מלא', imageUrl: storageUrl('front-old.png'), fileName: 'front-old.png' }],
    pricePerUnit: 37,
    totalQuantity: sizes.reduce((n, s) => n + s.quantity, 0),
    totalPrice: 370,
  }],
  subtotal: 370,
  discount: 0,
  total: 370,
})

/** An order placed while 4XL was still sold: it CARRIES 4XL units. */
const legacy4xlOrder = () => cottonOrder([
  { size: 'M', quantity: 6 },
  { size: '4XL', quantity: 2 },
])

const edit = (order: unknown, sizes: { size: string; quantity: number }[]) =>
  buildOrderEdit(order, { items: [{ index: 0, sizes }] }, BUCKET)

/** Does the server let this edit through? */
const accepts = (order: unknown, sizes: { size: string; quantity: number }[]) => edit(order, sizes).ok

const errorOf = (order: unknown, sizes: { size: string; quantity: number }[]) => {
  const r = edit(order, sizes)
  if (r.ok) throw new Error('expected a rejection, got ok')
  return r.error
}

// ───────────────────────────────────────────────────────────────────────────
// MUTANT 1 — the identity of the list each side reads
// Reverting either side to a bare `sizeOptions(...)` must turn a case red.
// ───────────────────────────────────────────────────────────────────────────

describe('the server refuses a 4XL the order does not carry', () => {
  it('refuses it on a cotton tee — the cut whose owner catalogue still has it', () => {
    expect(errorOf(cottonOrder(), [{ size: 'M', quantity: 6 }, { size: '4XL', quantity: 1 }]))
      .toBe('שורה 1: מידה 4XL לא קיימת למוצר/סוג/צבע הזה')
  })

  it('accepts 3XL in the SAME setup — the control that keeps the refusal honest', () => {
    // Without this, "refuses 4XL" would also pass against a function that
    // refuses every new size, or every edit at all.
    const r = edit(cottonOrder(), [{ size: 'M', quantity: 6 }, { size: '3XL', quantity: 1 }])
    if (!r.ok) throw new Error(`3XL was refused too — the gate is too wide: ${r.error}`)
    expect(r.items[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: '3XL', quantity: 1 }])
  })

  // The identity claim, stated as a derivation over the whole registry: for
  // every standard size, what the server accepts as a NEW row is exactly
  // «in the owner catalogue AND customer-orderable». A bare `sizeOptions`
  // check fails this at 4XL; a bare `customerSizes` swap fails it nowhere here
  // but is caught by the pass-through block below.
  it('accepts exactly the standard sizes that are BOTH in the catalogue and customer-orderable', () => {
    const catalogue = sizeOptions('tshirt', 'cotton', 'white').map(o => o.id)
    expect(STANDARD_SIZES.length).toBeGreaterThan(6) // the sweep scanned the registry

    const refused: string[] = []
    for (const s of STANDARD_SIZES) {
      const expected = catalogue.includes(s.id) && isCustomerOrderableSize(s.id, 'tshirt', 'cotton')
      // Paired with the id so a failure names the size instead of «false !== true».
      expect([s.id, accepts(cottonOrder(), [{ size: s.id, quantity: 1 }])]).toEqual([s.id, expected])
      if (!expected) refused.push(s.id)
    }
    // The claim is not vacuous: something really is refused, and it is 4XL.
    expect(refused).toEqual(['4XL'])
  })
})

// ───────────────────────────────────────────────────────────────────────────
// MUTANT 2 — grandfathering. Dropping it must turn a case red.
// ───────────────────────────────────────────────────────────────────────────

describe('an order that already carries 4XL stays editable', () => {
  it('lets the stored 4XL row change quantity', () => {
    const r = edit(legacy4xlOrder(), [{ size: 'M', quantity: 6 }, { size: '4XL', quantity: 5 }])
    if (!r.ok) throw new Error(`a paid 4XL line made the order uneditable: ${r.error}`)
    expect(r.items[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: '4XL', quantity: 5 }])
  })

  it('lets another size move while the 4XL rides along, and lets 4XL be dropped', () => {
    const along = edit(legacy4xlOrder(), [{ size: 'M', quantity: 9 }, { size: '4XL', quantity: 2 }])
    if (!along.ok) throw new Error(`editing beside a 4XL line failed: ${along.error}`)
    expect(along.items[0].sizes).toEqual([{ size: 'M', quantity: 9 }, { size: '4XL', quantity: 2 }])

    const dropped = edit(legacy4xlOrder(), [{ size: 'M', quantity: 6 }])
    if (!dropped.ok) throw new Error(`dropping the 4XL line failed: ${dropped.error}`)
    expect(dropped.items[0].sizes).toEqual([{ size: 'M', quantity: 6 }])
  })

  it('still refuses to re-add 4XL once it has been dropped from an order without it', () => {
    // Grandfathering reads the STORED document, not the payload: the hole a
    // "once a 4XL, always a 4XL" implementation would open.
    expect(errorOf(cottonOrder(), [{ size: 'M', quantity: 6 }, { size: '4XL', quantity: 1 }]))
      .toBe('שורה 1: מידה 4XL לא קיימת למוצר/סוג/צבע הזה')
  })
})

// ───────────────────────────────────────────────────────────────────────────
// MUTANT 3 — kid / baby / one-size pass-through.
// A filter that also blocks these is the regression the original brief's
// `customerSizes()` swap would have produced; it must turn a case red.
// ───────────────────────────────────────────────────────────────────────────

describe('the other size vocabularies still pass through', () => {
  it('adds a kid size to a white cotton tee — a size the order does not carry', () => {
    const kid = KIDS_SIZES[1].id // '4' — new to this order, so grandfathering cannot cover it
    const r = edit(cottonOrder(), [{ size: 'M', quantity: 6 }, { size: kid, quantity: 3 }])
    if (!r.ok) throw new Error(`a kid size was refused — the kids' tee is uneditable: ${r.error}`)
    expect(r.items[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: kid, quantity: 3 }])
  })

  it('adds a baby size to a bodysuit order', () => {
    const baby = {
      status: 'paid',
      items: [{
        productType: 'baby',
        fabricType: '',
        color: 'white',
        sizes: [{ size: '3-6m', quantity: 2 }],
        designs: [],
        pricePerUnit: 35,
        totalQuantity: 2,
        totalPrice: 70,
      }],
    }
    const r = edit(baby, [{ size: '3-6m', quantity: 2 }, { size: '6-12m', quantity: 1 }])
    if (!r.ok) throw new Error(`a baby size was refused — the bodysuit is uneditable: ${r.error}`)
    expect(r.items[0].sizes).toEqual([{ size: '3-6m', quantity: 2 }, { size: '6-12m', quantity: 1 }])
  })

  it('adds the canonical one-size row to a buff that stores the legacy spelling', () => {
    // The buff has ONE_SIZE and nothing else, so a buff order that already
    // stores it would be grandfathered and prove nothing. `sizeLabel` handles
    // both spellings (daily-orders.ts:63), so a row stored as 'one-size' is
    // real data — and against it the canonical 'ONE_SIZE' arrives as a NEW
    // size and has to pass the gate on its own.
    const buff = {
      status: 'paid',
      items: [{
        productType: 'buff',
        fabricType: '',
        color: 'black',
        sizes: [{ size: 'one-size', quantity: 5 }],
        designs: [],
        pricePerUnit: 8,
        totalQuantity: 5,
        totalPrice: 40,
      }],
    }
    const r = edit(buff, [{ size: ONE_SIZE, quantity: 5 }])
    if (!r.ok) throw new Error(`the one-size row was refused — the buff is uneditable: ${r.error}`)
    expect(r.items[0].sizes).toEqual([{ size: ONE_SIZE, quantity: 5 }])
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The form — the same list, on screen
// ───────────────────────────────────────────────────────────────────────────

/** The size rows the editor actually offers, by their on-screen names. */
const offered = () =>
  screen.getAllByRole('button', { name: /^הוספה / })
    .map(b => b.getAttribute('aria-label')!.replace('הוספה ', ''))

describe('the editor form offers the same list', () => {
  it('lists the catalogue minus the sizes no longer sold — derived, not hand-written', () => {
    render(<OrderEditForm order={cottonOrder() as never} onClose={() => {}} onSaved={() => {}} />)
    const catalogue = sizeOptions('tshirt', 'cotton', 'white')
    const expected = catalogue
      .filter(o => isCustomerOrderableSize(o.id, 'tshirt', 'cotton'))
      .map(o => o.name)

    expect(expected.length).toBeLessThan(catalogue.length) // the filter removes something
    expect(offered()).toEqual(expected)
    expect(offered()).not.toContain('4XL')
  })

  it('offers precisely what the server will accept — the two sides read one list', () => {
    // 051's decision evaporated because nothing tied the screen to the server.
    // The server's answer is MEASURED here, not assumed: each catalogue size is
    // put through the real decision function.
    render(<OrderEditForm order={cottonOrder() as never} onClose={() => {}} onSaved={() => {}} />)
    const catalogue = sizeOptions('tshirt', 'cotton', 'white')
    const serverAccepts = catalogue
      .filter(o => accepts(cottonOrder(), [{ size: o.id, quantity: 1 }]))
      .map(o => o.name)

    expect(serverAccepts.length).toBeLessThan(catalogue.length) // the server really refuses one
    expect(offered()).toEqual(serverAccepts)
  })

  it('still shows the kid rows beside the standard ones', () => {
    render(<OrderEditForm order={cottonOrder() as never} onClose={() => {}} onSaved={() => {}} />)
    expect(offered()).toEqual(expect.arrayContaining(['ילדים 2', 'ילדים 18']))
  })

  it('shows a stored 4XL row, with its quantity, on an order that carries it', () => {
    render(<OrderEditForm order={legacy4xlOrder() as never} onClose={() => {}} onSaved={() => {}} />)
    expect(offered()).toContain('4XL')
    // The quantity is the stored one and the stepper is live, so the admin can
    // change it — grandfathering on screen, not merely a greyed label.
    const row = screen.getByRole('button', { name: 'הוספה 4XL' }).closest('div')!.parentElement!
    expect(row.textContent).toContain('2')
    expect(screen.getByRole('button', { name: 'הפחתה 4XL' })).not.toBeDisabled()
  })
})
