// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Timestamp } from 'firebase-admin/firestore'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-040, יואב's invariant from דניאל's finding 2:
//   A CLAIM IS RELEASED UNLESS THE SEND ACTUALLY SUCCEEDED.
// The sender is mocked here — and only here — so the claim logic can be driven
// through outcomes the real sender should never produce, including an arbitrary
// throw. sendMetaPurchase promises never to reject, but reportPurchaseOnce must
// not depend on that promise being kept: a held claim means the order is never
// reported and retries every ten minutes forever.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  send: vi.fn(),
  configured: true,
}))

vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return h.fake.db
  },
  adminSdkUnavailable: () => null,
}))
vi.mock('@/lib/meta-capi', () => ({
  isMetaCapiConfigured: () => h.configured,
  sendMetaPurchase: h.send,
}))

import { reportPurchaseOnce } from '@/lib/meta-purchase'

function seed(): FirebaseFirestore.DocumentReference {
  h.fake = createFakeOrdersDb({
    orders: {
      o1: {
        status: 'paid',
        total: 300,
        paidAt: Timestamp.now(),
        customer: { firstName: 'Yossi', lastName: 'Cohen', phone: '0501234567', email: 'test@example.com' },
      },
    },
  })
  return h.fake.db.collection('orders').doc('o1') as unknown as FirebaseFirestore.DocumentReference
}

const claim = () => h.fake.order('o1')!.metaPurchaseSentAt as { claimedAt?: unknown; sentAt?: unknown } | undefined

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined)
  h.send.mockReset()
  h.configured = true
})

describe('a claim is released unless the send actually succeeded', () => {
  it("keeps the claim and stamps sentAt only for 'sent'", async () => {
    h.send.mockResolvedValue('sent')
    const ref = seed()

    await reportPurchaseOnce(ref)

    expect(claim()!.sentAt).toBeDefined()
  })

  for (const outcome of ['failed', 'skipped'] as const) {
    it(`releases the claim for '${outcome}'`, async () => {
      h.send.mockResolvedValue(outcome)
      const ref = seed()

      await reportPurchaseOnce(ref)

      expect(claim()).toBeUndefined()
    })
  }

  it('releases the claim when the sender throws something arbitrary', async () => {
    h.send.mockRejectedValue(new TypeError('input.email?.trim is not a function'))
    const ref = seed()

    await expect(reportPurchaseOnce(ref)).resolves.toBeUndefined()

    expect(claim()).toBeUndefined()
  })

  it('releases the claim when the sender throws a non-Error value', async () => {
    h.send.mockImplementation(() => {
      throw 'a bare string'
    })
    const ref = seed()

    await expect(reportPurchaseOnce(ref)).resolves.toBeUndefined()

    expect(claim()).toBeUndefined()
  })

  it('releases the claim for an unknown outcome the sender should never return', async () => {
    h.send.mockResolvedValue('something_new')
    const ref = seed()

    await reportPurchaseOnce(ref)

    expect(claim()).toBeUndefined()
  })

  it('a released claim lets the very next confirmation retry and succeed', async () => {
    h.send.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('sent')
    const ref = seed()

    await reportPurchaseOnce(ref)
    expect(claim()).toBeUndefined()

    await reportPurchaseOnce(ref)
    expect(claim()!.sentAt).toBeDefined()
    expect(h.send).toHaveBeenCalledTimes(2)
  })
})
