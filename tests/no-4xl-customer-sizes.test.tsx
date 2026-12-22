import { afterEach, describe, it, expect, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SizeQuantityStep from '@/components/designer/SizeQuantityStep'
import {
  STANDARD_SIZES,
  KIDS_SIZES,
  FABRIC_TYPES,
  SWEATSHIRT_TYPES,
  customerSizes,
  isCustomerOrderableSize,
  getSizeSurcharge,
} from '@/lib/constants'
import { sizeOptions } from '@/lib/manual-order'
import { sizeLabel, aggregateDaily } from '@/lib/daily-orders'
import type { ProductConfig, SizeQuantity } from '@/lib/types'

// TICKET-053 — 4XL comes off every surface a CUSTOMER can order from.
//
// The user's words: «תוריד לי את האופציה שלקוחות מזמינים 4xl בכל הקטגוריות
// הצבעים וכן הלאה». The OFFER comes down; the SIZE does not disappear.
//
// Why the customer list is DERIVED from STANDARD_SIZES by subtraction rather
// than written out: a size added to the registry tomorrow reaches the customer
// by itself, and 4XL cannot crawl back in through a surface somebody forgot.
// A second, hand-written list is the failure this whole design exists to
// prevent — see the header of lib/payment-verify.ts for what a copied size/price
// table did to this repo in production.
//
// STANDARD_SIZES itself KEEPS 4XL, and that is not an oversight:
//  * orders already placed carry 4XL units and must still render and price,
//  * the owner still sells it by hand (lib/manual-order.ts),
//  * getSizeSurcharge reads STANDARD_SIZES, so removing it there would quietly
//    reprice every historical 4XL line to ₪0.
// Tests 4 and 6 below are the COMPLEMENT LOCK on exactly that. They are green
// before the implementation lands — declared, not discovered — and each is
// shown red by mutation in the checkpoint report, because a lock that cannot
// fail is decoration.

vi.mock('@/components/common/AnnouncementBar', () => ({ default: () => null }))
vi.mock('next/dynamic', () => ({ default: () => function StageStub() { return <div data-testid="stage" /> } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
  usePathname: () => '/designer/sweatshirt',
}))
vi.mock('@/lib/storage', () => ({
  uploadDesignFile: async () => 'https://storage.example.com/designs/s1/art.png',
  generateUniqueFileName: (name: string) => name,
}))
vi.mock('@/lib/print-image', () => ({
  preparePrintFile: async (file: File) => file,
  printUploadErrorMessage: () => 'שגיאה',
}))

afterEach(cleanup)

function renderStep(
  config: { productType: string; fabricType?: string; color?: string },
  sizes: SizeQuantity[] = [],
  onUpdate = vi.fn(),
) {
  render(
    <SizeQuantityStep
      sizes={sizes}
      onUpdate={onUpdate}
      config={{ color: 'black', designs: [], sizes, ...config } as unknown as ProductConfig}
    />,
  )
  return onUpdate
}

const listedSizes = () =>
  screen.getAllByLabelText(/^כמות למידה /).map(el => el.getAttribute('aria-label')!.replace('כמות למידה ', ''))

/**
 * The STANDARD rows only.
 *
 * A cotton tee in white or black also lists kid sizes 2–18 in the same grid
 * (KIDS_SIZES, long-standing behaviour and nothing to do with this ticket), so
 * an exact comparison against the standard range has to drop them first. The
 * kid rows are asserted on their own below, so filtering here hides nothing.
 */
const listedStandard = () => {
  const kid = new Set<string>(KIDS_SIZES.map(k => k.id))
  return listedSizes().filter(s => !kid.has(s))
}

// ───────────────────────────────────────────────────────────────────────────
// The list itself
// ───────────────────────────────────────────────────────────────────────────

describe('customerSizes — the one list every customer surface reads', () => {
  it('is STANDARD_SIZES minus 4XL for a plain cotton tee', () => {
    expect(customerSizes('tshirt', 'cotton').map(s => s.id)).toEqual(
      ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'],
    )
  })

  // The derivation, stated as a derivation: whatever STANDARD_SIZES holds, the
  // customer list is that minus 4XL. Hard-coding the expected array would pass
  // against a hand-written list and so would prove nothing about the mechanism.
  it('is literally derived — every standard size except 4XL, in registry order', () => {
    expect(customerSizes('tshirt', 'cotton').map(s => s.id)).toEqual(
      STANDARD_SIZES.filter(s => s.id !== '4XL').map(s => s.id),
    )
  })

  it('carries the registry rows through unchanged, surcharge included', () => {
    const threeXl = customerSizes('tshirt', 'cotton').find(s => s.id === '3XL')
    expect(threeXl).toEqual(STANDARD_SIZES.find(s => s.id === '3XL'))
    expect(threeXl!.surcharge).toBe(12)
  })

  it('keeps the cut-specific gaps that are narrower than 4XL', () => {
    expect(customerSizes('tshirt', 'oversized').map(s => s.id)).toEqual(['S', 'M', 'L', 'XL', 'XXL'])
    expect(customerSizes('tshirt', 'long-sleeve').map(s => s.id)).toEqual(['XS', 'S', 'M', 'L', 'XL', 'XXL'])
  })

  it('never returns 4XL for any product/fabric pair in the registries', () => {
    const pairs: [string, string | undefined][] = [
      ...FABRIC_TYPES.map(f => ['tshirt', f.id] as [string, string]),
      ...SWEATSHIRT_TYPES.map(t => ['sweatshirt', t.id] as [string, string]),
      ['tshirt', undefined],
      ['sweatshirt', undefined],
    ]
    expect(pairs.length).toBeGreaterThan(6) // the sweep scanned something
    for (const [product, fabric] of pairs) {
      expect(customerSizes(product, fabric).map(s => s.id)).not.toContain('4XL')
    }
  })
})

describe('isCustomerOrderableSize — the predicate the server, the cart and 051 share', () => {
  it('refuses 4XL on every product/fabric pair in the registries', () => {
    const pairs: [string, string | undefined][] = [
      ...FABRIC_TYPES.map(f => ['tshirt', f.id] as [string, string]),
      ...SWEATSHIRT_TYPES.map(t => ['sweatshirt', t.id] as [string, string]),
      ['tshirt', undefined],
      ['sweatshirt', undefined],
    ]
    expect(pairs.length).toBeGreaterThan(6)
    for (const [product, fabric] of pairs) {
      expect(isCustomerOrderableSize('4XL', product, fabric)).toBe(false)
    }
  })

  it('accepts 3XL where the cut offers it — the control that keeps the refusal honest', () => {
    expect(isCustomerOrderableSize('3XL', 'tshirt', 'cotton')).toBe(true)
    expect(isCustomerOrderableSize('3XL', 'sweatshirt', 'kangaroo')).toBe(true)
    expect(isCustomerOrderableSize('XXL', 'tshirt', 'oversized')).toBe(true)
  })

  it('still refuses the narrower cut-specific gaps', () => {
    expect(isCustomerOrderableSize('XS', 'tshirt', 'oversized')).toBe(false)
    expect(isCustomerOrderableSize('3XL', 'tshirt', 'long-sleeve')).toBe(false)
  })

  // The shape of the existing stale-row check in SizeQuantityStep: only a
  // STANDARD size can be "not offered". Kid, baby and one-size rows are a
  // different vocabulary and must pass straight through — a cross-product
  // allowlist would silently reject every one of them and take the kids' tee,
  // the baby bodysuit and the buff down with it.
  it('passes non-standard vocabularies through untouched', () => {
    expect(isCustomerOrderableSize('4', 'tshirt', 'cotton')).toBe(true)
    expect(isCustomerOrderableSize('one-size', 'buff', undefined)).toBe(true)
    expect(isCustomerOrderableSize('0-3', 'baby', undefined)).toBe(true)
  })

  // The payload arrives over the network, so it is not trusted to be tidy.
  it('normalises a crafted payload — case and padding do not smuggle a 4XL through', () => {
    expect(isCustomerOrderableSize('4xl', 'tshirt', 'cotton')).toBe(false)
    expect(isCustomerOrderableSize(' 4XL ', 'tshirt', 'cotton')).toBe(false)
    expect(isCustomerOrderableSize('4Xl', 'sweatshirt', 'putter')).toBe(false)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// Test 1 — no designer offers 4XL, for any product, in any fabric
// ───────────────────────────────────────────────────────────────────────────

describe('the t-shirt designer offers no 4XL — every fabric in the registry', () => {
  // Enumerated from FABRIC_TYPES, not from a hand list: a fabric added to the
  // registry is covered the day it is added, without this file being touched.
  it.each(FABRIC_TYPES.map(f => [f.id, f.name] as const))(
    'fabric %s (%s) lists no 4XL control',
    (fabricId) => {
      renderStep({ productType: 'tshirt', fabricType: fabricId })
      const listed = listedSizes()
      expect(listed.length).toBeGreaterThan(0) // it rendered something
      expect(listed).not.toContain('4XL')
    },
  )

  it('cotton lists exactly XS…3XL — and still lists 3XL', () => {
    renderStep({ productType: 'tshirt', fabricType: 'cotton' })
    expect(listedStandard()).toEqual(['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'])
  })

  // The control for the filter above: the kid rows really are in that grid, so
  // listedStandard() is dropping something real rather than papering over an
  // empty render.
  it('cotton black still lists the kid sizes alongside them', () => {
    renderStep({ productType: 'tshirt', fabricType: 'cotton', color: 'black' })
    expect(listedSizes()).toEqual(expect.arrayContaining(['2', '18']))
    expect(listedSizes().length).toBeGreaterThan(listedStandard().length)
  })

  it('reads the same list the predicate does, for every fabric', () => {
    for (const fabric of FABRIC_TYPES) {
      cleanup()
      renderStep({ productType: 'tshirt', fabricType: fabric.id })
      expect(listedStandard()).toEqual(customerSizes('tshirt', fabric.id).map(s => s.id))
    }
  })

  // A 4XL row carried in localStorage from before this change must not survive
  // the designer either — the same generalised cleanup that handled the
  // kangaroo switch now covers every fabric, because 4XL is offered by none.
  it('drops a stored 4XL row on cotton and keeps the rest', () => {
    const onUpdate = renderStep({ productType: 'tshirt', fabricType: 'cotton' }, [
      { size: 'M', quantity: 2 },
      { size: '4XL', quantity: 3 },
      { size: '3XL', quantity: 1 },
    ])
    expect(onUpdate).toHaveBeenCalledWith([
      { size: 'M', quantity: 2 },
      { size: '3XL', quantity: 1 },
    ])
  })
})

describe('the sweatshirt designer offers no 4XL — its own step-4 grid', () => {
  /** Mobile and desktop layouts are both mounted (CSS hides one), so cards are
   *  collected per grid container and every grid must agree. */
  const sizeGrids = () => {
    const grids = new Map<Element, (string | null)[]>()
    for (const input of document.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
      const card = input.parentElement!
      const grid = card.parentElement!
      if (!grids.has(grid)) grids.set(grid, [])
      grids.get(grid)!.push(card.querySelector('span')!.textContent)
    }
    return [...grids.values()]
  }

  async function toStep4(user: ReturnType<typeof userEvent.setup>, type: RegExp) {
    const { default: SweatshirtDesignerPage } = await import('@/app/designer/sweatshirt/page')
    render(<SweatshirtDesignerPage />)
    await user.click(screen.getAllByRole('button', { name: type })[0])
    await user.click(screen.getAllByRole('button', { name: 'הבא' })[0])
    await user.click(screen.getAllByRole('button', { name: 'שחור' })[0])
    await user.click(screen.getAllByRole('button', { name: 'הבא' })[0])
    await user.click(screen.getAllByRole('button', { name: 'הבא' })[0])
    await user.click(screen.getAllByRole('button', { name: 'המשך בלי עיצוב' })[0])
  }

  // putter is THE detector here: it is the cut that offered 4XL until today.
  // kangaroo never did, so a kangaroo-only case would pass unchanged.
  it('putter — the cut that used to offer 4XL — now lists XS…3XL', async () => {
    const user = userEvent.setup()
    await toStep4(user, /פוטר/)
    const grids = sizeGrids()
    expect(grids.length).toBeGreaterThan(0)
    for (const grid of grids) expect(grid).toEqual(['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'])
  })

  it('zip — the other cut that used to offer it — lists XS…3XL', async () => {
    const user = userEvent.setup()
    await toStep4(user, /רוכסן/)
    const grids = sizeGrids()
    expect(grids.length).toBeGreaterThan(0)
    for (const grid of grids) expect(grid).not.toContain('4XL')
  })

  it('no 4XL unit can reach the cart from the sweatshirt designer', async () => {
    const user = userEvent.setup()
    const { useCart } = await import('@/hooks/useCart')
    useCart.setState({ items: [] })

    await toStep4(user, /פוטר/)
    const input = (size: string) =>
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="number"]'))
        .find(i => i.parentElement!.querySelector('span')!.textContent === size)
    expect(input('4XL')).toBeUndefined() // there is no control to type into
    await user.type(input('3XL')!, '1')
    await user.click(screen.getAllByRole('button', { name: /הוסף לעגלה/ })[0])

    const [item] = useCart.getState().items
    expect(item.sizes).toEqual([{ size: '3XL', quantity: 1 }])
    expect(item.sizes.map(s => s.size)).not.toContain('4XL')
    useCart.setState({ items: [] })
  })
})

// ───────────────────────────────────────────────────────────────────────────
// Test 4 — COMPLEMENT LOCK: the owner keeps 4XL
// Green before the implementation. Shown red by mutation in the checkpoint.
// Without it, "we took the offer down" silently becomes "we deleted the size".
// ───────────────────────────────────────────────────────────────────────────

describe('COMPLEMENT LOCK — the owner still orders 4XL by hand', () => {
  it('manual order offers 4XL on a cotton tee and on putter/zip', () => {
    expect(sizeOptions('tshirt', 'cotton', 'gray').map(o => o.id)).toContain('4XL')
    expect(sizeOptions('sweatshirt', 'putter', 'black').map(o => o.id)).toContain('4XL')
    expect(sizeOptions('sweatshirt', 'zip', 'black').map(o => o.id)).toContain('4XL')
  })

  it('manual order keeps its own narrower cuts — it is not the customer list', () => {
    expect(sizeOptions('sweatshirt', 'kangaroo', 'black').map(o => o.id)).not.toContain('4XL')
    expect(sizeOptions('tshirt', 'dri-fit', 'black').map(o => o.id)).not.toContain('4XL')
  })

  // The two lists must be DIFFERENT for a cotton tee. If a later refactor points
  // manual order at the customer list to "remove the duplication", this fails.
  it('the owner list is strictly wider than the customer list on cotton', () => {
    const owner = sizeOptions('tshirt', 'cotton', 'gray').map(o => o.id)
    const customer = customerSizes('tshirt', 'cotton').map(s => s.id)
    expect(owner).toContain('4XL')
    expect(customer).not.toContain('4XL')
    expect(customer.every(id => owner.includes(id))).toBe(true)
  })

  it('STANDARD_SIZES — the registry — still carries 4XL with its ₪12', () => {
    expect(STANDARD_SIZES.map(s => s.id)).toContain('4XL')
    expect(STANDARD_SIZES.find(s => s.id === '4XL')!.surcharge).toBe(12)
  })

  // A historical 4XL line must keep its money. If 4XL were dropped from
  // STANDARD_SIZES, getSizeSurcharge would fall back to 0 and silently reprice
  // every old order to the plain price.
  it('an existing 4XL line still prices at +₪12', () => {
    expect(getSizeSurcharge('4XL')).toBe(12)
    expect(getSizeSurcharge('3XL')).toBe(12)
    expect(getSizeSurcharge('M')).toBe(0)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// Test 6 — COMPLEMENT LOCK: an existing 4XL order still displays in admin
// ───────────────────────────────────────────────────────────────────────────

describe('COMPLEMENT LOCK — an order that already carries 4XL still displays', () => {
  it('sizeLabel renders 4XL as itself, not as a blank or «מידה אחת»', () => {
    expect(sizeLabel('4XL')).toBe('4XL')
  })

  it('the daily summary counts a 4XL line and sorts it after 3XL', () => {
    const summary = aggregateDaily(
      [
        {
          status: 'paid',
          items: [
            {
              productType: 'tshirt',
              fabricType: 'cotton',
              color: 'black',
              sizes: [
                { size: '3XL', quantity: 1 },
                { size: '4XL', quantity: 2 },
              ],
            },
          ],
        },
      ],
      [],
    )

    expect(summary.groups).toHaveLength(1)
    const sizes = summary.groups[0].sizes
    // The quantity is counted, not dropped…
    expect(sizes.find(s => s.size === '4XL')?.quantity).toBe(2)
    expect(summary.total).toBe(3)
    // …and it still sorts after 3XL, which is what SIZE_ORDER (built from
    // STANDARD_SIZES) is for. Drop 4XL from the registry and it sorts last-ish
    // as an unknown instead.
    expect(sizes.map(s => s.size)).toEqual(['3XL', '4XL'])
  })
})
