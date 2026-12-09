// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { Timestamp } from 'firebase-admin/firestore'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-040 — the three payment-verified routes report the Purchase to Meta.
// What these cases exist to stop:
//  * TWO Meta senders. lib/server-tracking.ts used to hold its own
//    sendMetaPurchase and payment/confirm called it on every fresh confirm. The
//    LEGACY env var is deliberately set below, so leaving that half in place
//    produces a second graph.facebook.com call and fails 'exactly one'.
//  * A replayed Grow webhook reporting every order ever paid: the
//    alreadyProcessed branch must stay under PAID_OR_LATER + paidRecently.
//  * The payment confirmation waiting for, or failing because of, Meta.
// GA4 (the other half of server-tracking) must keep firing.

const h = vi.hoisted(() => {
  process.env.WEBHOOK_SECRET = 'test-webhook-secret'
  process.env.META_CAPI_ACCESS_TOKEN = 'FAKE_TOKEN_routes'
  process.env.META_CONVERSIONS_TOKEN = 'LEGACY_TOKEN_must_not_be_used'
  process.env.GA4_API_SECRET = 'fake-ga4-secret'
  return {
    fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
    pending: [] as Promise<unknown>[],
  }
})

vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return h.fake.db
  },
  adminSdkUnavailable: () => null,
}))
vi.mock('@vercel/functions', () => ({
  waitUntil: (p: Promise<unknown>) => {
    h.pending.push(Promise.resolve(p).catch(() => undefined))
  },
}))
vi.mock('@/lib/telegram', () => ({ notifyOwnerNewOrder: vi.fn(async () => undefined) }))
vi.mock('@/lib/order-fallback', () => ({
  findOrderByFallback: vi.fn(async () => ({ outcome: 'none' })),
  alertUnmatchedPayment: vi.fn(async () => undefined),
  alertNotPaidWebhook: vi.fn(async () => undefined),
}))
// PARTIAL: PAID_OR_LATER and paidRecently stay real — they are the guard under test.
vi.mock('@/lib/order-emails', async () => ({
  ...(await vi.importActual<typeof import('@/lib/order-emails')>('@/lib/order-emails')),
  sendPaidOrderEmails: vi.fn(async () => undefined),
}))

import { POST as webhookPOST } from '@/app/api/webhooks/route'
import { POST as confirmPOST } from '@/app/api/payment/confirm/route'
import { POST as clientConfirmPOST } from '@/app/api/payment/client-confirm/route'

const SECRET = 'test-webhook-secret'
const PHONE = '0501234567'

let fetchMock: ReturnType<typeof vi.fn>

const metaCalls = () => fetchMock.mock.calls.filter(c => String(c[0]).includes('graph.facebook.com'))
const ga4Calls = () => fetchMock.mock.calls.filter(c => String(c[0]).includes('google-analytics.com'))

function order(extra: Record<string, unknown> = {}) {
  return {
    orderNumber: 1700,
    status: 'pending_payment',
    paymentId: 'pay-1',
    total: 300,
    items: [{ productType: 'tshirt', totalQuantity: 10, pricePerUnit: 30 }],
    customer: { firstName: 'Yossi', lastName: 'Cohen', phone: PHONE, email: 'test@example.com' },
    createdAt: Timestamp.now(),
    ...extra,
  }
}

function seed(docs: Record<string, Record<string, unknown>>) {
  h.fake = createFakeOrdersDb({ orders: docs, coupons: {} })
}

const webhook = () =>
  webhookPOST(
    new NextRequest('https://badfos.co.il/api/webhooks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': SECRET },
      body: JSON.stringify({ data: { status: 1, sum: 285, customFields: { cField1: 'pay-1' }, asmachta: 'A1', payerPhone: PHONE } }),
    })
  )

const confirm = () =>
  confirmPOST(
    new NextRequest('https://badfos.co.il/api/payment/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': SECRET },
      body: JSON.stringify({ orderId: 'pay-1', transactionCode: 'A1', amount: 285 }),
    })
  )

const clientConfirm = (orderId = 'o1') =>
  clientConfirmPOST(
    new NextRequest('https://badfos.co.il/api/payment/client-confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId, phone: PHONE }),
    })
  )

/**
 * Let every background task finish — both the waitUntil-collected ones AND any
 * BARE fire-and-forget promise a route starts without waitUntil. The legacy
 * `sendServerConversions(...).catch(...)` in payment/confirm is exactly such an
 * orphan, so without the timer flush its Meta half would stay invisible here
 * and 'exactly one Meta call' would not actually catch a leftover sender.
 */
async function drain() {
  while (h.pending.length) await h.pending.splice(0).reduce((p, n) => p.then(() => n), Promise.resolve())
  await new Promise(r => setTimeout(r, 30))
  while (h.pending.length) await h.pending.splice(0).reduce((p, n) => p.then(() => n), Promise.resolve())
}

/**
 * Every Meta call must come from lib/meta-capi: the pinned v27.0 in the path
 * and an event_source_url in the payload. The deleted server-tracking half had
 * v18.0 and no event_source_url, so this is what tells the two apart.
 */
function expectOnlyNewSender() {
  for (const [url, init] of metaCalls()) {
    expect(String(url)).toContain('/v27.0/')
    expect(new URL(String(url)).search).toBe('')
    const body = (init as { body: unknown }).body
    // the deleted half sent a JSON string; the new one sends Meta's documented form
    expect(body instanceof FormData, 'Meta body must be multipart FormData').toBe(true)
    expect(JSON.parse((body as FormData).get('data') as string)[0].event_source_url).toBe(
      'https://badfos.co.il/payment/success'
    )
  }
}

beforeEach(() => {
  h.pending = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined)
  fetchMock = vi.fn(async () => new Response('{"events_received":1}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a fresh paid confirmation reports exactly one Purchase', () => {
  it('POST /api/webhooks — one graph.facebook.com call, order paid, flag stamped', async () => {
    seed({ o1: order() })

    const res = await webhook()
    await drain()

    expect(res.status).toBe(200)
    expect(metaCalls()).toHaveLength(1)
    expect(JSON.parse((metaCalls()[0][1].body as FormData).get('data') as string)[0].event_id).toBe('purchase_o1')
    expectOnlyNewSender()
    expect(h.fake.order('o1')!.status).toBe('paid')
    expect((h.fake.order('o1')!.metaPurchaseSentAt as { sentAt?: unknown }).sentAt).toBeDefined()
  })

  it('POST /api/payment/confirm — one Meta call AND GA4 still sent', async () => {
    seed({ o1: order() })

    const res = await confirm()
    await drain()

    expect(res.status).toBe(200)
    expect(metaCalls()).toHaveLength(1)
    expectOnlyNewSender()
    expect(ga4Calls()).toHaveLength(1)
  })

  it('payment/confirm has exactly ONE Meta sender — the server-tracking half is gone', async () => {
    // META_CONVERSIONS_TOKEN (the legacy env var) is set at the top of this
    // file on purpose: if lib/server-tracking.ts still held sendMetaPurchase,
    // this confirm would produce a SECOND graph.facebook.com call.
    seed({ o1: order() })

    await confirm()
    await drain()

    expect(metaCalls()).toHaveLength(1)
    expectOnlyNewSender()
  })

  it('POST /api/payment/client-confirm — one Meta call once it becomes paid', async () => {
    seed({ o1: order() })

    const res = await clientConfirm()
    await drain()

    expect(res.status).toBe(200)
    expect(h.fake.order('o1')!.status).toBe('paid')
    expect(metaCalls()).toHaveLength(1)
  })

  it('POST /api/payment/client-confirm — no Meta call when the order was already paid', async () => {
    seed({ o1: order({ status: 'paid', paidAt: Timestamp.now() }) })

    await clientConfirm()
    await drain()

    expect(metaCalls()).toHaveLength(0)
  })

  it('the webhook sends only once even when Grow delivers it twice', async () => {
    seed({ o1: order() })

    await webhook()
    await drain()
    await webhook()
    await drain()

    expect(metaCalls()).toHaveLength(1)
  })
})

describe('the alreadyProcessed branch — the replayed-webhook guard', () => {
  it('reports an order paid recently that no path reported yet', async () => {
    seed({ o1: order({ status: 'paid', paidAt: Timestamp.now(), paymentSum: 285 }) })

    await webhook()
    await drain()

    expect(metaCalls()).toHaveLength(1)
  })

  it('reports it from payment/confirm too', async () => {
    seed({ o1: order({ status: 'in_production', paidAt: Timestamp.now() }) })

    await confirm()
    await drain()

    expect(metaCalls()).toHaveLength(1)
  })

  it('sends NOTHING for an old order replayed three days later', async () => {
    seed({ o1: order({ status: 'paid', paidAt: Timestamp.fromMillis(Date.now() - 3 * 24 * 60 * 60_000) }) })

    await webhook()
    await drain()

    expect(metaCalls()).toHaveLength(0)
    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
  })

  it('sends nothing for a status that is not paid-or-later', async () => {
    seed({ o1: order({ status: 'cancelled', paidAt: Timestamp.now() }) })

    await webhook()
    await drain()

    expect(metaCalls()).toHaveLength(0)
  })

  it('sends nothing for a manual order, however recent', async () => {
    seed({ o1: order({ status: 'paid', source: 'manual', paidAt: Timestamp.now() }) })

    await webhook()
    await drain()

    expect(metaCalls()).toHaveLength(0)
    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
  })
})

describe('a Meta failure never touches the payment', () => {
  it('the route still succeeds, the order stays paid and the claim is released', async () => {
    seed({ o1: order() })
    fetchMock.mockImplementation(async (url: unknown) =>
      String(url).includes('graph.facebook.com') ? new Response('{"error":{}}', { status: 500 }) : new Response('{}', { status: 200 })
    )

    const res = await webhook()
    await drain()

    expect(res.status).toBe(200)
    expect((await res.json()).success).toBe(true)
    expect(h.fake.order('o1')!.status).toBe('paid')
    expect(h.fake.order('o1')!.metaPurchaseSentAt).toBeUndefined()
  })

  it('the route response does not wait for the send', async () => {
    seed({ o1: order() })
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    fetchMock.mockImplementation(async (url: unknown) => {
      if (String(url).includes('graph.facebook.com')) await gate
      return new Response('{}', { status: 200 })
    })

    const raced = await Promise.race([
      webhook().then(r => r.status),
      new Promise(r => setTimeout(() => r('ROUTE_WAITED_FOR_META'), 300)),
    ])

    expect(raced).toBe(200)
    release()
    await drain()
    expect(metaCalls()).toHaveLength(1)
  })
})
