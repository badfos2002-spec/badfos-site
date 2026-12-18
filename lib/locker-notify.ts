/**
 * TICKET-047 — מודיע ללקוח שההזמנה מחכה בלוקר (וואטסאפ + מייל) ורושם את התוצאה
 * על ההזמנה. לא זורק לעולם: כישלון שליחה אינו מבטל שיוך שכבר נשמר.
 *
 * R43 — מטא אישרה את התבנית **בלי הקוד**: היא נושאת כפתור «פרטי האיסוף», ורק
 * בלחיצה יוצאת הודעה חופשית עם מספר הלוקר, הקוד והתוקף. כלומר רגל הוואטסאפ
 * מוציאה את התבנית, והקוד מגיע שם רק אחרי לחיצת הלקוח; המייל נושא אותו ישירות.
 */
import { adminDb } from '@/lib/firebase-admin'
import { isUsableLockerWindow, lockerValidUntilText, sendLockerReadyWhatsApp } from '@/lib/manychat'
import { isSingleEmail, resendConfigured, sendEmail } from '@/lib/order-emails'
import { LockerReadyEmail } from '@/lib/email-templates/locker-ready'
import { isManualOrder } from '@/lib/manual-order'
import type { LockerNotify, LockerNotifyLeg, OrderLocker } from '@/lib/types'

/**
 * נוסח ההסכמה למנוי ManyChat חדש של הזמנה שנלקחה בטלפון: הלקוח לא אישר את תקנון
 * האתר, הוא מסר טלפון בשיחה. מיוצא כי app/api/pickup-ready/route.ts שולח את אותו
 * הנוסח, ושני עותקים של מחרוזת שמצטטת סעיף בתקנון נפרדים זה מזה בשקט.
 */
export const MANUAL_CONSENT_PHRASE =
  'מסירת טלפון בהזמנה טלפונית/וואטסאפ — הודעות תפעוליות על ההזמנה (מדיניות פרטיות סעיף 2, תקנון 14.3)'

/**
 * מועד הסיום המדויק «d/m H:M» בשעון ישראל, לסוגריים שאחרי המשך במייל. נבנה
 * מ-formatToParts ולא מ-toLocaleString, כי כאן הפורמט מובטח ולא תלוי בלוקאל של
 * השרת; אזור הזמן ננעל במפורש, כי שרת Vercel רץ ב-UTC.
 */
function formatIsraelDateTime(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms))
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('day')}/${get('month')} ${get('hour')}:${get('minute')}`
}

/** R20 — מפתח reason נכתב רק כשיש סיבה: undefined זורק ב-Admin SDK בתוך הטרנזקציה. */
function leg(sent: boolean, reason?: string): LockerNotifyLeg {
  return { sent, ...(reason ? { reason } : {}), at: Date.now() }
}

type Customer = { firstName?: string; lastName?: string; email?: string; phone?: string }

/**
 * מייל «ההזמנה מחכה בלוקר» מהשרת בלבד (אותו מנגנון כמו design_mockup): הכתובת
 * והתוכן נקראים ממסמך ההזמנה, ולא מגוף בקשה של דפדפן (§8.1).
 */
async function sendLockerReadyEmail(input: {
  orderNumber: number
  customer: Customer
  locker: OrderLocker
}): Promise<LockerNotifyLeg> {
  const to = input.customer?.email
  if (!isSingleEmail(to)) return leg(false, 'no_email')
  if (!resendConfigured()) return leg(false, 'resend_not_configured')

  try {
    await sendEmail(
      to,
      `ההזמנה מחכה לך בלוקר ${input.locker.number} — הזמנה #${input.orderNumber}`,
      LockerReadyEmail({
        orderNumber: input.orderNumber,
        firstName: String(input.customer?.firstName ?? ''),
        lockerNumber: input.locker.number,
        code: input.locker.code,
        validUntil: lockerValidUntilText(input.locker),
        validUntilExact: formatIsraelDateTime(input.locker.end),
      })
    )
    return leg(true)
  } catch (e) {
    // טוקן קבוע ולא הודעת השגיאה: הכרטיס מתרגם טוקנים לעברית, והודעה של Resend
    // עלולה לשאת את גוף המייל — ובו הקוד. שם המחלקה נשאר בלוג לאבחון.
    console.error(
      `[LOCKER] locker_ready email failed for order #${input.orderNumber}:`,
      e instanceof Error ? e.name : 'unknown error'
    )
    return leg(false, 'email_failed')
  }
}

/**
 * שתי הרגליים במקביל ובלתי תלויות: כישלון של אחת לא מונע את השנייה, וגם זריקה לא
 * מפילה את התהליך — היום רגל הוואטסאפ היא זאת שמדולגת, והמייל נושא את הפיצ'ר.
 */
async function sendBothLegs(input: {
  orderNumber: number
  customer: Customer
  locker: OrderLocker
  data: FirebaseFirestore.DocumentData | undefined
}): Promise<LockerNotify> {
  const { orderNumber, customer, locker } = input
  const [whatsapp, email] = await Promise.all([
    sendLockerReadyWhatsApp({
      phone: customer.phone ?? '',
      firstName: customer.firstName ?? '',
      lastName: customer.lastName ?? '',
      lockerNumber: locker.number,
      code: locker.code,
      type: locker.type,
      start: locker.start,
      end: locker.end,
      ...(isManualOrder(input.data) ? { consentPhrase: MANUAL_CONSENT_PHRASE } : {}),
    })
      .then((r) => leg(r.sent, r.reason))
      .catch((e) => {
        // השולח עצמו לא זורק; זריקה כאן היא באג או תקלה בתשתית, ולכן טוקן קבוע.
        console.error(
          `[LOCKER] locker-ready WhatsApp threw for order #${orderNumber}:`,
          e instanceof Error ? e.name : 'unknown error'
        )
        return leg(false, 'whatsapp_failed')
      }),
    sendLockerReadyEmail({ orderNumber, customer, locker }),
  ])
  return { whatsapp, email }
}

export async function notifyLockerCustomer(input: {
  orderId: string
  /** §6 — הרישום נכתב רק אם ההזמנה עדיין מחזיקה את אותו קוד */
  expectedPasscodeId: number
}): Promise<LockerNotify> {
  const ref = adminDb.collection('orders').doc(input.orderId)
  const snap = await ref.get()
  const data = snap.exists ? snap.data() : undefined
  const locker = data?.locker as OrderLocker | undefined

  // ההזמנה כבר לא מחזיקה את הקוד הזה: אין למי לשלוח ואין מה לרשום. זה גם המצב
  // שבו שחרור הקדים את השליחה, והשתיקה כאן היא התשובה הנכונה.
  if (!locker || locker.passcodeId !== input.expectedPasscodeId) {
    return { whatsapp: leg(false, 'locker_released'), email: leg(false, 'locker_released') }
  }

  const customer = (data?.customer ?? {}) as Customer
  const orderNumber = Number(data?.orderNumber)

  // R27 — שתי הרגליים אומרות את אותו משפט משך, ולכן חלון שבור עוצר את שתיהן:
  // בלי השער הזה המייל היה מדפיס «NaN שעות» ללקוח. הרישום כן נכתב, בניגוד
  // לשחרור — ההזמנה מחזיקה את הלוקר, והכרטיס הוא המקום היחיד להסביר את השתיקה.
  const notify: LockerNotify = isUsableLockerWindow(locker)
    ? await sendBothLegs({ orderNumber, customer, locker, data })
    : { whatsapp: leg(false, 'bad_locker_window'), email: leg(false, 'bad_locker_window') }

  // §6 — לעולם לא כתיבה מנוקדת מחוץ לטרנזקציה: `t.update(ref, {'locker.notify'})`
  // על הזמנה ששוחררה בינתיים מחיה את locker כשבתוכו רק notify, וההזמנה נשארת עם
  // locker אמיתי לנצח (order_has_locker בכל שיוך עתידי) בלי lockId שהשאילתה רואה.
  try {
    await adminDb.runTransaction(async (t) => {
      const fresh = await t.get(ref)
      if (fresh.data()?.locker?.passcodeId !== input.expectedPasscodeId) return
      t.update(ref, { locker: { ...(fresh.data()!.locker as OrderLocker), notify } })
    })
  } catch (e) {
    // הודעת Firestore עשויה לשאת נתוני מסמך — רק שם המחלקה.
    console.error(
      `[LOCKER] notify not recorded for order #${orderNumber}:`,
      e instanceof Error ? e.name : 'unknown error'
    )
  }

  return notify
}
