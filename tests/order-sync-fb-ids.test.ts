// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-040 — the order-sync self-heal stores fbp / fbc / the user agent the
// same way it already stores gclid: validated, first value wins, and a bad
// value is DROPPED without failing the sync. The browser writes this payload,
// so everything here is untrusted input.

const h = vi.hoisted(() => ({ fake: null as unknown as ReturnType<typeof createFakeOrdersDb> }))

vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return h.fake.db
  },
  adminSdkUnavailable: () => null,
}))

import { POST } from '@/app/api/order-sync/route'

const PHONE = '0501234567'
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'

function existing(extra: Record<string, unknown> = {}) {
  return {
    orderNumber: 1800,
    status: 'pending_payment',
    total: 300,
    customer: { firstName: 'Yossi', lastName: 'Cohen', phone: PHONE, email: 'test@example.com' },
    ...extra,
  }
}

function sync(body: Record<string, unknown>) {
  return POST(
    new NextRequest('https://badfos.co.il/api/order-sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderId: 'o1', phone: PHONE, subtotal: 300, discount: 0, total: 300, ...body }),
    })
  )
}

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined)
  h.fake = createFakeOrdersDb({ orders: { o1: existing() } })
})

describe('POST /api/order-sync — fbp / fbc / user agent self-heal', () => {
  it('stores all three when they are valid and the order has none', async () => {
    const res = await sync({ fbp: 'fb.1.1765190000000.1234567890', fbc: 'fb.1.1765190000000.IwAR0abc-DEF_1', userAgent: UA })

    expect(await res.json()).toEqual({ synced: true })
    const o = h.fake.order('o1')!
    expect(o.fbp).toBe('fb.1.1765190000000.1234567890')
    expect(o.fbc).toBe('fb.1.1765190000000.IwAR0abc-DEF_1')
    expect(o.userAgent).toBe(UA)
  })

  it('never overwrites a value the order already has — first value wins', async () => {
    h.fake = createFakeOrdersDb({
      orders: { o1: existing({ fbp: 'fb.1.1.FIRST', fbc: 'fb.1.1.FIRSTC', userAgent: 'first-ua' }) },
    })

    await sync({ fbp: 'fb.1.2.SECOND', fbc: 'fb.1.2.SECONDC', userAgent: 'second-ua' })

    const o = h.fake.order('o1')!
    expect(o.fbp).toBe('fb.1.1.FIRST')
    expect(o.fbc).toBe('fb.1.1.FIRSTC')
    expect(o.userAgent).toBe('first-ua')
  })

  it('drops a bad-charset fbp and fbc, and the sync still succeeds', async () => {
    const res = await sync({ fbp: 'fb.1.1.<script>', fbc: 'fb.1.1.a b' })

    expect(await res.json()).toEqual({ synced: true })
    expect(h.fake.order('o1')!.fbp).toBeUndefined()
    expect(h.fake.order('o1')!.fbc).toBeUndefined()
  })

  it('drops over-long values and a control-char user agent, and the sync still succeeds', async () => {
    const res = await sync({ fbp: 'f'.repeat(201), fbc: 'c'.repeat(201), userAgent: 'bad\u0000ua' })

    expect(await res.json()).toEqual({ synced: true })
    const o = h.fake.order('o1')!
    expect(o.fbp).toBeUndefined()
    expect(o.fbc).toBeUndefined()
    expect(o.userAgent).toBeUndefined()
  })

  it('drops non-string values without throwing', async () => {
    const res = await sync({ fbp: { evil: true }, fbc: 42, userAgent: ['a'] })

    expect(await res.json()).toEqual({ synced: true })
    const o = h.fake.order('o1')!
    expect(o.fbp).toBeUndefined()
    expect(o.fbc).toBeUndefined()
    expect(o.userAgent).toBeUndefined()
  })

  it('stores one valid id even when the others are rubbish', async () => {
    await sync({ fbp: 'fb.1.1765190000000.OK', fbc: 'bad fbc', userAgent: 'x'.repeat(600) })

    const o = h.fake.order('o1')!
    expect(o.fbp).toBe('fb.1.1765190000000.OK')
    expect(o.fbc).toBeUndefined()
    expect(o.userAgent).toBeUndefined()
  })

  it('leaves the gclid self-heal working exactly as before', async () => {
    await sync({ gclid: 'EAIaIQobChMI' + 'a'.repeat(40), fbp: 'fb.1.1.OK' })

    expect(h.fake.order('o1')!.gclid).toBe('EAIaIQobChMI' + 'a'.repeat(40))
    expect(h.fake.order('o1')!.fbp).toBe('fb.1.1.OK')
  })
})
