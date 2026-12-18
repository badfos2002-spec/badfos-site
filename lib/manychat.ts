/**
 * ManyChat API helpers (server-only) — auto WhatsApp recovery for abandoned carts.
 *
 * Requires MANYCHAT_API_TOKEN (set in Vercel; absent locally — handled gracefully).
 * Auto-send additionally requires MANYCHAT_RECOVERY_FLOW_NS (the WhatsApp template
 * flow, pending Meta approval) — until it exists, sendRecoveryWhatsApp skips silently.
 *
 * All ManyChat responses look like { status: 'success', data: ... }.
 */

const MANYCHAT_API = 'https://api.manychat.com'
const COUPON_FIELD_NAME = 'coupon_code'
// Mirror TEXT custom field populated by a ManyChat Rule with the WhatsApp ID
// for every new contact. Needed because WhatsApp-only contacts store the number
// as wa_id and their `phone` SYSTEM field is empty, so findBySystemField can
// never find them (known ManyChat limitation).
const WA_PHONE_FIELD_NAME = 'wa_phone'

/**
 * Normalize an Israeli mobile number to E.164 (+9725XXXXXXXX).
 * Accepts '05X-XXXXXXX', '9725XXXXXXXX', '+972 5X ...', '009725XXXXXXXX'.
 * Returns null if it doesn't look like an IL mobile.
 */
export function normalizeIlPhone(phone: string): string | null {
  let digits = (phone || '').replace(/\D/g, '')
  if (digits.startsWith('00972')) digits = digits.slice(2)
  if (/^05\d{8}$/.test(digits)) return `+972${digits.slice(1)}`
  if (/^9725\d{8}$/.test(digits)) return `+${digits}`
  return null
}

async function mcFetch(path: string, init?: RequestInit): Promise<any> {
  const token = process.env.MANYCHAT_API_TOKEN
  if (!token) throw new Error('MANYCHAT_API_TOKEN not configured')

  const res = await fetch(`${MANYCHAT_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  })
  const text = await res.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {
    // non-JSON response — handled below
  }
  if (!res.ok || json?.status !== 'success') {
    throw new Error(`ManyChat ${path} failed (${res.status}): ${text.slice(0, 300)}`)
  }
  return json
}

/** Resolve a ManyChat custom field id by name via getCustomFields. */
async function getFieldIdByName(name: string): Promise<number | string | null> {
  const fields = await mcFetch('/fb/page/getCustomFields')
  const field = (fields?.data || []).find((f: any) => f?.name === name)
  return field?.id ?? null
}

/**
 * Look up a subscriber via the `wa_phone` mirror custom field
 * (findByCustomField), trying each phone format in order (bare '972...'
 * first — that's what the ManyChat Rule writes). Best-effort: any failure
 * (field missing, API error, no match) is a miss, never an error.
 * Response shape: { status: 'success', data: [ ...subscribers ] }.
 */
async function findSubscriberByWaPhone(variants: string[]): Promise<string | null> {
  try {
    const fieldId = await getFieldIdByName(WA_PHONE_FIELD_NAME)
    if (!fieldId) return null
    for (const variant of variants) {
      try {
        const found = await mcFetch(
          `/fb/subscriber/findByCustomField?field_id=${encodeURIComponent(String(fieldId))}&field_value=${encodeURIComponent(variant)}`
        )
        const id = found?.data?.[0]?.id
        if (id) return String(id)
      } catch {
        // miss — try next format
      }
    }
  } catch {
    // getCustomFields failed — fall back to system-field lookup
  }
  return null
}

/**
 * Try findBySystemField with each phone format in order. ManyChat stores the
 * WhatsApp wa_id WITHOUT a plus ('972...'), so bare-972 must be tried first.
 * "Not found"-style non-success responses are treated as a miss, not an error.
 * NOTE: only finds contacts whose `phone` SYSTEM field is set — WhatsApp-only
 * contacts won't match here; that's what findSubscriberByWaPhone is for.
 */
async function findSubscriberByPhone(variants: string[]): Promise<string | null> {
  for (const variant of variants) {
    try {
      const found = await mcFetch(
        `/fb/subscriber/findBySystemField?phone=${encodeURIComponent(variant)}`
      )
      const id = found?.data?.id
      if (id) return String(id)
    } catch {
      // miss (ManyChat returns non-success when not found) — try next format
    }
  }
  return null
}

/** Full lookup: wa_phone mirror custom field first, then the phone system field. */
async function findSubscriber(variants: string[]): Promise<string | null> {
  return (await findSubscriberByWaPhone(variants)) ?? (await findSubscriberByPhone(variants))
}

/**
 * Last-resort lookup: search subscribers by name (findByName does substring
 * matching) and return the one whose WhatsApp identity matches the given
 * wa_id by last-9-digits comparison (handles '05X' vs '9725X' forms).
 * Needed for contacts that messaged the business BEFORE the wa_phone mirror
 * automation existed: their wa_phone custom field AND phone system field are
 * both empty, so the two phone lookups can never find them.
 * Best-effort: any API error or missing field is a miss (null), never throws.
 */
async function findByNameMatchingWaId(fullName: string, waId: string): Promise<string | null> {
  try {
    const name = fullName.trim()
    const last9 = (waId || '').replace(/\D/g, '').slice(-9)
    if (!name || last9.length < 9) return null

    const found = await mcFetch(`/fb/subscriber/findByName?name=${encodeURIComponent(name)}`)
    const candidates: any[] = Array.isArray(found?.data)
      ? found.data
      : found?.data
        ? [found.data]
        : []

    for (const candidate of candidates) {
      const matches = [candidate?.whatsapp_phone, candidate?.wa_id, candidate?.phone].some(
        (p) => {
          const digits = String(p ?? '').replace(/\D/g, '')
          return digits.length >= 9 && digits.slice(-9) === last9
        }
      )
      if (matches && candidate?.id != null) return String(candidate.id)
    }
  } catch {
    // best-effort — treated as a miss
  }
  return null
}

/**
 * Find a ManyChat subscriber by phone, or create one (with WhatsApp opt-in).
 * Returns the subscriber id.
 *
 * Lookup order: `wa_phone` mirror custom field → `phone` system field → create.
 * Searches with both '972...' (ManyChat wa_id format, no plus) and '+972...'.
 * Creation uses whatsapp_phone + WhatsApp opt-in only (account has no SMS
 * channel), and mirrors the number into `wa_phone` for future lookups.
 * If createSubscriber says the WhatsApp ID already exists, re-finds instead
 * of failing (the create error body usually carries the exact wa_id); if that
 * still misses, falls back to findByName + wa_id verification (and self-heals
 * wa_phone on match).
 */
export async function findOrCreateSubscriber(
  phone: string,
  firstName: string,
  lastName: string,
  consentPhrase = 'אישור תקנון בהזמנה באתר badfos.co.il'
): Promise<string> {
  const bare = phone.replace(/^\+/, '') // '972...' — ManyChat wa_id format
  const variants = [bare, `+${bare}`]

  const existing = await findSubscriber(variants)
  if (existing) return existing

  try {
    const created = await mcFetch('/fb/subscriber/createSubscriber', {
      method: 'POST',
      body: JSON.stringify({
        whatsapp_phone: phone,
        first_name: firstName,
        last_name: lastName,
        has_opt_in_whatsapp: true,
        consent_phrase: consentPhrase,
      }),
    })
    const id = created?.data?.id
    if (!id) throw new Error('ManyChat createSubscriber returned no subscriber id')
    // Mirror the number into the wa_phone custom field so future lookups
    // (which check wa_phone first) find this contact. Non-fatal on failure —
    // the subscriber was created successfully either way.
    try {
      const waFieldId = await getFieldIdByName(WA_PHONE_FIELD_NAME)
      if (waFieldId) {
        await mcFetch('/fb/subscriber/setCustomField', {
          method: 'POST',
          body: JSON.stringify({
            subscriber_id: String(id),
            field_id: waFieldId,
            field_value: bare,
          }),
        })
      }
    } catch {
      // best-effort mirror — ignore
    }
    return String(id)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)

    // Contact exists in ManyChat but the initial find missed it — retry the
    // find, preferring the exact wa_id from the error body
    // (e.g. "This WhatsApp ID already exists: 972549213258")
    if (/already exists/i.test(msg)) {
      const waId = msg.match(/already exists\D*(\d{10,15})/i)?.[1]
      const retryVariants = waId ? [waId, `+${waId}`, ...variants] : variants
      const refound = await findSubscriber(retryVariants)
      if (refound) return refound

      // Third fallback: contact predates the wa_phone mirror automation, so
      // both phone lookups miss — search by name and verify by wa_id.
      const byName = await findByNameMatchingWaId(`${firstName} ${lastName}`, waId ?? bare)
      if (byName) {
        // Self-heal: mirror the wa_id into wa_phone so future lookups find
        // this contact directly. Non-fatal on failure.
        try {
          const waFieldId = await getFieldIdByName(WA_PHONE_FIELD_NAME)
          if (waFieldId) {
            await mcFetch('/fb/subscriber/setCustomField', {
              method: 'POST',
              body: JSON.stringify({
                subscriber_id: byName,
                field_id: waFieldId,
                field_value: waId ?? bare,
              }),
            })
          }
        } catch {
          // best-effort mirror — ignore
        }
        return byName
      }

      throw new Error(
        `ManyChat says WhatsApp ID already exists but subscriber not findable — ${msg}`
      )
    }

    // New contact blocked by ManyChat account permissions — not a code bug
    if (/permission denied to import phone/i.test(msg)) {
      throw new Error(
        `ManyChat account permission blocks importing new phone contacts ("Permission denied to import phone") — enable phone import in ManyChat settings. ${msg}`
      )
    }

    throw e
  }
}

/** Set the subscriber's `coupon_code` custom field to the given coupon. */
export async function setCouponField(subscriberId: string, coupon: string): Promise<void> {
  const fieldId = await getFieldIdByName(COUPON_FIELD_NAME)
  if (!fieldId) throw new Error(`ManyChat custom field '${COUPON_FIELD_NAME}' not found`)

  await mcFetch('/fb/subscriber/setCustomField', {
    method: 'POST',
    body: JSON.stringify({
      subscriber_id: subscriberId,
      field_id: fieldId,
      field_value: coupon,
    }),
  })
}

/** Trigger a ManyChat flow (the approved WhatsApp template) for a subscriber. */
export async function sendFlow(subscriberId: string, flowNs: string): Promise<void> {
  await mcFetch('/fb/sending/sendFlow', {
    method: 'POST',
    body: JSON.stringify({ subscriber_id: subscriberId, flow_ns: flowNs }),
  })
}

export interface PickupReadySendInput {
  phone: string
  firstName: string
  lastName: string
  /** נוסח ההסכמה ביצירת מנוי חדש (ברירת מחדל: תקנון האתר) — להזמנה ידנית נוסח אחר. */
  consentPhrase?: string
}

/**
 * Best-effort "order ready for pickup" WhatsApp: find/create subscriber,
 * trigger the pickup-ready flow (MANYCHAT_PICKUP_FLOW_NS). Never throws.
 */
export async function sendPickupReadyWhatsApp(
  input: PickupReadySendInput
): Promise<RecoverySendResult> {
  try {
    if (!process.env.MANYCHAT_API_TOKEN) {
      return { sent: false, reason: 'missing MANYCHAT_API_TOKEN' }
    }
    const flowNs = process.env.MANYCHAT_PICKUP_FLOW_NS
    if (!flowNs) {
      console.log('ManyChat pickup-ready skipped: MANYCHAT_PICKUP_FLOW_NS not set')
      return { sent: false, reason: 'MANYCHAT_PICKUP_FLOW_NS not set' }
    }
    const phone = normalizeIlPhone(input.phone)
    if (!phone) {
      // R35 — טוקן יציב בלי המספר: הסיבה נשמרת על ההזמנה ומוצגת בכרטיס האדמין.
      return { sent: false, reason: 'bad_phone' }
    }

    const subscriberId = await findOrCreateSubscriber(phone, input.firstName, input.lastName, input.consentPhrase)
    await sendFlow(subscriberId, flowNs)

    console.log(`ManyChat pickup-ready WhatsApp sent to ${phone}`)
    return { sent: true }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    console.error('ManyChat pickup-ready failed:', reason)
    return { sent: false, reason }
  }
}

/**
 * TICKET-047 — שמות שלושת שדות המנוי שהודעת «פרטי האיסוף» קוראת לפי שם (R43:
 * התבנית המאושרת עצמה בלי הקוד; ההודעה החופשית שאחרי לחיצת הלקוח היא שמרנדרת
 * אותם). השמות מדויקים: שם שגוי אינו נפתר למזהה, ומה שמגיע ללקוח הוא הודעה עם
 * משתנה ריק במקום מספר הלוקר — ואי אפשר להחזיר הודעה שיצאה.
 */
const LOCKER_FIELD_NAMES = {
  number: 'locker_number',
  code: 'locker_code',
  validUntil: 'locker_valid_until',
} as const

const HOUR_MS = 60 * 60 * 1000

/**
 * R18 — שלוש הסיבות שהן **פער תצורה** ולא תקלה. הן קבועות כאן כי מי שמייצר אותן
 * ומי שמזהה אותן חייבים לקרוא את אותן המחרוזות בדיוק: מתג «מוכן לאיסוף» נופל
 * לשולח הגנרי אך ורק עליהן, ואסור שתקלת API תתחפש לפער תצורה.
 */
const LOCKER_REASON_NO_TOKEN = 'missing MANYCHAT_API_TOKEN'
const LOCKER_REASON_NO_FLOW_NS = 'MANYCHAT_PICKUP_LOCKER_FLOW_NS not set'
const LOCKER_REASON_FIELDS_MISSING = 'ManyChat custom field(s) not found:'

/** R18 — האם רגל הוואטסאפ של הלוקר דולגה בגלל תצורה חסרה (ולכן מותר ליפול לאחור). */
export function isLockerConfigGap(reason?: string): boolean {
  if (!reason) return false
  return (
    reason === LOCKER_REASON_NO_TOKEN ||
    reason === LOCKER_REASON_NO_FLOW_NS ||
    reason.startsWith(LOCKER_REASON_FIELDS_MISSING)
  )
}

/** חלון קוד חד-פעמי, כפי ש-TTLock קובע אותו (lib/ttlock.ts ONE_TIME_WINDOW_MS). */
const ONE_TIME_HOURS = 6

/**
 * TICKET-047 — מה שהלקוח שומע על תוקף הקוד: **משך ולא תאריך** (החלטת משתמש,
 * 18.12.2026). משפט התבנית סביבו הוא «הקוד תקף ל-{{locker_valid_until}} מרגע
 * קבלת ההודעה», ולכן הערך כאן הוא «72 שעות» / «6 שעות (לשימוש אחד)» בלבד. מועד
 * הסיום המדויק נשאר בכרטיס האדמין. מיוצא כי גם המייל אומר את אותו הניסוח, ושני
 * נוסחים שונים לאותו דבר הם באג שמתגלה אצל הלקוח.
 *
 * R19 — העיגול כלפי מטה: hours מאומת 1..168 בלי בדיקת שלמות, ו-2.5 שעות שמוצגות
 * כ-3 מבטיחות חצי שעה שהמנעול לא יכבד. לכל ערך שלם אין הבדל.
 */
export function lockerValidUntilText(input: {
  type: 'one_time' | 'period'
  start: number
  end: number
}): string {
  if (input.type === 'one_time') return `${ONE_TIME_HOURS} שעות (לשימוש אחד)`
  const hours = Math.floor((input.end - input.start) / HOUR_MS)
  // R26 — הערך עומד לבדו בתוך משפט התבנית, ולכן הוא חייב להיות תקין דקדוקית:
  // «1 שעות» ו«2 שעות» היו מגיעים ככה ללקוח.
  if (hours === 1) return 'שעה אחת'
  if (hours === 2) return 'שעתיים'
  return `${hours} שעות`
}

/**
 * R27 — האם אפשר בכלל לנסח משך מהחלון השמור. חלון אפס, הפוך, לא סופי או קצר
 * משעה מסרב לשליחה: «NaN שעות» או «0 שעות» בתוך תבנית מאושרת גרוע מאי-שליחה,
 * וסירוב שקט משאיר את השחיתות שמתחת גלויה. קוד חד-פעמי תמיד שמיש — שש השעות שלו
 * קבועות בדוק ואינן נגזרות ממסמך ההזמנה.
 */
export function isUsableLockerWindow(window: {
  type: 'one_time' | 'period'
  start: number
  end: number
}): boolean {
  if (window.type === 'one_time') return true
  if (!Number.isFinite(window.start) || !Number.isFinite(window.end)) return false
  return Math.floor((window.end - window.start) / HOUR_MS) >= 1
}

/**
 * מזהי כמה שדות מותאמים מקריאת getCustomFields אחת. שם שחסר בחשבון זורק — ושם
 * כזה אינו תקלה אלא שדה שעוד לא נוצר ב-ManyChat, ולכן הקורא מסמן אותו
 * כ-configMissing.
 */
async function getFieldIdsByName(names: string[]): Promise<Map<string, number | string>> {
  const fields = await mcFetch('/fb/page/getCustomFields')
  const byName = new Map<string, number | string>()
  for (const field of fields?.data || []) {
    if (field?.name != null && field?.id != null) byName.set(String(field.name), field.id)
  }
  const missing = names.filter((name) => !byName.has(name))
  if (missing.length > 0) {
    throw new LockerFieldsMissingError(`${LOCKER_REASON_FIELDS_MISSING} ${missing.join(', ')}`)
  }
  return byName
}

/** שם שדה שאינו קיים בחשבון ManyChat — פער תצורה, לא תקלת API. */
class LockerFieldsMissingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LockerFieldsMissingError'
  }
}

async function setCustomFieldById(
  subscriberId: string,
  fieldId: number | string,
  value: string
): Promise<void> {
  await mcFetch('/fb/subscriber/setCustomField', {
    method: 'POST',
    body: JSON.stringify({ subscriber_id: subscriberId, field_id: fieldId, field_value: value }),
  })
}

/**
 * הקוד לא מגיע לשום סיבה ולשום שורת לוג. mcFetch מעתיק 300 תווים מגוף התשובה
 * הכושלת אל ההודעה, וגוף כזה עשוי להחזיר בדיוק את ה-field_value ששלחנו.
 */
function withoutCode(text: string, code: string): string {
  return code ? text.split(code).join('***') : text
}

export interface LockerReadySendInput {
  phone: string
  firstName: string
  lastName: string
  /** מספר הלוקר כפי שנשמר על ההזמנה (שם המנעול ב-TTLock בזמן השיוך) */
  lockerNumber: number
  /** הקוד — נוסע אך ורק כערך של שדה ב-ManyChat, לעולם לא ללוג ולא לסיבה */
  code: string
  type: 'one_time' | 'period'
  /** חלון הקוד כפי שנשמר על ההזמנה (ms); ממנו נגזר «<N> שעות» */
  start: number
  end: number
  /** נוסח ההסכמה ביצירת מנוי חדש (ברירת מחדל: תקנון האתר) — להזמנה ידנית נוסח אחר */
  consentPhrase?: string
}

export interface LockerReadySendResult extends RecoverySendResult {
  /**
   * R18 — דילוג מפני שהתצורה חסרה (אין טוקן, אין MANYCHAT_PICKUP_LOCKER_FLOW_NS,
   * או ששם שדה עוד לא נוצר בחשבון), להבדיל מתקלת API. רק על הדגל הזה מתג
   * «מוכן לאיסוף» נופל לאחור לשולח הגנרי: תקלה לא מתחפשת להודעה אחרת.
   */
  configMissing?: boolean
}

/**
 * Best-effort «מוכן לאיסוף בלוקר» WhatsApp: find/create subscriber, set the three
 * custom fields, then trigger MANYCHAT_PICKUP_LOCKER_FLOW_NS. Never throws.
 *
 * סדר הפעולות הוא התוכן: ה-flow מופעל אך ורק אחרי ששלושת השדות נכתבו, כי הלקוח
 * יכול ללחוץ «פרטי האיסוף» מיד — ושדה שנכתב אחרי ה-flow עלול להיקרא ריק ולשלוח
 * מספר לוקר ריק.
 */
export async function sendLockerReadyWhatsApp(
  input: LockerReadySendInput
): Promise<LockerReadySendResult> {
  try {
    if (!process.env.MANYCHAT_API_TOKEN) {
      return { sent: false, reason: LOCKER_REASON_NO_TOKEN, configMissing: true }
    }
    const flowNs = process.env.MANYCHAT_PICKUP_LOCKER_FLOW_NS
    if (!flowNs) {
      // הנתיב החי היום: התבנית עוד לא אושרה והערך לא קיים בפרודקשן.
      console.log('ManyChat locker-ready skipped: MANYCHAT_PICKUP_LOCKER_FLOW_NS not set')
      return { sent: false, reason: LOCKER_REASON_NO_FLOW_NS, configMissing: true }
    }
    const phone = normalizeIlPhone(input.phone)
    if (!phone) {
      // R35 — טוקן יציב בלי המספר: הסיבה נשמרת על ההזמנה ומוצגת בכרטיס האדמין.
      return { sent: false, reason: 'bad_phone' }
    }
    // R27 — לפני כל קריאת API: מה שאין ממנו משך לא נשלח בכלל.
    if (!isUsableLockerWindow(input)) {
      return { sent: false, reason: 'bad_locker_window' }
    }

    const subscriberId = await findOrCreateSubscriber(
      phone,
      input.firstName,
      input.lastName,
      input.consentPhrase
    )
    const ids = await getFieldIdsByName([
      LOCKER_FIELD_NAMES.number,
      LOCKER_FIELD_NAMES.code,
      LOCKER_FIELD_NAMES.validUntil,
    ])
    await setCustomFieldById(subscriberId, ids.get(LOCKER_FIELD_NAMES.number)!, String(input.lockerNumber))
    await setCustomFieldById(subscriberId, ids.get(LOCKER_FIELD_NAMES.code)!, input.code)
    await setCustomFieldById(subscriberId, ids.get(LOCKER_FIELD_NAMES.validUntil)!, lockerValidUntilText(input))
    await sendFlow(subscriberId, flowNs)

    console.log(`ManyChat locker-ready WhatsApp sent to ${phone}`)
    return { sent: true }
  } catch (e) {
    const reason = withoutCode(e instanceof Error ? e.message : String(e), input.code)
    console.error('ManyChat locker-ready failed:', reason)
    return e instanceof LockerFieldsMissingError
      ? { sent: false, reason, configMissing: true }
      : { sent: false, reason }
  }
}

export interface LeadNoAnswerSendInput {
  phone: string
  firstName: string
  lastName: string
}

/**
 * Best-effort "we called but you didn't answer" WhatsApp to a lead:
 * find/create subscriber, trigger the lead-no-answer flow
 * (MANYCHAT_LEAD_NOANSWER_FLOW_NS). Never throws.
 */
export async function sendLeadNoAnswerWhatsApp(
  input: LeadNoAnswerSendInput
): Promise<RecoverySendResult> {
  try {
    if (!process.env.MANYCHAT_API_TOKEN) {
      return { sent: false, reason: 'missing MANYCHAT_API_TOKEN' }
    }
    const flowNs = process.env.MANYCHAT_LEAD_NOANSWER_FLOW_NS
    if (!flowNs) {
      console.log('ManyChat lead-no-answer skipped: MANYCHAT_LEAD_NOANSWER_FLOW_NS not set')
      return { sent: false, reason: 'MANYCHAT_LEAD_NOANSWER_FLOW_NS not set' }
    }
    const phone = normalizeIlPhone(input.phone)
    if (!phone) {
      // R35 — טוקן יציב בלי המספר: הסיבה נשמרת על ההזמנה ומוצגת בכרטיס האדמין.
      return { sent: false, reason: 'bad_phone' }
    }

    const subscriberId = await findOrCreateSubscriber(phone, input.firstName, input.lastName)
    await sendFlow(subscriberId, flowNs)

    console.log(`ManyChat lead-no-answer WhatsApp sent to ${phone}`)
    return { sent: true }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    console.error('ManyChat lead-no-answer failed:', reason)
    return { sent: false, reason }
  }
}

export interface RecoverySendInput {
  orderId: string
  orderNumber: number
  firstName: string
  lastName: string
  phone: string
  couponCode: string
}

export interface RecoverySendResult {
  sent: boolean
  reason?: string
}

/**
 * Best-effort auto WhatsApp recovery: find/create subscriber, set the coupon
 * custom field, trigger the recovery flow. Never throws.
 */
export async function sendRecoveryWhatsApp(input: RecoverySendInput): Promise<RecoverySendResult> {
  try {
    if (!process.env.MANYCHAT_API_TOKEN) {
      return { sent: false, reason: 'missing MANYCHAT_API_TOKEN' }
    }
    const flowNs = process.env.MANYCHAT_RECOVERY_FLOW_NS
    if (!flowNs) {
      // Flow not configured yet (pending Meta approval) — skip silently
      console.log(
        `ManyChat recovery skipped for order #${input.orderNumber}: MANYCHAT_RECOVERY_FLOW_NS not set`
      )
      return { sent: false, reason: 'missing MANYCHAT_RECOVERY_FLOW_NS' }
    }
    const phone = normalizeIlPhone(input.phone)
    if (!phone) {
      // R35 — טוקן יציב בלי המספר: הסיבה נשמרת על ההזמנה ומוצגת בכרטיס האדמין.
      return { sent: false, reason: 'bad_phone' }
    }

    const subscriberId = await findOrCreateSubscriber(phone, input.firstName, input.lastName)
    await setCouponField(subscriberId, input.couponCode)
    await sendFlow(subscriberId, flowNs)

    console.log(
      `ManyChat recovery WhatsApp sent for order #${input.orderNumber} (${input.orderId}), coupon ${input.couponCode}`
    )
    return { sent: true }
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    console.error(`ManyChat recovery failed for order #${input.orderNumber}:`, reason)
    return { sent: false, reason }
  }
}
