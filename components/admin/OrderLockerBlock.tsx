'use client'

import { useEffect, useState } from 'react'
import { adminFetch } from '@/lib/admin-fetch'
import { lockerNumberFromName } from '@/lib/lockers'
import CopyFieldButton from '@/components/admin/CopyFieldButton'
import type { Order, OrderLocker } from '@/lib/types'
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
          ? `הלוקר שוחרר, אבל הקוד לא נמחק מהמנעול ועדיין תקף עד ${formatWindowEnd(debt.end)}`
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
            <p className="text-sm text-gray-600">
              {/* R3 (חוזה §8) — הכרטיס נקרא גם יומיים אחרי השיוך, ולכן הוא נוקב
                  ב-end השמור. «בתוך 6 שעות מעכשיו» של עמוד הלוקרים נכון שם, כי
                  הקוד נוצר מול העיניים, ושקר כאן. */}
              {locker.type === 'one_time'
                ? `קוד חד-פעמי — לשימוש אחד, עד ${formatWindowEnd(locker.end)}`
                : `תקף עד ${formatWindowEnd(locker.end)}`}
            </p>

            {/* TICKET-046D — §7/R43: the WhatsApp leg may claim ONLY that the template
                went out. The template carries no code; the customer gets it after they
                tap «פרטי האיסוף», so «נשלח ללקוח ✓» would be a sentence we cannot back. */}
            <DebtLine order={order} />

            {order.locker?.notify && (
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
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingRelease(true)}
                className="h-11 w-full rounded-lg border border-gray-300 px-4 text-base font-medium"
              >
                שחרר לוקר
              </button>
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
