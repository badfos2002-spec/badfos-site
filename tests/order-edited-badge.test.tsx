import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'

// TICKET-051 §4.4 + §3ד — the «נערכה» badge.
//
// «נערכה» is the user's own word and the only label this ticket is allowed to
// use (R35). It is the WHOLE signal: no change list, no history, no email, no
// notification. It is also the sign that "what gets printed is not what was
// paid for" — the card keeps showing the paid quantity at `כמות`, while the
// per-size row right above it (`מידה: M(6), L(5)`) already shows the edited
// truth, which is why §3ה needs no new text at all.
//
// §3ד: BOTH edit paths write the same `editedAt` field. One truth field, or the
// badge says «נערכה» on one path and stays silent on the other, and nobody will
// remember why.
const h = vi.hoisted(() => {
  const base = {
    customer: { firstName: 'דנה', lastName: 'לוי', phone: '0501234567', email: 'd@example.com' },
    shipping: { method: 'pickup' },
    items: [],
    subtotal: 370,
    discount: 0,
    total: 370,
    createdAt: { toDate: () => new Date('2026-12-20T10:00:00Z') },
    // Deliberately NOT the same instant as editedAt: when both matched, a title
    // built from `updatedAt` passed the title test. The red run could not show
    // it — everything was red (R83) — so the dates carry the detector.
    updatedAt: { toDate: () => new Date('2026-12-19T08:00:00Z') },
  }
  return {
    orders: [
      // Edited: carries editedAt.
      { ...base, id: 'o-edited', orderNumber: 1601, status: 'paid', editedAt: { toDate: () => new Date('2026-12-22T14:30:00Z') } },
      // Never edited: the completeness lock for §4.4.
      { ...base, id: 'o-clean', orderNumber: 1602, status: 'paid' },
    ],
  }
})

vi.mock('@/lib/db', () => ({
  onOrdersSnapshot: (cb: (orders: unknown[]) => void) => {
    cb(h.orders)
    return () => {}
  },
  getAllOrders: vi.fn(),
  updateOrderStatus: vi.fn(),
  deleteDocument: vi.fn(),
  createCoupon: vi.fn(),
  createRecoveryCoupon: vi.fn(),
  updateDocument: vi.fn(),
  deductInventory: vi.fn(),
  markAbandonedOrders: vi.fn(),
}))
vi.mock('@/lib/firebase', () => ({ auth: { currentUser: { getIdToken: async () => 'test-token' } } }))
vi.mock('@/lib/admin-fetch', () => ({ adminFetch: vi.fn() }))
vi.mock('@/components/admin/ManualOrderForm', () => ({ default: () => null }))
vi.mock('@/components/admin/SketchLinkButton', () => ({ default: () => null }))
vi.mock('@/components/admin/OrderItem3DButton', () => ({ default: () => null }))
vi.mock('@/components/admin/OrderZipButton', () => ({ default: () => null }))
vi.mock('@/lib/firebase-admin', () => ({ adminDb: {}, adminStorage: {}, adminAuth: {}, adminSdkUnavailable: () => null }))

import AdminOrdersPage from '@/app/admin/orders/page'

afterEach(cleanup)

/** The card of one order, found by its number. */
const cardOf = (orderNumber: number) => {
  const heading = screen.getByText(`הזמנה #${orderNumber}`)
  const card = heading.closest('div.bg-white') ?? heading.parentElement!
  return card as HTMLElement
}

describe('the «נערכה» badge', () => {
  it('appears on an edited order and NOT on one nobody touched', () => {
    render(<AdminOrdersPage />)

    // Both halves in one case: "the badge is absent" alone would pass against a
    // page that never renders it at all (R83).
    expect(within(cardOf(1601)).getByText('נערכה')).toBeInTheDocument()
    expect(within(cardOf(1602)).queryByText('נערכה')).toBeNull()
  })

  it('carries the date of the last edit in its title', () => {
    render(<AdminOrdersPage />)

    const badge = within(cardOf(1601)).getByText('נערכה')
    // §2.5 allows the edit date in the title and nothing more. The assertion is
    // on the DATE, not merely on a non-empty title.
    expect(badge.getAttribute('title')).toContain(
      new Date('2026-12-22T14:30:00Z').toLocaleDateString('he-IL')
    )
    // The order's own updatedAt is a different day, and the badge must not be
    // showing THAT: «נערכה» dates the edit, not the last lifecycle touch.
    expect(badge.getAttribute('title')).not.toContain(
      new Date('2026-12-19T08:00:00Z').toLocaleDateString('he-IL')
    )
  })

  it('is the whole signal — no change list rendered beside it', () => {
    render(<AdminOrdersPage />)
    const card = cardOf(1601)

    // `getByText('נערכה')` already matches only an element whose entire text is
    // that word, so asserting it again would be a tautology. What is worth
    // pinning is §2.5 at CARD level: no edit log, no «לפני»/«אחרי», no list.
    expect(within(card).queryByText(/שינויים|היסטוריה|לפני|אחרי|נערך ע"י/)).toBeNull()
  })
})

describe('the edit button', () => {
  it('offers editing on a site order, labelled with the string the admin already ships', () => {
    render(<AdminOrdersPage />)
    // R35, the lead's decision: «עריכת הזמנה #{orderNumber}» exists word for word
    // at ManualOrderForm:283. Not a mirror and not a truncation of «עריכת
    // ההזמנה הידנית» — an existing product string, so the ticket adds no Hebrew.
    expect(within(cardOf(1601)).getByRole('button', { name: 'עריכת הזמנה #1601' })).toBeInTheDocument()
    // And the invented string is gone.
    expect(within(cardOf(1601)).queryByRole('button', { name: 'עריכת ההזמנה' })).toBeNull()
  })

  it('is a touch target of at least 44px, unlike the 32px row it sits in', () => {
    render(<AdminOrdersPage />)
    // §5: a NEW control obeys the ≥44px rule. The neighbouring buttons are h-8
    // (32px) and stay as they are — this ticket does not restyle them.
    const btn = within(cardOf(1601)).getByRole('button', { name: 'עריכת הזמנה #1601' })
    expect(btn.className).toMatch(/\bh-11\b/)
  })
})
