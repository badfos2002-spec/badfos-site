// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-051 — PATCH /api/admin/order-edit. The pure decision lives in
// order-edit.test.ts; this suite is about the ROUTE's own invariants:
//  * Who may call it, and that a rejected call never reaches Firestore — every
//    parameter is checked BEFORE any read, proven by counting collection() calls.
//  * A dead Admin SDK reported as an outage (503), not a rejected login (401).
//  * The server-merge contract, at the only layer that can break it: the write.
//    The route writes a patch, so the case asserts the patch's EXACT key set —
//    "the money is unchanged" would otherwise pass against a route that writes
//    nothing at all, and against one that writes a money field equal to itself
//    today and drifts tomorrow.
//  * The stale-4x record really leaving the document (§4.8), read back from the
//    store rather than inferred from the call.
const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
  /** How many times the route touched Firestore at all. */
  collectionCalls: 0,
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    // Counted here and not on the fake: this is the only place that sees EVERY
    // access, including a read that never becomes a write.
    return {
      collection: (name: string) => {
        h.collectionCalls += 1
        return h.fake.db.collection(name)
      },
      runTransaction: h.fake.db.runTransaction,
    }
  },
}))

import { PATCH } from '@/app/api/admin/order-edit/route'

const BUCKET = 'badfos-test.appspot.com'
const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }

const url = (file: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(`designs/order-1/${file}`)}?alt=media&token=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`

const OLD_FRONT = url('front-old.png')
const NEW_FRONT = url('front-new.png')
const OLD_4X = url('0_front_full-upscaled.png')

/** The money, exactly as it was paid. Every case re-reads these from the store. */
const MONEY = {
  subtotal: 370,
  discount: 0,
  couponCode: 'SAVE10-ABCD',
  total: 333,
  paymentSum: 333,
}

function seed(overrides: Record<string, unknown> = {}) {
  return {
    orders: {
      'order-1': {
        orderNumber: 1234,
        status: 'paid',
        customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567' },
        shipping: { method: 'pickup', cost: 0 },
        items: [
          {
            productType: 'tshirt',
            fabricType: 'cotton',
            color: 'white',
            sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }],
            designs: [{ area: 'front_full', areaName: 'קידמי מלא', imageUrl: OLD_FRONT, fileName: 'front-old.png' }],
            pricePerUnit: 37,
            totalQuantity: 10,
            totalPrice: 370,
          },
        ],
        ...MONEY,
        upscales: {
          '0_front_full': { status: 'done', url: OLD_4X, sourceUrl: OLD_FRONT, predictionId: 'pred-1' },
        },
        ...overrides,
      },
    },
  }
}

const req = (body: unknown, auth: string | null = 'Bearer good-token') =>
  new NextRequest('https://badfos.co.il/api/admin/order-edit', {
    method: 'PATCH',
    headers: auth ? { authorization: auth, 'content-type': 'application/json' } : { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

/** Grow one size by one unit: 10 paid units become 11 to print. */
const GROW = { id: 'order-1', items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }] }

beforeEach(() => {
  h.fake = createFakeOrdersDb(seed())
  h.collectionCalls = 0
  h.verifyIdToken.mockReset().mockResolvedValue(ADMIN)
  h.adminSdkUnavailable.mockReset().mockReturnValue(null)
  process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = BUCKET
})

describe('who may call it', () => {
  it('401s without a Bearer token, and never touches Firestore', async () => {
    const res = await PATCH(req(GROW, null))
    expect(res.status).toBe(401)
    expect(h.collectionCalls).toBe(0)
    expect(h.fake.writes).toHaveLength(0)
  })

  it('401s on a token the SDK rejects', async () => {
    h.verifyIdToken.mockRejectedValue(new Error('bad token'))
    expect((await PATCH(req(GROW))).status).toBe(401)
    expect(h.fake.writes).toHaveLength(0)
  })

  it('503s when the Admin SDK is unavailable — an outage is not a rejected login', async () => {
    h.verifyIdToken.mockRejectedValue(new Error('no app'))
    h.adminSdkUnavailable.mockReturnValue('no credentials')
    expect((await PATCH(req(GROW))).status).toBe(503)
    expect(h.fake.writes).toHaveLength(0)
  })

  it('403s a verified user who is not the admin', async () => {
    h.verifyIdToken.mockResolvedValue({ email: 'someone@else.com', email_verified: true })
    expect((await PATCH(req(GROW))).status).toBe(403)
    expect(h.fake.writes).toHaveLength(0)
  })
})

describe('the write', () => {
  it('writes exactly items + editedAt + updatedAt for a sizes-only edit', async () => {
    const res = await PATCH(req(GROW))
    expect(res.status).toBe(200)

    expect(h.fake.writes).toHaveLength(1)
    // The exact key set. A money field smuggled in by a future refactor shows up
    // here as a failure instead of landing in Firestore unnoticed — and so does
    // an upscale deletion nobody asked for: changing a quantity must not cost
    // the order its print files.
    expect(Object.keys(h.fake.writes[0].patch).sort()).toEqual(['editedAt', 'items', 'updatedAt'])
  })

  it('adds exactly one upscale deletion when an area is touched, and no more', async () => {
    const res = await PATCH(req({
      id: 'order-1',
      items: [{ index: 0, areas: [{ area: 'front_full', op: 'set', imageUrl: NEW_FRONT, fileName: 'front-new.png' }] }],
    }))
    expect(res.status).toBe(200)

    expect(h.fake.writes).toHaveLength(1)
    const patch = h.fake.writes[0].patch
    expect(Object.keys(patch).sort()).toEqual(['editedAt', 'items', 'updatedAt', 'upscales.0_front_full'])
    // The sentinel itself, not a string that happens to look like one: a plain
    // value would WRITE the field instead of removing it, leaving the stale
    // record in place under a different disguise.
    expect(patch['upscales.0_front_full']).toBeInstanceOf(FieldValue)
  })

  it('leaves every money field byte-for-byte while the printed quantity changes', async () => {
    await PATCH(req(GROW))

    const after = h.fake.order('order-1')!
    // The edit really landed: 11 to print.
    expect((after.items as any[])[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }])
    // And the money still says 10 — totalQuantity included, because it is a
    // money field (totalPrice = pricePerUnit × totalQuantity, printed as that
    // product on the card at orders/page.tsx:1027).
    expect((after.items as any[])[0].pricePerUnit).toBe(37)
    expect((after.items as any[])[0].totalQuantity).toBe(10)
    expect((after.items as any[])[0].totalPrice).toBe(370)
    for (const [field, value] of Object.entries(MONEY)) {
      expect(after[field]).toBe(value)
    }
  })

  it('ignores money sent at ITEM level by a hostile or stale client', async () => {
    // The sharp case: the money lives INSIDE items[i], so a route that replaced
    // `items` wholesale would let an HTTP client rewrite it with no `total` in
    // the payload at all. Structurally ignored — the field is never read.
    const res = await PATCH(req({
      id: 'order-1',
      total: 1,
      subtotal: 1,
      paymentSum: 1,
      items: [{
        index: 0,
        sizes: [{ size: 'M', quantity: 1 }],
        pricePerUnit: 9999,
        totalQuantity: 999,
        totalPrice: 1,
        productType: 'cap',
        color: 'red',
      }],
    }))
    expect(res.status).toBe(200)

    const after = h.fake.order('order-1')!
    const item = (after.items as any[])[0]
    // FIRST: the edit landed. Without this line the whole case passes against a
    // route that writes nothing at all — the money would be "unchanged" because
    // nothing happened, which is not the claim being made.
    expect(item.sizes).toEqual([{ size: 'M', quantity: 1 }])
    expect(item.pricePerUnit).toBe(37)
    expect(item.totalQuantity).toBe(10)
    expect(item.totalPrice).toBe(370)
    expect(item.productType).toBe('tshirt')
    expect(item.color).toBe('white')
    for (const [field, value] of Object.entries(MONEY)) {
      expect(after[field]).toBe(value)
    }
  })

  it('stamps editedAt only when something moved', async () => {
    // Both verdicts in one case: `editedAt` absent alone would pass against a
    // route that never stamps it at all.
    const noop = await PATCH(req({
      id: 'order-1',
      items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }] }],
    }))
    expect(noop.status).toBe(200)
    expect(h.fake.writes).toHaveLength(0)
    expect(h.fake.order('order-1')!.editedAt).toBeUndefined()

    await PATCH(req(GROW))
    expect(h.fake.order('order-1')!.editedAt).toBeDefined()
  })
})

describe('the stale 4x record (§4.8)', () => {
  it('removes the upscale record of a replaced area, and leaves the design pointing at the new file', async () => {
    const res = await PATCH(req({
      id: 'order-1',
      items: [{ index: 0, areas: [{ area: 'front_full', op: 'set', imageUrl: NEW_FRONT, fileName: 'front-new.png' }] }],
    }))
    expect(res.status).toBe(200)

    const after = h.fake.order('order-1')!
    // Read back from the store, not inferred from the call: the record is gone,
    // so the print zip cannot ship OLD_4X for a design that no longer exists.
    expect((after.upscales as Record<string, unknown>)['0_front_full']).toBeUndefined()
    expect((after.items as any[])[0].designs[0].imageUrl).toBe(NEW_FRONT)
  })

  it('removes the record when the area is removed outright', async () => {
    await PATCH(req({ id: 'order-1', items: [{ index: 0, areas: [{ area: 'front_full', op: 'remove' }] }] }))

    const after = h.fake.order('order-1')!
    expect((after.upscales as Record<string, unknown>)['0_front_full']).toBeUndefined()
    expect((after.items as any[])[0].designs).toEqual([])
  })

  it('keeps the records of areas nobody touched', async () => {
    // The deletion is keyed, not a wipe: editing sizes must not cost the order
    // its print files.
    await PATCH(req(GROW))
    const after = h.fake.order('order-1')!
    // The edit landed first — otherwise "the record survived" is just a
    // description of a route that did nothing (R83).
    expect((after.items as any[])[0].sizes).toEqual([{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }])
    expect((after.upscales as Record<string, any>)['0_front_full'].url).toBe(OLD_4X)
  })
})

describe('which orders may be edited', () => {
  it.each(['pending_payment', 'paid', 'file_emailed', 'in_production', 'shipped', 'completed'])(
    'edits an order in status %s',
    async (status) => {
      h.fake = createFakeOrdersDb(seed({ status }))
      const res = await PATCH(req(GROW))
      expect(res.status).toBe(200)
      expect(h.fake.order('order-1')!.status).toBe(status)
      expect((h.fake.order('order-1')!.items as any[])[0].sizes[1].quantity).toBe(5)
    }
  )

  it('404s an order that does not exist', async () => {
    const res = await PATCH(req({ ...GROW, id: 'order-missing' }))
    expect(res.status).toBe(404)
    expect(h.fake.writes).toHaveLength(0)
  })

  it('400s a manual order — that path prices itself and has its own route', async () => {
    h.fake = createFakeOrdersDb(seed({ source: 'manual' }))
    const res = await PATCH(req(GROW))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'not_site', message: 'אפשר לערוך רק הזמנות אתר' })
    expect(h.fake.writes).toHaveLength(0)
  })
})

describe('rejected payloads never reach the document', () => {
  it('400s a design file that is not an https URL on our own bucket, writing nothing', async () => {
    // §4.9, and the reason is wider than this order: a half URL stored in a
    // document stops the storage reference scan for EVERYONE
    // (storage-cleanup.ts docStorageRefs), so only complete https may be written.
    for (const bogus of ['blob:https://badfos.co.il/9f8e', 'data:image/png;base64,iVBORw0KGgo=']) {
      h.fake = createFakeOrdersDb(seed())
      const res = await PATCH(req({
        id: 'order-1',
        items: [{ index: 0, areas: [{ area: 'back', op: 'set', imageUrl: bogus, fileName: 'x.png' }] }],
      }))
      expect(res.status).toBe(400)
      expect(h.fake.writes).toHaveLength(0)
      expect((h.fake.order('order-1')!.items as any[])[0].designs).toHaveLength(1)
    }
  })

  it('400s an invalid size with the admin wording, writing nothing', async () => {
    const res = await PATCH(req({ id: 'order-1', items: [{ index: 0, sizes: [{ size: 'XXXL', quantity: 1 }] }] }))
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ message: 'שורה 1: מידה XXXL לא קיימת למוצר/סוג/צבע הזה' })
    expect(h.fake.writes).toHaveLength(0)
  })

  it('400s a malformed order id before any read', async () => {
    const res = await PATCH(req({ id: 'order 1 ../../etc', items: GROW.items }))
    expect(res.status).toBe(400)
    // `.doc(undefined)` throws and a malformed body must not come back as a 500,
    // so the id is checked BEFORE Firestore is touched at all.
    expect(h.collectionCalls).toBe(0)
  })

  it('400s a body that is not JSON', async () => {
    const res = await PATCH(new NextRequest('https://badfos.co.il/api/admin/order-edit', {
      method: 'PATCH',
      headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
      body: 'not json',
    }))
    expect(res.status).toBe(400)
    expect(h.collectionCalls).toBe(0)
  })
})
