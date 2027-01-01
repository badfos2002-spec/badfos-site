import { describe, it, expect, vi, beforeEach } from 'vitest'

// TICKET-073 §5 — the SECOND deletion site. Fixing only the admin list leaves
// approved quotes being deleted in the night, which is the failure this file
// exists to prevent. The nightly job runs server-side on the Admin SDK, so the
// whole route is stood up against a fake adminDb and the real GET is called:
// asserting that a helper exists proves nothing about what the cron deletes.
//
// The status filter must run INSIDE the delete loop, never as a second
// `.where()` on the query: that needs a Firestore composite index, and without
// one the nightly job throws in production instead of over-deleting. The test
// below therefore also counts the `.where()` calls on the quotes query.

// vi.hoisted, NOT a bare assignment: `import` is hoisted above plain statements,
// so the route module evaluated `process.env.CRON_SECRET` as undefined and every
// request came back 401. The §5 test then PASSED VACUOUSLY — nothing was deleted
// because nothing ran. Only the 200/count/collection controls exposed it.
vi.hoisted(() => {
  process.env.CRON_SECRET = 'test-cron-secret'
})

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000)

type FakeDoc = { id: string; data: () => Record<string, unknown>; ref: { delete: ReturnType<typeof vi.fn> } }
const makeDoc = (id: string, data: Record<string, unknown>): FakeDoc => ({
  id,
  data: () => data,
  ref: { delete: vi.fn(async () => undefined) },
})

const h = vi.hoisted(() => ({
  quoteDocs: [] as unknown[],
  whereCalls: [] as { collection: string; args: unknown[] }[],
  collectionsQueried: [] as string[],
}))

vi.mock('@/lib/firebase-admin', () => {
  const makeQuery = (name: string) => {
    const q: Record<string, unknown> = {}
    q.where = (...args: unknown[]) => {
      h.whereCalls.push({ collection: name, args })
      return q
    }
    q.limit = () => q
    q.get = async () => ({ docs: name === 'quotes' ? h.quoteDocs : [] })
    q.doc = () => ({ get: async () => ({ exists: false, data: () => ({}) }), set: async () => undefined })
    return q
  }
  return {
    adminDb: {
      collection: (name: string) => {
        h.collectionsQueried.push(name)
        return makeQuery(name)
      },
    },
    adminStorage: { bucket: () => ({ getFiles: async () => [[]] }) },
    adminSdkUnavailable: () => null,
  }
})

vi.mock('firebase-admin/firestore', () => ({
  Timestamp: { fromDate: (d: Date) => ({ toDate: () => d, seconds: Math.floor(d.getTime() / 1000) }) },
}))
vi.mock('@/lib/backup', () => ({ runBackup: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/sketch-sweep', () => ({ sweepOldSketches: vi.fn(async () => ({ errors: 0, deleted: 0 })) }))
vi.mock('@/lib/storage-cleanup-run', () => ({
  runClosedOrderCleanup: vi.fn(async () => ({
    eligibleOrders: 0, ordersInBatch: 0, dryRun: false, planned: {}, oversized: [],
    result: { errors: 0, stampErrors: 0 },
  })),
  runStoragePressureRelief: vi.fn(async () => ({ usageBytes: 0, pass: null, alert: null })),
  describeCleanupAbort: vi.fn(() => ({ message: '', documents: [] })),
  CleanupAbort: class CleanupAbort extends Error {},
}))
// The real export is an OBJECT keyed by status, not a number — read from
// lib/storage-cleanup.ts, not from memory. With a number, `.completed` was
// undefined, daysAgo(NaN) threw RangeError: Invalid time value, and the whole
// route died before reaching the quotes block.
vi.mock('@/lib/storage-cleanup', () => ({
  CLOSED_ORDER_MIN_AGE_DAYS: { completed: 30, shipped: 30, cancelled: 30, cart_abandoned: 90 },
  closedOrderMinAgeMs: (status: unknown) =>
    typeof status === 'string' && ['completed', 'shipped', 'cancelled'].includes(status) ? 30 * 86_400_000 : null,
  DELETABLE_PREFIX: 'designs/',
  MAX_DELETIONS_PER_RUN: 2_000,
  SHARE_PROTECT_MS: 30 * 86_400_000,
}))
vi.mock('@/lib/upscale-order', () => ({
  runUpscaleForOrder: vi.fn(async () => ({ created: 0, gaveUp: 0, healed: 0, skipped: 0 })),
  upscaleEntryMillis: () => null,
  UPSCALABLE_STATUSES: ['paid'],
  STUCK_PENDING_MS: 3600000,
}))
vi.mock('@/lib/upscale', () => ({ PIXEL_LIMIT_ERROR: /pixel/ }))
vi.mock('@/lib/usage-tracking', () => ({ recordUsage: vi.fn(async () => undefined) }))
vi.mock('resend', () => ({ Resend: class { emails = { send: vi.fn(async () => ({})) } } }))

import { GET } from '@/app/api/cleanup-old-designs/route'

const call = async () => {
  // nextUrl is required even when the header carries the secret: the handler
  // reads `req.nextUrl.searchParams.get('dryRun')` further down, and a fake
  // request without it throws a TypeError rather than running the cleanup.
  const req = {
    headers: { get: (k: string) => (k === 'authorization' ? `Bearer ${process.env.CRON_SECRET}` : null) },
    nextUrl: { searchParams: new URLSearchParams() },
  }
  return GET(req as unknown as Parameters<typeof GET>[0])
}

let approved: FakeDoc
let sent: FakeDoc
let draft: FakeDoc

beforeEach(() => {
  h.whereCalls.length = 0
  h.collectionsQueried.length = 0
  approved = makeDoc('q-approved-40', { status: 'approved', createdAt: { toDate: () => daysAgo(40) } })
  sent = makeDoc('q-sent-40', { status: 'sent', createdAt: { toDate: () => daysAgo(40) } })
  draft = makeDoc('q-draft-40', { status: 'draft', createdAt: { toDate: () => daysAgo(40) } })
  h.quoteDocs = [approved, sent, draft]
})

describe('nightly cleanup — approved quotes survive the cron', () => {
  it('answers 200 and reports the quotes it deleted', async () => {
    // positive control: a 401 or an early return would make every assertion
    // below pass while the cron never reached the quotes at all.
    const res = await call()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.deletedQuotes).toBe(2)
  })

  it('deletes the 40-day-old sent quote', async () => {
    await call()
    expect(sent.ref.delete).toHaveBeenCalledTimes(1)
  })

  it('deletes the 40-day-old draft quote', async () => {
    await call()
    expect(draft.ref.delete).toHaveBeenCalledTimes(1)
  })

  it('never deletes the 40-day-old APPROVED quote', async () => {
    await call()
    expect(approved.ref.delete).toHaveBeenCalledTimes(0)
  })

  it('keeps every approved quote when the whole batch is approved', async () => {
    const a2 = makeDoc('q-approved-99', { status: 'approved', createdAt: { toDate: () => daysAgo(99) } })
    h.quoteDocs = [approved, a2]
    const res = await call()
    expect((await res.json()).deletedQuotes).toBe(0)
    expect(approved.ref.delete).toHaveBeenCalledTimes(0)
    expect(a2.ref.delete).toHaveBeenCalledTimes(0)
  })

  it('filters inside the loop — the quotes query keeps its single createdAt where()', async () => {
    await call()
    const quoteWheres = h.whereCalls.filter(w => w.collection === 'quotes')
    expect(quoteWheres.length).toBe(1)
    expect(quoteWheres[0].args[0]).toBe('createdAt')
    // a second where() on status would demand a Firestore composite index
    expect(quoteWheres.some(w => w.args[0] === 'status')).toBe(false)
  })

  it('still queries the quotes collection at all', async () => {
    // positive control for the where() count above: zero where() calls on a
    // collection that was never queried would also satisfy «exactly one».
    await call()
    expect(h.collectionsQueried).toContain('quotes')
  })
})
