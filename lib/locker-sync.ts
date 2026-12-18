import { adminDb } from '@/lib/firebase-admin'
import { readUnlockRecords, type UnlockRecord } from '@/lib/ttlock'
import { releaseLocker } from '@/lib/locker-release'
import type { LockerPendingDelete, OrderLocker } from '@/lib/types'

/**
 * TICKET-046C — «מי כבר אסף». לכל הזמנה שמחזיקה לוקר, קוראת את פתיחות הקוד
 * של אותו מנעול מאז השיוך ומשחררת את מי שנאספה. רצה על דרישה מתוך שני
 * הראוטים של האדמין — לעולם לא בקרון — ולכן חסומה בזמן ובכמות.
 *
 * לא זורקת החוצה על כישלון של מנעול בודד: עם שמונה מנעולים, מנעול אחד שלא
 * נענה לא יעצור את השאר. הקורא בולע גם את השאר (§5).
 */

/** §5 — לכל היותר עשר הזמנות בריצה אחת. */
export const SYNC_MAX_LOCKS = 10

/**
 * R57/R58 — התקציב שהסריקה של `GET assignments` מקבלת. הוא יושב כאן ולא בראוט
 * כי Next פוסל אקספורט לא-מוכר מקובץ ראוט (`next build` נופל, ו-tsc ו-vitest
 * אינם רואים את זה) — וגם כי זה הבית הנכון מבחינת משמעות: התקציב הוא של
 * הסריקה, והקובץ הזה הוא הבעלים שלה. הראוט והבדיקה מייבאים אותו מכאן, ולכן
 * «מיובא ולא מוקלד מחדש» נשמר (R52).
 */
export const SWEEP_BUDGET_MS = 20_000

export type SyncOutcome = {
  checked: number
  released: number
  failed: number
  truncated: boolean
  /**
   * R56 — כמה לוקרים שההיסטוריה שלהם **לא נקראה עד הסוף** ולא נמצא בהם איסוף.
   * זה «לא ידוע», לא «לא אסף» — ובלי מילה לזה לוקר עמוס לא משתחרר לנצח בשקט,
   * וזה R30 בדיוק במקום שבו השתיקה עולה את כל הפיצ'ר. הראוט ממפה ל-`sync_partial`.
   */
  partial: number
  /**
   * R54 — כמה קריאות חזרו **בלי אף עמוד**. אחרי ש-timeout שנגרם מהתקציב מומר
   * לקטיעה, השבתה מלאה אצל TTLock נראית בדיוק כמו «לא ידוע»: לשחרור זה בטוח,
   * אבל זה חייב להגיע למסך — ולכן הראוט ממפה את זה ל-`syncWarning`.
   */
  unreadable: number
}

type HolderData = {
  locker?: OrderLocker
  lockerPendingDeletes?: LockerPendingDelete[]
  lockerSyncCheckedAt?: number
}

/**
 * R24 — ההשוואה חייבת לשרוד אפס מוביל. אם נקודת הקצה מחזירה את הקוד כ-number,
 * JSON כבר הפיל את האפס לפני שכל נרמול יכול לפעול (`'04418730'` → `4418730`),
 * וההשוואה המחמירה פשוט לא תתאים לעולם — השחרור האוטומטי ישתוק, לקוד אחד
 * מעשרה, עם כל בדיקת-מחרוזת ירוקה. לכן: המחרוזות הגזוזות שוות, **או** ששני
 * הצדדים ספרות בלבד ושווים מספרית. שני קודים בני שמונה ספרות אינם יכולים
 * להיות שווים מספרית אלא אם הם נבדלים באפסים מובילים בלבד, ולכן זה לא מרחיב
 * דבר אמיתי.
 */
function sameCode(a: string, b: string): boolean {
  const x = a.trim()
  const y = b.trim()
  if (x === '' || y === '') return false
  if (x === y) return true
  return /^\d+$/.test(x) && /^\d+$/.test(y) && Number(x) === Number(y)
}

/**
 * הקודים שעוד יכולים לפתוח את המנעול הזה ללקוח הזה: הקוד הנוכחי, ועל פי R37
 * גם הקודים שנותרו חוב על אותו מנעול מאותה הזמנה — בדיוק מערך «הקודים
 * שהוחלפו אך טרם נמחקו». **בלי סינון לפי `end`**, במכוון וההפך
 * מ-`blockingPendingDelete`: קוד שפג לא פותח היום, אבל הוא בהחלט פתח אתמול,
 * וזאת כל הראיה שהחבילה איננה.
 */
function openableCodes(data: HolderData, locker: OrderLocker): string[] {
  const debts = Array.isArray(data.lockerPendingDeletes) ? data.lockerPendingDeletes : []
  return [
    locker.code,
    ...debts.filter((d) => d.lockId === locker.lockId).map((d) => d.code),
  ].filter((c): c is string => typeof c === 'string' && c !== '')
}

/**
 * הרשומה שמעידה על איסוף, או null. שלושת השדות נבדקים כאן שוב ולא נסמכים על
 * הסינון בשרת (§5): `recordType === 4` נושא משקל כי `keyboardPwd` מחזיק גם
 * «card number or fingerprint number», ו-`success === 1` נושא משקל כי ניסיון
 * שנכשל נושא את הקוד שהוקלד — שחרור על סמך כזה היה מרוקן את הכרטיס בזמן
 * שהחבילה בפנים.
 *
 * R10 — מוחזרת ההתאמה עם ה-`lockDate` **המוקדם ביותר**, לעולם לא `records[0]`:
 * הלקוח יכול לפתוח את הלוקר פעמיים, האיסוף קרה בפעם הראשונה, וסדר המיון של
 * TTLock אינו מתועד.
 */
function earliestPickup(
  records: UnlockRecord[],
  locker: OrderLocker,
  codes: string[]
): { at: number; usedCurrentCode: boolean } | null {
  let best: { at: number; usedCurrentCode: boolean } | null = null
  for (const r of records) {
    if (r.recordType !== 4 || r.success !== 1) continue
    // רשומה מלפני השיוך היא דייר קודם של אותו לוקר.
    if (r.lockDate < locker.assignedAt) continue
    if (!codes.some((c) => sameCode(c, r.keyboardPwd))) continue
    if (!best || r.lockDate < best.at) {
      best = { at: r.lockDate, usedCurrentCode: sameCode(locker.code, r.keyboardPwd) }
    }
  }
  return best
}

export async function syncLockerPickups(input: {
  /**
   * R56 — חובה, ובלי ברירת מחדל. ברירת המחדל הקודמת (8 שניות) הייתה קטנה
   * מ-`REQUEST_TIMEOUT_MS`, ולכן השער «האם בקשה שלמה עוד נכנסת» החזיר תמיד לא
   * והסריקה קראה **עמוד אחד בלבד, לעולם** — בשקט. קורא חדש יבחר במודע.
   */
  budgetMs: number
  /** R47 — ב-`assign` מסונכרן המחזיק של הלוקר המבוקש בלבד. */
  onlyLockId?: number
  /** R48 — שחרור שנובע מ-`assign` לא ממתין למחיקת הגייטוויי. */
  awaitDelete?: boolean
}): Promise<SyncOutcome> {
  const budgetMs = input.budgetMs
  const startedAt = Date.now()
  const out: SyncOutcome = {
    checked: 0,
    released: 0,
    failed: 0,
    truncated: false,
    partial: 0,
    unreadable: 0,
  }

  const holders = await adminDb.collection('orders').where('locker.lockId', '>', 0).get()
  const queue = holders.docs
    .map((doc) => ({ id: doc.id, data: (doc.data() ?? {}) as HolderData }))
    .filter((o) => {
      if (!o.data.locker || typeof o.data.locker.lockId !== 'number') return false
      return input.onlyLockId === undefined || o.data.locker.lockId === input.onlyLockId
    })
    // R25 — הוותיקות ביותר ראשונות, וחותמת חסרה ממוינת כוותיקה ביותר. המיון
    // נעשה כאן ולא ב-Firestore בכוונה: `orderBy('lockerSyncCheckedAt')` משמיט
    // כל מסמך שאין לו את השדה — כלומר בדיוק את מי שמעולם לא סונכרן — והיה הופך
    // את ההוגנות של R25 לעיוורון קבוע. מספר המחזיקים חסום בשמונה מנעולים.
    .sort((a, b) => (a.data.lockerSyncCheckedAt ?? 0) - (b.data.lockerSyncCheckedAt ?? 0))
    .slice(0, SYNC_MAX_LOCKS)

  for (const order of queue) {
    const locker = order.data.locker as OrderLocker
    // הדדליין נבדק לפני כל קריאה מרוחקת. מה שנשאר פשוט לא סונכרן הפעם, ו-R25
    // הוא מה שמבטיח שבריצה הבאה הוא יהיה ראשון.
    if (Date.now() - startedAt >= budgetMs) {
      out.truncated = true
      break
    }
    out.checked += 1
    try {
      // החותמת נכתבת על **כל ניסיון**, כולל כזה שנכשל: בלעדיה מנעול שלא נענה
      // נשאר לנצח «הוותיק ביותר», נבחר ראשון בכל ריצה ואוכל את כל התקציב —
      // רעב במקום הוגנות.
      await adminDb.collection('orders').doc(order.id).update({ lockerSyncCheckedAt: Date.now() })
      // R54 — הדדליין שיורד הוא של הסריקה עצמה: עמוד נוסף מתחיל רק אם בקשה
      // שלמה עוד נכנסת לפניו. עמוד ראשון תמיד נקרא, וזאת החלטה של הלולאה.
      const read = await readUnlockRecords({
        lockId: locker.lockId,
        since: locker.assignedAt,
        deadlineAt: startedAt + budgetMs,
      })
      // קריאה שחזרה בלי אף עמוד היא השבתה שלובשת מסכה של «לא ידוע».
      if (read.truncated && read.pagesRead === 0) out.unreadable += 1
      const pickup = earliestPickup(read.records, locker, openableCodes(order.data, locker))
      // «אין התאמה + קטוע» = **לא ידוע**, לעולם לא «הלקוח לא אסף»: הרשומות שנקראו
      // הן תת-קבוצה שרירותית (R2 קיים כי אין סדר מיון מתועד). הלוקר נשאר מוחזק,
      // החותמת כבר נכתבה, והריצה הבאה תמצא אותו ראשון.
      if (!pickup) {
        // קריאה חלקית שלא מצאה כלום אינה עובדה אלא ספק, והיא מסומנת ככזאת.
        if (read.truncated && read.pagesRead > 0) out.partial += 1
        continue
      }
      await releaseLocker({
        orderId: order.id,
        by: 'pickup',
        pickedUpAt: pickup.at,
        // R46 — «הקוד נוצל» נאמר רק על הקוד שבאמת נוצל. התאמה שהגיעה מקוד-חוב
        // (R37) משאירה את הקוד הנוכחי חי, ולכן הוא חייב להימחק או להירשם כחוב
        // כרגיל; `true` כאן היה משחרר לוקר שקוד חי עדיין פותח.
        codeAlreadyUsed: pickup.usedCurrentCode,
        awaitDelete: input.awaitDelete,
      })
      out.released += 1
    } catch (error) {
      // רק שם המחלקה: הודעה של Firestore או של TTLock יכולה לשאת נתוני מסמך,
      // והקוד עצמו לעולם לא נכנס ללוג.
      console.error(
        '[TTLOCK] locker sync failed for one order:',
        error instanceof Error ? error.name : 'unknown error'
      )
      out.failed += 1
    }
  }

  return out
}
