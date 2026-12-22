import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// TICKET-053 test 3 / R35 — an old cart that still holds a 4XL line.
//
// The rule, from the ticket: the customer is told, ON THAT LINE, and cannot
// finish the order until they change it. What is FORBIDDEN is anything quiet —
// dropping the units, swapping them to 3XL, or a general "something went wrong"
// that never says which line is the problem. So every case here asserts two
// things together: that checkout is refused, and that the cart is EXACTLY as
// it was afterwards.
//
// MEASURED for the wording (יואב §10 — both facts turned out to matter, and the
// second one inverts what the message may promise):
//  * Only the T-SHIRT designer restores an edited item — `editingItemId` is read
//    in TshirtDesigner.tsx (9 references) and in no other designer page (0 in
//    all ten). A t-shirt opens straight at step 4 (`editingItem ? totalSteps`),
//    so the pencil lands the customer on the size grid and the stale-row effect
//    has already dropped the 4XL row on mount.
//  * A SWEATSHIRT line is different: the pencil pushes /designer/sweatshirt,
//    which restores nothing and leaves editingItemId set. A 4XL putter/zip line
//    therefore CANNOT be repaired by editing — the only way out is removing the
//    line. A message that says «לחצו ערוך» would be a false instruction there.
//  * Special products (no pencil at all) are not reachable from here:
//    specialProductName is written only by components/admin/ManualOrderForm.tsx,
//    never by any customer path, so a customer cart never contains one.
// Hence the wording names the SIZE and offers BOTH exits (change it or remove
// the line) rather than naming a button that only exists for one product.
//
// The exact Hebrew is pending the user's approval at the R35 checkpoint; it is
// read from one exported helper so approval changes one line, not five files.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/cart',
  useSearchParams: () => new URLSearchParams(),
}))
const createOrder = vi.fn(async () => 'order-1')
vi.mock('@/lib/db', () => ({
  createOrder: (...a: unknown[]) => createOrder(...(a as [])),
  createSharedCart: vi.fn(async () => 'share-1'),
  getOrdersPaused: vi.fn(async () => false),
  updateOrderStatus: vi.fn(async () => undefined),
  createSharedDesign: vi.fn(async () => 'design-1'),
  getActiveDiscounts: vi.fn(async () => []),
}))
vi.mock('@/lib/storage', () => ({
  uploadBase64Image: vi.fn(async () => 'https://storage.example.com/a.png'),
  uploadDesignFile: vi.fn(async () => 'https://storage.example.com/a.png'),
  generateUniqueFileName: (n: string) => n,
}))
vi.mock('@/lib/print-image', () => ({
  preparePrintDataUrl: vi.fn(async (u: string) => u),
  printUploadErrorMessage: () => 'שגיאה',
  isDesignUploadError: () => false,
}))
vi.mock('@/lib/tracking', () => ({
  getGclid: () => undefined,
  getFbp: () => undefined,
  getFbc: () => undefined,
}))
vi.mock('next/dynamic', () => ({ default: () => function Stub() { return null } }))

import CartPage from '@/components/cart/CartPage'
import { useCart } from '@/hooks/useCart'
import { unorderableCartLines, unorderableSizeMessage } from '@/lib/payment-verify'
import type { CartItem as CartItemType } from '@/lib/types'

/**
 * A cart line built by the STORE, not by hand.
 *
 * addItem stamps pricePerUnit/totalPrice/id, and a hand-written literal that
 * omits them renders `undefined.toFixed(1)` inside CartItem — which is how the
 * first draft of this file failed for a fixture reason instead of a real one.
 * Going through addItem also makes the fixture faithful to the scenario: this
 * is exactly how a 4XL line got into localStorage before today, because the
 * store itself never validated the size and still does not.
 *
 * `color` is a parameter because generateCartItemId keys on product + fabric +
 * colour + designs and NOT on size: two lines that differ only by size merge
 * into one. Every case that needs separate lines therefore gives them separate
 * colours, which is what a real two-line cart looks like anyway.
 */
function line(size: string, color = 'black', fabricType = 'cotton', quantity = 2): CartItemType {
  useCart.getState().addItem({
    productType: 'tshirt',
    fabricType,
    color,
    designs: [{ area: 'front_full', areaName: 'הדפסה קדמית', imageUrl: 'https://storage.example.com/a.png' }],
    sizes: [{ size, quantity }],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  const items = useCart.getState().items
  return items[items.length - 1]
}

/** Build a cart from scratch and hand back its items. */
function cartOf(...build: (() => CartItemType)[]): CartItemType[] {
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
  build.forEach(b => b())
  return useCart.getState().items
}

beforeEach(() => {
  createOrder.mockClear()
  // CartPage prefetches the Grow payment link once the forms validate. The
  // suite's network guard turns that into a thrown "Blocked real network
  // access", which is noise here — the charge itself is TICKET-053 test 2's
  // subject, not this file's.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
})
afterEach(() => {
  cleanup()
  useCart.setState({ items: [], packageItems: [], editingItemId: null })
})

// ───────────────────────────────────────────────────────────────────────────
// The shared decision — one function, read by the cart, the server and 051
// ───────────────────────────────────────────────────────────────────────────

describe('unorderableCartLines — which line, and which size on it', () => {
  it('names the line and the offending size', () => {
    const items = cartOf(() => line('4XL'))
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[0].id, sizes: ['4XL'] }])
  })

  it('is empty for a cart that is entirely orderable', () => {
    expect(unorderableCartLines(cartOf(() => line('3XL', 'black'), () => line('M', 'white')))).toEqual([])
  })

  it('picks out only the offending line in a mixed cart', () => {
    const items = cartOf(
      () => line('M', 'black'),
      () => line('4XL', 'white'),
      () => line('3XL', 'gray'),
    )
    expect(items).toHaveLength(3)
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[1].id, sizes: ['4XL'] }])
  })

  it('reports the offending size within a line that also has good sizes', () => {
    const items = cartOf(() => line('M'))
    items[0].sizes = [{ size: 'M', quantity: 1 }, { size: '4XL', quantity: 2 }]
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[0].id, sizes: ['4XL'] }])
  })

  it('honours the cut-specific gaps too, not just 4XL', () => {
    const items = cartOf(() => line('XS', 'black', 'oversized'))
    expect(unorderableCartLines(items)).toEqual([{ itemId: items[0].id, sizes: ['XS'] }])
  })

  it('does not flag kid rows — a different vocabulary, not an unsold size', () => {
    expect(unorderableCartLines(cartOf(() => line('4')))).toEqual([])
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The cart itself
// ───────────────────────────────────────────────────────────────────────────

describe('the cart shows the problem on the line and refuses checkout', () => {
  it('renders the message inside the offending line\'s card, and not in the clean one', () => {
    cartOf(() => line('4XL', 'black'), () => line('3XL', 'white'))
    render(<CartPage />)

    const message = screen.getByText(unorderableSizeMessage('4XL'))
    expect(message).toBeInTheDocument()

    // An independent anchor on the copy, so this is not just the constant
    // being compared with itself: the sentence has to actually say the size is
    // no longer available.
    expect(message.textContent).toContain('4XL')
    expect(message.textContent).toContain('כבר לא זמינה')

    // ON THAT LINE: the message lives inside the same card as the 4XL size
    // chip, and the 3XL card is clean. A page-level banner would satisfy a
    // naive "is the text present" check and fail this one — which is the whole
    // point of «הודעה על אותה שורה» in the ticket.
    const cardOf = (chip: string) =>
      screen.getByText(chip).closest('[class*="rounded-lg border"]') as HTMLElement
    const badCard = cardOf('4XL: 2')
    const goodCard = cardOf('3XL: 2')
    expect(badCard).toBeTruthy()
    expect(goodCard).toBeTruthy()
    expect(badCard).not.toBe(goodCard)
    expect(within(badCard).getByText(unorderableSizeMessage('4XL'))).toBeInTheDocument()
    expect(within(goodCard).queryByText(unorderableSizeMessage('4XL'))).toBeNull()
  })

  it('shows nothing when every line is orderable', () => {
    cartOf(() => line('3XL'))
    render(<CartPage />)
    expect(screen.queryByText(/כבר לא זמינה/)).toBeNull()
  })

  /**
   * Fill in everything checkout needs, so the button is genuinely reachable.
   *
   * Without this the gate cannot be measured: with empty forms there IS no
   * enabled checkout button, so "createOrder was not called" passes against a
   * cart with no blocking at all. That vacuous version was the first draft of
   * the case below. Pickup is chosen over delivery only because it needs no
   * address.
   */
  async function fillCheckoutForms(user: ReturnType<typeof userEvent.setup>) {
    await user.type(document.getElementById('contact-firstName')!, 'ישראל')
    await user.type(document.getElementById('contact-lastName')!, 'ישראלי')
    await user.type(document.getElementById('contact-email')!, 'test@example.com')
    await user.type(document.getElementById('contact-phone')!, '0501234567')
    await user.click(screen.getByRole('radio', { name: /איסוף עצמי/ }))
    await user.click(screen.getByRole('checkbox', { name: /מדיניות הפרטיות/ }))
  }

  const checkoutButton = () => screen.getByRole('button', { name: /המשך לתשלום/ })

  /** Both forms push up on a 300ms debounce, so the gate opens asynchronously. */
  const readyToPay = () => waitFor(() => expect(checkoutButton()).toBeEnabled(), { timeout: 3000 })

  // THE CONTROL — proves the button is reachable, the forms are accepted and
  // the gate is a gate. Without it every "blocked" assertion is vacuous: with
  // empty forms there is no enabled button to begin with, so "no order was
  // created" would pass against a cart with no blocking whatsoever.
  it('CONTROL: a clean cart with the forms filled can pay', async () => {
    const user = userEvent.setup()
    cartOf(() => line('3XL'))
    render(<CartPage />)
    await fillCheckoutForms(user)
    await readyToPay()
  })

  // Stated as a TRANSITION, with the forms, the product, the colour and the
  // quantity all held constant: the ONLY thing that changes between «can pay»
  // and «cannot pay» is a 4XL line arriving in the cart. A test that merely
  // rendered a 4XL cart and found the button disabled could not tell that
  // apart from a form that never validated.
  it('adding a 4XL line to a payable cart closes the gate', async () => {
    const user = userEvent.setup()
    cartOf(() => line('3XL'))
    render(<CartPage />)
    await fillCheckoutForms(user)
    await readyToPay()

    line('4XL', 'white')
    await waitFor(() => expect(checkoutButton()).toBeDisabled(), { timeout: 3000 })
  })

  it('clicking checkout with a 4XL line in the cart creates no order', async () => {
    const user = userEvent.setup()
    cartOf(() => line('3XL'))
    render(<CartPage />)
    await fillCheckoutForms(user)
    await readyToPay()

    line('4XL', 'white')
    await waitFor(() => expect(checkoutButton()).toBeDisabled(), { timeout: 3000 })
    await user.click(checkoutButton())
    expect(createOrder).toHaveBeenCalledTimes(0)
  })

  // The forbidden behaviours, stated as the cart's contents before and after.
  it('removes nothing and rewrites nothing — the line is exactly as it was', () => {
    const items = cartOf(() => line('4XL', 'black'), () => line('3XL', 'white'))
    expect(items).toHaveLength(2)
    const badId = items[0].id
    const before = JSON.stringify(useCart.getState().items)
    render(<CartPage />)
    const after = JSON.stringify(useCart.getState().items)

    expect(after).toBe(before)
    const bad = useCart.getState().items.find(i => i.id === badId)!
    expect(bad.sizes).toEqual([{ size: '4XL', quantity: 2 }])
    expect(bad.sizes.map(s => s.size)).not.toContain('3XL') // not quietly swapped
    expect(bad.totalQuantity).toBe(2)                        // not quietly emptied
    expect(useCart.getState().items).toHaveLength(2)         // line not removed
  })
})
