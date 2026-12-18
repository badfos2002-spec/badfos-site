import { NextRequest, NextResponse } from 'next/server'
import { adminDb } from '@/lib/firebase-admin'
import { Timestamp } from 'firebase-admin/firestore'
import { isLockerConfigGap, sendPickupReadyWhatsApp } from '@/lib/manychat'
import { isManualOrder } from '@/lib/manual-order'
import { rejectUnlessAdmin } from '@/lib/admin-request-auth'
import { MANUAL_CONSENT_PHRASE, notifyLockerCustomer } from '@/lib/locker-notify'
import type { OrderLocker } from '@/lib/types'

/**
 * "Order ready for pickup" WhatsApp via ManyChat — triggered by the admin
 * when a pickup order's status is set to 'completed'.
 *
 * Self-protecting:
 * - Admin only (Bearer Firebase ID token) — otherwise anyone with an orderId
 *   could trigger the customer WhatsApp.
 * - Only acts on pickup orders (shipping.method === 'pickup') — site and manual
 *   (source:'manual') orders alike; manual orders get nothing else automatic.
 * - Never sends twice per order (pickupReadySentAt stamp).
 *
 * TICKET-047 §5 — an order that holds a locker is told about its locker instead of
 * getting the generic message. (R43: the approved WhatsApp template carries no
 * code — it carries a «פרטי האיסוף» reply button, and the follow-up message holds
 * the locker number, the code and the validity; the email carries them directly.) While the locker template is not configured yet
 * (MANYCHAT_PICKUP_LOCKER_FLOW_NS unset, or a custom field not created), the
 * generic sender still runs as a fallback (R18): the point of §5 is that the
 * customer gets the locker details, not that a working channel goes quiet. A real
 * ManyChat failure does NOT fall back — an outage is not a different message.
 */
export async function POST(req: NextRequest) {
  const rejected = await rejectUnlessAdmin(req, 'pickup-ready')
  if (rejected) return rejected

  try {
    const body = await req.json().catch(() => null)
    const orderId = body?.orderId

    if (typeof orderId !== 'string' || !orderId.trim()) {
      return NextResponse.json({ error: 'Invalid orderId' }, { status: 400 })
    }

    const docRef = adminDb.collection('orders').doc(orderId.trim())
    const snap = await docRef.get()
    if (!snap.exists) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    const data = snap.data()!

    if (data.shipping?.method !== 'pickup') {
      return NextResponse.json(
        { error: 'Order shipping method is not pickup' },
        { status: 400 }
      )
    }

    // Idempotency: one pickup-ready message per order, ever
    if (data.pickupReadySentAt) {
      return NextResponse.json({ success: true, alreadySent: true })
    }

    const genericInput = {
      phone: data.customer?.phone || '',
      firstName: data.customer?.firstName || '',
      lastName: data.customer?.lastName || '',
      // הזמנה ידנית: הלקוח לא אישר תקנון באתר — מסר טלפון בהזמנה טלפונית/וואטסאפ.
      ...(isManualOrder(data) ? { consentPhrase: MANUAL_CONSENT_PHRASE } : {}),
    }

    const locker = data.locker as OrderLocker | undefined
    if (locker) {
      // הלוקר, הקוד ו-passcodeId נקראים מההזמנה; הרישום נכתב בתוך
      // notifyLockerCustomer בטרנזקציה ששומרת על passcodeId (§6).
      const notify = await notifyLockerCustomer({ orderId: docRef.id, expectedPasscodeId: locker.passcodeId })
      const fallback = !notify.whatsapp.sent && isLockerConfigGap(notify.whatsapp.reason)
        ? await sendPickupReadyWhatsApp(genericInput)
        : null

      // התשובה ממזגת את שני השולחים כדי ש-app/admin/orders/page.tsx, שקורא
      // result.whatsapp.sent ואינו קובץ של הטיקט הזה, ימשיך להיות צודק בלי שינוי.
      // הרישום על ההזמנה לעומת זאת נשאר האמת של הודעת הלוקר בלבד.
      const whatsapp = fallback?.sent
        ? { sent: true }
        : { sent: notify.whatsapp.sent, ...(notify.whatsapp.reason ? { reason: notify.whatsapp.reason } : {}) }

      // «הודעה אחת להזמנה, לעולם»: החותמת נכתבת ברגע שמשהו הגיע ללקוח — גם כשרק
      // המייל יצא, שזה הנתיב החי היום. בלעדיה כל לחיצה על «הושלם» שולחת מייל נוסף.
      if (whatsapp.sent || notify.email.sent) {
        await docRef.update({
          pickupReadySentAt: Timestamp.now(),
          pickupReadyChannel: 'locker_auto',
        })
      }
      console.log(
        `Pickup-ready (locker) for order #${data.orderNumber} (${docRef.id}): ` +
        `whatsapp=${whatsapp.sent} email=${notify.email.sent}${fallback ? ' (generic fallback)' : ''}`
      )

      return NextResponse.json({ success: true, whatsapp, email: notify.email })
    }

    const whatsapp = await sendPickupReadyWhatsApp(genericInput)

    if (whatsapp.sent) {
      await docRef.update({
        pickupReadySentAt: Timestamp.now(),
        pickupReadyChannel: 'manychat_auto',
      })
      console.log(`Pickup-ready WhatsApp sent for order #${data.orderNumber} (${docRef.id})`)
    } else {
      console.log(`Pickup-ready not sent for order #${data.orderNumber}: ${whatsapp.reason}`)
    }

    return NextResponse.json({ success: true, whatsapp })
  } catch (e) {
    console.error('Pickup-ready endpoint error:', e)
    return NextResponse.json({ error: 'Pickup-ready failed' }, { status: 500 })
  }
}
