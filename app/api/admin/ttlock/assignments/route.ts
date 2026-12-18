import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminDb, adminSdkUnavailable } from '@/lib/firebase-admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    // --- Auth: Bearer <idToken> + admin identity check (matches lib/auth.ts isAdmin) ---
    const authHeader = request.headers.get('authorization') ?? ''
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    const idToken = authHeader.slice('Bearer '.length).trim()
    if (!idToken) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    let decoded
    try {
      decoded = await adminAuth.verifyIdToken(idToken)
    } catch {
      // A dead Admin SDK is not a bad token — fail closed either way, but say
      // which failure it is instead of telling the owner to log in again.
      const unavailable = adminSdkUnavailable()
      if (unavailable) {
        console.error(
          '[ADMIN_SDK_UNAVAILABLE] ttlock/assignments: the admin token could not be verified because the Firebase ' +
          'Admin SDK is not initialised — this is an outage, not a rejected login. Reason:',
          unavailable
        )
        return NextResponse.json({ error: 'admin_sdk_unavailable' }, { status: 503 })
      }
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
    }
    if (decoded.email !== 'badfos2002@gmail.com' || decoded.email_verified !== true) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    }

    // A range filter excludes documents that do not carry the field at all, which
    // is exactly "the orders that currently hold a locker".
    const snap = await adminDb.collection('orders').where('locker.lockId', '>', 0).get()

    const assignments = snap.docs.map((doc) => {
      const data = doc.data() as {
        orderNumber?: number
        customer?: { firstName?: string; lastName?: string }
        locker?: { lockId?: number; number?: number }
      }
      return {
        lockId: data.locker?.lockId,
        number: data.locker?.number,
        orderId: doc.id,
        orderNumber: data.orderNumber,
        // Both names can be missing on an old document, so this is '' and not
        // 'undefined undefined'.
        customerName: `${data.customer?.firstName ?? ''} ${data.customer?.lastName ?? ''}`.trim(),
      }
      // No `code` and no `passcodeId`: the lockers page does not need them, and
      // the code must be exposed in as few places as possible.
    })

    return NextResponse.json({ assignments })
  } catch (error) {
    // Only the error's class name — a Firestore message can carry document data.
    console.error('[TTLOCK] assignments failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
