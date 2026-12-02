import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminSdkUnavailable } from '@/lib/firebase-admin'
import { listLocks, TTLockError } from '@/lib/ttlock'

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
          '[ADMIN_SDK_UNAVAILABLE] ttlock/locks: the admin token could not be verified because the Firebase ' +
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

    const locks = await listLocks()
    return NextResponse.json({ locks })
  } catch (error) {
    if (error instanceof TTLockError) {
      return NextResponse.json(
        { error: 'ttlock_error', errcode: error.errcode, errmsg: error.errmsg },
        { status: 502 }
      )
    }
    if (error instanceof Error && error.message === 'ttlock_not_configured') {
      return NextResponse.json({ error: 'ttlock_not_configured' }, { status: 503 })
    }
    // Only the error's class name — a TTLock payload could echo our credentials.
    console.error('[TTLOCK] locks failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
