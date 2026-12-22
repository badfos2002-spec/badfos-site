import { afterEach, describe, it, expect, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SizeQuantityStep from '@/components/designer/SizeQuantityStep'
import { sizeOptions } from '@/lib/manual-order'
import { validateSeoPage } from '@/lib/seo-price-tokens'
import { getSeoPage } from '@/lib/seo-pages'
import type { ProductConfig, SizeQuantity } from '@/lib/types'

// TICKET-026: the kangaroo hoodie has no 4XL (XS–3XL only, 3XL keeps +₪12).
// putter and zip stay XS–4XL, t-shirt rules unchanged. The rule lives in four
// mirrors that must stay identical — the sweatshirt designer's own step-4 grid
// (app/designer/sweatshirt/page.tsx, the one a kangaroo buyer actually sees),
// SizeQuantityStep, the admin manual order and the SEO price-token guard — and
// the sweatshirt SEO copy must say so.
//
// TICKET-053 SUBSUMED THE CUSTOMER HALF OF THAT, and this file was rewritten
// rather than deleted. 4XL is no longer offered to customers on ANY product or
// cut, so «the kangaroo is the exception» stopped being true of the designers,
// the cart, the payment route and the SEO copy: for a customer every cut now
// stops at 3XL and the kangaroo is simply ordinary. Every case below that used
// putter or zip as the «still has 4XL» control therefore asserts the OPPOSITE
// of what it asserted before — a change of CLAIM, not maintenance, and it is
// listed case by case in the ticket's checkpoint.
//
// What stays a genuine kangaroo rule, and is the reason this file survives: the
// OWNER's manual order still sells 4XL, and must still refuse it on kangaroo
// (and on dri-fit). Those are the cases that still distinguish a cut from its
// neighbours, and they are untouched below.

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

/** The registry — what the OWNER can still order by hand. Keeps 4XL. */
const ALL_STANDARD = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL']
/** What a CUSTOMER is offered, on every cut, since TICKET-053. */
const CUSTOMER_STANDARD = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL']

describe('SizeQuantityStep — kangaroo sweatshirt', () => {
  it('lists XS…3XL, no 4XL control', () => {
    renderStep({ productType: 'sweatshirt', fabricType: 'kangaroo' })
    expect(listedSizes()).toEqual(['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'])
  })

  // CLAIM INVERTED (TICKET-053). This used to read «putter and zip still list
  // 4XL (unchanged)» and was the control proving the kangaroo was special.
  // Customers are now offered XS–3XL on every cut, so the three agree and the
  // kangaroo has nothing left to be an exception to.
  it('putter and zip no longer list 4XL either', () => {
    renderStep({ productType: 'sweatshirt', fabricType: 'putter' })
    expect(listedSizes()).toEqual(CUSTOMER_STANDARD)
    cleanup()
    renderStep({ productType: 'sweatshirt', fabricType: 'zip' })
    expect(listedSizes()).toEqual(CUSTOMER_STANDARD)
  })

  it('drops a 4XL row carried over from putter/zip, keeps the rest', () => {
    const onUpdate = renderStep({ productType: 'sweatshirt', fabricType: 'kangaroo' }, [
      { size: 'M', quantity: 2 },
      { size: '4XL', quantity: 3 },
      { size: '3XL', quantity: 1 },
    ])
    expect(onUpdate).toHaveBeenCalledWith([
      { size: 'M', quantity: 2 },
      { size: '3XL', quantity: 1 },
    ])
  })

  // CLAIM INVERTED (TICKET-053): was «keeps a 4XL row on putter». A stored 4XL
  // row is now stale on every cut, so putter drops it exactly like kangaroo.
  it('drops a 4XL row on putter too, now that no cut offers it', () => {
    const onUpdate = renderStep({ productType: 'sweatshirt', fabricType: 'putter' }, [
      { size: '4XL', quantity: 3 },
      { size: 'L', quantity: 1 },
    ])
    expect(onUpdate).toHaveBeenCalledWith([{ size: 'L', quantity: 1 }])
  })
})

// The stale-row cleanup is generalised to "any size the fabric doesn't offer".
// These pin what it must NOT touch, plus the oversized rows it now covers too.
describe('SizeQuantityStep — the generalised stale-row cleanup', () => {
  it('leaves kid rows alone on cotton white (they are not standard sizes)', () => {
    const onUpdate = renderStep({ productType: 'tshirt', fabricType: 'cotton', color: 'white' }, [
      { size: 'M', quantity: 1 },
      { size: '4', quantity: 2 },
    ])
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('leaves the buff quantity row alone', () => {
    const onUpdate = renderStep({ productType: 'buff' }, [{ size: 'one-size', quantity: 50 }])
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('drops XS/3XL/4XL rows on oversized, like dri-fit and long-sleeve', () => {
    const onUpdate = renderStep({ productType: 'tshirt', fabricType: 'oversized' }, [
      { size: 'XS', quantity: 1 },
      { size: 'L', quantity: 2 },
      { size: '3XL', quantity: 1 },
      { size: '4XL', quantity: 1 },
    ])
    expect(onUpdate).toHaveBeenCalledWith([{ size: 'L', quantity: 2 }])
  })
})

// The route a kangaroo buyer actually uses: app/designer/sweatshirt/page.tsx
// renders its OWN step-4 grid straight off STANDARD_SIZES — SizeQuantityStep is
// only ever mounted by the t-shirt designer — so the rule has to hold here too.
describe('the sweatshirt designer — step 4 grid', () => {
  /** The mobile and the desktop layout are both mounted (CSS hides one), so the
   *  size cards are collected per grid container and every grid must agree. */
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

  const expectGrids = (sizes: string[]) => {
    const grids = sizeGrids()
    expect(grids.length).toBeGreaterThan(0)
    for (const grid of grids) expect(grid).toEqual(sizes)
  }
  const KANGAROO = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL']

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

  const back = async (user: ReturnType<typeof userEvent.setup>, times: number) => {
    for (let i = 0; i < times; i++) await user.click(screen.getAllByRole('button', { name: 'הקודם' })[0])
  }
  const forward = async (user: ReturnType<typeof userEvent.setup>, times: number) => {
    for (let i = 0; i < times; i++) await user.click(screen.getAllByRole('button', { name: 'הבא' })[0])
  }

  it('kangaroo: XS…3XL, no 4XL input', async () => {
    const user = userEvent.setup()
    await toStep4(user, /קנגרו/)
    expectGrids(KANGAROO)
  })

  // CLAIM INVERTED (TICKET-053): was «putter: all eight sizes (unchanged)».
  it('putter: seven sizes — 4XL is gone from the grid a buyer sees', async () => {
    const user = userEvent.setup()
    await toStep4(user, /פוטר/)
    expectGrids(CUSTOMER_STANDARD)
  })

  // CLAIM REPLACED (TICKET-053). This used to type 2 into the 4XL box on
  // putter and watch the switch to kangaroo clear it. There is no 4XL box to
  // type into any more, on any cut, which is a STRONGER guarantee than the one
  // the old case made — so it is asserted directly rather than left implied.
  it('no cut offers a 4XL box to type into', async () => {
    const user = userEvent.setup()
    for (const cut of [/פוטר/, /קנגרו/, /רוכסן/]) {
      cleanup()
      await toStep4(user, cut)
      const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="number"]'))
      expect(boxes.length, 'the grid rendered').toBeGreaterThan(0)
      expect(boxes.map(i => i.parentElement!.querySelector('span')!.textContent)).not.toContain('4XL')
    }
  })

  // The other half of that, and the reason the case above is not enough: the
  // generalised stale-row cleanup must not now be over-zealous. Every cut
  // offers XS–3XL, so a quantity typed on putter has to SURVIVE the switch to
  // kangaroo. Widen the withdrawal by one size too many and this goes red.
  it('a 3XL quantity typed on putter survives the switch to kangaroo', async () => {
    const user = userEvent.setup()
    await toStep4(user, /פוטר/)
    const box = (size: string) =>
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="number"]'))
        .find(i => i.parentElement!.querySelector('span')!.textContent === size)!
    await user.type(box('3XL'), '2')
    expect(screen.getAllByText('×2').length).toBeGreaterThan(0)

    await back(user, 3)
    await user.click(screen.getAllByRole('button', { name: /קנגרו/ })[0])
    await forward(user, 3)
    await user.click(screen.getAllByRole('button', { name: 'המשך בלי עיצוב' })[0])

    expectGrids(KANGAROO)
    expect(screen.getAllByText('×2').length).toBeGreaterThan(0)
  })

  // דניאל (Reviewer): the 4XL also lives in the `quantities` maps, not only in
  // the rendered grid. The grid is where a quantity is typed and the cart is
  // where it would do damage, so this pins the cart boundary itself: nothing a
  // visitor can do on putter may put a 4XL kangaroo line into the cart.
  it('no 4XL can reach the cart after a switch to kangaroo', async () => {
    const user = userEvent.setup()
    const { useCart } = await import('@/hooks/useCart')
    useCart.setState({ items: [] })

    await toStep4(user, /פוטר/)
    const input = (size: string) =>
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="number"]'))
        .find(i => i.parentElement!.querySelector('span')!.textContent === size)!
    // TICKET-053: there is no 4XL box here any more, so the quantity that used
    // to be seeded into the map is seeded on 3XL instead. What this case pins
    // is unchanged — nothing a visitor does on putter may reach the cart as a
    // size the chosen cut does not offer.
    await user.type(input('3XL'), '2')

    await back(user, 3)
    await user.click(screen.getAllByRole('button', { name: /קנגרו/ })[0])
    await forward(user, 3)
    await user.click(screen.getAllByRole('button', { name: 'המשך בלי עיצוב' })[0])
    await user.click(screen.getAllByRole('button', { name: /הוסף לעגלה/ })[0])

    const [item] = useCart.getState().items
    expect(item.fabricType).toBe('kangaroo')
    // The 3XL carried over (both cuts offer it) and nothing else came with it.
    expect(item.sizes).toEqual([{ size: '3XL', quantity: 2 }])
    expect(item.sizes.map(x => x.size)).not.toContain('4XL')
    useCart.setState({ items: [] })
  })
})

describe('manual order — sizeOptions', () => {
  it('kangaroo has no 4XL, putter and zip do', () => {
    expect(sizeOptions('sweatshirt', 'kangaroo', 'black').map(o => o.id)).toEqual([
      'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL',
    ])
    expect(sizeOptions('sweatshirt', 'putter', 'black').map(o => o.id)).toEqual(ALL_STANDARD)
    expect(sizeOptions('sweatshirt', 'zip', 'black').map(o => o.id)).toEqual(ALL_STANDARD)
  })

  it('t-shirt sizes are untouched', () => {
    expect(sizeOptions('tshirt', 'cotton', 'gray').map(o => o.id)).toEqual(ALL_STANDARD)
  })
})

describe('SEO price-token guard — a page can never quote a size that is not sold', () => {
  const page = (example: { fabric: string; size: string }) => ({
    slug: 'בדיקה',
    productType: 'sweatshirt' as const,
    heroText: '',
    benefits: [],
    paragraphs: [],
    faq: [],
    priceExamples: [
      {
        label: 'קפוצ׳ון',
        productType: 'sweatshirt' as const,
        fabric: example.fabric,
        areas: ['front_full'],
        quantity: 15,
        size: example.size,
      },
    ],
  })

  it('kangaroo + 4XL throws «not offered»', () => {
    expect(() => validateSeoPage(page({ fabric: 'kangaroo', size: '4XL' }), true)).toThrow(/not offered/)
  })

  // CLAIM INVERTED (TICKET-053): «putter + 4XL passes» was true while putter
  // still sold 4XL. It does not, so a page quoting that price would be
  // advertising a size nobody can buy — and the guard exists to stop exactly
  // that. The 3XL half is unchanged and is what keeps the guard honest.
  it('kangaroo + 3XL still passes, and putter + 4XL now throws', () => {
    expect(() => validateSeoPage(page({ fabric: 'kangaroo', size: '3XL' }), true)).not.toThrow()
    expect(() => validateSeoPage(page({ fabric: 'putter', size: '4XL' }), true)).toThrow(/not offered/)
  })
})

describe('the sweatshirt SEO page copy', () => {
  const sweatshirt = () => getSeoPage('הדפסה-על-סווטשרטים')!
  const sizeBenefit = () => sweatshirt().benefits.find(b => b.title.includes('מידה לכל אחד'))!
  const sizeFaq = () => sweatshirt().faq.find(f => f.q === 'אילו מידות יש?')!

  // CLAIM INVERTED (TICKET-053), all four places. «קנגרו עד 3XL» was a
  // QUALIFIER: it told the reader that the kangaroo stopped one size below the
  // other two cuts. With 3XL the ceiling on every cut it distinguishes nothing,
  // and left in place it would imply the kangaroo is still the odd one out —
  // so the parenthetical is removed rather than renumbered. TICKET-026's
  // underlying rule («every claim about the range on this page must be true»)
  // is what REQUIRES the removal; it is being honoured here, not reversed.
  it('states one range, XS–3XL, with no kangaroo carve-out', () => {
    expect(sweatshirt().metaDescription).toContain('XS עד 3XL')
    expect(sweatshirt().heroText).toContain('XS עד 3XL')
    expect(sweatshirt().metaDescription).not.toContain('קנגרו עד 3XL')
    expect(sweatshirt().heroText).not.toContain('קנגרו עד 3XL')
  })

  it('says the same in the size benefit title and in the sizes FAQ', () => {
    expect(sizeBenefit().title).toContain('XS עד 3XL')
    expect(sizeBenefit().title).not.toContain('קנגרו')
    expect(sizeFaq().a).not.toContain('קנגרו')
    expect(sizeFaq().a).not.toContain('4XL')
  })

  // CLAIM INVERTED (TICKET-053): the surcharge sentences used to be left alone
  // because 3XL AND 4XL both carried +₪12 on putter and zip. Only 3XL is on
  // sale now, so a plural sentence would quote a surcharge for a size that
  // cannot be bought. The surcharge itself is unchanged — aLive still proves it.
  it('quotes the surcharge for 3XL alone, and the surcharge itself is unchanged', () => {
    expect(sizeBenefit().text).toContain('מידה 3XL בתוספת {{size:3XL}} בלבד.')
    expect(sizeFaq().a).toContain('מידה 3XL בתוספת קטנה ליחידה.')
    expect(sizeFaq().aLive).toBe('התוספת כרגע: {{size:3XL}} ליחידה.')
  })
})
