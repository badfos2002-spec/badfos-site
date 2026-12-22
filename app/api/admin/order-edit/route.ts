/**
 * /api/admin/order-edit — עריכת הזמנת אתר: מידות ואזורי הדפסה. אדמין בלבד.
 *
 *   PATCH { id, items: [{ index, sizes?, areas? }] } → { id, changed }
 *
 * **ראוט נפרד מ-/api/admin/manual-order בכוונה, וזה אינו עניין של גודל הדיף.**
 * ה-PATCH הידני כותב `subtotal` ו-`total` מהמטען (manual-order/route.ts:117-118)
 * ומגזר `totalQuantity` מ-`sizes` (manual-order.ts:416) — זו ליבת ההזמנה הידנית,
 * שמתמחרת את עצמה. שימוש חוזר בו לעריכה במחיר קפוא פירושו לנטרל את הדבר שהוא קיים
 * בשבילו, ולהשאיר נתיב שבו מטען אחד שגוי **דורס סכום ששולם**. הראוט הזה אינו יודע
 * לכתוב כסף, ולכן **אינו יכול** לעשות את זה.
 *
 * **המחיר אינו משתנה.** אין חישוב מחדש, אין שורת הפרש, אין חיוב ואין זיכוי.
 * `pricePerUnit`, `totalQuantity`, `totalPrice`, `subtotal`, `discount`,
 * `couponCode`, `total` ו-`paymentSum` נשארים בדיוק כפי ששולמו. הכמות הפיזית חיה
 * ב-`sizes`, וכך קורא אותה הסיכום היומי לייצור (daily-orders.ts:170-171).
 *
 * אפס תופעות לוואי: אין מייל, אין וואטסאפ, אין התראה ואין המרות. התג «נערכה»
 * (`editedAt`) הוא הסימן היחיד שמשהו זז.
 */
import { NextRequest, NextResponse } from 'next/server'
import { FieldValue, Timestamp } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase-admin'
import { rejectUnlessAdmin } from '@/lib/admin-request-auth'
import { buildOrderEdit } from '@/lib/order-edit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function PATCH(request: NextRequest) {
  const rejected = await rejectUnlessAdmin(request, 'order-edit')
  if (rejected) return rejected

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 })
  }

  // לפני כל קריאה מ-Firestore: `.doc(undefined)` זורק, ומטען פגום לא יחזור כ-500.
  const id = (body as { id?: unknown } | null)?.id
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)) {
    return NextResponse.json({ error: 'invalid', message: 'בקשה לא תקינה — רעננו את הדף ונסו שוב' }, { status: 400 })
  }

  try {
    const ref = adminDb.collection('orders').doc(id)
    const outcome = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (!snap.exists) return { status: 404 as const }

      // המיזוג קורה **בתוך** הטרנזקציה, מול המסמך שזה עתה נקרא: הפריטים נבנים
      // מהפריטים של המסמך עצמו, ומהמטען נלקחים אך ורק `sizes` ופעולות אזור.
      const result = buildOrderEdit(snap.data(), body, process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET)
      if (!result.ok) {
        const notSite = result.error === 'אפשר לערוך רק הזמנות אתר'
        return { status: 400 as const, error: notSite ? 'not_site' : 'invalid', message: result.error }
      }

      // שמירה שלא שינתה דבר אינה עריכה: בלי כתיבה, ובלי תג.
      if (!result.changed) return { status: 200 as const, changed: false }

      const now = Timestamp.now()
      tx.update(ref, {
        items: result.items,
        editedAt: now,
        // שדה מחזור-חיים, לא שדה כסף — וההקפאה היא על כסף. `contentAgeMs`
        // (storage-cleanup.ts:909-920) מודד גיל לפי המאוחר מבין createdAt/
        // updatedAt/completedAt, ולכן העדכון מגן על הקובץ שהרגע הועלה מניקוי
        // ההזמנות הסגורות.
        updatedAt: now,
        // רשומת ה-upscale של כל אזור שנגעו בו נמחקת **במלואה**, ולא מסומנת.
        // זה נראה כמו בזבוז וזה load-bearing: השומר ב-upscale-callback בודק
        // `!entry || entry.predictionId !== predictionId`, כלומר רשומה שנמחקה
        // מפילה גם callback שנמצא באוויר. סימון «stale» במקום מחיקה היה משאיר
        // רשומה שה-callback כותב עליה `done` עם ה-url הישן — כלומר הזיפ לדפוס
        // שולח את העיצוב הקודם ב-4x. אל תחליפו את זה בסימון.
        ...Object.fromEntries(result.upscaleKeysToDelete.map(k => [`upscales.${k}`, FieldValue.delete()])),
      })
      return { status: 200 as const, changed: true }
    })

    if (outcome.status === 404) {
      return NextResponse.json({ error: 'not_found', message: 'ההזמנה לא נמצאה' }, { status: 404 })
    }
    if (outcome.status === 400) {
      return NextResponse.json({ error: outcome.error, message: outcome.message }, { status: 400 })
    }
    return NextResponse.json({ id, changed: outcome.changed })
  } catch (e) {
    console.error('order-edit PATCH error:', e)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
