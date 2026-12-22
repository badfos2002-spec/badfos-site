// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-051 §3ד — TWO edit paths, ONE truth field.
//
// A site order is edited through /api/admin/order-edit (money frozen) and a
// manual order through /api/admin/manual-order (which prices itself). They are
// separate routes on purpose, and they must still agree on the field the badge
// reads: otherwise «נערכה» appears on one path, stays silent on the other, and
// nobody will remember why.
//
// Both routes are driven here in one file for exactly that reason — the claim is
// about AGREEMENT, and a claim about agreement cannot be made from one side.
const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return { collection: h.fake.db.collection, runTransaction: h.fake.db.runTransaction }
  },
}))

import { PATCH as editSiteOrder } from '@/app/api/admin/order-edit/route'
import { PATCH as editManualOrder } from '@/app/api/admin/manual-order/route'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }

const item = () => ({
  productType: 'tshirt',
  fabricType: 'cotton',
  color: 'white',
  sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }],
  designs: [],
  pricePerUnit: 37,
  totalQuantity: 10,
  totalPrice: 370,
})

const seed = (extra: Record<string, unknown>) => ({
  orders: {
    'order-1': {
      orderNumber: 1234,
      status: 'paid',
      customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: '' },
      shipping: { method: 'pickup', cost: 0 },
      items: [item()],
      subtotal: 370,
      discount: 0,
      total: 370,
      ...extra,
    },
  },
})

const post = (url: string, body: unknown) =>
  new NextRequest(url, {
    method: 'PATCH',
    headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  h.verifyIdToken.mockReset().mockResolvedValue(ADMIN)
  h.adminSdkUnavailable.mockReset().mockReturnValue(null)
  process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = 'badfos-test.appspot.com'
})

/** The site path: sizes move, money does not. */
async function editSite() {
  h.fake = createFakeOrdersDb(seed({}))
  const res = await editSiteOrder(post('https://badfos.co.il/api/admin/order-edit', {
    id: 'order-1',
    items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }],
  }))
  return { res, patch: h.fake.writes[0]?.patch, after: h.fake.order('order-1')! }
}

/** The manual path: it rewrites money and quantity together, by design. */
async function editManual() {
  h.fake = createFakeOrdersDb(seed({ source: 'manual', paymentMethod: 'bit' }))
  const res = await editManualOrder(post('https://badfos.co.il/api/admin/manual-order', {
    id: 'order-1',
    customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567' },
    shipping: { method: 'pickup' },
    items: [{ productType: 'tshirt', fabricType: 'cotton', color: 'white', sizes: [{ size: 'M', quantity: 7 }], designs: [] }],
    total: 259,
    paymentMethod: 'bit',
  }))
  return { res, patch: h.fake.writes[0]?.patch, after: h.fake.order('order-1')! }
}

describe('both edit paths stamp the same field', () => {
  it('the site route writes editedAt', async () => {
    const { res, patch, after } = await editSite()
    expect(res.status).toBe(200)
    expect(Object.keys(patch!)).toContain('editedAt')
    expect(after.editedAt).toBeDefined()
  })

  it('the manual route writes editedAt too', async () => {
    const { res, patch, after } = await editManual()
    expect(res.status).toBe(200)
    // The manual path really did its own job as well — it rewrites the money,
    // which is the thing that makes it a different route. Without this the case
    // would pass against a manual route that stopped working entirely.
    expect(after.total).toBe(259)
    expect(Object.keys(patch!)).toContain('editedAt')
    expect(after.editedAt).toBeDefined()
  })

  it('it is literally the same key on both paths — one field, not two spellings', async () => {
    const site = await editSite()
    const manual = await editManual()

    const stamp = (keys: string[]) => keys.filter(k => /edited/i.test(k))
    // One spelling each, and the same one. A second route calling it
    // `lastEditedAt` would leave the badge silent on that path.
    expect(stamp(Object.keys(site.patch!))).toEqual(['editedAt'])
    expect(stamp(Object.keys(manual.patch!))).toEqual(['editedAt'])
  })

  it('the manual route still refuses a site order, and the site route a manual one', async () => {
    // The two paths stay separate: sharing a truth field is not sharing a route.
    h.fake = createFakeOrdersDb(seed({}))
    const manualOnSite = await editManualOrder(post('https://badfos.co.il/api/admin/manual-order', {
      id: 'order-1',
      customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567' },
      shipping: { method: 'pickup' },
      items: [{ productType: 'tshirt', fabricType: 'cotton', color: 'white', sizes: [{ size: 'M', quantity: 7 }], designs: [] }],
      total: 259,
      paymentMethod: 'bit',
    }))
    expect(manualOnSite.status).toBe(400)
    expect(await manualOnSite.json()).toMatchObject({ error: 'not_manual' })
    expect(h.fake.writes).toHaveLength(0)

    h.fake = createFakeOrdersDb(seed({ source: 'manual' }))
    const siteOnManual = await editSiteOrder(post('https://badfos.co.il/api/admin/order-edit', {
      id: 'order-1',
      items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }],
    }))
    expect(siteOnManual.status).toBe(400)
    expect(await siteOnManual.json()).toMatchObject({ error: 'not_site' })
    expect(h.fake.writes).toHaveLength(0)
  })
})
