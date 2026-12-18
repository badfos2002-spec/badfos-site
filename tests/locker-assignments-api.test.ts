// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeOrdersDb } from './helpers/fake-orders-db'

// TICKET-046C — GET /api/admin/ttlock/assignments. The page must show reality
// and not memory, so the pickup sync runs before the assignments are read. What
// these cases exist to stop:
//  * The sync quietly not running at all — the whole point of the route change.
//  * A sync failure taking the page down with it (§5): the owner still gets the
//    stored assignments, with a warning token.
//  * The sweep's budget drifting from R33's 20 seconds, or the route growing an
//    `onlyLockId` that would turn the sweep into a single-order check.
//  * maxDuration going missing (R48): it is not exported today, and the platform
//    default is shorter than the 15 seconds lib/ttlock gives ONE request.
//  * The code or passcodeId reaching the response.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof createFakeOrdersDb>,
  verifyIdToken: vi.fn(),
  adminSdkUnavailable: vi.fn(() => null as string | null),
  syncLockerPickups: vi.fn(),
  calls: [] as string[],
}))

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: { verifyIdToken: h.verifyIdToken },
  adminSdkUnavailable: h.adminSdkUnavailable,
  get adminDb() {
    return h.fake.db
  },
}))

// A PARTIAL mock: only the sweep itself is stubbed, and every constant comes from
// the real module. Hand-typing them here would have let the route read one value
// while the assertions imported another — and R58 moved SWEEP_BUDGET_MS into this
// module, so the route now reads it through this very mock.
vi.mock('@/lib/locker-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/locker-sync')>()
  return {
    ...actual,
    syncLockerPickups: h.syncLockerPickups,
  }
})

import { GET as assignments, maxDuration } from '@/app/api/admin/ttlock/assignments/route'
import { SWEEP_BUDGET_MS } from '@/lib/locker-sync'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }
const LOCK_A = 532_323
const NOW = Date.now()

function seed() {
  return createFakeOrdersDb({
    orders: {
      o1: {
        orderNumber: 1601,
        customer: { firstName: 'דנה', lastName: 'לוי' },
        locker: {
          lockId: LOCK_A,
          number: 1,
          code: '14418730',
          passcodeId: 777,
          type: 'one_time',
          start: NOW - 3_600_000,
          end: NOW + 3_600_000,
          assignedAt: NOW - 3_600_000,
        },
      },
    },
  })
}

function req(token = 'good') {
  return new NextRequest('https://badfos.co.il/api/admin/ttlock/assignments', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
}

beforeEach(() => {
  h.fake = seed()
  h.calls = []
  h.verifyIdToken.mockReset().mockResolvedValue(ADMIN)
  h.adminSdkUnavailable.mockReset().mockReturnValue(null)
  h.syncLockerPickups.mockReset().mockImplementation(async () => {
    h.calls.push('sync')
    return { checked: 1, released: 0, failed: 0, truncated: false }
  })
})

describe('GET assignments — the auth ladder is the same one, unchanged', () => {
  it('401 without a Bearer header, and nothing is synced', async () => {
    const res = await assignments(
      new NextRequest('https://badfos.co.il/api/admin/ttlock/assignments')
    )
    expect(res.status).toBe(401)
    expect(h.syncLockerPickups).not.toHaveBeenCalled()
  })

  it('503 admin_sdk_unavailable when the Admin SDK is down, not 401', async () => {
    h.verifyIdToken.mockRejectedValue(new Error('no app'))
    h.adminSdkUnavailable.mockReturnValue('no credentials')
    const res = await assignments(req())
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'admin_sdk_unavailable' })
  })

  it('401 for a bad token', async () => {
    h.verifyIdToken.mockRejectedValue(new Error('bad token'))
    expect((await assignments(req())).status).toBe(401)
  })

  it('403 for a verified token that is not the owner', async () => {
    h.verifyIdToken.mockResolvedValue({ email: 'someone@else.com', email_verified: true })
    expect((await assignments(req())).status).toBe(403)
    expect(h.syncLockerPickups).not.toHaveBeenCalled()
  })
})

describe('GET assignments — the sync', () => {
  it('sweeps before reading, with R33 budget of 20s and no single-order narrowing', async () => {
    const res = await assignments(req())

    expect(res.status).toBe(200)
    expect(h.syncLockerPickups).toHaveBeenCalledTimes(1)
    const arg = h.syncLockerPickups.mock.calls[0]?.[0]
    expect(arg?.budgetMs).toBe(20_000)
    // R47 — the single-order narrowing belongs to assign. A sweep that narrowed
    // here would silently stop syncing every other locker.
    expect(arg?.onlyLockId).toBeUndefined()
  })

  it('reads the assignments AFTER the sync, so a release in it is already gone', async () => {
    // The sync releases o1 exactly as the real one would: the locker field goes.
    h.syncLockerPickups.mockImplementation(async () => {
      h.calls.push('sync')
      h.fake.orders().set('o1', { orderNumber: 1601 })
      return { checked: 1, released: 1, failed: 0, truncated: false }
    })

    const res = await assignments(req())

    expect(await res.json()).toEqual({ assignments: [] })
  })

  // §5 — a sync failure never blocks the page.
  it('still answers with the stored assignments when the sync throws', async () => {
    h.syncLockerPickups.mockRejectedValue(new Error('ttlock down'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await assignments(req())

    expect(res.status).toBe(200)
    const payload = await res.json()
    expect(payload.assignments).toHaveLength(1)
    expect(payload.syncWarning).toBe('sync_failed')
    // Only the error's name, never a TTLock or Firestore message.
    expect(spy.mock.calls.flat().map(String).join(' ')).not.toContain('ttlock down')
  })

  // A truncated sweep is not a failure: R25 guarantees the orders it did not
  // reach are first in line next time, so the page is answered normally. Warning
  // on truncation would cry wolf on every busy day.
  it('answers normally when the sweep was truncated — truncated is not failed', async () => {
    h.syncLockerPickups.mockResolvedValue({ checked: 10, released: 2, failed: 0, truncated: true, unreadable: 0, partial: 0 })

    const res = await assignments(req())
    const payload = await res.json()

    expect(res.status).toBe(200)
    expect(payload.assignments).toHaveLength(1)
    expect(payload.syncWarning).toBeUndefined()
  })

  // R54/R30 — the one case where silence would hide an outage: after a budget
  // timeout reads as truncation, a total TTLock failure comes back looking exactly
  // like "nothing to report" — truncated, nothing released, no exception thrown.
  // A read that returned zero pages is what tells them apart, and it is mapped
  // onto the warning token that already exists rather than a new surface.
  it('warns when a read came back with no pages at all', async () => {
    h.syncLockerPickups.mockResolvedValue({
      checked: 3,
      released: 0,
      failed: 0,
      truncated: true,
      unreadable: 2,
      partial: 0,
    })

    const res = await assignments(req())
    const payload = await res.json()

    expect(res.status).toBe(200)
    expect(payload.syncWarning).toBe('sync_failed')
    // Still answers from what is stored: a blind read is not a reason to show the
    // owner nothing.
    expect(payload.assignments).toHaveLength(1)
  })

  // Truncation on its own is the ordinary busy day, and it already has its test;
  // what must not happen is truncation alone raising the alarm.
  it('does not warn when pages were read but the sweep was cut short', async () => {
    h.syncLockerPickups.mockResolvedValue({
      checked: 10,
      released: 1,
      failed: 0,
      truncated: true,
      unreadable: 0,
      partial: 0,
    })

    const payload = await (await assignments(req())).json()

    expect(payload.syncWarning).toBeUndefined()
  })

  // R56 — the partial token is its own: a locker whose history could not be read
  // to the end, with no pickup found, is UNKNOWN. Without a word for it the busy
  // locker simply never releases and nobody is told why — R30 at the one point
  // where silence costs the whole feature.
  it('reports sync_partial when a locker history could not be read to the end', async () => {
    h.syncLockerPickups.mockResolvedValue({
      checked: 2,
      released: 0,
      failed: 0,
      truncated: false,
      unreadable: 0,
      partial: 1,
    })

    const payload = await (await assignments(req())).json()

    expect(payload.syncWarning).toBe('sync_partial')
  })

  // Reading nothing at all outranks reading part: an outage is the louder fact,
  // and two warnings on one answer would make the owner pick.
  it('prefers sync_failed over sync_partial when both happened', async () => {
    h.syncLockerPickups.mockResolvedValue({
      checked: 4,
      released: 0,
      failed: 0,
      truncated: true,
      unreadable: 1,
      partial: 3,
    })

    const payload = await (await assignments(req())).json()

    expect(payload.syncWarning).toBe('sync_failed')
  })

  it('carries no syncWarning when the sync worked', async () => {
    const payload = await (await assignments(req())).json()
    expect(payload.syncWarning).toBeUndefined()
  })

  it('never returns the code or the passcodeId', async () => {
    const payload = await (await assignments(req())).json()
    const text = JSON.stringify(payload)
    expect(text).not.toContain('14418730')
    expect(text).not.toContain('777')
    expect(payload.assignments[0]).toEqual({
      lockId: LOCK_A,
      number: 1,
      orderId: 'o1',
      orderNumber: 1601,
      customerName: 'דנה לוי',
      // TICKET-048B — `end` joined the row so the lockers page can say «הקוד פג».
      // It stays `toEqual`: relaxing it to `toMatchObject` would let the code or the
      // passcodeId back into the response without a single test noticing (R17).
      end: NOW + 3_600_000,
    })
  })

  it('exports maxDuration = 60', () => {
    expect(maxDuration).toBe(60)
  })
})

// The budget, asserted rather than described (R48). The sweep's 20 seconds gate
// when an order may START, not how long it then takes: lib/ttlock.ts:28 gives one
// request 15s (REQUEST_TIMEOUT_MS), and lib/ttlock.ts:382 lets ONE
// listUnlockRecords walk up to MAX_RECORD_PAGES = 5 pages — five serial requests
// inside a single call, which no deadline here can see. Unlike assign, this route
// does NOT pass awaitDelete: false (R50), so a release it makes also waits for the
// gateway delete. Hence the last order may start at 19.999s and run on well past
// the request's own limit.
describe('GET assignments — the request budget (R48)', () => {
  // R57 — the budget is a DECISION, not a leftover, and it is asserted as a
  // DERIVED EXPRESSION so that raising any constant moves it instead of leaving a
  // stale green (R36/R52 on budgets).
  //
  // One callV3 is FIVE serial requests in the worst case, each capped separately
  // and none cancellable — derived from the client, not assumed:
  //   accessTokenFor tries refresh; its catch drops the cache and falls through to
  //   a full login (lib/ttlock.ts) → refresh, login, send; then an auth errcode in
  //   the answer makes callV3 login and resend → login, send. 5 × 15s = 75s.
  //
  // And the gate that binds is the SWEEP's, not the page walk's: an order is
  // admitted while elapsed < budget — so as late as 19.999s — and that order's
  // FIRST page is deliberately ungated (a walk that read nothing would answer like
  // "no records"). The page gate's 5-second last start never comes into it.
  //   worst = SWEEP_BUDGET_MS + 5 × REQUEST_TIMEOUT_MS = 95s.
  //
  // Multiple pages and a hard 60-second promise rule each other out while one
  // callV3 can take 75 seconds. Choosing the promise would mean a single page per
  // sweep, which disables the automatic release on exactly the busy lockers this
  // feature exists for. A 504 costs one page load and no correctness at all: the
  // debt is written in the release transaction (R9), and the retry route plus the
  // next sweep still hold the delete. The overrun is the chosen side.
  it('overruns maxDuration by decision, and the number is derived, not typed', async () => {
    const { REQUEST_TIMEOUT_MS, MAX_AUTH_CHAIN_FETCHES } = await vi.importActual<
      typeof import('@/lib/ttlock')
    >('@/lib/ttlock')
    // R58 — the sweep budget lives in lib/locker-sync, not in the route: Next
    // rejects an unknown export from a route file, and `next build` is the only
    // gate that sees it. The partial mock above passes the real value through, so
    // the route and this assertion read the same constant.
    // R53c — the chain's own name, not the bare 5 and not MAX_RECORD_PAGES: the
    // two are equal only by coincidence, and this budget follows the auth chain.
    const ONE_CALL_MS = REQUEST_TIMEOUT_MS * MAX_AUTH_CHAIN_FETCHES
    const WORST_CASE_MS = SWEEP_BUDGET_MS + ONE_CALL_MS

    expect(WORST_CASE_MS).toBeGreaterThan(maxDuration * 1_000)
    // The bound is the MAXIMUM of two paths, and this pins which one wins:
    //   admission path:  SWEEP_BUDGET_MS + ONE_CALL_MS                     ← binds
    //   page-gate path:  SWEEP_BUDGET_MS − REQUEST_TIMEOUT_MS + ONE_CALL_MS
    // The second is the smaller number, so on its own it is an UNDER-estimate of
    // this route's worst case — it bounds only a walk that reached its second
    // page, never an order admitted at the last millisecond whose first page is
    // exempt from the gate by R54's first semantic.
    expect(SWEEP_BUDGET_MS - REQUEST_TIMEOUT_MS + ONE_CALL_MS).toBeLessThan(WORST_CASE_MS)
  })

  // R57 — the one part of that sum that could be removed without losing anything:
  // the sweep from this route no longer waits for the gateway delete. R9 has
  // already written the debt, and the retry route plus the next sweep hold it.
  it('does not wait for the gateway delete', async () => {
    await assignments(req())

    expect(h.syncLockerPickups.mock.calls[0]?.[0]?.awaitDelete).toBe(false)
  })
})
