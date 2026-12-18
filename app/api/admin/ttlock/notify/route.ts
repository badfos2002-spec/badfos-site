import { NextRequest, NextResponse } from 'next/server'
import { adminDb } from '@/lib/firebase-admin'
import { rejectUnlessAdmin } from '@/lib/admin-request-auth'
import { notifyLockerCustomer } from '@/lib/locker-notify'
import type { OrderLocker } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// §8.3 — ManyChat ו-Resend יחד יכולים לקחת יותר מברירת המחדל של הפלטפורמה, וקטיעה
// באמצע הייתה משאירה שליחה שקרתה בלי רישום.
export const maxDuration = 60

/**
 * TICKET-047 — «שלח שוב ללקוח»: אותן שתי שליחות ואותו רישום כמו ברגע השיוך.
 *
 * אדמין בלבד (Bearer Firebase ID token): כל אחד יכול ליצור מסמך הזמנה
 * (firestore.rules מתיר create), ולכן ראוט שמפעיל הודעה ללקוח חייב שער.
 * הלוקר, הקוד ו-passcodeId נקראים מההזמנה בשרת ולא מגוף הבקשה (§8.1).
 */
export async function POST(request: NextRequest) {
  const rejected = await rejectUnlessAdmin(request, 'ttlock/notify')
  if (rejected) return rejected

  try {
    const body = await request.json().catch(() => ({}))
    const orderId = body?.orderId
    // R1 — אותו כלל כמו בכל ראוט שמקבל orderId: מזהה ריק הוא bad_params ולא 404,
    // והבדיקה קודמת לכל קריאה ל-Firestore.
    if (typeof orderId !== 'string' || orderId.trim() === '') {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }

    const snap = await adminDb.collection('orders').doc(orderId).get()
    if (!snap.exists) {
      return NextResponse.json({ error: 'order_not_found' }, { status: 404 })
    }
    const locker = snap.data()?.locker as OrderLocker | undefined
    if (!locker) {
      // אין מה לשלוח שוב: בלי לוקר אין מספר, אין קוד ואין תוקף.
      return NextResponse.json({ error: 'order_has_no_locker' }, { status: 409 })
    }

    const notify = await notifyLockerCustomer({ orderId, expectedPasscodeId: locker.passcodeId })
    return NextResponse.json({ notify })
  } catch (error) {
    // רק שם המחלקה — הודעת Firestore עשויה לשאת נתוני מסמך, ובהם הקוד.
    console.error('[TTLOCK] notify failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
