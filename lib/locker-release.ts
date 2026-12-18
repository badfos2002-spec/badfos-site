import { FieldValue } from 'firebase-admin/firestore'
import type { Query, QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase-admin'
import { deletePasscode, TTLockError } from '@/lib/ttlock'
import type { LockerPendingDelete, OrderLocker } from '@/lib/types'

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
const CLEANUP_ATTEMPTS = 3

/** The reason stored on the debt until an attempt has actually failed (§4 step 5). */
const NOT_YET_TRIED = 'delete_pending'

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
  return error instanceof TTLockError ? String(error.errcode) : 'ttlock_delete_failed'
}

function debtsOf(data: FirebaseFirestore.DocumentData | undefined): LockerPendingDelete[] {
  const debts = data?.lockerPendingDeletes
  return Array.isArray(debts) ? (debts as LockerPendingDelete[]) : []
}

/** The two arrays are always written together, in one patch — R3. */
function debtPatch(debts: LockerPendingDelete[]): Record<string, unknown> {
  return { lockerPendingDeletes: debts, lockerPendingLockIds: debts.map((d) => d.lockId) }
}

/**
 * §4 step 3 — clears one debt, by passcodeId. Three attempts, then it gives up
 * silently: the debt standing is the accepted cost of R9 and the owner has
 * «נסה שוב למחוק». Matching on passcodeId and not on lockId is what stops it
 * clearing a code that was never deleted.
 */
async function clearDebt(orderRef: FirebaseFirestore.DocumentReference, passcodeId: number) {
  for (let attempt = 1; attempt <= CLEANUP_ATTEMPTS; attempt++) {
    try {
      await adminDb.runTransaction(async (t) => {
        const fresh = await t.get(orderRef)
        const debts = debtsOf(fresh.data())
        const left = debts.filter((d) => d.passcodeId !== passcodeId)
        if (left.length === debts.length) return
        t.update(orderRef, debtPatch(left))
      })
      return
    } catch {
      // Nothing is logged: a Firestore message can carry document data.
    }
  }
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
}): Promise<ReleaseOutcome> {
  const orderRef = adminDb.collection('orders').doc(input.orderId)
  const snap = await orderRef.get()
  const held = snap.data()?.locker as OrderLocker | undefined
  if (!snap.exists || !held) {
    return { released: false, codeDeleted: false }
  }

  // R14 — the caller's claim is checked against the STORED type, never trusted.
  // A period code that was used goes on opening the lock until `end`; only a
  // one-time code is spent by being used.
  const spent = input.codeAlreadyUsed === true && held.type === 'one_time'
  const now = Date.now()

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
    if (!spent) {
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
  // R5 + R15 — a spent one-time code opens nothing, so there is no debt, no
  // delete and NO pendingUntil: that field, not `codeDeleted`, is what tells the
  // UI a live code still opens this locker.
  if (spent) {
    return { released: true, codeDeleted: false, reason: 'code_already_used' }
  }

  try {
    await deletePasscode({ lockId: released.lockId, passcodeId: released.passcodeId })
  } catch (error) {
    const reason = failureReason(error)
    await recordAttempt(orderRef, released.passcodeId, reason).catch(() => {})
    return { released: true, codeDeleted: false, reason, pendingUntil: released.end }
  }
  await clearDebt(orderRef, released.passcodeId)
  return { released: true, codeDeleted: true }
}

/** TICKET-046 — ניסיון חוזר למחוק קוד שנשאר חוב על המנעול. לא זורק. */
export async function retryPendingDelete(input: {
  orderId: string
  lockId: number
}): Promise<{ cleared: boolean; reason?: string }> {
  const orderRef = adminDb.collection('orders').doc(input.orderId)
  const snap = await orderRef.get()
  const pending = debtsOf(snap.data()).find((d) => d.lockId === input.lockId)
  if (!pending) {
    return { cleared: false, reason: 'no_pending_delete' }
  }
  try {
    await deletePasscode({ lockId: pending.lockId, passcodeId: pending.passcodeId })
  } catch (error) {
    return { cleared: false, reason: failureReason(error) }
  }
  await clearDebt(orderRef, pending.passcodeId)
  return { cleared: true }
}

/** TICKET-046 — ההזמנות שחייבות קוד על המנעול הזה (array-contains, ראו R3). */
export function pendingDebtQuery(lockId: number): Query {
  // Firestore cannot query a sub-field of an array element, so "who owes a code
  // on this lock" is only askable through the parallel list of plain numbers.
  return adminDb.collection('orders').where('lockerPendingLockIds', 'array-contains', lockId)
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
