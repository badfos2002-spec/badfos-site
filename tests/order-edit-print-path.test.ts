// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-051 §4.10 — the print path after an edit, end to end at unit level.
//
// This is the consumer side of the stale-4x decision. Deleting
// `upscales[itemIdx_areaId]` is not only a removal: a design with no record is
// what `cleanup-old-designs` counts as `hasUnupscaledDesign`, and what
// runUpscaleForOrder claims. So the replaced design is re-enrolled for
// upscaling BY ITSELF, and the print zip — which runs retry-upscale before it
// packs — ends up with the new file rather than the old 4x one.
//
// The claim asserted is the sharp one: the prediction is created for the NEW
// image URL. The control beside it is what makes that mean anything — before
// the edit, with a live `done` record, the same run claims NOTHING. Without the
// control, "it claimed the new design" would pass against a run that claims
// everything on every pass.
const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
  createUpscalePrediction: vi.fn(async () => ({ id: 'pred-new' })),
  readImagePixels: vi.fn(async () => 1_000_000),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return { collection: h.fake.db.collection, runTransaction: h.fake.db.runTransaction }
  },
  adminStorage: { bucket: () => ({ name: 'badfos-test.appspot.com', file: () => ({ save: vi.fn(async () => {}) }) }) },
}))

// Partial: the module also exports SKIP_UPSCALE_PIXELS and PIXEL_LIMIT_ERROR,
// which upscale-order reads — a full factory would throw the moment it did.
vi.mock('@/lib/upscale', async (orig) => ({
  ...(await orig<typeof import('@/lib/upscale')>()),
  createUpscalePrediction: h.createUpscalePrediction,
}))
vi.mock('@/lib/image-dims', () => ({ readImagePixels: h.readImagePixels }))
vi.mock('@/lib/usage-tracking', () => ({ recordUsage: vi.fn(async () => {}) }))

import { PATCH as editSiteOrder } from '@/app/api/admin/order-edit/route'
import { runUpscaleForOrder } from '@/lib/upscale-order'

const BUCKET = 'badfos-test.appspot.com'
const url = (file: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(`designs/order-1/${file}`)}?alt=media&token=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`

const OLD_FRONT = url('front-old.png')
const NEW_FRONT = url('front-new.png')
const OLD_4X = url('0_front_full-upscaled.png')
const NEW_BACK = url('back-new.png')

const seed = () => ({
  orders: {
    'order-1': {
      orderNumber: 1234,
      status: 'paid',
      customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567' },
      shipping: { method: 'pickup', cost: 0 },
      items: [{
        productType: 'tshirt',
        fabricType: 'cotton',
        color: 'white',
        sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }],
        designs: [{ area: 'front_full', areaName: 'קידמי מלא', imageUrl: OLD_FRONT, fileName: 'front-old.png' }],
        pricePerUnit: 37,
        totalQuantity: 10,
        totalPrice: 370,
      }],
      subtotal: 370,
      discount: 0,
      total: 370,
      // The design was already upscaled: this record is the one that would be
      // inherited and shipped at 4x if the edit left it behind.
      upscales: { '0_front_full': { status: 'done', url: OLD_4X, sourceUrl: OLD_FRONT, predictionId: 'pred-old' } },
    },
  },
})

const replaceFrontDesign = () =>
  editSiteOrder(new NextRequest('https://badfos.co.il/api/admin/order-edit', {
    method: 'PATCH',
    headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'order-1',
      items: [{ index: 0, areas: [{ area: 'front_full', op: 'set', imageUrl: NEW_FRONT, fileName: 'front-new.png' }] }],
    }),
  }))

beforeEach(() => {
  h.fake = createFakeOrdersDb(seed())
  h.verifyIdToken.mockReset().mockResolvedValue({ email: 'badfos2002@gmail.com', email_verified: true })
  h.adminSdkUnavailable.mockReset().mockReturnValue(null)
  h.createUpscalePrediction.mockClear()
  process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = BUCKET
})

describe('§4.10 — the print path picks up the edit by itself', () => {
  it('claims NOTHING on an order nobody edited (the control)', async () => {
    const result = await runUpscaleForOrder('order-1')

    // A live `done` record means there is nothing to do. This is what makes the
    // next case a real detector rather than a description of a greedy run.
    expect(h.createUpscalePrediction).not.toHaveBeenCalled()
    expect(result.created).toBe(0)
  })

  it('re-enrols the replaced design and sends the NEW image, never the old 4x', async () => {
    expect((await replaceFrontDesign()).status).toBe(200)

    const result = await runUpscaleForOrder('order-1')

    expect(result.created).toBe(1)
    expect(h.createUpscalePrediction).toHaveBeenCalledTimes(1)
    const [sentUrl] = h.createUpscalePrediction.mock.calls[0] as unknown as [string, string]
    // The whole point: the print file will be rebuilt from the design the admin
    // just uploaded. Not the previous design, and not its 4x render.
    expect(sentUrl).toBe(NEW_FRONT)
    expect(sentUrl).not.toBe(OLD_FRONT)
    expect(sentUrl).not.toBe(OLD_4X)
  })

  it('a removed area is not re-enrolled — there is no design to print', async () => {
    const res = await editSiteOrder(new NextRequest('https://badfos.co.il/api/admin/order-edit', {
      method: 'PATCH',
      headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'order-1', items: [{ index: 0, areas: [{ area: 'front_full', op: 'remove' }] }] }),
    }))
    expect(res.status).toBe(200)

    const result = await runUpscaleForOrder('order-1')
    expect(h.createUpscalePrediction).not.toHaveBeenCalled()
    expect(result.created).toBe(0)
    // And the record is gone, so nothing can resurrect it for a future re-add.
    expect((h.fake.order('order-1')!.upscales as Record<string, unknown>)['0_front_full']).toBeUndefined()
  })

  it('an ADD deletes an orphan record that was already sitting there', async () => {
    // Rewritten. The previous version removed the area and then added it back —
    // but the REMOVE already deleted the record, so «no record after the add»
    // held even if the add deleted nothing. A fixture whose setup already
    // satisfies the claim is not a detector; the preparation was producing the
    // result the test was supposed to demand of the code. איתן caught it by
    // running the G mutant: only the pure-core case failed.
    //
    // Here the orphan is simply THERE at the start: `upscales['0_back']` is
    // `done`, carries the old 4x URL, and has no matching entry in `designs` —
    // which is exactly what a swept or previously-removed area leaves behind.
    // Nothing deletes it on the way in, so the assertion can only pass if the
    // ADD itself deletes it.
    h.fake = createFakeOrdersDb({
      orders: {
        'order-1': {
          ...seed().orders['order-1'],
          upscales: {
            '0_front_full': { status: 'done', url: OLD_4X, sourceUrl: OLD_FRONT, predictionId: 'pred-old' },
            '0_back': { status: 'done', url: url('0_back-upscaled.png'), sourceUrl: url('back-ancient.png'), predictionId: 'pred-back-old' },
          },
        },
      },
    })
    const before = h.fake.order('order-1')!
    // The premise, asserted rather than assumed: the record is there, it is
    // `done`, and no design in the item corresponds to it.
    expect((before.upscales as Record<string, any>)['0_back'].status).toBe('done')
    expect((before.items as any[])[0].designs.some((d: any) => d.area === 'back')).toBe(false)

    const res = await editSiteOrder(new NextRequest('https://badfos.co.il/api/admin/order-edit', {
      method: 'PATCH',
      headers: { authorization: 'Bearer good-token', 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'order-1',
        items: [{ index: 0, areas: [{ area: 'back', op: 'set', imageUrl: NEW_BACK, fileName: 'back-new.png' }] }],
      }),
    }))
    expect(res.status).toBe(200)

    const after = h.fake.order('order-1')!
    expect((after.items as any[])[0].designs.find((d: any) => d.area === 'back').imageUrl).toBe(NEW_BACK)
    // The claim. The orphan must be gone, and only the ADD can have done it.
    expect((after.upscales as Record<string, unknown>)['0_back']).toBeUndefined()
    // The untouched area keeps its own record — the add deletes its own key, not every key.
    expect((after.upscales as Record<string, any>)['0_front_full'].status).toBe('done')

    // And the consequence: the print path now renders the design just uploaded
    // instead of shipping a 4x render of a design the order no longer has.
    const run = await runUpscaleForOrder('order-1')
    expect(run.created).toBe(1)
    expect((h.createUpscalePrediction.mock.calls[0] as unknown as [string])[0]).toBe(NEW_BACK)
  })

  it('the new prediction replaces the record, so the zip can no longer reach the old 4x URL', async () => {
    await replaceFrontDesign()
    await runUpscaleForOrder('order-1')

    const entry = (h.fake.order('order-1')!.upscales as Record<string, any>)['0_front_full']
    expect(entry.status).toBe('pending')
    expect(entry.predictionId).toBe('pred-new')
    expect(entry.sourceUrl).toBe(NEW_FRONT)
    expect(entry.url).toBeUndefined()
  })
})
