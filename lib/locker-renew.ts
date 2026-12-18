import type { DocumentSnapshot, QuerySnapshot } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase-admin'
import { createPasscode, TTLockError, type PasscodeType, type Passcode } from '@/lib/ttlock'
import {
  blockingPendingDelete,
  clearExpiredDebts,
  debtPatch,
  debtsOf,
  deleteCodeAndSettleDebt,
  pendingDebtQuery,
  MAX_DEBTORS,
  NOT_YET_TRIED,
} from '@/lib/locker-release'
import { notifyLockerCustomer } from '@/lib/locker-notify'
import type { LockerNotify, OrderLocker } from '@/lib/types'

/**
 * TICKET-048A — «קוד חדש» לאותו מנעול: יוצרים חדש, הישן הופך לחוב מחיקה באותה
 * כתיבה, אחר כך הלקוח מקבל את החדש, ורק אז הישן נמחק בגייטוויי.
 *
 * `bad_params` נמצא בטיפוס כי הוא חלק מהמשטח המוכתב, **אך לעולם אינו מוחזר
 * מכאן**: פרמטר פסול נחסם בראוט לפני כל קריאת Firestore.
 */
export type RenewError =
  | 'bad_params'
  | 'order_not_found'
  | 'order_has_no_locker'
  | 'passcode_mismatch'
  | 'locker_code_pending'
  | 'locker_code_pending_unverified'
  | 'create_failed'

export type RenewOutcome =
  | {
      ok: true
      locker: OrderLocker
      notify?: LockerNotify
      /**
       * deleted: נמחק בגייטוויי · lapsed: פג, לא נקראה מחיקה, שורת חוב נכתבה ·
       * pending: החוב עומד — או שהמחיקה נכשלה, או שהיא הצליחה והניקוי נכשל
       * (`cleanup_failed`).
       */
      oldCode: 'deleted' | 'lapsed' | 'pending'
      reason?: string
    }
  | { ok: false; error: RenewError }

/**
 * הלוקר שההזמנה מחזיקה, או טוקן סירוב. **נקרא פעמיים בכוונה** — בבדיקה
 * המוקדמת ושוב בתוך הטרנזקציה — כי המצב משתנה בזמן שהגייטוויי עונה, ושתיהן
 * חייבות להכריע באותו קוד בדיוק.
 *
 * §6 — `lockId` שאינו מספר נחשב «אין לוקר»: זה בדיוק הזומבי, מסמך שבו `locker`
 * נושא רק `notify` ולכן אמיתי לכל תנאי אבל בלתי-נראה לשאילתת התפוסה.
 */
function heldLockerOrRefusal(
  order: DocumentSnapshot,
  expectedPasscodeId: number
): OrderLocker | RenewError {
  if (!order.exists) {
    return 'order_not_found'
  }
  const data = order.data() as { locker?: OrderLocker } | undefined
  const locker = data?.locker
  if (!locker || typeof locker.lockId !== 'number' || typeof locker.passcodeId !== 'number') {
    return 'order_has_no_locker'
  }
  // §6 על המסך: «החלף את הקוד שהמנהל ראה מולו». קריאה-מחדש בשרת שומרת על חלון
  // הגייטוויי בלבד, לא על התיישנות התצוגה — ולכן האסימון מגיע מהלקוח (R75:
  // אסימון compare-and-swap אינו מקור אמת, הוא יכול רק לגרום לסירוב).
  if (locker.passcodeId !== expectedPasscodeId) {
    return 'passcode_mismatch'
  }
  return locker
}

/**
 * סירוב בגלל קוד ישן שעדיין פותח את המנעול — אותו שער ואותו טוקן כמו ב-`assign`,
 * כי אחרת הקודים נערמים שלוש שכבות ו«נסה שוב» מנקה אחת ללחיצה.
 */
function debtRefusal(debtors: QuerySnapshot, lockId: number): RenewError | null {
  if (blockingPendingDelete(debtors.docs, lockId, Date.now())) {
    return 'locker_code_pending'
  }
  // R36 — עמוד שחזר מלא בדיוק אינו ראיה שאין חוסם: Firestore אינו יכול למיין
  // לפי שדה בתוך איבר מערך, והחוסם עשוי פשוט לא להיות בו.
  if (debtors.docs.length >= MAX_DEBTORS) {
    return 'locker_code_pending_unverified'
  }
  return null
}

export async function renewLockerCode(input: {
  orderId: string
  expectedPasscodeId: number
  type: PasscodeType
  hours: number
}): Promise<RenewOutcome> {
  const orderRef = adminDb.collection('orders').doc(input.orderId)

  // --- הסירובים, כולם לפני שלב 1 ---
  // זאת הצורה של `assign` (`blockingPendingDelete` בשורה 68 וה-prune בשורה 181,
  // שניהם לפני `createPasscode` בשורה 203): סירוב שנבדק רק בתוך הטרנזקציה היה
  // מייצר קוד יתום בגייטוויי **בכל לחיצה** על מנעול חסום — נתיב ודאי. הערת
  // העלות-המקובלת של `assign` **אינה** מכסה את זה: היא מדברת על מפסידי-מרוץ.
  const pre = await orderRef.get()
  const held = heldLockerOrRefusal(pre, input.expectedPasscodeId)
  if (typeof held === 'string') {
    return { ok: false, error: held }
  }
  const orderNumber = Number((pre.data() as { orderNumber?: number } | undefined)?.orderNumber)

  // R28 — לגזום חובות שפגו לפני שקוראים אותם, אחרת מנעול עם חייבים ותיקים ממלא
  // את העמוד ומסתיר את החוסם. כתיבת Firestore בלבד, בלי קריאת גייטוויי.
  await clearExpiredDebts(held.lockId)
  const debts = pendingDebtQuery(held.lockId)
  const blocked = debtRefusal(await debts.get(), held.lockId)
  if (blocked) {
    return { ok: false, error: blocked }
  }

  // --- שלב 1: היצירה ראשונה, ומחוץ לטרנזקציה ---
  // ספריות השרת של Firestore מנסות טרנזקציה שנתקלה בהתנגשות מחדש בעצמן, ולכן
  // קוד שנוצר בגוף הטרנזקציה היה נוצר שוב במנעול בכל ניסיון חוזר. נכשל → שום
  // דבר לא משתנה, והקוד הישן נשאר הקוד של ההזמנה.
  let passcode: Passcode
  try {
    passcode = await createPasscode({
      lockId: held.lockId,
      type: input.type,
      hours: input.hours,
      name: `#${orderNumber}`,
    })
  } catch (error) {
    // שם המחלקה, ועוד ה-`errcode` בלבד — **מספר**. הכרעת הליד: לשדות האלה אין
    // צרכן בתשובה (048B אינו קורא אותם), ולכן האבחון חי בלוג ולא במשטח.
    // **`errmsg` לעולם לא נכנס:** הוא טקסט חופשי מהגייטוויי ויכול לשאת את הקוד
    // עצמו (R34). זאת אסימטריה מודעת מול `assign`, שמחזיר `errmsg` ב-502.
    const name = error instanceof Error ? error.name : 'unknown error'
    const errcode = error instanceof TTLockError ? ` (errcode ${error.errcode})` : ''
    console.error(`[TTLOCK] renew: createPasscode failed, nothing was written: ${name}${errcode}`)
    return { ok: false, error: 'create_failed' }
  }

  // --- שלב 2: כתיבה אחת ---
  let refusal: RenewError | null = null
  let renewed: OrderLocker | null = null
  let replaced: OrderLocker | null = null
  await adminDb.runTransaction(async (t) => {
    // R79 — **מאופסים בראש כל ניסיון.** Firestore מריצה את ה-callback הזה מחדש
    // אחרי commit שנכשל (אותה עובדה שבגללה `createPasscode` נמצא מחוץ
    // לטרנזקציה), ולכן סירוב שנקבע בניסיון שנקטע היה שורד אל ניסיון שהצליח
    // ועונה `ok:false` על חידוש **שהתבצע** — הזמנה שמחזיקה את הקוד החדש, שלב 3
    // שלא רץ, ולקוח בלי קוד. `assign` חסין רק מפני שהסירוב שלו הוא `throw`.
    refusal = null
    renewed = null
    replaced = null
    const fresh = await t.get(orderRef)
    // החוב נקרא מחדש בתוך הטרנזקציה מאותה סיבה שהלוקר נקרא: שחרור במקום אחר
    // יכול לכתוב אחד בזמן ש-TTLock עונה.
    const debtors = (await t.get(debts)) as QuerySnapshot
    const stillHeld = heldLockerOrRefusal(fresh, input.expectedPasscodeId)
    if (typeof stillHeld === 'string') {
      refusal = stillHeld
      return
    }
    const stillBlocked = debtRefusal(debtors, stillHeld.lockId)
    if (stillBlocked) {
      refusal = stillBlocked
      return
    }
    const now = Date.now()
    // **אובייקט שלם, לא כתיבה מנוקדת.** כתיבה מנוקדת על הזמנה ששוחררה מחייה את
    // `locker` עם חלק ממנו בלבד — זה הזומבי של §6.
    const locker: OrderLocker = {
      lockId: stillHeld.lockId,
      number: stillHeld.number,
      code: passcode.code,
      passcodeId: passcode.id,
      type: input.type,
      start: passcode.start,
      end: passcode.end,
      // F1 — **אסור לחדש את זה.** הסנכרון קורא `since: locker.assignedAt`
      // (locker-sync.ts:168) ומדלג על רשומה עם `lockDate < assignedAt` (:104).
      // חותמת חדשה הייתה מאפסת את החלון וכל איסוף שקדם לחידוש היה הופך
      // בלתי-נראה — גם עם שורת החוב, ובשקט.
      assignedAt: stillHeld.assignedAt,
      renewedAt: now,
    }
    // F2 — אין כאן מפתח `notify` כלל (R20: היעדר, לא `undefined`). רישום שנשאר
    // נושא «הקוד נשלח», שהיא עדות על הקוד **הישן**, אל הקוד החדש. הרישום החדש
    // יגיע אך ורק מהטרנזקציה השמורה של `notifyLockerCustomer`.
    t.update(orderRef, {
      locker,
      // F4 — APPEND ולא השמה. הזמנה יכולה לשאת חוב חי על מנעול א' בזמן שהיא
      // מחודשת על מנעול ב'; השמה הייתה מוחקת את חוב א', `pendingDebtQuery(A)`
      // היה מתעוור, ו-assign היה מחלק את מנעול א' בעוד הקוד הישן פותח אותו.
      // זאת הערובה המבנית של R23: תמיד `debtPatch` עם `debtsOf`.
      ...debtPatch([
        ...debtsOf(fresh.data()),
        {
          lockId: stillHeld.lockId,
          number: stillHeld.number,
          passcodeId: stillHeld.passcodeId,
          code: stillHeld.code,
          end: stillHeld.end,
          lastTriedAt: now,
          reason: NOT_YET_TRIED,
        },
      ]),
    })
    renewed = locker
    replaced = stillHeld
  })
  if (refusal || !renewed || !replaced) {
    return { ok: false, error: refusal ?? 'order_has_no_locker' }
  }
  const newLocker: OrderLocker = renewed
  const oldLocker: OrderLocker = replaced

  // --- שלב 3: השליחה, לפני המחיקה ---
  // הכרעת הסדר, כתובה כדי שאיש לא יהפוך אותה: תחת תקרת 60 שניות הרגל שמתה היא
  // האחרונה. **המחיקה היא הרגל שבטוח לאבד כי החוב כבר נכתב בשלב 2** (ההנמקה של
  // R50 עצמו), בעוד **לקוח בלי קוד הוא המקרה הגרוע ששמו כתוב בטיקט הזה**.
  // לשתיהן יש כפתור התאוששות ידני, אבל רק אחת מהן שקטה כלפי הלקוח.
  //
  // ממתינים ולא מנתקים, **ובלי טיימאאוט משלנו על אף אחת מהרגליים** — בבחירה
  // (mcFetch הוא fetch חשוף, והמייל עובר ב-SDK של Resend). הזנב הזה בלתי-חסום
  // ע"י הקוד שלנו, וזה נאמר כאן כדי שלא ייראה כהשמטה.
  let notify: LockerNotify | undefined
  try {
    notify = await notifyLockerCustomer({ orderId: input.orderId, expectedPasscodeId: passcode.id })
  } catch (error) {
    // `notifyLockerCustomer` אינו זורק לפי החוזה; זאת רשת ולא טיפול בשגיאה.
    // שם המחלקה בלבד — הודעה של שולח יכולה לשאת את הקוד.
    console.error(
      '[TTLOCK] renew: the new code was saved but notify failed:',
      error instanceof Error ? error.name : 'unknown error'
    )
  }
  const answer = { ok: true as const, locker: newLocker, ...(notify ? { notify } : {}) }

  // --- שלב 4: הקוד הישן בגייטוויי ---
  // הכרעת הליד על קוד שפג: **תמיד כותבים את שורת החוב, מדלגים רק על הקריאה.**
  // קוד שפג ומעולם לא הפך לחוב אינו נמצא באף רישום, והסנכרון לא יוכל לעולם
  // להתאים איסוף שקרה לפניו — הלוקר מוחזק בעוד החבילה איננה. R12 קובע מי פג,
  // לא שקוד שפג אינו ראיה.
  if (oldLocker.end <= Date.now()) {
    return { ...answer, oldCode: 'lapsed' }
  }
  const gone = await deleteCodeAndSettleDebt({
    orderRef,
    lockId: oldLocker.lockId,
    passcodeId: oldLocker.passcodeId,
  })
  // `deleted` עם `reason` פירושו `cleanup_failed`: המחיקה הצליחה ורק הרישום
  // נכשל — ולכן «החוב עומד», שזה `pending`, ולא «נמחק» (R62).
  if (gone.deleted && !gone.reason) {
    return { ...answer, oldCode: 'deleted' }
  }
  return { ...answer, oldCode: 'pending', reason: gone.reason }
}
