'use client'

import { useEffect, useState } from 'react'
import { adminFetch } from '@/lib/admin-fetch'
import { lockerNumberFromName } from '@/lib/lockers'
import CopyFieldButton from '@/components/admin/CopyFieldButton'
import type { LockerNotify, Order, OrderLocker } from '@/lib/types'
import type { LockSummary, PasscodeType } from '@/lib/ttlock'

// TICKET-045B — בלוק «לוקר» בכרטיס ההזמנה המורחב. כל הבלוק יושב כאן, והעמוד
// רק מרכיב אותו (כמו OrderZipButton), כי כרטיס ההזמנה כבר ארוך מספיק.
//
// שלושה כללים מ-.tickets/TICKET-045-CONTRACT.md שאסור "לתקן":
// 1. הדפדפן לא שולח מספר לוקר — רק lockId. השרת פותר lockId→number בעצמו דרך
//    listLocks() + lockerNumberFromName(), ומתעלם ממספר שמגיע מהגוף.
// 2. תפוסה = איזו הזמנה מחזיקה את ה-lockId הזה, מתוך ההזמנות שכבר בזיכרון
//    העמוד (הסנאפשוט החי). אין קריאת רשת נוספת לתפוסה.
// 3. מנעול ששמו ב-TTLock אינו מספר שלם חיובי אי אפשר לשייך — היום זה המצב של
//    כל המנעולים בחשבון («מנעול לוקר 1»), עד שהמשתמש ישנה את השמות באפליקציה.

/** TICKET-036 — the client's own failure tokens, which carry no TTLock errcode. */
const CLIENT_FAILURES: Record<string, string> = {
  non_json_response: 'TTLock החזיר תשובה לא תקינה',
  malformed_passcode_response: 'TTLock לא החזיר קוד',
  timeout: 'TTLock לא ענה בזמן (15 שניות)',
}

const HOURS_RANGE_ERROR = 'שעות תוקף: בין 1 ל-168'

/**
 * TICKET-048B — the window «קוד חדש» offers by default, and the value a one-time
 * renewal always carries. One constant, because the two must never drift: the route
 * validates `hours` for a one-time code and then ignores it, so the dialog sends
 * something always-valid instead of explaining a 400 the owner cannot act on.
 */
const DEFAULT_RENEW_HOURS = 72

/**
 * TICKET-048B — **past tense, and that is the point.** Two earlier wordings were
 * withdrawn because reality overtook them, both of the same class:
 *  - «שורת המחיקה תופיע אחרי רענון» promised the future, and the orders page carries
 *    a LIVE snapshot (`lib/db.ts:298` → `setOrders(updatedOrders)`), so the amber row
 *    arrives by itself — beside a sentence saying it had not.
 *  - «הקוד הישן עדיין לא נמחק» claimed the present, and expires inside this very
 *    card: «נסה שוב למחוק» succeeds, the row clears, and the sentence still says
 *    «עדיין לא».
 * Reported as evidence about THIS call, it cannot go stale, and the row below it
 * stays the document's claim (R62). Do not "freshen" this into the present tense.
 */
const RENEW_PENDING_NOTICE = 'מחיקת הקוד הישן לא הצליחה במהלך החידוש'

/**
 * TICKET-049A — «שלח שוב ללקוח». **«ניסינו» and not «נשלח», and that is the whole
 * of it:** the sentence reports the CALL, never what the customer received.
 *
 * `notifyLockerCustomer` never throws, so the route answers 200 `{ notify }` even
 * when BOTH legs failed — and on the live path today the WhatsApp leg fails on every
 * single click, because `MANYCHAT_PICKUP_LOCKER_FLOW_NS` does not exist in production
 * (`lib/manychat.ts:491-496`, which says so in its own comment). «ההודעה נשלחה שוב»
 * keyed on `res.ok` would therefore have been a false sentence on every press, not in
 * some edge case — the exact class of the ✓ that R43 struck out.
 *
 * R43 binds the success sentence too, even when both legs are `true`: the WhatsApp
 * leg going out means the TEMPLATE went out, never that the code reached anyone.
 * Hence no «נשלח ללקוח» in any of the three.
 *
 * And none of them quotes §7's row strings. That is not style: if this notice
 * printed «וואטסאפ: התבנית יצאה» out of the response, no test could tell a legal
 * momentary notice from a display wired to the response — which is this ticket's
 * central detector.
 */
const RESEND_SOME = 'ניסינו לשלוח שוב — הפירוט בשורות למטה'
const RESEND_NONE = 'ניסינו לשלוח שוב, ואף הודעה לא יצאה'
const RESEND_FAILED = 'לא הצלחנו לשלוח שוב'

type ErrorBody = { error?: string; errcode?: number; errmsg?: string; orderNumber?: number }

/**
 * אוצר המילים של עמוד הלוקרים (app/admin/lockers/page.tsx) + §6 של החוזה.
 * מופיע כאן ולא מיובא משם כי עמוד הלוקרים שייך ללֵיין אחר (045C) — טקסט זהה
 * בשני הצדדים ממוזג נקי, ריפקטור חוצה-ליין לא.
 */
export function lockerErrorText(status: number, body: ErrorBody): string {
  if (body?.error === 'ttlock_not_configured') return 'משתני הסביבה של TTLock חסרים בשרת'
  if (body?.error === 'admin_sdk_unavailable') return 'חיבור האדמין לא זמין כרגע'
  if (body?.error === 'ttlock_error') {
    // Own keys only: an errmsg like 'toString' would otherwise return an inherited
    // function, which React renders as an empty alert box.
    const known =
      typeof body.errmsg === 'string' && Object.prototype.hasOwnProperty.call(CLIENT_FAILURES, body.errmsg)
        ? CLIENT_FAILURES[body.errmsg]
        : undefined
    return known ?? `TTLock החזיר שגיאה ${body.errcode ?? ''} — ${body.errmsg ?? ''}`
  }
  if (body?.error === 'bad_params') return 'הפרמטרים לא תקינים'
  if (body?.error === 'locker_taken') return `הלוקר כבר משויך להזמנה #${body.orderNumber ?? ''}`
  if (body?.error === 'order_has_locker') return 'להזמנה כבר משויך לוקר'
  if (body?.error === 'not_pickup') return 'אפשר לשייך לוקר רק להזמנת איסוף עצמי'
  if (body?.error === 'unknown_lock') return 'המנעול לא נמצא בחשבון'
  if (body?.error === 'lock_not_numeric') return 'שם המנעול ב-TTLock אינו מספר — אי אפשר לשייך אותו להזמנה'
  if (body?.error === 'order_not_found') return 'ההזמנה לא נמצאה'
  // TICKET-048B — «קוד חדש» (F3). Into THIS map and not a renew-private one: one
  // token, one sentence, across the whole card. `bad_params` and `order_not_found`
  // above already serve renew unchanged — a shared string that shipped is not
  // reworded for a nicer phrasing.
  // `order_has_no_locker` is NOT the existing `order_has_locker`: that one refuses
  // an assign because a locker is held, this one refuses a renew because none is.
  if (body?.error === 'order_has_no_locker') return 'ההזמנה כבר לא מחזיקה לוקר — רענן את הדף'
  if (body?.error === 'passcode_mismatch') return 'הקוד שעל המסך כבר לא העדכני — רענן את הדף ונסה שוב'
  if (body?.error === 'locker_code_pending') return 'יש קוד שממתין למחיקה על המנעול הזה — נסה שוב בעוד רגע'
  if (body?.error === 'locker_code_pending_unverified')
    return 'מחיקת הקוד הקודם עדיין לא אומתה — נסה שוב בעוד רגע'
  if (body?.error === 'create_failed') return 'המנעול לא ענה — נסה שוב'
  return `השרת החזיר שגיאה (${status})`
}

/**
 * שחרור הלוקר של הזמנה. גם הבלוק וגם הדיאלוג של «הושלם» קוראים לזה, ולכן הוא
 * מיוצא. אין כאן קריאה ישירה ל-TTLock, אבל ה-POST **כן** מוחק את הקוד מהמנעול:
 * מאז TICKET-046B השחרור בשרת מוחק את הקוד ומשחרר את הלוקר יחד.
 *
 * וכשהמחיקה נכשלת, **הקוד נשאר חי עד `end`** ונרשם חוב. זה לא פרט טכני: כאן עמד
 * קודם המשפט «הקוד מוגבל בזמן וממילא פג», והוא בדיוק ההנמקה שכל TICKET-046 נבנה
 * כדי להפריך. קוד חי פותח את הלוקר בפועל, ובגללו קיימים חסימת השיוך, החוב והשורה
 * הכתומה. אל תסיק מהקובץ הזה שהאזהרה הכתומה מיותרת.
 */
export async function releaseLocker(orderId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await adminFetch('/api/admin/ttlock/release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, message: lockerErrorText(res.status, body) }
    return { ok: true }
  } catch {
    return { ok: false, message: 'לא הצלחנו לשחרר את הלוקר' }
  }
}

function formatWindowEnd(end: number): string {
  return new Date(end).toLocaleString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}


// TICKET-046D — §7/R60. One wording per state, and the fallback is PER LEG: a
// token the screen does not know must not be guessed at across legs, because
// «תקלת ManyChat» on the email leg asserts a fault in a service that was never
// involved. The tokens are split by the leg that can actually produce them
// (lib/locker-notify.ts:59, 60, 83).
const WHATSAPP_REASONS: Record<string, string> = {
  whatsapp_failed: 'שליחת הוואטסאפ נכשלה',
  bad_phone: 'מספר הטלפון אינו תקין',
  bad_locker_window: 'טווח התוקף של הקוד אינו תקין',
  locker_released: 'הלוקר שוחרר — אין קוד לשלוח',
}
const EMAIL_REASONS: Record<string, string> = {
  no_email: 'לא נשלח מייל: אין כתובת מייל בהזמנה',
  resend_not_configured: 'לא נשלח מייל: שירות המייל אינו מוגדר',
  email_failed: 'שליחת המייל נכשלה',
  locker_released: 'הלוקר שוחרר — אין קוד לשלוח',
}

/**
 * The reason, in Hebrew. The raw token NEVER reaches the screen: it can carry a
 * phone number or a code (R35 — `unparseable IL phone: <phone>` was storing the
 * phone on the order until שירה found it).
 */
function notifyReasonText(whichLeg: 'whatsapp' | 'email', reason?: string): string {
  const map = whichLeg === 'whatsapp' ? WHATSAPP_REASONS : EMAIL_REASONS
  if (typeof reason === 'string' && Object.prototype.hasOwnProperty.call(map, reason)) {
    return map[reason]
  }
  return whichLeg === 'whatsapp' ? 'תקלת ManyChat' : 'שליחת המייל נכשלה'
}

const CLEANUP_FAILED = 'cleanup_failed'

/**
 * R71 — the words follow the ACTION, not the record: a live row deletes a code at
 * the lock, a settled row clears our own bookkeeping. Same table as the lockers
 * page, because §7 asks for one wording per state in both screens.
 */
const RETRY_WORDS = {
  live: { busy: 'מוחק…', act: 'נסה שוב למחוק', failed: 'המחיקה לא הצליחה — הקוד עדיין עשוי לפתוח' },
  settled: { busy: 'מנקה…', act: 'נקה את הרישום', failed: 'לא הצלחנו לנקות את הרישום — נסו שוב' },
} as const

type Props = {
  order: Order
  /** רשימת המנעולים של העמוד; null = עוד לא נטענה */
  locks: LockSummary[] | null
  locksError: string | null
  /** lockId → מספר ההזמנה שמחזיקה אותו, מתוך הסנאפשוט שבזיכרון העמוד */
  occupiedBy: Record<number, number>
  onRequestLocks: () => void
  onLockerChange: (orderId: string, locker: OrderLocker | null) => void
}

const FIELD = 'h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-base'


/**
 * TICKET-046D / §7 / R62 / R70 — a code the gateway would not delete.
 *
 * This reads the DEBT, never the assignment, and it is mounted whether or not the
 * order holds a locker right now. Both matter: assignment is refused only over
 * debts on the REQUESTED lock, so an order released from A with a failed delete
 * can be given B and hold it while A's code is still live. Rendering this only
 * when there is no locker would leave that card silent about exactly the code
 * that still opens a door.
 *
 * `reason` decides what may be claimed, NOT just `end`:
 *  - a real delete failure → the code IS still live until `end`, and that is the
 *    sentence the owner needs, because the locker is physically unusable.
 *  - `cleanup_failed` → the delete SUCCEEDED and only our bookkeeping write failed.
 *    `end` is still in the future, so keying on `end` alone would claim a live code
 *    for a lock that has none. The row says so, and the button clears the record
 *    locally with no gateway call (R29/R66).
 */
function DebtLine({ order }: { order: Order }) {
  const [busy, setBusy] = useState(false)
  const [cleared, setCleared] = useState<number[]>([])
  const [failed, setFailed] = useState<string | null>(null)

  const open = (order.lockerPendingDeletes ?? []).filter(
    (d) => d.end > Date.now() && !cleared.includes(d.lockId)
  )
  // A LIVE debt outranks a settled record, exactly as on the lockers page. Picking
  // the furthest `end` across both would let a `cleanup_failed` record whose window
  // runs longer speak for the lock, and the card would then say the code is already
  // deleted about a lock whose code still opens — the false all-clear R62 exists to
  // prevent. Only when nothing is live does the settled record get the row.
  const live = open.filter((d) => d.reason !== CLEANUP_FAILED)
  const settled = open.filter((d) => d.reason === CLEANUP_FAILED)
  const shown = live.length > 0 ? live : settled
  if (shown.length === 0) return null

  const debt = shown.reduce((a, b) => (b.end > a.end ? b : a), shown[0])
  const isLive = live.length > 0
  const words = isLive ? RETRY_WORDS.live : RETRY_WORDS.settled
  /**
   * TICKET-048B / F4 — **about THIS debt, not about this order.** Until 048A a debt
   * row could only exist on a RELEASED order, so «הלוקר שוחרר» was always true.
   * `renewLockerCode` now appends a live debt for the old code to the very order
   * that KEEPS the locker, and the released wording became a false claim there.
   *
   * Per-debt, because one card can owe on both: the row renders a single debt (the
   * furthest `end`), so asking «does this order owe anything on the lock it holds?»
   * would print this sentence over the other debt. And it needs no «is there a
   * locker» guard — with no `locker`, the comparison is already false (R70).
   */
  const onHeldLock = debt.lockId === order.locker?.lockId

  async function clearDebt() {
    setBusy(true)
    setFailed(null)
    try {
      const res = await adminFetch('/api/admin/ttlock/locker-delete-retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // orderId as well as lockId: the route finds the debt by the order, and
        // without it the button could not act at all.
        body: JSON.stringify({ orderId: order.id, lockId: debt.lockId }),
      })
      const body = await res.json().catch(() => ({}))
      // Only a confirmed clear removes the row. Anything else leaves the warning
      // standing, because the code may still be live — and SAYS so: R71. This card
      // used to swallow the failure, so the owner pressed, nothing moved, and
      // nothing explained why, on the one row that means a door still opens.
      if (res.ok && body?.cleared === true) setCleared((prev) => [...prev, debt.lockId])
      else setFailed(words.failed)
    } catch {
      // The row stays. A failure to reach the server is not evidence the code is gone.
      setFailed(words.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <p className="text-sm font-medium text-amber-900">
        {isLive
          ? onHeldLock
            ? `הקוד הקודם לא נמחק מהמנעול ועדיין תקף עד ${formatWindowEnd(debt.end)}`
            : `הלוקר שוחרר, אבל הקוד לא נמחק מהמנעול ועדיין תקף עד ${formatWindowEnd(debt.end)}`
          : 'הקוד כבר נמחק מהמנעול — נשאר רישום אצלנו שלא נוקה'}
      </p>
      <button
        type="button"
        onClick={clearDebt}
        disabled={busy}
        className="h-11 rounded-lg border border-amber-400 bg-white px-4 text-sm font-semibold text-amber-900 disabled:opacity-60"
      >
        {busy ? words.busy : words.act}
      </button>
      {failed && (
        <p role="alert" className="break-words text-sm font-medium text-red-700">
          {failed}
        </p>
      )}
    </div>
  )
}

export default function OrderLockerBlock({
  order,
  locks,
  locksError,
  occupiedBy,
  onRequestLocks,
  onLockerChange,
}: Props) {
  const locker = order.locker
  const [lockId, setLockId] = useState('')
  const [type, setType] = useState<PasscodeType>('period')
  const [hours, setHours] = useState(72)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmingRelease, setConfirmingRelease] = useState(false)
  // TICKET-048B — «קוד חדש». `renewFor` is the passcodeId CAPTURED when the dialog
  // opened, and it is the whole point of R75: the server compares it and refuses if
  // the card is stale. Re-reading `locker.passcodeId` at confirm time would send
  // whatever the card holds by then and the staleness check would protect nothing.
  const [confirmingRenew, setConfirmingRenew] = useState(false)
  const [renewFor, setRenewFor] = useState<number | null>(null)
  const [renewType, setRenewType] = useState<PasscodeType>('period')
  const [renewHours, setRenewHours] = useState(DEFAULT_RENEW_HOURS)
  // F6 — the notice is pinned to the passcodeId it was reported for. It describes one
  // renewal, so it must not survive the card moving on to another code: «release,
  // then assign» would otherwise put it beside a brand-new assignment. Identity only
  // — the tense already takes care of time.
  const [renewNoticeFor, setRenewNoticeFor] = useState<number | null>(null)
  // TICKET-049A — pinned to the passcodeId it was reported for, exactly as F6 pins
  // the renewal notice: it describes ONE resend, of ONE code, so «release, then
  // assign» must not leave it standing beside a brand-new assignment. Identity only
  // — the past tense already takes care of time.
  const [resendNotice, setResendNotice] = useState<{ passcodeId: number; text: string } | null>(null)
  // TICKET-049A — a flag of this action's OWN, for the LABEL only. `busy` is shared by
  // assign, release, renew and resend, and until this ticket that was harmless because
  // the four labels could never be on screen together — an open dialog hid the rest.
  // The notify block mounts ABOVE that ternary, so it is the first thing visible beside
  // an open dialog: on shared `busy` a release in flight renamed this button «שולח
  // שוב…» while nothing was being sent. The disabled state still reads `busy` as well,
  // so a release in flight still blocks this button. It deliberately does NOT raise
  // the shared `busy` either: doing so renamed the OPEN release dialog's button to
  // «משחרר…» while a resend was the thing in flight. The two actions are
  // independent and the server settles the race by passcodeId (§6), so neither needs
  // to freeze the other — only the words follow the action (R71).
  const [resending, setResending] = useState(false)

  // הטעינה מתבקשת רק כשהכרטיס הזה באמת צריך רשימה. העמוד אחראי לכך שתהיה
  // קריאה אחת בלבד (ref guard), גם כשכמה כרטיסים פתוחים.
  useEffect(() => {
    if (!locker && locks === null && !locksError) onRequestLocks()
  }, [locker, locks, locksError, onRequestLocks])

  const oneTime = type === 'one_time'

  const options = (locks ?? [])
    .map((lock) => ({ lock, number: lockerNumberFromName(lock.name) }))
    .filter((entry): entry is { lock: LockSummary; number: number } => entry.number !== null)
    .sort((a, b) => a.number - b.number)

  async function assign() {
    const selected = Number(lockId)
    if (!selected) return
    // שדה השעות חסום בקוד חד-פעמי (התוקף שלו קבוע בתיעוד), ולכן הבדיקה חלה רק
    // על «לתקופה». ה-400 של הראוט נשאר הכלל בצד השרת.
    if (!oneTime && !(hours >= 1 && hours <= 168)) {
      setError(HOURS_RANGE_ERROR)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await adminFetch('/api/admin/ttlock/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, lockId: selected, type, hours }),
      })
      const body = await res.json().catch(() => ({}))
      setBusy(false)
      if (!res.ok) {
        setError(lockerErrorText(res.status, body))
        return
      }
      // 200 בלי קוד שמיש לעולם לא ייראה כמו שיוך שהצליח — זה בדיוק מה שגרם
      // בפיילוט לקריאה שנכשלה להיראות כמו קוד עובד.
      const assigned = body?.locker as OrderLocker | undefined
      if (
        !assigned ||
        typeof assigned.code !== 'string' ||
        assigned.code.trim() === '' ||
        typeof assigned.number !== 'number'
      ) {
        setError(CLIENT_FAILURES.malformed_passcode_response)
        return
      }
      onLockerChange(order.id, assigned)
    } catch {
      setBusy(false)
      setError('לא הצלחנו לשייך לוקר')
    }
  }

  function openRenew(current: number) {
    setRenewFor(current)
    setRenewType('period')
    setRenewHours(DEFAULT_RENEW_HOURS)
    setError(null)
    setRenewNoticeFor(null)
    setConfirmingRenew(true)
  }

  async function renew() {
    if (renewFor === null) return
    // F7 — a one-time code's window is fixed by the document, so the field's value is
    // irrelevant to it and the request carries the default. That removes the 400
    // instead of explaining it: a value typed while «לתקופה» was selected would
    // otherwise ride along into a one-time renewal and be refused by the route, on a
    // field the dialog has disabled. «לתקופה» still sends and still validates.
    const hours = renewType === 'one_time' ? DEFAULT_RENEW_HOURS : renewHours
    if (!(hours >= 1 && hours <= 168)) {
      setError(HOURS_RANGE_ERROR)
      return
    }
    setBusy(true)
    setError(null)
    setRenewNoticeFor(null)
    try {
      const res = await adminFetch('/api/admin/ttlock/renew', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: order.id,
          expectedPasscodeId: renewFor,
          type: renewType,
          hours,
        }),
      })
      const body = await res.json().catch(() => ({}))
      setBusy(false)
      if (!res.ok) {
        setError(lockerErrorText(res.status, body))
        return
      }
      // Same guard as `assign`: a 200 without a usable code must never look like a
      // code that works — that is what made a failed call look fine in the pilot.
      const renewed = body?.locker as OrderLocker | undefined
      if (
        !renewed ||
        typeof renewed.code !== 'string' ||
        renewed.code.trim() === '' ||
        typeof renewed.number !== 'number'
      ) {
        setError(CLIENT_FAILURES.malformed_passcode_response)
        return
      }
      setConfirmingRenew(false)
      // B2 — `onLockerChange` carries the locker alone, so this card's
      // `lockerPendingDeletes` is NOT refreshed by this call and the amber row for
      // the code we just failed to delete appears only after a reload. The gap is
      // SAID rather than closed by reading `oldCode` into the row: a response is
      // evidence about this call, never a durable state (R62). The cost is a delay
      // in «נסה שוב למחוק», not in safety — the sync settles the debt without the
      // screen.
      if (body?.oldCode === 'pending') {
        setRenewNoticeFor(renewed.passcodeId)
      }
      onLockerChange(order.id, renewed)
    } catch {
      setBusy(false)
      setError('לא הצלחנו ליצור קוד חדש')
    }
  }

  /**
   * TICKET-049A — «שלח שוב ללקוח»: the first and only caller of a route that has
   * shipped since 047A with nobody calling it.
   *
   * `passcodeId` is CAPTURED at the click, not read at write time, so the notice can
   * never be pinned to a code the card moved on to while the request was in flight.
   */
  async function resendToCustomer(passcodeId: number) {
    setResending(true)
    setError(null)
    setResendNotice(null)
    try {
      const res = await adminFetch('/api/admin/ttlock/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // `orderId` alone — and the absent `expectedPasscodeId` is NOT a gap beside
        // `renew`, so do not "fix" it into consistency: that would turn a resend into
        // an action that fails on a card a minute old. **The guard already exists,
        // one layer down, where it is the only place it says anything:**
        // `notify/route.ts:43` reads the passcodeId off the DOCUMENT and pins it, and
        // `lib/locker-notify.ts:136` + `:156` refuse to send and refuse to record if
        // the code changed mid-flight. A copy of it in this body would duplicate an
        // existing guard at the wrong level, and §8.1 bars the route from taking
        // locker identity from the browser in any case.
        body: JSON.stringify({ orderId: order.id }),
      })
      const body = await res.json().catch(() => ({}))
      setResending(false)
      if (!res.ok) {
        setError(lockerErrorText(res.status, body))
        return
      }
      // A 200 is NOT «sent»: both legs can be false. `sent === true` and nothing
      // looser, because `undefined` from a malformed body must read as «did not go
      // out», never as success. The response's `reason` is deliberately never shown
      // — the WhatsApp leg puts raw exception text in it (`lib/manychat.ts:526`),
      // which can carry a phone number or the code itself (R35).
      const notify = body?.notify as LockerNotify | undefined
      const anySent = notify?.whatsapp?.sent === true || notify?.email?.sent === true
      setResendNotice({ passcodeId, text: anySent ? RESEND_SOME : RESEND_NONE })
    } catch {
      setResending(false)
      setError(RESEND_FAILED)
    }
  }

  async function release() {
    setBusy(true)
    setError(null)
    const result = await releaseLocker(order.id)
    setBusy(false)
    if (!result.ok) {
      setError(result.message)
      setConfirmingRelease(false)
      return
    }
    setConfirmingRelease(false)
    onLockerChange(order.id, null)
  }

  return (
    <div>
      <h3 className="font-semibold text-gray-900 mb-4">לוקר</h3>
      <div className="bg-white p-4 rounded-lg space-y-3">
        {locker ? (
          <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold">לוקר {locker.number}</span>
              <span className="text-gray-400">·</span>
              <span className="text-gray-600">קוד</span>
              <span dir="ltr" className="select-all font-mono text-xl font-bold tracking-widest">
                {locker.code}
              </span>
              <CopyFieldButton value={locker.code} field="קוד לוקר" />
            </div>
            {locker.end <= Date.now() ? (
              /* TICKET-048B — «הקוד פג» is NOT «אין קוד»: the parcel is still inside
                 and the order still holds the locker, so nothing here may read as
                 free. The validity paragraph below is not mounted at all — «תקף עד
                 <עבר>» claims validity for a code that opens nothing, which is the
                 same wording serving two states (R66). Nothing actionable is lost by
                 omitting it: after a lapse the next step is «קוד חדש» whether the
                 code was one-time or periodic, so no new Hebrew is invented (R35). */
              <p className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
                {`הקוד פג ב-${formatWindowEnd(locker.end)} — ההזמנה עדיין בלוקר ${locker.number}`}
              </p>
            ) : (
              <p className="text-sm text-gray-600">
                {/* R3 (חוזה §8) — הכרטיס נקרא גם יומיים אחרי השיוך, ולכן הוא נוקב
                    ב-end השמור. «בתוך 6 שעות מעכשיו» של עמוד הלוקרים נכון שם, כי
                    הקוד נוצר מול העיניים, ושקר כאן. */}
                {locker.type === 'one_time'
                  ? `קוד חד-פעמי — לשימוש אחד, עד ${formatWindowEnd(locker.end)}`
                  : `תקף עד ${formatWindowEnd(locker.end)}`}
              </p>
            )}

            {/* TICKET-048B / B2 — a momentary confirmation beside the new code, never
                a durable row: the amber row is the document's claim (R62). */}
            {renewNoticeFor === locker.passcodeId && (
              <p className="break-words text-sm font-medium text-amber-900">{RENEW_PENDING_NOTICE}</p>
            )}

            {/* TICKET-046D — §7/R43: the WhatsApp leg may claim ONLY that the template
                went out. The template carries no code; the customer gets it after they
                tap «פרטי האיסוף», so «נשלח ללקוח ✓» would be a sentence we cannot back. */}
            <DebtLine order={order} />

            {order.locker?.notify && (
              <>
                {/* TICKET-049A — ABOVE the two rows, because the sentence says «הפירוט
                    בשורות למטה». Rendered after them it pointed at the three buttons
                    instead, which is a false sentence on screen — this ticket's own class.
                    The rows themselves stay the DOCUMENT's claim and are never rewritten
                    from the response: `onOrdersSnapshot` is a live listener
                    (`lib/db.ts:298` → `setOrders`), so a resend's real result arrives on
                    its own. This notice is the only thing the click itself may assert,
                    and it is evidence about THIS call. */}
                {resendNotice?.passcodeId === order.locker.passcodeId && (
                  <p className="break-words text-sm font-medium text-gray-900">{resendNotice.text}</p>
                )}

                <div className="space-y-1 text-sm text-gray-600">
                  <p>
                    {order.locker.notify.whatsapp.sent
                      ? 'וואטסאפ: התבנית יצאה'
                      : `וואטסאפ לא נשלח (${notifyReasonText('whatsapp', order.locker.notify.whatsapp.reason)})`}
                  </p>
                  <p>
                    {order.locker.notify.email.sent
                      ? 'מייל: הקוד נשלח'
                      : `מייל לא נשלח (${notifyReasonText('email', order.locker.notify.email.reason)})`}
                  </p>
                </div>

                {/* Mounted only on a code that is still LIVE. `isUsableLockerWindow`
                    (`lib/manychat.ts:396-404`) checks the window's LENGTH and never
                    whether `end` has passed — `one_time` returns true unconditionally,
                    `period` only asks for an hour between start and end — so a resend
                    on a lapsed code really goes out and the email really carries a code
                    that opens nothing, directly under the card's own «הקוד פג» line. A
                    button that sends a dead code is worse than no button: it looks like
                    help and is not. «קוד חדש» is the route out and already does both
                    steps at once.
                    **This gate is at the WRONG LEVEL and only holds while this button is
                    the route's only consumer** — the real fix belongs in `lib`, and is
                    049 candidate no. 9. Do not read this as the window being guarded.

                    And mounted only where there IS a `notify`: a locker with
                    no record — orders from before 047, and 047A's race — keeps no
                    button, knowingly (049 candidate no. 7), though the route would
                    accept the call. «שלח שוב» with no first send is a different
                    feature. `min-h-[44px] py-2` and not `h-11`, for 048B's reason: the
                    label can wrap, and a FIXED 44px box then overflows while reporting
                    a tidy 44. The floor stays; the box grows. */}
                {locker.end > Date.now() && (
                <button
                  type="button"
                  onClick={() => resendToCustomer(locker.passcodeId)}
                  disabled={busy || resending}
                  className="min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-4 py-2 text-base font-medium disabled:opacity-60 sm:w-auto"
                >
                  {resending ? 'שולח שוב…' : 'שלח שוב ללקוח'}
                </button>
                )}
              </>
            )}

            {error && (
              <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
                {error}
              </p>
            )}

            {confirmingRelease ? (
              <div className="space-y-2 rounded-lg border border-gray-300 bg-gray-50 p-3">
                <p className="text-sm font-medium">לשחרר את לוקר {locker.number}?</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={release}
                    disabled={busy}
                    className="h-11 w-full rounded-lg bg-gray-900 px-4 text-base font-semibold text-white disabled:opacity-60 sm:flex-1"
                  >
                    {busy ? 'משחרר…' : 'שחרר'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingRelease(false)}
                    className="h-11 w-full rounded-lg border border-gray-300 px-4 text-base font-medium sm:flex-1"
                  >
                    ביטול
                  </button>
                </div>
              </div>
            ) : confirmingRenew ? (
              <div className="space-y-2 rounded-lg border border-gray-300 bg-gray-50 p-3">
                <p className="break-words text-sm font-medium">
                  {`קוד חדש ללוקר ${locker.number}? ההזמנה נשארת באותו לוקר.`}
                </p>
                <div className="space-y-1">
                  <label htmlFor={`renew-type-${order.id}`} className="block text-sm font-medium">
                    סוג קוד
                  </label>
                  <select
                    id={`renew-type-${order.id}`}
                    value={renewType}
                    onChange={(e) => setRenewType(e.target.value as PasscodeType)}
                    className={FIELD}
                  >
                    <option value="one_time">חד-פעמי</option>
                    <option value="period">לתקופה</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor={`renew-hours-${order.id}`} className="block text-sm font-medium">
                    שעות תוקף
                  </label>
                  <input
                    id={`renew-hours-${order.id}`}
                    type="number"
                    min={1}
                    max={168}
                    value={renewHours}
                    disabled={renewType === 'one_time'}
                    onChange={(e) => setRenewHours(Number(e.target.value))}
                    className="h-11 w-full rounded-lg border border-gray-300 px-3 text-base disabled:bg-gray-100 disabled:text-gray-400"
                  />
                  {renewType === 'one_time' && (
                    <p className="text-xs text-gray-500">בקוד חד-פעמי התוקף קבוע ולא תלוי בשדה הזה.</p>
                  )}
                </div>
                {/* TICKET-048B — `min-h-[44px] py-2` and NOT `h-11`, measured at 1280:
                    «צור קוד חדש ושלח ללקוח» is the longest label in this block and
                    wraps to two lines in a `sm:flex-1` half (202px), which overflowed
                    a FIXED 44px box by 4px while the element's own height still
                    reported a tidy 44. The floor stays 44 for the touch target; the
                    box grows instead of the text spilling out of it. «ביטול» gets the
                    same so the row does not come out ragged — `h-11` on it would
                    block the flex stretch and leave 44 beside 64. */}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    onClick={renew}
                    disabled={busy}
                    className="min-h-[44px] w-full rounded-lg bg-gray-900 px-4 py-2 text-base font-semibold text-white disabled:opacity-60 sm:flex-1"
                  >
                    {busy ? 'יוצר קוד…' : 'צור קוד חדש ושלח ללקוח'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingRenew(false)}
                    className="min-h-[44px] w-full rounded-lg border border-gray-300 px-4 py-2 text-base font-medium sm:flex-1"
                  >
                    ביטול
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                {/* «קוד חדש» is the way OUT of a lapsed code, so it sits beside
                    «שחרר לוקר» and not instead of it: releasing is still available,
                    and nothing is released automatically on expiry. */}
                <button
                  type="button"
                  onClick={() => openRenew(locker.passcodeId)}
                  className="h-11 w-full rounded-lg border border-gray-300 px-4 text-base font-medium sm:flex-1"
                >
                  קוד חדש
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingRelease(true)}
                  className="h-11 w-full rounded-lg border border-gray-300 px-4 text-base font-medium sm:flex-1"
                >
                  שחרר לוקר
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <DebtLine order={order} />
            {locksError ? (
              <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
                {locksError}
              </p>
            ) : locks === null ? (
              <p className="text-sm text-gray-500">טוען מנעולים…</p>
            ) : options.length === 0 ? (
              <p className="text-sm text-gray-500">
                אין מנעולים עם שם מספרי בחשבון TTLock — אי אפשר לשייך לוקר
              </p>
            ) : (
              <>
                <div className="space-y-1">
                  <label htmlFor={`locker-lock-${order.id}`} className="block text-sm font-medium">
                    מספר לוקר
                  </label>
                  <select
                    id={`locker-lock-${order.id}`}
                    value={lockId}
                    onChange={(e) => setLockId(e.target.value)}
                    className={FIELD}
                  >
                    <option value="">בחר/י לוקר</option>
                    {options.map(({ lock, number }) => {
                      const holder = occupiedBy[lock.lockId]
                      return (
                        <option key={lock.lockId} value={lock.lockId} disabled={holder !== undefined}>
                          {holder !== undefined ? `לוקר ${number} — תפוס (#${holder})` : `לוקר ${number}`}
                        </option>
                      )
                    })}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor={`locker-type-${order.id}`} className="block text-sm font-medium">
                    סוג קוד
                  </label>
                  <select
                    id={`locker-type-${order.id}`}
                    value={type}
                    onChange={(e) => setType(e.target.value as PasscodeType)}
                    className={FIELD}
                  >
                    <option value="one_time">חד-פעמי</option>
                    <option value="period">לתקופה</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor={`locker-hours-${order.id}`} className="block text-sm font-medium">
                    שעות תוקף
                  </label>
                  <input
                    id={`locker-hours-${order.id}`}
                    type="number"
                    min={1}
                    max={168}
                    value={hours}
                    disabled={oneTime}
                    onChange={(e) => setHours(Number(e.target.value))}
                    className="h-11 w-full rounded-lg border border-gray-300 px-3 text-base disabled:bg-gray-100 disabled:text-gray-400"
                  />
                  {oneTime && (
                    <p className="text-xs text-gray-500">בקוד חד-פעמי התוקף קבוע ולא תלוי בשדה הזה.</p>
                  )}
                </div>

                {error && (
                  <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
                    {error}
                  </p>
                )}

                <button
                  type="button"
                  onClick={assign}
                  disabled={busy || lockId === ''}
                  className="h-11 w-full rounded-lg bg-gray-900 px-4 text-base font-semibold text-white disabled:opacity-60"
                >
                  {busy ? 'משייך…' : 'שייך לוקר וצור קוד'}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
