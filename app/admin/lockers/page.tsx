'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { adminFetch } from '@/lib/admin-fetch'
import { copyToClipboard } from '@/lib/clipboard'
import { lockerNumberFromName } from '@/lib/lockers'
import type { LockSummary, Passcode, PasscodeType } from '@/lib/ttlock'

// TICKET-035 — the TTLock pilot screen. One padlock, no gateway, no order linkage:
// the owner opens this page at the locker, generates a code and reads it off the
// phone. Nothing is persisted.

const HOUR_MS = 3600 * 1000
/** Doc, passcode type 1: "only valid for once within 6 hours from the Start Time." */
const ONE_TIME_HOURS = 6

type LockState = {
  type: PasscodeType
  hours: number
  passcode?: Passcode
  /** The type the shown passcode was created with — the window text follows it. */
  passcodeType?: PasscodeType
  passcodeHours?: number
  error?: string
  busy?: boolean
}

const EMPTY: LockState = { type: 'one_time', hours: 72 }

/**
 * TICKET-072 — ספי הצבע של תגית הסוללה. החלטה של ה-Orchestrator ולא של הבעלים, ולכן הם
 * במקום אחד: אלה שני המספרים שמשנים, ושום ספרה אחרת לא מופיעה בקוד התגית.
 */
const BATTERY_OK = 50
const BATTERY_LOW = 20

/**
 * שמות מחלקה שלמים בכוונה, לעולם לא `bg-${tone}-100`: Tailwind סורק את טקסט המקור, ומחלקה
 * שנבנית בזמן ריצה פשוט אינה נוצרת ב-CSS. jsdom אינו יכול לראות את ההבדל — הוא משווה את
 * המחרוזת ולא פותר אותה לצבע — ולכן זה היה מתגלה רק בדפדפן, ורק אחרי שהצבע כבר נעלם מהמסך.
 * הניגודיות נמדדה מה-hex שהמחלקות האלה נפתרות אליו (WCAG, טקסט מול רקע התגית):
 * ירוק 8.30:1, כתום 8.18:1, אדום 8.20:1, אפור 9.37:1 — כולם מעל 4.5:1.
 * כתום ולא amber: amber כבר משמש בכרטיס הזה לשורת הקוד הישן ולאזהרת הסנכרון.
 */
const BATTERY_TONES = {
  green: 'bg-green-100 text-green-900',
  orange: 'bg-orange-100 text-orange-900',
  red: 'bg-red-100 text-red-900',
  unknown: 'bg-gray-100 text-gray-700',
} as const

/** 0% הוא קריאה תקינה ולכן אדום; רק null הוא «לא ידוע» — מכאן `=== null` ולא `!battery`. */
function batteryTone(battery: number | null): string {
  if (battery === null) return BATTERY_TONES.unknown
  if (battery >= BATTERY_OK) return BATTERY_TONES.green
  if (battery >= BATTERY_LOW) return BATTERY_TONES.orange
  return BATTERY_TONES.red
}

/**
 * TICKET-072 — תגית הסוללה, בראש הכרטיס ובצד הנגדי לשם הלוקר.
 *
 * «סוללה: 90%» הוא אלמנט אחד שזה כל הטקסט שלו, ולא «סוללה: » ו«90%» בשני אחים. זו אינה
 * קוסמטיקה: `getByText` משווה רק את צמתי הטקסט הישירים של אלמנט, וארבע טענות ותיקות בקובץ
 * הבדיקות מחפשות «55», «12», «סוללה: 55%» ו«סוללה: לא ידוע» — פיצול היה מפרק את כולן
 * («Found multiple elements»), ובדיקת הדפדפן משווה את אותה מחרוזת בדיוק.
 */
function BatteryTag({ battery }: { battery: number | null }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-sm font-semibold ${batteryTone(battery)}`}
    >
      {/* דקורטיבי: האחוז כתוב תמיד, ולכן הציור אינו מוסיף מידע ואינו נכנס לשם הנגיש. רוחב
          המילוי הוא ערך זמן-ריצה ולכן הוא style ולא מחלקה — אי אפשר לכתוב אותו כמחלקת
          Tailwind כלל; כלל «מחלקות קיימות בלבד» שבטיקט הוא על הצבעים, וכולם מחלקות. */}
      <span
        aria-hidden="true"
        className="flex h-3 w-6 items-center rounded-sm border border-current p-px"
      >
        {battery !== null && (
          <span
            data-battery-fill=""
            style={{ width: `${battery}%` }}
            className="h-full rounded-sm bg-current"
          />
        )}
      </span>
      סוללה: {battery === null ? 'לא ידוע' : `${battery}%`}
    </span>
  )
}

/**
 * TICKET-072 — הכרטיסים לפי מספר הלוקר, מהקטן לגדול, בהשוואה מספרית (10 אחרי 9). עותק
 * ממוין ולא `locks.sort()`: sort ממיין במקום ומשנה את המערך שב-state — באג React ולא סגנון.
 *
 * שם שאינו מספר מחזיר null מ-lockerNumberFromName ונדחף לסוף; בין שניים כאלה ההשוואה
 * מחזירה 0, כלומר סדר ההגעה, ש-Array.prototype.sort שומר (יציב מאז ES2019). זה אינו נשען על
 * מוניטין המנוע: MIXED_LOCKS בקובץ הבדיקות מצמיד את סדר הזנב בשלושה שמות לא-מספריים.
 */
function sortedByLockerNumber(locks: LockSummary[]): LockSummary[] {
  return [...locks].sort((a, b) => {
    const na = lockerNumberFromName(a.name)
    const nb = lockerNumberFromName(b.name)
    if (na === null || nb === null) return na === nb ? 0 : na === null ? 1 : -1
    return na - nb
  })
}

/** TICKET-045C — a row of GET /api/admin/ttlock/assignments (contract §4: no code, no passcodeId). */
type LockerAssignment = {
  lockId: number
  number: number
  orderId: string
  orderNumber: number
  customerName: string
  /**
   * TICKET-048B — the holder's window. Optional on purpose: an order written before
   * the route carried it has none, and unknown must not read as expired (045C).
   */
  end?: number
}

/**
 * TICKET-046D — one delete debt on one lock, from GET assignments (R62). `orderId`
 * is what «נסה שוב למחוק» sends: the retry route checks `orderId` AND `lockId` and
 * answers 400 without both. It is the same field the assignment rows already carry,
 * and like them it carries no code and no passcodeId (§4).
 */
type PendingDelete = {
  lockId: number
  end: number
  reason: string
  orderId: string
}

/**
 * TICKET-046D — settled in the contract (R56/R60) so that no UI commit invents a
 * sentence the owner reads. R35 bans the token itself from the screen: whatever
 * the route grows next reads as «תקלת סנכרון» and never as English debug text.
 */
const SYNC_WARNINGS: Record<string, string> = {
  sync_failed: 'לא הצלחנו לבדוק מול המנעולים כרגע — הרשימה עשויה להיות לא מעודכנת',
  sync_partial: 'לא הצלחנו לקרוא את כל ההיסטוריה של הלוקר — שחררו ידנית',
}
const UNKNOWN_SYNC_WARNING = 'תקלת סנכרון'
/** R62 — our own record that the delete succeeded and only the cleanup write failed. */
const CLEANUP_FAILED = 'cleanup_failed'

/**
 * R71 — the words follow the ACTION, not the record. On a live row the press
 * deletes a code at the lock; on a settled row it clears our own bookkeeping.
 * «הרישום לא נוקה» on a live row would hide the only thing the owner must know:
 * that the code may still open the locker.
 */
const RETRY_WORDS = {
  live: { busy: 'מוחק…', act: 'נסה שוב למחוק', failed: 'המחיקה לא הצליחה — הקוד עדיין עשוי לפתוח' },
  settled: { busy: 'מנקה…', act: 'נקה את הרישום', failed: 'לא הצלחנו לנקות את הרישום — נסו שוב' },
} as const

const wordsFor = (isLive: boolean) => (isLive ? RETRY_WORDS.live : RETRY_WORDS.settled)

function syncWarningText(token: unknown): string | null {
  if (typeof token !== 'string' || token.trim() === '') return null
  // Own keys only, exactly as errorText guards below: a token like 'toString' would
  // otherwise return an inherited function, which React renders as an empty box.
  return Object.prototype.hasOwnProperty.call(SYNC_WARNINGS, token)
    ? SYNC_WARNINGS[token]
    : UNKNOWN_SYNC_WARNING
}

/** TICKET-036 — the client's own failure tokens, which carry no TTLock errcode. */
const CLIENT_FAILURES: Record<string, string> = {
  non_json_response: 'TTLock החזיר תשובה לא תקינה',
  malformed_passcode_response: 'TTLock לא החזיר קוד',
  timeout: 'TTLock לא ענה בזמן (15 שניות)',
}

const HOURS_RANGE_ERROR = 'שעות תוקף: בין 1 ל-168'
/** TICKET-045C — the assignments request could not be read: occupancy stays unknown. */
const ASSIGNMENTS_LOAD_ERROR = 'לא הצלחנו לטעון את השיוכים ללוקרים'

function errorText(status: number, body: { error?: string; errcode?: number; errmsg?: string }): string {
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
  return `השרת החזיר שגיאה (${status})`
}

function formatWindowEnd(end: number): string {
  return new Date(end).toLocaleString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * TICKET-045C — the one line of information per lock card. `assignments === null`
 * means unknown (in flight, or the request failed): the line is then absent, because
 * an unknown state must not read as an empty locker.
 */
function HolderLine({
  lock,
  assignments,
}: {
  lock: LockSummary
  assignments: Map<number, LockerAssignment> | null
}) {
  // A lock whose name is not a locker number can never hold an order (contract §2),
  // so it is neither «פנוי» nor occupied.
  if (lockerNumberFromName(lock.name) === null) {
    return <p className="text-sm text-gray-500">לא משויך</p>
  }
  if (assignments === null) return null
  const holder = assignments.get(lock.lockId)
  if (!holder) return <p className="text-sm text-gray-500">פנוי</p>
  // TICKET-048B — `<=`, the same boundary as the order card, so one instant cannot
  // read as live here and expired there (R66). `typeof` and not `!holder.end`: a row
  // with no `end` is unknown, not expired, and `?? 0` would paint every locker red.
  const expired = typeof holder.end === 'number' && holder.end <= Date.now()
  return (
    <>
      {/* A SIBLING of the link, never inside it: inside, the accessible name becomes
          «הזמנה #1601 · ישראל ישראלי הקוד פג» — one run that makes a false claim
          about the order's name, and it would quietly break every assertion that
          matches the holder by that name. Expiry releases nothing: the parcel is
          inside, so the holder stays and the locker is still not «פנוי». */}
      {expired && <p className="text-sm font-medium text-red-700">הקוד פג</p>}
    <Link
      href={`/admin/orders?q=${holder.orderNumber}`}
      className="block min-h-[44px] break-words py-2 text-sm font-medium text-gray-900 underline sm:min-h-0 sm:py-0"
    >
      {'הזמנה '}
      {/* Measured, not assumed: «#1601» renders in that order in this RTL line both
          with and without this isolation. «#» is bidi class ET, and UAX#9 rule W5
          folds an ET next to digits into the number, so it never resolves as a
          neutral that the surrounding Hebrew pulls to RTL. The bdi stays as a belt
          for text that may change around it — it is not the fix for a reversal that
          anyone saw. (An earlier commit body of mine claimed the opposite; it was my
          own wrong reasoning, corrected here after measuring per character.) */}
      <bdi dir="ltr">#{holder.orderNumber}</bdi>
      {holder.customerName ? ` · ${holder.customerName}` : ''}
    </Link>
    </>
  )
}

/**
 * TICKET-046D — the stale-code line, for a locker that owes a delete.
 *
 * This sits BESIDE the holder line and not instead of it — a locker still openable
 * by an old code is half of what the owner is deciding on.
 *
 * TICKET-048B — this used to say a locker owing a code is by definition FREE, because
 * `releaseLocker` deleted the whole `locker` field in the same patch that recorded the
 * debt. True until 048A, and false since: `renewLockerCode` appends a debt for the old
 * code while the order KEEPS the locker, so this line can now appear beside a HOLDER
 * and not only beside «פנוי». It is already rendered as a sibling of `HolderLine` for
 * every lock with a debt and was never gated on «no holder», so the behaviour was
 * right while the reason given for it had stopped being true.
 *
 * Two rows, two actions, two names (R66). A `cleanup_failed` debt is our own record
 * that the delete succeeded and only the bookkeeping write failed, so its `end` is
 * in the future while NO live code opens the locker: it must not claim validity,
 * and its button cleans our record rather than retrying a delete that has nothing
 * left to delete (R29.2 clears it locally, with no gateway call).
 */
function StaleCodeLine({
  debts,
  busy,
  error,
  onAct,
}: {
  debts: PendingDelete[]
  busy: boolean
  error?: string
  onAct: (debt: PendingDelete) => void
}) {
  // R12/R15 — `end` is the truth about validity, and a lapsed code opens nothing,
  // so a lapsed debt says nothing here. The next assign prunes it (R28).
  const live = debts.filter((d) => d.end > Date.now() && d.reason !== CLEANUP_FAILED)
  const settled = debts.filter((d) => d.end > Date.now() && d.reason === CLEANUP_FAILED)
  const shown = live.length > 0 ? live : settled
  if (shown.length === 0) return null
  // The furthest end is the one that matters, the same definition the server uses
  // for "which debt matters" (R29.3).
  const debt = shown.reduce((a, b) => (b.end > a.end ? b : a), shown[0])
  const isLive = live.length > 0
  return (
    <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
      <p className="break-words font-medium">
        {isLive
          ? `קוד ישן עדיין תקף עד ${formatWindowEnd(debt.end)}`
          : 'הקוד כבר נמחק מהמנעול — נשאר רישום אצלנו שלא נוקה'}
      </p>
      <button
        type="button"
        onClick={() => onAct(debt)}
        disabled={busy}
        className="h-11 w-full rounded-lg border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-900 disabled:opacity-60 sm:w-auto"
      >
        {busy ? wordsFor(isLive).busy : wordsFor(isLive).act}
      </button>
      {error && (
        <p role="alert" className="break-words text-sm font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  )
}

export default function AdminLockersPage() {
  const [locks, setLocks] = useState<LockSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [assignments, setAssignments] = useState<Map<number, LockerAssignment> | null>(null)
  const [assignmentsError, setAssignmentsError] = useState<string | null>(null)
  const [syncWarning, setSyncWarning] = useState<string | null>(null)
  const [pendingDeletes, setPendingDeletes] = useState<PendingDelete[]>([])
  const [debtState, setDebtState] = useState<Record<number, { busy?: boolean; error?: string }>>({})
  const [state, setState] = useState<Record<number, LockState>>({})

  useEffect(() => {
    let alive = true
    // Resolves with the lockIds the page is showing — [] when the list could not be
    // read, and then there are no cards to hang occupancy or a debt on.
    const locksLoaded: Promise<number[]> = (async () => {
      try {
        const res = await adminFetch('/api/admin/ttlock/locks')
        const body = await res.json().catch(() => ({}))
        if (!alive) return []
        if (!res.ok) {
          setLoadError(errorText(res.status, body))
          setLocks([])
          return []
        }
        const loaded: LockSummary[] = Array.isArray(body.locks) ? body.locks : []
        setLocks(loaded)
        return loaded.map((lock) => lock.lockId)
      } catch {
        if (alive) {
          setLoadError('לא הצלחנו לטעון את רשימת המנעולים')
          setLocks([])
        }
        return []
      }
    })()
    ;(async (): Promise<void> => {
      // TICKET-046D — the two requests were independent until now. The debt query
      // is `array-contains-any` over the lockIds, and Firestore rejects an empty
      // list, so the ids have to be known before this call goes out. The page is
      // the right source for them and the sweep is not: R55 lets the sweep be
      // SKIPPED entirely when the budget is short, and the debts would then stop
      // being shown exactly when the page is busiest.
      // The first paint does not change: the cards are built from `locks` alone and
      // occupancy was always a layer that arrives after them.
      const ids = await locksLoaded
      if (!alive) return
      // The call itself is NOT conditional on having locks: when the lock list
      // fails this request still goes out and its alert is suppressed in favour of
      // the list's — behaviour a reviewer pinned, so it cannot grow. What is
      // conditional is only the parameter: Firestore rejects an empty
      // `array-contains-any`, so with no locks to ask about the route is asked
      // nothing about debts and answers without `pendingDeletes`.
      const query = ids.length > 0 ? `?lockIds=${ids.join(',')}` : ''
      try {
        const res = await adminFetch(`/api/admin/ttlock/assignments${query}`)
        const body = await res.json().catch(() => ({}))
        if (!alive) return
        if (!res.ok) {
          setAssignmentsError(errorText(res.status, body))
          return
        }
        // A warning is advisory and never blocks the list: §5 — the owner still
        // gets what is stored. An unknown token still says something in Hebrew.
        setSyncWarning(syncWarningText(body.syncWarning))
        setPendingDeletes(Array.isArray(body.pendingDeletes) ? body.pendingDeletes : [])
        // A 200 whose body carries no assignments array says nothing about occupancy.
        // Reading it as an empty list would mark every locker «פנוי» — the one mistake
        // here that costs a customer's parcel — so it stays unknown, like a failure.
        if (!Array.isArray(body.assignments)) {
          setAssignmentsError(ASSIGNMENTS_LOAD_ERROR)
          return
        }
        const rows: LockerAssignment[] = body.assignments
        setAssignments(new Map(rows.map((row) => [row.lockId, row])))
      } catch {
        if (alive) setAssignmentsError(ASSIGNMENTS_LOAD_ERROR)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const stateFor = (lockId: number): LockState => state[lockId] ?? EMPTY
  const patch = (lockId: number, next: Partial<LockState>) =>
    setState((prev) => ({ ...prev, [lockId]: { ...(prev[lockId] ?? EMPTY), ...next } }))

  /**
   * The same route for both labels: R29 gives it three jobs and it picks by the
   * debt's own state — a lapsed or `cleanup_failed` debt is cleared locally, and
   * only a live one spends a gateway call. The label says which of those the owner
   * is about to get; the decision itself stays on the server, in one place.
   */
  async function actOnDebt(debt: PendingDelete) {
    setDebtState((prev) => ({ ...prev, [debt.lockId]: { busy: true } }))
    try {
      const res = await adminFetch('/api/admin/ttlock/locker-delete-retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: debt.orderId, lockId: debt.lockId }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setDebtState((prev) => ({
          ...prev,
          [debt.lockId]: { error: errorText(res.status, body) },
        }))
        return
      }
      // Only what the server says it cleared: an answer that did not clear leaves
      // the line standing, because the code may still open the locker.
      if (body?.cleared === true) {
        // F3 — (lockId AND orderId). The retry clears ONE order's record for this
        // lock, so dropping every row on the lock would take another order's row
        // off the screen while the server still holds it: a row discarded on the
        // screen's own authority, back on the next reload.
        setPendingDeletes((prev) =>
          prev.filter((d) => d.lockId !== debt.lockId || d.orderId !== debt.orderId)
        )
        setDebtState((prev) => ({ ...prev, [debt.lockId]: {} }))
        return
      }
      setDebtState((prev) => ({
        ...prev,
        [debt.lockId]: { error: wordsFor(debt.reason !== CLEANUP_FAILED).failed },
      }))
    } catch {
      setDebtState((prev) => ({
        ...prev,
        [debt.lockId]: { error: wordsFor(debt.reason !== CLEANUP_FAILED).failed },
      }))
    }
  }

  async function generate(lock: LockSummary) {
    const current = stateFor(lock.lockId)
    // The hours field is disabled for a one-time code (its window is doc-fixed), so
    // the guard only applies to לתקופה. The route's 400 stays the server-side rule.
    if (current.type !== 'one_time' && !(current.hours >= 1 && current.hours <= 168)) {
      patch(lock.lockId, { busy: false, error: HOURS_RANGE_ERROR, passcode: undefined })
      return
    }
    patch(lock.lockId, { busy: true, error: undefined, passcode: undefined })
    try {
      const res = await adminFetch('/api/admin/ttlock/passcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lockId: lock.lockId, type: current.type, hours: current.hours }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        patch(lock.lockId, { busy: false, error: errorText(res.status, body) })
        return
      }
      // A 200 without a usable code must never render as an empty code box with a
      // validity line — that is what made a failed call look like a working code.
      const passcode = body as Passcode
      if (typeof passcode?.code !== 'string' || passcode.code.trim() === '') {
        patch(lock.lockId, { busy: false, error: CLIENT_FAILURES.malformed_passcode_response })
        return
      }
      patch(lock.lockId, {
        busy: false,
        passcode,
        passcodeType: current.type,
        passcodeHours: current.hours,
      })
    } catch {
      patch(lock.lockId, { busy: false, error: 'לא הצלחנו ליצור קוד' })
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">לוקרים</h1>
        <p className="text-sm text-gray-500">
          פיילוט: יצירת קוד מהשרת למנעול TTLock. הקוד לא נשמר — מעבירים אותו ללקוח מהמסך.
        </p>
      </header>

      {loadError && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
          {loadError}
        </p>
      )}

      {!loadError && assignmentsError && (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
          {assignmentsError}
        </p>
      )}

      {syncWarning && (
        <p
          role="status"
          className="break-words rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900"
        >
          {syncWarning}
        </p>
      )}

      {locks === null && <p className="text-sm text-gray-500">טוען מנעולים…</p>}

      {locks !== null && locks.length === 0 && !loadError && (
        <p className="text-sm text-gray-500">אין מנעולים בחשבון עדיין.</p>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {sortedByLockerNumber(locks ?? []).map((lock) => {
          const s = stateFor(lock.lockId)
          const oneTime = s.type === 'one_time'
          return (
            <section
              key={lock.lockId}
              data-lock-id={lock.lockId}
              className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
            >
              <div className="space-y-1">
                {/* min-w-0 כדי ש-break-words יוכל לכווץ את הכותרת: פריט flex לא יורד מתחת
                    לרוחב התוכן שלו בלי זה, ושם ארוך היה דוחף את התגית החוצה. אין כאן אף
                    מחלקה תלוית-viewport (sm:/md:/lg:/xl:) — בכוונה, כדי שמדידה ברוחב צר
                    תחסום גם את הכרטיס הצר שבדסקטופ. */}
                <div className="flex items-start justify-between gap-2">
                  <h2 className="min-w-0 break-words text-lg font-semibold">{lock.name}</h2>
                  <BatteryTag battery={lock.battery} />
                </div>
                <p className="text-sm text-gray-500">מזהה: {lock.lockId}</p>
                <HolderLine lock={lock} assignments={assignments} />
              </div>

              <StaleCodeLine
                debts={pendingDeletes.filter((d) => d.lockId === lock.lockId)}
                busy={debtState[lock.lockId]?.busy === true}
                error={debtState[lock.lockId]?.error}
                onAct={actOnDebt}
              />

              <div className="space-y-3">
                <div className="space-y-1">
                  <label htmlFor={`type-${lock.lockId}`} className="block text-sm font-medium">
                    סוג קוד
                  </label>
                  <select
                    id={`type-${lock.lockId}`}
                    value={s.type}
                    onChange={(e) => patch(lock.lockId, { type: e.target.value as PasscodeType })}
                    className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-base"
                  >
                    <option value="one_time">חד-פעמי</option>
                    <option value="period">לתקופה</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor={`hours-${lock.lockId}`} className="block text-sm font-medium">
                    שעות תוקף
                  </label>
                  <input
                    id={`hours-${lock.lockId}`}
                    type="number"
                    min={1}
                    max={168}
                    value={s.hours}
                    disabled={oneTime}
                    onChange={(e) => patch(lock.lockId, { hours: Number(e.target.value) })}
                    className="h-11 w-full rounded-lg border border-gray-300 px-3 text-base disabled:bg-gray-100 disabled:text-gray-400"
                  />
                  {oneTime && (
                    <p className="text-xs text-gray-500">בקוד חד-פעמי התוקף קבוע ולא תלוי בשדה הזה.</p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => generate(lock)}
                  disabled={s.busy}
                  className="h-11 w-full rounded-lg bg-gray-900 px-4 text-base font-semibold text-white disabled:opacity-60"
                >
                  {s.busy ? 'מייצר…' : 'צור קוד'}
                </button>
              </div>

              {s.error && (
                <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
                  {s.error}
                </p>
              )}

              {s.passcode && (
                <div className="space-y-2 rounded-lg bg-gray-50 p-4 text-center">
                  <span
                    dir="ltr"
                    className="block select-all font-mono text-3xl font-bold tracking-widest"
                  >
                    {s.passcode.code}
                  </span>
                  <p className="text-sm text-gray-600">
                    {s.passcodeType === 'one_time'
                      ? `קוד חד-פעמי — תקף לשימוש אחד בתוך ${ONE_TIME_HOURS} שעות מעכשיו`
                      : `תקף ${s.passcodeHours} שעות — עד ${formatWindowEnd(s.passcode.end)}`}
                  </p>
                  <button
                    type="button"
                    onClick={() => copyToClipboard(s.passcode!.code)}
                    className="h-11 w-full rounded-lg border border-gray-300 px-4 text-base font-medium"
                  >
                    העתק
                  </button>
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
