import { NextRequest, NextResponse } from 'next/server'
import { adminDb, adminStorage } from '@/lib/firebase-admin'
import { PIXEL_LIMIT_ERROR } from '@/lib/upscale'
import { clearSweptFlagsIfFullyUpscaled } from '@/lib/upscale-order'
import { storableErrorText } from '@/lib/storage-cleanup'
import { randomUUID } from 'crypto'

// Downloading a 4x image (can be several MB) + re-uploading to Storage
// needs more than the default duration on Vercel Hobby
export const maxDuration = 60

/**
 * Replicate completion webhook for design upscaling.
 * Called as: POST /api/upscale-callback?orderId=<id>&key=<itemIdx_areaId>
 * Body: the finished prediction object ({ id, status, output, error, ... }).
 *
 * Trust model: the request is only honored when the prediction id in the body
 * matches the predictionId we stored on the order when creating the
 * prediction — a caller who doesn't know both the orderId, the design key
 * AND the exact prediction id can't affect anything.
 *
 * On succeeded: download the upscaled output, store it in Firebase Storage
 * next to the original (designs/<orderId>/<key>-upscaled.png), save URL.
 * On failed: mark failed — the original design stays fully usable.
 */
/**
 * Commit a finished prediction's result — but only if the record we are
 * answering is STILL the one we created, re-read inside the transaction.
 *
 * TICKET-051 — the order editor deletes `upscales[itemIdx_areaId]` when an area
 * is replaced or removed. The early guard above cannot cover that: it reads a
 * snapshot taken BEFORE the download/upload window, and an edit that lands
 * inside that window leaves this function about to write with a dot-path, which
 * RECREATES the deleted key carrying `status:'done'` and the previous 4x URL.
 * The print zip would then ship the old design at 4x, and `upscale-order.ts:280`
 * excludes `done` from healing, so the zombie would never be repaired.
 *
 * The check covers all four terminal writes with no exemption, including the
 * failure paths. A `failed` zombie does get healed today — but that is a
 * property of today's healing logic, and an exemption resting on it would make
 * a distant rule load-bearing for someone who changes healing next year (R82).
 */
async function commitIfStillOurs(
  orderRef: FirebaseFirestore.DocumentReference,
  key: string,
  predictionId: string,
  patch: Record<string, unknown>
): Promise<boolean> {
  return await adminDb.runTransaction(async (tx) => {
    const fresh = await tx.get(orderRef)
    const entry = fresh.data()?.upscales?.[key]
    if (!entry || entry.predictionId !== predictionId) return false
    tx.update(orderRef, patch)
    return true
  })
}

export async function POST(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const orderId = url.searchParams.get('orderId') || ''
    const key = url.searchParams.get('key') || ''

    // Strict key format (`${itemIdx}_${areaId}`) — also guards the Firestore
    // field paths and the Storage file path built from it below
    if (!orderId || !/^[A-Za-z0-9_-]+$/.test(orderId) || !/^\d+_[A-Za-z0-9_]+$/.test(key)) {
      return NextResponse.json({ error: 'Invalid params' }, { status: 400 })
    }

    const body = await request.json().catch(() => null)
    const predictionId = body?.id
    const status = body?.status
    if (typeof predictionId !== 'string' || !predictionId) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })
    }

    const orderRef = adminDb.collection('orders').doc(orderId)
    const snap = await orderRef.get()
    if (!snap.exists) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    const entry = snap.data()?.upscales?.[key]
    // Only trust callbacks for a prediction we actually created for this design
    if (!entry || entry.predictionId !== predictionId) {
      console.error(`Upscale callback: unknown prediction ${predictionId} for order ${orderId} [${key}]`)
      return NextResponse.json({ error: 'Unknown prediction' }, { status: 404 })
    }

    // Idempotency — Replicate may retry webhooks
    if (entry.status === 'done' && entry.url) {
      return NextResponse.json({ success: true, alreadyDone: true })
    }

    if (status !== 'succeeded') {
      // Redacted BEFORE it is cut and stored: Replicate's error can quote the
      // image URL, and a (half) URL in an order document stops the storage
      // cleanup scan for everyone (lib/storage-cleanup.ts docStorageRefs).
      const reason = typeof body?.error === 'string' ? storableErrorText(body.error) : `prediction ${status}`
      // Safety net: an oversized input isn't a real failure — the original is
      // already high-res, so fall back to it as the print file (not "failed").
      if (PIXEL_LIMIT_ERROR.test(reason) && typeof entry.sourceUrl === 'string' && entry.sourceUrl) {
        const written = await commitIfStillOurs(orderRef, key, predictionId, {
          [`upscales.${key}.status`]: 'done',
          [`upscales.${key}.url`]: entry.sourceUrl,
          [`upscales.${key}.alreadyHighRes`]: true,
          [`upscales.${key}.completedAt`]: new Date(),
        })
        if (!written) return NextResponse.json({ success: true, vanished: true })
        console.log(`Upscale callback: order ${orderId} [${key}] input too large for model — using original as print file`)
        // A swept order whose last area just completed gets its designsDeleted
        // flags cleared so the admin downloads work again (never throws).
        if (snap.data()?.designsDeleted === true) {
          await clearSweptFlagsIfFullyUpscaled(orderId)
        }
        return NextResponse.json({ success: true, alreadyHighRes: true })
      }
      const written = await commitIfStillOurs(orderRef, key, predictionId, {
        [`upscales.${key}.status`]: 'failed',
        [`upscales.${key}.error`]: reason,
        [`upscales.${key}.completedAt`]: new Date(),
      })
      if (!written) return NextResponse.json({ success: true, vanished: true })
      console.error(`Upscale callback: prediction ${predictionId} ${status} for order ${orderId} [${key}]: ${reason}`)
      return NextResponse.json({ success: true, failed: true })
    }

    // Real-ESRGAN output is a single URL (be lenient about array form)
    const output = Array.isArray(body.output) ? body.output[0] : body.output
    if (typeof output !== 'string' || !output.startsWith('https://')) {
      const written = await commitIfStillOurs(orderRef, key, predictionId, {
        [`upscales.${key}.status`]: 'failed',
        [`upscales.${key}.error`]: 'missing output url',
        [`upscales.${key}.completedAt`]: new Date(),
      })
      if (!written) return NextResponse.json({ success: true, vanished: true })
      return NextResponse.json({ success: true, failed: true })
    }

    // Download the upscaled image from Replicate (their URLs expire after ~1h,
    // so we must persist a copy) and upload next to the original design
    const imgRes = await fetch(output)
    if (!imgRes.ok) {
      throw new Error(`Failed to download upscaled image: ${imgRes.status}`)
    }
    const buffer = Buffer.from(await imgRes.arrayBuffer())
    const contentType = imgRes.headers.get('content-type') || 'image/png'

    const bucket = adminStorage.bucket()
    const filePath = `designs/${orderId}/${key}-upscaled.png`
    const downloadToken = randomUUID()
    await bucket.file(filePath).save(buffer, {
      metadata: {
        contentType,
        metadata: { firebaseStorageDownloadTokens: downloadToken },
      },
    })
    const downloadUrl =
      `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(filePath)}?alt=media&token=${downloadToken}`

    // The upload above already happened, so a refusal here leaves a file in
    // Storage that nothing references. That is deliberate and needs no code: it
    // joins the existing orphan policy (the reference scan + the closed-order
    // cleanup), and re-adding the same areaId writes the same deterministic path
    // and overwrites it. Do NOT "fix" this by deleting the file here — a delete
    // inside the callback is exactly the write this guard exists to prevent.
    const written = await commitIfStillOurs(orderRef, key, predictionId, {
      [`upscales.${key}.status`]: 'done',
      [`upscales.${key}.url`]: downloadUrl,
      [`upscales.${key}.completedAt`]: new Date(),
    })
    if (!written) return NextResponse.json({ success: true, vanished: true })

    console.log(`Upscale callback: order ${orderId} [${key}] done (${Math.round(buffer.length / 1024)}KB)`)
    // A swept order whose last area just completed gets its designsDeleted
    // flags cleared so the admin downloads work again (never throws).
    if (snap.data()?.designsDeleted === true) {
      await clearSweptFlagsIfFullyUpscaled(orderId)
    }
    return NextResponse.json({ success: true, url: downloadUrl })
  } catch (error) {
    console.error('Upscale callback error:', error)
    // Non-2xx → Replicate retries the webhook a few times
    return NextResponse.json({ error: 'Callback failed' }, { status: 500 })
  }
}
