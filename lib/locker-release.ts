import { FieldValue } from 'firebase-admin/firestore'
import type { Query, QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase-admin'
import { deletePasscode, TTLockError } from '@/lib/ttlock'
import type { LockerPendingDelete, OrderLocker } from '@/lib/types'

/**
 * TICKET-048A — the gateway tail of a code that is going away: delete it at the
 * lock, then settle its debt row. **Lifted to module scope, NOT copied:** renew's
 * step 4 is this same work word for word, and a second hand-written copy is
 * exactly what R23's structural guarantee cannot survive — two `debtPatch` call
 * sites and two `failureReason` domains drift apart silently.
 *
 * The return is deliberately NEUTRAL, so each caller maps it itself: the release
 * to `ReleaseOutcome`, renew to its `oldCode`. `pendingUntil` is not computed
 * here — it is the CALLER's `end`, and only the caller knows whose.
 *
 * Does not throw. Every write inside is swallow-guarded, which is what lets R48
 * detach the whole unit.
 */
export type CodeDeletion =
  /** Gone from the lock. A `reason` here means the delete worked and only our
   *  own bookkeeping write failed (`cleanup_failed`) — the row stands, no live
   *  code does (R62). */
  | { deleted: true; reason?: string }
  /** Still at the lock. `reason` is REQUIRED, never `undefined` (R20). */
  | { deleted: false; reason: string }

export async function deleteCodeAndSettleDebt(input: {
  orderRef: FirebaseFirestore.DocumentReference
  lockId: number
  passcodeId: number
}): Promise<CodeDeletion> {
  try {
    await deletePasscode({ lockId: input.lockId, passcodeId: input.passcodeId })
  } catch (error) {
    const reason = failureReason(error)
    await recordAttempt(input.orderRef, input.passcodeId, reason).catch(() => {})
    return { deleted: false, reason }
  }
  if (await clearDebt(input.orderRef, input.passcodeId)) {
    return { deleted: true }
  }
  // The delete really did succeed. The debt that stands is marked with our own
  // evidence, which is what lets «נסה שוב» clear it without the lock (R29).
  await recordAttempt(input.orderRef, input.passcodeId, CLEANUP_FAILED).catch(() => {})
  return { deleted: true, reason: CLEANUP_FAILED }
}

/**
 * TICKET-046 — the one release path: the admin's «שחרר», the «הושלם» dialog and
 * a detected pickup all come through here.
 *
 * The order of operations is the contract's §4 and is not negotiable, because it
 * is what buys the invariant the whole feature rests on:
 *
 *   A released locker whose code may still be live ALWAYS carries a debt.
 *
 * So the debt is written pessimistically, in the very transaction that frees the
 * locker (R9), and a successful delete only removes it again. Recording the debt
 * afterwards — the obvious order — is fail-open at the one point that must be
 * fail-safe: this function never throws for the delete, so a failed debt write or
 * a process that died between the two transactions would leave a locker the admin
 * shows as free while the previous customer's code still opens it.
 *
 * The delete itself runs OUTSIDE any transaction: it is a 15-second gateway call
 * that must never hold document locks, and the Firestore libraries retry a
 * contended transaction body on their own.
 */

/** §4 step 3 — a pure Firestore write, so it is worth retrying inside the call. */
export const CLEANUP_ATTEMPTS = 3

/** The reason stored on the debt until an attempt has actually failed (§4 step 5). */
export const NOT_YET_TRIED = 'delete_pending'

/**
 * R29 — our OWN record that the code is gone from the lock and only the
 * bookkeeping write failed. «נסה שוב» clears a debt carrying this without calling
 * the lock: R6 forbids inventing a meaning for an undocumented errcode, and says
 * nothing about evidence we wrote ourselves. Without it the owner would wait for
 * the code's `end` on a locker whose code was already deleted.
 */
export const CLEANUP_FAILED = 'cleanup_failed'

/**
 * R28 — how many debtors one lock's query reads. Nothing writes to an order when
 * its debt merely lapses, so its id keeps matching forever; with seven more locks
 * coming and a «בינוני» gateway signal, a smaller cap would stop being a guard and
 * become a promise to miss the blocking debt behind lapsed ones. clearExpiredDebts
 * is what keeps the set small enough for this cap to hold.
 *
 * R36 — exported because assign must be able to RECOGNISE a full page. Firestore
 * cannot sort by a field inside an array element, so a lock owing more live debts
 * than one page holds could leave the blocking one off the page; a full page
 * therefore counts as blocked there, rather than resting the invariant on a page
 * size.
 */
export const MAX_DEBTORS = 20

/**
 * TICKET-046D / R62b — how many debtor DOCUMENTS the LOCKERS PAGE reads, across
 * every lock at once. Documents, not rows: one order can owe on several locks and
 * carry several debts.
 *
 * Deliberately not `MAX_DEBTORS`: that 20 is justified, in its own comment above,
 * as one lock's query for the BLOCKING decision, and it assumes pruning keeps the
 * set small. Neither holds here. This query spans eight locks, and
 * `clearExpiredDebts` runs event-driven and per-lock, so it cannot keep a
 * collection-wide set clean — lapsed-but-uncleared debts are what crowds the cap.
 * (An order that cleared its last debt does NOT crowd it: `debtPatch` writes `[]`,
 * and per R62b an empty array contains nothing, so it drops out of an
 * `array-contains-any` query by itself. That was the reason for choosing it.)
 *
 * Reusing the 20 would have imported a reason that does not apply and pushed a
 * LIVE debt off the page behind lapsed ones — the amber line missing on the very
 * card the owner is deciding on. A full page lights `sync_failed`, whose Hebrew
 * already says the list may be out of date (the route checks
 * `debtors.docs.length === MAX_DEBT_ROWS`).
 */
export const MAX_DEBT_ROWS = 200

export type ReleaseOutcome = {
  released: boolean
  codeDeleted: boolean
  /** errcode או טוקן הכישלון, כשהמחיקה נכשלה */
  reason?: string
  /** ms epoch שעד אליו הקוד הישן עדיין פותח, כשנרשם חוב */
  pendingUntil?: number
}

/**
 * The failure token that reaches both the debt and the answer: TTLock's own
 * errcode when it gave one, and a single flat token for everything else (a dead
 * socket, a missing env, a non-Error throw).
 *
 * R6 — NO errcode is read as "already deleted". The value is undocumented, and
 * inventing one risks reading a real failure as success and leaving a live code
 * on a re-let locker. The accepted cost is in the contract: a passcode already
 * gone at the lock can hold a debt until the code's `end`.
 */
function failureReason(error: unknown): string {
  if (error instanceof TTLockError) {
    // R39 — the reason on a debt is never a bare number that a later reader
    // could take for a success code or a healthy HTTP status. Two sites in
    // lib/ttlock.ts produce exactly that: errcode 0, which is TTLock's own
    // "succeeded" and is thrown on purpose for the failures WE detect (a timeout,
    // a missing envelope per R21); and `non_json_response`, where `unwrap` puts
    // the HTTP STATUS in the errcode slot and does NOT condition on it — "a CDN
    // challenge page or an empty 200", i.e. a dead API, stored as '200'. In both
    // the errmsg is already a token. `HTTP <status>` is left as its number,
    // because there the number really is the status.
    const misleading = error.errcode === 0 || error.errmsg === 'non_json_response'
    return misleading ? error.errmsg : String(error.errcode)
  }
  // The one Error whose message is a token by design, and the only way the owner
  // learns the env is missing: the release itself succeeded, so nothing else
  // would say it.
  if (error instanceof Error && error.message === 'ttlock_not_configured') {
    return error.message
  }
  return 'ttlock_delete_failed'
}

export function debtsOf(data: FirebaseFirestore.DocumentData | undefined): LockerPendingDelete[] {
  const debts = data?.lockerPendingDeletes
  return Array.isArray(debts) ? (debts as LockerPendingDelete[]) : []
}

/** The two arrays are always written together, in one patch — R3. */
export function debtPatch(debts: LockerPendingDelete[]): Record<string, unknown> {
  return { lockerPendingDeletes: debts, lockerPendingLockIds: debts.map((d) => d.lockId) }
}

/**
 * §4 step 3 — clears one debt, by passcodeId. Three attempts, then it gives up
 * silently: the debt standing is the accepted cost of R9 and the owner has
 * «נסה שוב למחוק». Matching on passcodeId and not on lockId is what stops it
 * clearing a code that was never deleted.
 */
async function clearDebt(
  orderRef: FirebaseFirestore.DocumentReference,
  passcodeId: number
): Promise<boolean> {
  for (let attempt = 1; attempt <= CLEANUP_ATTEMPTS; attempt++) {
    try {
      await adminDb.runTransaction(async (t) => {
        const fresh = await t.get(orderRef)
        const debts = debtsOf(fresh.data())
        const left = debts.filter((d) => d.passcodeId !== passcodeId)
        if (left.length === debts.length) return
        t.update(orderRef, debtPatch(left))
      })
      return true
    } catch {
      // Nothing is logged: a Firestore message can carry document data.
    }
  }
  return false
}

/**
 * §4 step 5 — the real errcode replaces `delete_pending` on a debt that already
 * exists. Best-effort by design: the debt's EXISTENCE no longer depends on this
 * write (R9), and the errcode is the evidence that tells us whether deleteType=2
 * works on this lock at all (R7).
 */
async function recordAttempt(
  orderRef: FirebaseFirestore.DocumentReference,
  passcodeId: number,
  reason: string
) {
  await adminDb.runTransaction(async (t) => {
    const fresh = await t.get(orderRef)
    const debts = debtsOf(fresh.data())
    if (!debts.some((d) => d.passcodeId === passcodeId)) return
    // Through debtPatch, so that R23's invariant is structural: no write of the
    // debts array ever leaves the parallel id list behind.
    t.update(
      orderRef,
      debtPatch(
        debts.map((d) =>
          d.passcodeId === passcodeId ? { ...d, lastTriedAt: Date.now(), reason } : d
        )
      )
    )
  })
}

/** TICKET-046 — משחרר את ההזמנה ואז מנסה למחוק את הקוד מהמנעול. לא זורק. */
export async function releaseLocker(input: {
  orderId: string
  by: 'admin' | 'pickup'
  /** ms epoch מתוך הרשומה, כששחרור אוטומטי */
  pickedUpAt?: number
  /** ראיה חיובית שהקוד כבר נוצל — אז מדלגים על המחיקה (R5) */
  codeAlreadyUsed?: boolean
  /**
   * R48 — ברירת המחדל היא להמתין למחיקת הגייטוויי. `false` מנתק **רק את זנב
   * הגייטוויי**: טרנזקציית השחרור עדיין נבדקת ומוחזרת (R16 מפיץ את כישלונה,
   * וההכרעה על התפוסה תלויה בתוצאה שלה), ומה שרץ בלי המתנה הוא המחיקה
   * וכתיבות הסימון שאחריה — כולן כבר בטוחות-מזריקה. הקורא שצריך את זה הוא
   * `assign`: ארבע קריאות ענן טוריות בנות 15 שניות לא נכנסות בבקשה אחת.
   * התשובה אז היא «שוחרר, לא נמחק, חוב עומד» — מצב הדברים באותו רגע.
   */
  awaitDelete?: boolean
}): Promise<ReleaseOutcome> {
  const orderRef = adminDb.collection('orders').doc(input.orderId)
  const snap = await orderRef.get()
  const held = snap.data()?.locker as OrderLocker | undefined
  if (!snap.exists || !held) {
    return { released: false, codeDeleted: false }
  }

  const now = Date.now()
  // R14 — the caller's claim is checked against the STORED type, never trusted.
  // A period code that was used goes on opening the lock until `end`; only a
  // one-time code is spent by being used.
  const spent = input.codeAlreadyUsed === true && held.type === 'one_time'
  // R40 — `end` is the source of truth (R12). A code whose window has passed
  // opens nothing: no debt to record, nothing to delete, and no pendingUntil to
  // show. The boundary is `<=`, exactly where blockingPendingDelete stops
  // blocking, so the two can never disagree about the same debt. Checked before
  // `spent` because the clock does not depend on what the caller claims.
  const expired = held.end <= now
  const settled = expired || spent

  // R16 — a Firestore failure HERE propagates and the route answers 500. Saying
  // `released: false` would tell the owner the order never held a locker, which
  // is a lie about the one fact they are looking at.
  const released = await adminDb.runTransaction(async (t) => {
    const fresh = await t.get(orderRef)
    const current = fresh.data()?.locker as OrderLocker | undefined
    // The locker was released and re-let while this call was in flight, so the
    // passcode we were about to delete is another customer's live code.
    if (!current || current.passcodeId !== held.passcodeId) {
      return null
    }
    const patch: Record<string, unknown> = {
      // Deleting the whole field is what frees the locker: the occupancy check
      // in assign looks for a locker.lockId.
      locker: FieldValue.delete(),
      lockerReleasedAt: now,
      releasedBy: input.by,
    }
    if (input.by === 'pickup' && typeof input.pickedUpAt === 'number') {
      patch.pickedUpAt = input.pickedUpAt
    }
    // The order's status is never touched (§4) — the owner moves it to «הושלם».
    if (!settled) {
      Object.assign(
        patch,
        debtPatch([
          ...debtsOf(fresh.data()),
          {
            lockId: current.lockId,
            number: current.number,
            passcodeId: current.passcodeId,
            code: current.code,
            end: current.end,
            lastTriedAt: now,
            reason: NOT_YET_TRIED,
          },
        ])
      )
    }
    t.update(orderRef, patch)
    return current
  })

  if (!released) {
    return { released: false, codeDeleted: false }
  }
  // R5 + R15 + R40 — a code that is spent or lapsed opens nothing, so there is no
  // debt, no delete and NO pendingUntil: that field, not `codeDeleted`, is what
  // tells the UI a live code still opens this locker.
  if (settled) {
    return {
      released: true,
      codeDeleted: false,
      reason: expired ? 'code_expired' : 'code_already_used',
    }
  }

  // The gateway tail, as one unit — so R48 detaches exactly this much and nothing
  // more. The unit itself is `deleteCodeAndSettleDebt` at module scope (048A);
  // what stays here is only the mapping to ReleaseOutcome, unchanged.
  const finishDelete = async (): Promise<ReleaseOutcome> => {
    const gone = await deleteCodeAndSettleDebt({
      orderRef,
      lockId: released.lockId,
      passcodeId: released.passcodeId,
    })
    if (!gone.deleted) {
      return { released: true, codeDeleted: false, reason: gone.reason, pendingUntil: released.end }
    }
    // §4 step 4 — the delete really did succeed, so there is no pendingUntil: no
    // live code opens this locker (R15).
    return { released: true, codeDeleted: true, ...(gone.reason ? { reason: gone.reason } : {}) }
  }

  if (input.awaitDelete === false) {
    // Deliberately not awaited (R48). The `.catch` is a guard against an
    // unhandled rejection inside a serverless request, not error handling: the
    // tail's own writes are already guarded, and nothing downstream may assume
    // it finished. The debt was written by the transaction above (R9), so the
    // locker blocks correctly whether or not the delete ever runs.
    void finishDelete().catch(() => {})
    return {
      released: true,
      codeDeleted: false,
      reason: NOT_YET_TRIED,
      pendingUntil: released.end,
    }
  }
  return await finishDelete()
}

/**
 * TICKET-046 — ניסיון חוזר למחוק קוד שנשאר חוב על המנעול. לא זורק.
 *
 * R29 — three different situations reach this button and they are not the same
 * work. A gateway call is spent only on a code that can still open the lock:
 *  1. a lapsed debt (`end` passed) is cleared locally — it opens nothing (R12),
 *     so deleting it at the lock buys nothing and only risks R6's dead end;
 *  2. a `cleanup_failed` debt is cleared locally — that is our own record that
 *     the code is already gone from the lock;
 *  3. the one live blocking debt gets the call, chosen by blockingPendingDelete
 *     itself so that "which debt matters" has exactly one definition here.
 */
export async function retryPendingDelete(input: {
  orderId: string
  lockId: number
}): Promise<{ cleared: boolean; reason?: string }> {
  const orderRef = adminDb.collection('orders').doc(input.orderId)
  const now = Date.now()

  const settled = debtsOf((await orderRef.get()).data()).filter(
    (d) => d.lockId === input.lockId && (d.end <= now || d.reason === CLEANUP_FAILED)
  )
  for (const debt of settled) {
    await clearDebt(orderRef, debt.passcodeId)
  }

  // Re-read: the sweep above rewrote the array, and the block must be decided on
  // what is actually stored now. The choice goes through blockingPendingDelete
  // itself and is never re-derived here (R41): R29 promised ONE definition of
  // "which debt matters", and two definitions that agree today are not that.
  const fresh = await orderRef.get()
  const blocking = blockingPendingDelete(
    // A DocumentSnapshot of a document that exists carries everything the pure
    // function reads; it differs from a QueryDocumentSnapshot only in that
    // data() is declared optional.
    [fresh as FirebaseFirestore.QueryDocumentSnapshot],
    input.lockId,
    now
  )?.pending
  // Nothing blocks any more — somebody else got there first, or everything on
  // this lock was settled above. The card refreshes as free, which is the truth.
  if (!blocking) {
    return { cleared: true }
  }

  try {
    await deletePasscode({ lockId: blocking.lockId, passcodeId: blocking.passcodeId })
  } catch (error) {
    const reason = failureReason(error)
    // R39 + R41 — the errcode is the evidence about deleteType=2, and this is the
    // path whose whole job is to try again. Best-effort: the debt already exists.
    await recordAttempt(orderRef, blocking.passcodeId, reason).catch(() => {})
    return { cleared: false, reason }
  }
  if (await clearDebt(orderRef, blocking.passcodeId)) {
    return { cleared: true }
  }
  // The code IS gone from the lock and only the bookkeeping failed. Marking it
  // says so, which is what lets the next press clear the debt without spending a
  // gateway call on a code that no longer exists (R29 case 2, R41).
  await recordAttempt(orderRef, blocking.passcodeId, CLEANUP_FAILED).catch(() => {})
  return { cleared: false, reason: CLEANUP_FAILED }
}

/**
 * TICKET-046 — גוזם את החובות שפגו מההזמנות שחייבות על המנעול הזה (R28). לא זורק.
 *
 * Event-driven and bounded: assign and the retry route call it, nothing schedules
 * it. A lapsed debt already stops blocking by itself (§3.2), so this changes no
 * decision — it keeps `lockerPendingLockIds` from matching an order forever, which
 * is what would eventually push the blocking debt past the query's cap.
 * Every lapsed entry on a document it had to read anyway is pruned, not only the
 * ones for this lock: it is the same single write.
 */
export async function clearExpiredDebts(lockId: number): Promise<{ cleared: number }> {
  const now = Date.now()
  let cleared = 0
  let debtors
  try {
    debtors = await pendingDebtQuery(lockId).get()
  } catch {
    // R42 — assign calls this, and an assignment that could go ahead on what is
    // already stored must not fail because the pruning could not run. A pruning
    // that did not happen changes no decision: a lapsed debt blocks nothing.
    return { cleared: 0 }
  }
  for (const doc of debtors.docs) {
    try {
      cleared += await adminDb.runTransaction(async (t) => {
        const fresh = await t.get(doc.ref)
        const debts = debtsOf(fresh.data())
        const left = debts.filter((d) => d.end > now)
        if (left.length === debts.length) return 0
        t.update(doc.ref, debtPatch(left))
        return debts.length - left.length
      })
    } catch {
      // A pruning that failed changes nothing: the lapsed debt blocks nothing
      // already, and the next assign on this lock tries again.
    }
  }
  return { cleared }
}

/** TICKET-046 — ההזמנות שחייבות קוד על המנעול הזה (array-contains, ראו R3). */
export function pendingDebtQuery(lockId: number): Query {
  // Firestore cannot query a sub-field of an array element, so "who owes a code
  // on this lock" is only askable through the parallel list of plain numbers.
  return adminDb
    .collection('orders')
    .where('lockerPendingLockIds', 'array-contains', lockId)
    .limit(MAX_DEBTORS)
}

/**
 * TICKET-046 — החוב החוסם מתוך תוצאות pendingDebtQuery, או null.
 * פונקציה טהורה בכוונה: גם הבדיקה המוקדמת וגם זו שבתוך הטרנזקציה חייבות
 * להכריע «חסום?» באותו קוד בדיוק, אחרת הן יכולות לא להסכים.
 */
export function blockingPendingDelete(
  docs: QueryDocumentSnapshot[],
  lockId: number,
  now: number
): { pending: LockerPendingDelete; orderNumber?: number } | null {
  let blocking: { pending: LockerPendingDelete; orderNumber?: number } | null = null
  for (const doc of docs) {
    const data = doc.data() as { orderNumber?: number } | undefined
    for (const pending of debtsOf(data)) {
      // Past `end` the code no longer opens the lock, so the block lifts by
      // itself even before anybody clears the entry.
      if (pending.lockId !== lockId || pending.end <= now) continue
      if (!blocking || pending.end > blocking.pending.end) {
        blocking = { pending, orderNumber: data?.orderNumber }
      }
    }
  }
  return blocking
}
