import { NextRequest, NextResponse } from 'next/server'
import { adminAuth, adminSdkUnavailable } from '@/lib/firebase-admin'
import { type PasscodeType } from '@/lib/ttlock'
import { renewLockerCode, type RenewError } from '@/lib/locker-renew'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// R48 — the platform default is shorter than the 15 seconds lib/ttlock gives ONE
// request, and this route makes two. The floor the two of them can reach is
// ABOVE this ceiling and the arithmetic is in tests/locker-renew-api.test.ts:
// the worst case does not fit, said out loud rather than hidden behind a number
// shrunk until the claim came true.
export const maxDuration = 60

const TYPES: PasscodeType[] = ['one_time', 'period']

/**
 * TICKET-048A — «קוד חדש» לאותו מנעול. הראוט דק בכוונה: כל ההיגיון, כולל כל
 * הסירובים, חי ב-`lib/locker-renew.ts`, וכאן יושבים רק הדלת, אימות הפרמטרים
 * ומיפוי הטוקן לקוד סטטוס.
 *
 * `bad_params` **לעולם אינו מגיע מהספרייה** — הוא נחסם כאן, לפני כל קריאת
 * Firestore, כי `.doc(undefined)` זורק ובקשה פגומה בעליל אסור שתחזור כ-500.
 */
const STATUS: Record<RenewError, number> = {
  // Exactly assign's mapping, so that two routes about one locker never answer
  // the same situation with two different numbers.
  bad_params: 400,
  order_not_found: 404,
  order_has_no_locker: 409,
  passcode_mismatch: 409,
  locker_code_pending: 409,
  locker_code_pending_unverified: 409,
  // The new code could not be created at the lock. Nothing was written and the
  // old code is still the order's code, so this is «try again», not «broken».
  create_failed: 502,
}

export async function POST(request: NextRequest) {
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
          '[ADMIN_SDK_UNAVAILABLE] ttlock/renew: the admin token could not be verified because the Firebase ' +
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

    // --- Validate params, ALL of them before any Firestore call ---
    const body = await request.json().catch(() => ({}))
    const orderId = body?.orderId
    const expectedPasscodeId = body?.expectedPasscodeId
    const type = body?.type
    const hours = body?.hours
    if (typeof orderId !== 'string' || orderId.trim() === '') {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    // §6 on the screen: the id of the code the admin was looking at. R75 — a
    // compare-and-swap token is not a source of truth and §8.1 still holds: it
    // can only cause a REFUSAL, never supply a value that is written or sent.
    if (
      typeof expectedPasscodeId !== 'number' ||
      !Number.isFinite(expectedPasscodeId) ||
      expectedPasscodeId <= 0
    ) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    if (!TYPES.includes(type)) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }
    // hours is validated for both types, even though a one-time code ignores it
    // (its window is fixed by the doc) — one rule, one error.
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 1 || hours > 168) {
      return NextResponse.json({ error: 'bad_params' }, { status: 400 })
    }

    const outcome = await renewLockerCode({ orderId, expectedPasscodeId, type, hours })
    if (!outcome.ok) {
      return NextResponse.json({ error: outcome.error }, { status: STATUS[outcome.error] })
    }
    const { ok: _ok, ...answer } = outcome
    return NextResponse.json(answer)
  } catch (error) {
    // Only the error's class name — never the generated code, a TTLock payload
    // or a Firestore message.
    console.error('[TTLOCK] renew failed:', error instanceof Error ? error.name : 'unknown error')
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
}
