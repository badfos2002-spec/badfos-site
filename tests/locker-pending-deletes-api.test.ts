// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-046D — the PRODUCER half of the amber line: GET assignments must answer
// `pendingDeletes` for the locks the page is showing.
//
// Why this file exists at all, and why it is the only thing that can prove the
// feature (R68): the page's own suite mocks `adminFetch`, so a field NOBODY writes
// looks to it exactly like a field written correctly. A green UI suite actively
// hides this gap — a screen that shows nothing looks identical to a working one.
// So the cases here are written to fail when `pendingDeletes` is MISSING, not only
// when it is wrong.
//
// What else these cases exist to stop:
//  * The debt being asked about per lock (N requests on a page load) instead of once.
//  * An empty lockIds list reaching `array-contains-any`, which Firestore rejects (R67).
//  * The read cap silently becoming MAX_DEBTORS, whose 20 is justified for a
//    SINGLE-lock blocking decision and not for a collection-wide read (R62b).
//  * `cleanup_failed` being dropped server-side, which would take the «נקה את
//    הרישום» the owner needs with it (R29/R62).
//  * The code or passcodeId reaching the response.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
  syncLockerPickups: vi.fn(),
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return h.fake.db
  },
}))

vi.mock('@/lib/locker-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/locker-sync')>()
  return { ...actual, syncLockerPickups: h.syncLockerPickups }
})

import { GET as assignments } from '@/app/api/admin/ttlock/assignments/route'
import { MAX_DEBT_ROWS, MAX_DEBTORS } from '@/lib/locker-release'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }
const LOCK_A = 532_323
const LOCK_B = 991_100
const NOW = Date.now()

/** A released order that still owes a code on `lockId` — note it has NO `locker`
 *  field, because releaseLocker deletes it in the very patch that records the debt. */
function debtor(lockId: number, reason = 'ttlock_delete_failed', end = NOW + 3_600_000) {
  return {
    orderNumber: 1602,
    customer: { firstName: 'דנה', lastName: 'לוי' },
    lockerPendingDeletes: [
      // R34 — synthetic. The code is here only because the stored debt carries one;
      // the response must not.
      { lockId, number: 1, passcodeId: 777, code: '14418730', end, lastTriedAt: NOW, reason },
    ],
    lockerPendingLockIds: [lockId],
  }
}

function req(lockIds?: string) {
  const qs = lockIds === undefined ? '' : `?lockIds=${lockIds}`
  return new NextRequest(`https://badfos.co.il/api/admin/ttlock/assignments${qs}`, {
    headers: { authorization: 'Bearer good' },
  })
}

beforeEach(() => {
  h.fake = createFakeOrdersDb({ orders: {} })
  h.verifyIdToken.mockReset().mockResolvedValue(ADMIN)
  h.adminSdkUnavailable.mockReset().mockReturnValue(null)
  h.syncLockerPickups
    .mockReset()
    .mockResolvedValue({ checked: 0, released: 0, failed: 0, partial: 0, unreadable: 0 })
})

describe('GET assignments — pendingDeletes, the producer the screen reads', () => {
  it('answers the debt for a lock that was asked about', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    // toEqual on the whole key, not a subset: a MISSING `pendingDeletes` is the
    // failure a green UI suite cannot see, so it has to fail here.
    expect(body.pendingDeletes).toEqual([
      { lockId: LOCK_A, end: NOW + 3_600_000, reason: 'ttlock_delete_failed', orderId: 'o1' },
    ])
  })

  it('carries neither the code nor the passcodeId (§4)', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })

    const text = await (await assignments(req(String(LOCK_A)))).text()

    expect(text).not.toContain('14418730')
    expect(text).not.toContain('passcodeId')
  })

  it('keeps a cleanup_failed debt, with its reason, because the SCREEN decides what to claim', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A, 'cleanup_failed') } })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    // Dropping it here would also drop «נקה את הרישום», which R29 clears locally
    // and which is the only thing that unsticks the state R9 accepted as a cost.
    expect(body.pendingDeletes).toEqual([
      { lockId: LOCK_A, end: NOW + 3_600_000, reason: 'cleanup_failed', orderId: 'o1' },
    ])
  })

  it('leaves a lapsed debt off the wire — end <= now opens no door (R12/R15)', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A, 'ttlock_delete_failed', NOW - 1) } })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(Object.keys(body)).not.toContain('pendingDeletes')
  })

  it('asks about every lock in one query, and answers only the ones asked about', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A), o2: debtor(LOCK_B) } })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.pendingDeletes).toHaveLength(1)
    expect(body.pendingDeletes[0].lockId).toBe(LOCK_A)
  })

  it('is absent, not [], when nothing is owed (R20)', async () => {
    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(Object.keys(body)).not.toContain('pendingDeletes')
    expect(body.assignments).toEqual([])
  })

  it('builds no query at all without lockIds, because Firestore rejects an empty list (R67)', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })

    // The fake throws on an empty `array-contains-any`, exactly as Firestore does,
    // and the route's outer catch would turn that into a 500. A 200 is therefore
    // the proof that the query was never built — not merely that it found nothing.
    const res = await assignments(req())

    expect(res.status).toBe(200)
    expect(Object.keys(await res.json())).not.toContain('pendingDeletes')
  })

  it('reads up to MAX_DEBT_ROWS, which is NOT the single-lock blocking cap', async () => {
    // R62b — 20 is justified in its own comment as "one lock's query" for the
    // blocking decision. Reused collection-wide it would import a reason that does
    // not apply, so the two caps must stay different numbers with different names.
    expect(MAX_DEBT_ROWS).toBe(200)
    expect(MAX_DEBTORS).toBe(20)

    const orders: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < MAX_DEBT_ROWS + 1; i++) orders[`o${i}`] = debtor(LOCK_A)
    h.fake = createFakeOrdersDb({ orders })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.pendingDeletes).toHaveLength(MAX_DEBT_ROWS)
  })
})
