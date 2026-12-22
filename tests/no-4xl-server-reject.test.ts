// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// TICKET-053 test 2 — the server refuses to start a charge for a 4XL unit.
//
// WHAT THIS CAN AND CANNOT PROMISE (יואב's ruling, and it is a real limit):
// the order document is written from the BROWSER (CartPage → lib/db.ts
// createOrder, Firestore client SDK), and `grep "sizes" app/api` outside
// app/api/admin returns nothing. So payment/create → verifyAmount is the ONLY
// server gate on the customer path. This file therefore pins «a 4XL unit
// cannot be PAID FOR». It deliberately does NOT claim «a 4XL unit cannot be
// CREATED» — that claim would be false, and nothing in this ticket's scope can
// make it true.
//
// THE DETECTOR, and why the obvious test is worthless: "a 4XL line with a
// wrong amount is refused" PASSES against today's code — verifyAmount already
// refuses any mispriced cart, 4XL or not, so such a case never touches the new
// rule. Every 4XL case below therefore sends the amount the CART ITSELF would
// compute, ₪12 surcharge included, which today's server ACCEPTS. The 3XL
// control sends its own correct amount and must keep being accepted after the
// change, so a blanket "refuse everything" cannot pass either.
//
// Known pre-existing gap, declared not fixed (candidate 15 on the line):
// payment/create:148 skips verifyAmount ENTIRELY when `items` is absent. Every
// case here sends items. Closing that gap could break legitimate package flows
// and is a claim change of its own.

const h = vi.hoisted(() => {
  process.env.MAKE_WEBHOOK_URL = 'https://hook.example.com/make'
  return { docs: new Map<string, Record<string, unknown> | null>() }
})

vi.mock('@/lib/firebase-admin', () => ({
  adminDb: {
    collection: (c: string) => ({
      doc: (d: string) => ({
        get: async () => {
          const key = `${c}/${d}`
          const data = h.docs.get(key)
          return { exists: data != null, data: () => data }
        },
      }),
    }),
  },
  adminSdkUnavailable: () => null,
}))

import { POST } from '@/app/api/payment/create/route'
import { buildPaymentItems } from '@/lib/payment-verify'
import { calculateItemPrice, applyQuantityDiscount } from '@/lib/pricing'
import type { CartItem } from '@/lib/types'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  h.docs.clear()
  h.docs.set('settings/orders', { paused: false })
  h.docs.set('settings/pricing', {})
  fetchMock = vi.fn(async () => new Response('https://pay.grow.link/abc123', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

/** A one-line cotton-tee cart at the given size. */
function cart(size: string, quantity = 2): CartItem[] {
  return [
    {
      id: 'i1',
      productType: 'tshirt',
      fabricType: 'cotton',
      color: 'black',
      designs: [{ area: 'front_full', areaName: 'הדפסה קדמית', imageUrl: 'https://storage.example.com/a.png' }],
      sizes: [{ size, quantity }],
      totalQuantity: quantity,
    } as unknown as CartItem,
  ]
}

/**
 * The amount a correctly behaving cart sends for this cart.
 *
 * Built from the same two functions verifyAmount re-prices with, so it lands
 * inside the server's tolerance window on purpose: these cases must be
 * ACCEPTED today, so that the only thing that can refuse them tomorrow is the
 * new size rule and not a price complaint. (calculateOrderTotal is no use
 * here — it sums `item.totalPrice`, a field the cart stamps on the item and a
 * fixture would have to invent, which is where the first draft of this helper
 * produced NaN and made the controls fail for the wrong reason.)
 *
 * The non-circular half of the claim is asserted separately below: the 4XL
 * amount must exceed the M amount, which is the ₪12 surcharge showing up.
 */
function cartTotal(items: CartItem[]): number {
  let subtotal = 0
  let quantity = 0
  for (const item of items) {
    const unit = calculateItemPrice(item)
    const qty = item.sizes.reduce((sum, s) => sum + s.quantity, 0)
    subtotal += unit * qty
    quantity += qty
  }
  return subtotal - applyQuantityDiscount(quantity, subtotal)
}

function post(items: CartItem[], amount: number) {
  return POST(new NextRequest('https://badfos.co.il/api/payment/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'ישראל ישראלי',
      phone: '0501234567',
      email: 'test@example.com',
      amount,
      description: 'הזמנה',
      orderId: 'tmp-1',
      items: buildPaymentItems(items),
    }),
  }))
}

describe('payment/create — a correctly priced 4XL cart is still refused', () => {
  it('refuses a 4XL line sent at the amount the cart itself computes', async () => {
    const items = cart('4XL')
    const amount = cartTotal(items)
    // Sanity on the fixture: the ₪12 surcharge really is in this number, so we
    // are not accidentally sending a mispriced cart and watching the OLD check
    // refuse it.
    expect(amount).toBeGreaterThan(cartTotal(cart('M')))

    const res = await post(items, amount)
    expect(res.status).toBe(400)
  })

  it('never calls Make for a 4XL cart — no charge is started', async () => {
    const items = cart('4XL')
    await post(items, cartTotal(items))
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  it('refuses a mixed cart for the 4XL line alone, correctly priced', async () => {
    const items: CartItem[] = [...cart('M', 3), ...cart('4XL', 1)]
    items[1].id = 'i2'
    const res = await post(items, cartTotal(items))
    expect(res.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })

  // The crafted payload: a hand-rolled request, not one the cart produced.
  it('refuses lower-case and padded spellings of the size', async () => {
    for (const spelling of ['4xl', ' 4XL ', '4Xl']) {
      fetchMock.mockClear()
      const items = cart(spelling)
      const res = await post(items, cartTotal(cart('4XL')))
      expect(res.status, `spelling ${JSON.stringify(spelling)}`).toBe(400)
      expect(fetchMock, `spelling ${JSON.stringify(spelling)}`).toHaveBeenCalledTimes(0)
    }
  })
})

// THE CONTROL. Without these, "status 400" is satisfied by a route that
// refuses every cart, and the 4XL cases above would testify to nothing.
describe('payment/create — the control: a 3XL cart still pays', () => {
  it('accepts a correctly priced 3XL line and calls Make exactly once', async () => {
    const items = cart('3XL')
    const res = await post(items, cartTotal(items))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ url: 'https://pay.grow.link/abc123' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('accepts a plain M cart — the ordinary path is untouched', async () => {
    const items = cart('M')
    const res = await post(items, cartTotal(items))
    expect(res.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('still refuses a MISPRICED 3XL cart — the old amount check survives', async () => {
    const items = cart('3XL')
    const res = await post(items, cartTotal(items) - 100)
    expect(res.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(0)
  })
})

// יואב §5: normalise for the DECISION only. Writing a normalised value back
// would create a second canonical spelling inside stored documents, and then
// two places would be comparing two different things.
describe('normalisation does not rewrite the payload', () => {
  it('leaves the caller\'s items untouched', async () => {
    const items = cart('4xl')
    const payload = buildPaymentItems(items)
    const before = JSON.stringify(payload)
    await POST(new NextRequest('https://badfos.co.il/api/payment/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'א', phone: '0501234567', amount: cartTotal(cart('4XL')), orderId: 't', items: payload }),
    }))
    expect(JSON.stringify(payload)).toBe(before)
    expect(payload[0].sizes).toEqual([{ size: '4xl', quantity: 2 }])
  })
})
