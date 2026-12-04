/**
 * Shrink a deal graphic in the admin's browser, before it is uploaded.
 *
 * The owner uploads straight from the phone: 1080 px JPEGs of 741 KB and 822 KB
 * were the LCP element of the home page and of /deals (TICKET-037). A deal
 * graphic is only ever DISPLAYED — never printed — so a 1600 px long edge at
 * WebP 0.82 is plenty, and the Next optimizer resizes from there per viewport.
 *
 * The sizing maths and the output-type decision are pure, and the codec is an
 * injected argument whose only implementation is `browserIo` below — so this
 * module is unit-testable without a canvas, and the browser decode/encode APIs
 * are named in exactly one place (a test pins that count, so a unit test cannot
 * reach them even by accident).
 *
 * Not to be confused with `lib/image-fit.ts`, which squeezes CUSTOMER artwork
 * under a byte budget for printing. This is display-only and has no byte target.
 */

export const DEAL_IMAGE_MAX_EDGE = 1600
export const DEAL_IMAGE_WEBP_QUALITY = 0.82
export const DEAL_IMAGE_JPEG_QUALITY = 0.85

/** What `decode` hands back: anything with a size that `encode` can draw. */
export type DecodedImage = { width: number; height: number; close?: () => void }

export type DealImageIo = {
  decode(file: File): Promise<DecodedImage>
  encode(image: DecodedImage, width: number, height: number, type: string, quality: number): Promise<Blob | null>
}

/** The box to draw into: the long edge capped at `maxEdge`, aspect kept, never upscaled. */
export function fitLongEdge(
  width: number,
  height: number,
  maxEdge: number = DEAL_IMAGE_MAX_EDGE
): { width: number; height: number } {
  const longEdge = Math.max(width, height)
  if (longEdge <= maxEdge) return { width, height }
  const scale = maxEdge / longEdge
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** The stored file extension for an encoded type. */
export function dealImageExtension(type: string): 'webp' | 'jpg' {
  return type === 'image/webp' ? 'webp' : 'jpg'
}

const browserIo: DealImageIo = {
  decode: (file) => createImageBitmap(file),
  encode: (image, width, height, type, quality) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return Promise.resolve(null)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image as unknown as ImageBitmap, 0, 0, width, height)
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality))
  },
}

/**
 * The File to upload: same picture, capped at {@link DEAL_IMAGE_MAX_EDGE} and
 * re-encoded as WebP, with the extension following the type that came out.
 * Throws when neither codec produces bytes, so the uploader shows its error
 * instead of storing something unreadable.
 */
export async function compressDealImage(file: File, io: DealImageIo = browserIo): Promise<File> {
  const image = await io.decode(file)
  try {
    const { width, height } = fitLongEdge(image.width, image.height)
    const webp = await io.encode(image, width, height, 'image/webp', DEAL_IMAGE_WEBP_QUALITY)
    // Trust the type that came back, not the type asked for: a browser without
    // WebP encoding answers with other bytes (old Safari returned PNG) or null.
    const blob =
      webp?.type === 'image/webp'
        ? webp
        : await io.encode(image, width, height, 'image/jpeg', DEAL_IMAGE_JPEG_QUALITY)
    if (!blob) throw new Error('deal image: the browser encoded neither WebP nor JPEG')
    const base = file.name.replace(/\.[^.]+$/, '') || 'deal'
    return new File([blob], `${base}.${dealImageExtension(blob.type)}`, { type: blob.type })
  } finally {
    image.close?.()
  }
}
