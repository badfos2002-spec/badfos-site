// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-051 — the zombie upscale record.
//
// Before this ticket nobody ever DELETED an upscale record, so this race was
// unreachable. The order editor's deletion is what opens the window, so the
// ticket that opens it closes it.
//
// The race: the callback reads the order, finds its own prediction, and only
// THEN spends the download/upload window on Replicate's output. An edit that
// lands inside that window removes the record — and the old code's final write
// is a plain `orderRef.update()` with dot-paths, which RECREATES the deleted key
// carrying `status:'done'` and the previous 4x URL. The print zip then ships the
// old design at 4x and nobody sees it. `upscale-order.ts:280` excludes `done`
// from healing, so such a zombie is never repaired.
//
// WHAT THIS SUITE MEASURES, and what it deliberately does not:
// Re-creating a deleted key via a dot-path is FIRESTORE's semantics, not ours —
// a case asserting "the key is still absent" would be measuring the fake. The
// only thing we can get wrong, and therefore the only thing asserted here, is
// OUR DECISION NOT TO WRITE: zero write calls once the in-transaction identity
// check fails. The control on the other side matters just as much, and checks
// CONTENT: a live, matching record must still be written, with the right URL —
// a guard that blocks everything would otherwise leave this suite green.
const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  /** Deletes the record the moment the route has read it — the edit landing mid-flight. */
  raceOnRead: false,
  save: vi.fn(async () => {}),
}))

vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return {
      collection: (name: string) => {
        const c = h.fake.db.collection(name)
        return {
          ...c,
          doc: (id: string) => {
            const ref = c.doc(id)
            return {
              ...ref,
              async get() {
                const snap = await ref.get()
                if (!h.raceOnRead) return snap
                h.raceOnRead = false
                // Materialise the snapshot BEFORE the edit lands. The fake
                // clones lazily, so without this the route's early guard would
                // already see the deletion and 404 — the safe, pre-existing
                // path, not the race. The real route holds a snapshot taken
                // before the edit and only then spends the download window, so
                // the snapshot it reads must still carry the record while the
                // STORE has moved on. That gap is the whole defect.
                const frozen = snap.data()
                const doc = h.fake.orders().get(id)
                if (doc) delete (doc.upscales as Record<string, unknown>)[KEY]
                return { ...snap, data: () => frozen }
              },
            }
          },
        }
      },
      runTransaction: h.fake.db.runTransaction,
    }
  },
  adminStorage: { bucket: () => ({ name: 'badfos-test.appspot.com', file: () => ({ save: h.save }) }) },
}))

vi.mock('@/lib/upscale-order', async (orig) => ({
  ...(await orig<typeof import('@/lib/upscale-order')>()),
  clearSweptFlagsIfFullyUpscaled: vi.fn(async () => {}),
}))

import { POST } from '@/app/api/upscale-callback/route'

const KEY = '0_front_full'
const PREDICTION = 'pred-abc123'
const OLD_4X = 'https://firebasestorage.googleapis.com/v0/b/badfos-test.appspot.com/o/designs%2Forder-1%2F0_front_full-upscaled.png?alt=media&token=old'
const SOURCE = 'https://firebasestorage.googleapis.com/v0/b/badfos-test.appspot.com/o/designs%2Forder-1%2Ffront.png?alt=media&token=src'
const REPLICATE_OUTPUT = 'https://replicate.delivery/pbxt/abc/out.png'

const seed = () => ({
  orders: {
    'order-1': {
      orderNumber: 1234,
      status: 'paid',
      items: [{ productType: 'tshirt', designs: [{ area: 'front_full', imageUrl: SOURCE }] }],
      upscales: { [KEY]: { status: 'pending', predictionId: PREDICTION, sourceUrl: SOURCE, url: OLD_4X } },
    },
  },
})

const call = (body: unknown, key = KEY) =>
  POST(new NextRequest(`https://badfos.co.il/api/upscale-callback?orderId=order-1&key=${key}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))

/** The four terminal paths, each reaching a different final write. */
const PATHS = {
  succeeded: { id: PREDICTION, status: 'succeeded', output: REPLICATE_OUTPUT },
  'pixel limit': { id: PREDICTION, status: 'failed', error: 'input image is too large' },
  failed: { id: PREDICTION, status: 'failed', error: 'boom' },
  'missing output': { id: PREDICTION, status: 'succeeded', output: null },
} as const

beforeEach(() => {
  h.fake = createFakeOrdersDb(seed())
  h.raceOnRead = false
  h.save.mockClear()
  // Replicate's finished image. The network guard in tests/setup.ts replaces
  // fetch with a thrower, so the success path needs this and only this.
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
    headers: { get: () => 'image/png' },
  })) as unknown as typeof fetch
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a record deleted while the prediction was in flight', () => {
  for (const [name, body] of Object.entries(PATHS)) {
    it(`writes nothing on the «${name}» path`, async () => {
      h.raceOnRead = true
      const res = await call(body)

      // The decision is ours and it is the only thing asserted: not one write
      // call left the route. Whether a dot-path would have resurrected the key
      // is Firestore's business, and is why the deletion must be the whole
      // record rather than a «stale» marking.
      expect(h.fake.writes).toHaveLength(0)
      // And it is not reported as a server error — Replicate must not retry a
      // webhook for a design that no longer exists.
      expect(res.status).toBe(200)
    })
  }
})

describe('the control: a live record is still written, with the right value', () => {
  it('writes the stored Storage URL on success — not Replicate’s expiring one', async () => {
    const res = await call(PATHS.succeeded)
    expect(res.status).toBe(200)

    expect(h.fake.writes).toHaveLength(1)
    const after = h.fake.order('order-1')!
    const entry = (after.upscales as Record<string, any>)[KEY]
    expect(entry.status).toBe('done')
    // Content, not just "a write happened": a guard that reached the write and
    // handed it the wrong value would pass a control that only counted writes.
    // Replicate's URLs expire in about an hour, so the stored one must be ours.
    expect(entry.url).toMatch(
      /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/badfos-test\.appspot\.com\/o\/designs%2Forder-1%2F0_front_full-upscaled\.png\?alt=media&token=[0-9a-f-]{36}$/
    )
    expect(entry.url).not.toBe(REPLICATE_OUTPUT)
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('marks a genuine failure failed, and keeps the design usable', async () => {
    const res = await call(PATHS.failed)
    expect(res.status).toBe(200)

    const entry = (h.fake.order('order-1')!.upscales as Record<string, any>)[KEY]
    expect(entry.status).toBe('failed')
    expect(entry.error).toBe('boom')
  })

  it('falls back to the original as the print file when the input was too large', async () => {
    const res = await call(PATHS['pixel limit'])
    expect(res.status).toBe(200)

    const entry = (h.fake.order('order-1')!.upscales as Record<string, any>)[KEY]
    expect(entry.status).toBe('done')
    expect(entry.url).toBe(SOURCE)
    expect(entry.alreadyHighRes).toBe(true)
  })
})

describe('the early guard still stands', () => {
  it('404s a prediction id that does not match the stored record, writing nothing', async () => {
    const res = await call({ ...PATHS.succeeded, id: 'pred-someone-else' })
    expect(res.status).toBe(404)
    expect(h.fake.writes).toHaveLength(0)
  })

  it('404s a key the order has no record for', async () => {
    const res = await call(PATHS.succeeded, '9_back')
    expect(res.status).toBe(404)
    expect(h.fake.writes).toHaveLength(0)
  })
})
