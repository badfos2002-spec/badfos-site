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

/**
 * The passcodeId the response must never carry. Its SHAPE is the point: at 14
 * digits it is longer than any number the response can hold — `end` is a
 * 13-digit timestamp — so it cannot appear inside one, by construction rather
 * than by luck.
 *
 * It replaces `777`, which could and did: `end` is derived from the clock, and
 * a scan for three digits across a 13-digit timestamp hit on ~0.8% of
 * millisecond-precision clocks, roughly one run in 120. That is the whole bug —
 * the claim was right and its SHAPE was wrong.
 */
const LEAKABLE_PASSCODE_ID = 90_909_090_909_090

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

/**
 * TICKET-048B — an order that HOLDS a locker. This file had no such fixture: every
 * fixture here is a debtor with no `locker` field, and `expect(body.assignments)
 * .toEqual([])` was the only mention of the rows — so the row surface was asserted
 * nowhere, and adding a field to it reddened nothing.
 *
 * It carries `code` and `passcodeId` **in the document on purpose**: without them
 * their absence from the response proves nothing. `end` differs from `start` and
 * from `assignedAt` so that answering the wrong field goes red instead of matching
 * by coincidence.
 */
function holder(lockId: number) {
  return {
    orderNumber: 1601,
    customer: { firstName: 'דנה', lastName: 'לוי' },
    locker: {
      lockId,
      number: 1,
      // R34 — synthetic, and here precisely BECAUSE it must not reach the response.
      code: '14418730',
      passcodeId: LEAKABLE_PASSCODE_ID,
      type: 'period',
      start: NOW - 7_200_000,
      end: NOW + 5_400_000,
      assignedAt: NOW - 3_600_000,
    },
  }
}

/** One order owing a code on TWO locks — the shape that makes a list a list. */
function debtorOnBoth() {
  return {
    orderNumber: 1603,
    customer: { firstName: 'דנה', lastName: 'לוי' },
    lockerPendingDeletes: [
      { lockId: LOCK_A, number: 1, passcodeId: 777, code: '14418730', end: NOW + 3_600_000, lastTriedAt: NOW, reason: 'ttlock_delete_failed' },
      { lockId: LOCK_B, number: 2, passcodeId: 778, code: '26630011', end: NOW + 7_200_000, lastTriedAt: NOW, reason: 'cleanup_failed' },
    ],
    lockerPendingLockIds: [LOCK_A, LOCK_B],
  }
}

/** Every key in the response tree, at any depth — a row, a nested object, anything. */
function keysDeep(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, found)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      found.push(key)
      keysDeep(nested, found)
    }
  }
  return found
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

/** Make the debt read throw, with a message of our choosing. */
function debtReadThrows(message: string) {
  const real = h.fake.db.collection.bind(h.fake.db)
  h.fake.db.collection = ((name: string) => {
    const col = real(name)
    return {
      ...col,
      where: (field: string, op: string, value: unknown) => {
        if (field === 'lockerPendingLockIds') throw new Error(message)
        return col.where(field, op, value)
      },
    }
  }) as typeof h.fake.db.collection
}

describe('GET assignments — what reaches the log when it breaks (R34)', () => {
  // A thrown message is not ours: TTLock and Firestore write it, and it can carry
  // document data or a code. Nothing in the language stops `error.message` being
  // added to a console.error during a late-night debug, so these two cases are the
  // only thing standing between that edit and a code in the server log.
  // R34 — the code below is synthetic, and it is here precisely BECAUSE it must
  // never appear in the asserted output.
  const FORGED = 'TTLock 0 records, passcode 14418730 for lock 532323'

  it('logs the error NAME only when the debt read throws, and still fails closed', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })
    debtReadThrows(FORGED)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await assignments(req(String(LOCK_A)))

    // A 200 without `pendingDeletes` would be the worst answer available: the screen
    // would draw a locker with no warning on it and look exactly like a healthy one.
    expect(res.status).toBe(500)
    const logged = spy.mock.calls.flat().join(' ')
    expect(logged).not.toContain('14418730')
    expect(logged).toContain('Error')
    spy.mockRestore()
  })

  it('logs the error NAME only when the sweep throws, and answers from storage', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })
    h.syncLockerPickups.mockRejectedValue(new Error(FORGED))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.syncWarning).toBe('sync_failed')
    expect(spy.mock.calls.flat().join(' ')).not.toContain('14418730')
    spy.mockRestore()
  })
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

  it('parses a LIST of locks and answers every one of them', async () => {
    // F4 — every other case here sends one lockId, which leaves three mutations
    // invisible: `.slice(0, 1)` for the 30-cap, `split(';')` for the separator, and
    // dropping the `asked` filter. A list that must come back whole closes all three.
    h.fake = createFakeOrdersDb({ orders: { o1: debtorOnBoth() } })

    const body = await (await assignments(req(`${LOCK_A},${LOCK_B}`))).json()

    expect(body.pendingDeletes).toHaveLength(2)
    expect(body.pendingDeletes.map((d: { lockId: number }) => d.lockId).sort()).toEqual(
      [LOCK_A, LOCK_B].sort()
    )
  })

  it('answers ONLY the lock asked about, even when the document owes on another', async () => {
    // The sibling of the case above, and the one that fails if `asked.includes` goes:
    // the document MATCHES the query through LOCK_B, so its rows are in hand and
    // only the filter keeps LOCK_B's row off the answer. The earlier
    // «answers only the ones asked about» case proves this against a document the
    // query never matched at all, which is a weaker claim.
    h.fake = createFakeOrdersDb({ orders: { o1: debtorOnBoth() } })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.pendingDeletes).toEqual([
      { lockId: LOCK_A, end: NOW + 3_600_000, reason: 'ttlock_delete_failed', orderId: 'o1' },
    ])
  })

  it('is absent, not [], when nothing is owed (R20)', async () => {
    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(Object.keys(body)).not.toContain('pendingDeletes')
    expect(body.assignments).toEqual([])
  })

  it('the holder row carries `end`, and still no code and no passcodeId (TICKET-048B)', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: holder(LOCK_A) } })

    const res = await assignments(req(String(LOCK_A)))
    const body = await res.json()

    // `toEqual` and not `toMatchObject`: the lockers page cannot tell «הקוד פג» from
    // «no information» without `end`, and a UI suite cannot catch its absence at all
    // — it mocks `adminFetch`, so a field nobody writes looks exactly like a field
    // written correctly (R68). This is the only layer that can testify to it.
    expect(body.assignments).toEqual([
      {
        lockId: LOCK_A,
        number: 1,
        orderId: 'o1',
        orderNumber: 1601,
        customerName: 'דנה לוי',
        end: NOW + 5_400_000,
      },
    ])
  })

  it('and the holder row leaks neither the code nor the passcodeId (§4)', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: holder(LOCK_A) } })

    const text = await (await assignments(req(String(LOCK_A)))).text()

    // The value scan is the BROAD claim and it does not move: it catches the secret
    // in ANY shape — under a different key, concatenated into a message, embedded in
    // a string. Narrowing it to the fields we happen to know about today would trade
    // a false positive for a false negative, which in a leak test is the worse half
    // of the trade. What changed is the needle, not the reach: see
    // LEAKABLE_PASSCODE_ID. `'14418730'` stays as it is — eight digits never collided.
    expect(text).not.toContain('14418730')
    expect(text).not.toContain(String(LEAKABLE_PASSCODE_ID))

    // A SECOND and independent claim, not a replacement for the first. It catches
    // what the value scan cannot: a real passcodeId under the right key, whose digits
    // differ from this fixture's. The two fail on different leaks; the price is a line.
    const keys = keysDeep(JSON.parse(text))
    expect(keys).not.toContain('code')
    expect(keys).not.toContain('passcodeId')
  })

  it('a holder that also owes on the SAME lock appears in both lists (TICKET-048B)', async () => {
    // Green by design, and declared as such: it is the killer for the comment at
    // route:102-104, which said a locker owing a code is «by definition NOT in
    // assignments». True until 048A — releaseLocker deleted `locker` in the same
    // patch that wrote the debt — and false since renew, which writes a live debt on
    // the very lock the order keeps.
    h.fake = createFakeOrdersDb({
      orders: {
        o1: { ...holder(LOCK_A), ...debtor(LOCK_A) },
      },
    })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.assignments).toHaveLength(1)
    expect(body.pendingDeletes).toHaveLength(1)
    expect(body.assignments[0].lockId).toBe(LOCK_A)
    expect(body.pendingDeletes[0].lockId).toBe(LOCK_A)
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
    // A full page is a read that hit its ceiling: debts beyond it were never read,
    // so the list on screen may be short and must say so (R36, ticket line 49).
    // Silent truncation here is the one failure the screen cannot show, because a
    // page missing its amber line looks exactly like a page with nothing to warn about.
    expect(body.syncWarning).toBe('sync_failed')
  })

  it('warns on nothing when the read came back below its ceiling', async () => {
    const orders: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < MAX_DEBT_ROWS - 1; i++) orders[`o${i}`] = debtor(LOCK_A)
    h.fake = createFakeOrdersDb({ orders })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.pendingDeletes).toHaveLength(MAX_DEBT_ROWS - 1)
    expect(Object.keys(body)).not.toContain('syncWarning')
  })

  it('keys the warning on the READ, not on the rows that survived filtering', async () => {
    // The ceiling is reached by documents; `end > now` and `asked` then cut the rows
    // down. Keying on the surviving rows would report "all well" precisely when
    // debtors went unread — the same class as reading a written number instead of
    // the acceptance condition.
    const orders: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < MAX_DEBT_ROWS; i++) {
      orders[`o${i}`] = debtor(LOCK_A, 'ttlock_delete_failed', NOW - 1)
    }
    h.fake = createFakeOrdersDb({ orders })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(Object.keys(body)).not.toContain('pendingDeletes')
    expect(body.syncWarning).toBe('sync_failed')
  })

  it('outranks the sweep\'s sync_partial — an unreadable debt list beats a partial history', async () => {
    const orders: Record<string, Record<string, unknown>> = {}
    for (let i = 0; i < MAX_DEBT_ROWS; i++) orders[`o${i}`] = debtor(LOCK_A)
    h.fake = createFakeOrdersDb({ orders })
    h.syncLockerPickups.mockResolvedValue({ checked: 1, released: 0, failed: 0, partial: 1, unreadable: 0 })

    const body = await (await assignments(req(String(LOCK_A)))).json()

    expect(body.syncWarning).toBe('sync_failed')
  })

  it('asks about more locks than Firestore allows, and says the list may be short (R69)', async () => {
    // R63 built a wall in the fake at 31 values. A silent `.slice(0, 30)` in the
    // route would arrange for that wall never to be reached from production — a
    // guard that disables the thing it guards. 8 locks today is exactly when R63
    // says to decide, not after someone adds locks and finds out in production.
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })
    const many = [LOCK_A, ...Array.from({ length: 30 }, (_, i) => 900_000 + i)]

    const res = await assignments(req(many.join(',')))
    const body = await res.json()

    expect(body.syncWarning).toBe('sync_failed')
    // R69(d) — BOTH must hold, and the 200 is what proves the second: the fake
    // throws on 31 values exactly as Firestore does, so a 500 here would mean the
    // request went out illegal. A truncated query DID go out, and it answered.
    expect(res.status).toBe(200)
    expect(body.pendingDeletes).toEqual([
      { lockId: LOCK_A, end: NOW + 3_600_000, reason: 'ttlock_delete_failed', orderId: 'o1' },
    ])
  })

  it('stays silent at exactly the Firestore limit', async () => {
    h.fake = createFakeOrdersDb({ orders: { o1: debtor(LOCK_A) } })
    const exactly30 = [LOCK_A, ...Array.from({ length: 29 }, (_, i) => 900_000 + i)]

    const body = await (await assignments(req(exactly30.join(',')))).json()

    expect(Object.keys(body)).not.toContain('syncWarning')
    expect(body.pendingDeletes).toHaveLength(1)
  })
})
