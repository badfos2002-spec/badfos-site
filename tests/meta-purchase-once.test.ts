// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Timestamp } from 'firebase-admin/firestore'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-040 — once-per-order claim around the Meta Purchase send.
// The claim is taken INSIDE the transaction and BEFORE any network call: that
// is the whole point of the file, and the concurrency case below fails if the
// claim is moved after the send. fetch is stubbed; the real lib/meta-capi runs,
// so these cases also pin the mapping (value, event_time, fbp/fbc/UA).

const TOKEN = 'FAKE_TOKEN_phase_b'
const GRAPH = 'graph.facebook.com'

const h = vi.hoisted(() => ({ fake: null as unknown as ReturnType<typeof createFakeOrdersDb> }))

vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return h.fake.db
  },
  adminSdkUnavailable: () => null,
}))

import { reportPurchaseOnce } from '@/lib/meta-purchase'
import { isMetaCapiConfigured } from '@/lib/meta-capi'

const PAID_AT = Timestamp.fromMillis(1765200000_000)

function order(extra: Record<string, unknown> = {}) {
  return {
    orderNumber: 1600,
    status: 'paid',
    total: 300,
    paymentSum: 285,
    paidAt: PAID_AT,
    customer: { firstName: 'Yossi', lastName: 'Cohen', phone: '050-1234567', email: 'test@example.com' },
    ...extra,
  }
}

let fetchMock: ReturnType<typeof vi.fn>
let logs: string[]

/** only the Meta calls — the routes fetch other hosts too */
function metaCalls() {
  return fetchMock.mock.calls.filter(c => String(c[0]).includes(GRAPH))
}
/** Event #0 out of the multipart `data` field — Meta's documented in-body transport. */
function metaBody(n = 0) {
  const body = metaCalls()[n][1].body
  if (!(body instanceof FormData)) throw new Error(`Meta call ${n} body is not FormData: ${typeof body}`)
  return JSON.parse(body.get('data') as string)[0]
}

function seed(docs: Record<string, Record<string, unknown>>): FirebaseFirestore.DocumentReference {
  h.fake = createFakeOrdersDb({ orders: docs })
  // The fake implements only the slice of DocumentReference this code path uses
  // (id, get, update) — the cast is the whole point of the fake.
  return h.fake.db.collection('orders').doc(Object.keys(docs)[0]) as unknown as FirebaseFirestore.DocumentReference
}

beforeEach(() => {
  logs = []
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => logs.push(a.map(String).join(' ')))
  }
  process.env.META_CAPI_ACCESS_TOKEN = TOKEN
  fetchMock = vi.fn(async () => new Response('{"events_received":1}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete process.env.META_CAPI_ACCESS_TOKEN
})

describe('isMetaCapiConfigured', () => {
  it('is true with a token and false without one', () => {
    expect(isMetaCapiConfigured()).toBe(true)
    delete process.env.META_CAPI_ACCESS_TOKEN
    expect(isMetaCapiConfigured()).toBe(false)
  })
})

describe('reportPurchaseOnce — the happy path', () => {
  it('sends exactly one Purchase and stamps metaPurchaseSentAt.sentAt', async () => {
    const ref = seed({ o1: order() })

    await reportPurchaseOnce(ref)

    expect(metaCalls()).toHaveLength(1)
    const stamp = h.fake.order('o1')!.metaPurchaseSentAt as { claimedAt?: unknown; sentAt?: unknown }
    expect(stamp.claimedAt).toBeDefined()
    expect(stamp.sentAt).toBeDefined()
  })

  it('forwards the order customer, fbp, fbc and user agent to the event', async () => {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'
    const ref = seed({ o1: order({ fbp: 'fb.1.1765190000000.111', fbc: 'fb.1.1765190000000.IwAR_x', userAgent: ua }) })

    await reportPurchaseOnce(ref)

    const ud = metaBody().user_data
    expect(ud.fbp).toBe('fb.1.1765190000000.111')
    expect(ud.fbc).toBe('fb.1.1765190000000.IwAR_x')
    expect(ud.client_user_agent).toBe(ua)
    // 972501234567 hashed — vector computed outside this code base
    expect(ud.ph).toBe('1b28f71583657cd11ff8ad48a922f9a3b051fdb267ffc4fe88c47db2338629f4')
  })

  it('does nothing and does not throw when the document is gone', async () => {
    const ref = seed({ o1: order() })
    h.fake.orders().delete('o1')

    await expect(reportPurchaseOnce(ref)).resolves.toBeUndefined()
    expect(metaCalls()).toHaveLength(0)
  })
})

describe('reportPurchaseOnce — the paid sum', () => {
  it('uses paymentSum when it is a finite number above zero', async () => {
    await reportPurchaseOnce(seed({ o1: order({ paymentSum: 285, total: 300 }) }))
    expect(metaBody().custom_data.value).toBe(285)
  })

  it('falls back to total when paymentSum is absent, zero or not a number', async () => {
    for (const bad of [undefined, 0, -5, 'abc', NaN, null]) {
      const ref = seed({ o1: order({ paymentSum: bad, total: 300 }) })
      fetchMock.mockClear()
      await reportPurchaseOnce(ref)
      expect(metaBody().custom_data.value, `paymentSum=${String(bad)}`).toBe(300)
    }
  })
})

describe('reportPurchaseOnce — event_time', () => {
  it('takes event_time from a paidAt Timestamp, in unix seconds', async () => {
    await reportPurchaseOnce(seed({ o1: order({ paidAt: PAID_AT }) }))
    expect(metaBody().event_time).toBe(1765200000)
  })

  it('takes event_time from a paidAt Date', async () => {
    await reportPurchaseOnce(seed({ o1: order({ paidAt: new Date(1765200000_000) }) }))
    expect(metaBody().event_time).toBe(1765200000)
  })

  it('falls back to now when paidAt is missing', async () => {
    const before = Math.floor(Date.now() / 1000)
    await reportPurchaseOnce(seed({ o1: order({ paidAt: undefined }) }))
    expect(metaBody().event_time).toBeGreaterThanOrEqual(before)
  })
})

describe('reportPurchaseOnce — exactly once', () => {
  it('does not send a second time for an order already stamped', async () => {
    const ref = seed({ o1: order() })
    await reportPurchaseOnce(ref)
    await reportPurchaseOnce(ref)
    expect(metaCalls()).toHaveLength(1)
  })

  it('sends only ONCE for two concurrent confirmations of the same order', async () => {
    const ref = seed({ o1: order() })
    // Hold the send open so a claim taken AFTER the send would let the second
    // caller through — this is the case that fails if the claim is moved.
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    fetchMock.mockImplementation(async () => {
      await gate
      return new Response('{}', { status: 200 })
    })

    const both = Promise.all([reportPurchaseOnce(ref), reportPurchaseOnce(ref)])
    await new Promise(r => setTimeout(r, 20))
    release()
    await both

    expect(metaCalls()).toHaveLength(1)
    expect(h.fake.txStarts()).toBeGreaterThanOrEqual(2)
  })

  it('reclaims a stale claim older than ten minutes and sends', async () => {
    const ref = seed({
      o1: order({ metaPurchaseSentAt: { claimedAt: Timestamp.fromMillis(Date.now() - 11 * 60_000) } }),
    })
    await reportPurchaseOnce(ref)
    expect(metaCalls()).toHaveLength(1)
  })

  it('leaves a fresh claim alone — another sender is still in flight', async () => {
    const ref = seed({
      o1: order({ metaPurchaseSentAt: { claimedAt: Timestamp.fromMillis(Date.now() - 60_000) } }),
    })
    await reportPurchaseOnce(ref)
    expect(metaCalls()).toHaveLength(0)
  })
})

describe('reportPurchaseOnce — orders that must never be reported', () => {
  it('skips a manual order without claiming, sending or writing anything', async () => {
    const ref = seed({ o1: order({ source: 'manual' }) })

    await reportPurchaseOnce(ref)

    expect(metaCalls()).toHaveLength(0)
    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
    expect(h.fake.writes).toHaveLength(0)
  })

  it('with no token: no transaction, no write, no fetch at all', async () => {
    delete process.env.META_CAPI_ACCESS_TOKEN
    const ref = seed({ o1: order() })

    await reportPurchaseOnce(ref)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(h.fake.txStarts()).toBe(0)
    expect(h.fake.writes).toHaveLength(0)
    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
  })
})

describe('reportPurchaseOnce — a failed send releases the claim', () => {
  it('releases the claim on a non-2xx so a later path can retry', async () => {
    fetchMock.mockImplementation(async () => new Response('{"error":{}}', { status: 500 }))
    const ref = seed({ o1: order() })

    await expect(reportPurchaseOnce(ref)).resolves.toBeUndefined()

    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
    expect(h.fake.order('o1')!.status).toBe('paid')

    // the retry goes through
    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
    await reportPurchaseOnce(ref)
    expect(metaCalls()).toHaveLength(2)
    expect((h.fake.order('o1')!.metaPurchaseSentAt as { sentAt?: unknown }).sentAt).toBeDefined()
  })

  it('releases the claim when fetch rejects', async () => {
    fetchMock.mockImplementation(async () => {
      throw new Error('socket hang up')
    })
    const ref = seed({ o1: order() })

    await expect(reportPurchaseOnce(ref)).resolves.toBeUndefined()
    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
  })
})
