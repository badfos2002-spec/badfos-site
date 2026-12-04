import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEAL_IMAGE_JPEG_QUALITY,
  DEAL_IMAGE_MAX_EDGE,
  DEAL_IMAGE_WEBP_QUALITY,
  compressDealImage,
  dealImageExtension,
  fitLongEdge,
  type DealImageIo,
  type DecodedImage,
} from '@/lib/deal-image-compress'

// TICKET-037 A1: the deals admin uploaded the phone's original file — 741 KB
// and 822 KB JPEGs at 1080 px were the LCP element of the home page and of
// /deals. Uploads are now downscaled to a 1600 px long edge and encoded as
// WebP. The sizing maths and the output-type decision are pure and the codec is
// injected, so this runs with no canvas and no createImageBitmap anywhere.

const fakeImage = (width: number, height: number): DecodedImage & { closed: boolean } => {
  const img = { width, height, closed: false, close: () => { img.closed = true } }
  return img
}

/** Records every encode call; answers with the types the test asks for, in order. */
function fakeIo(image: DecodedImage, answers: (Blob | null)[]) {
  const calls: { width: number; height: number; type: string; quality: number }[] = []
  const io: DealImageIo = {
    decode: vi.fn(async () => image),
    encode: vi.fn(async (_img, width, height, type, quality) => {
      calls.push({ width, height, type, quality })
      return answers[calls.length - 1] ?? null
    }),
  }
  return { io, calls }
}

const blobOf = (type: string, bytes = 1024) => new Blob([new Uint8Array(bytes)], { type })
const file = (name = 'IMG_0490.jpg', type = 'image/jpeg') => new File([new Uint8Array(4096)], name, { type })

describe('fitLongEdge — the long edge lands on 1600, never above, never upscaled', () => {
  it('the cap is 1600', () => {
    expect(DEAL_IMAGE_MAX_EDGE).toBe(1600)
  })

  it('3000×2000 → 1600×1067', () => {
    expect(fitLongEdge(3000, 2000)).toEqual({ width: 1600, height: 1067 })
  })

  it('a square 2400×2400 → 1600×1600', () => {
    expect(fitLongEdge(2400, 2400)).toEqual({ width: 1600, height: 1600 })
  })

  it('portrait 1200×2400 → 800×1600 (the long edge is the height)', () => {
    expect(fitLongEdge(1200, 2400)).toEqual({ width: 800, height: 1600 })
  })

  it('1200×800 comes back untouched — no upscaling', () => {
    expect(fitLongEdge(1200, 800)).toEqual({ width: 1200, height: 800 })
  })

  it('exactly 1600 is left alone', () => {
    expect(fitLongEdge(1600, 900)).toEqual({ width: 1600, height: 900 })
  })

  it('never rounds a side down to zero', () => {
    expect(fitLongEdge(4000, 1)).toEqual({ width: 1600, height: 1 })
  })
})

describe('dealImageExtension — the stored name follows the OUTPUT type', () => {
  it('webp → webp, everything else → jpg', () => {
    expect(dealImageExtension('image/webp')).toBe('webp')
    expect(dealImageExtension('image/jpeg')).toBe('jpg')
    expect(dealImageExtension('image/png')).toBe('jpg')
    expect(dealImageExtension('')).toBe('jpg')
  })
})

describe('compressDealImage', () => {
  it('encodes WebP at 0.82, at exactly the capped size', async () => {
    const image = fakeImage(3000, 2000)
    const { io, calls } = fakeIo(image, [blobOf('image/webp')])
    const out = await compressDealImage(file(), io)

    expect(calls).toEqual([{ width: 1600, height: 1067, type: 'image/webp', quality: DEAL_IMAGE_WEBP_QUALITY }])
    expect(DEAL_IMAGE_WEBP_QUALITY).toBe(0.82)
    expect(out.name).toBe('IMG_0490.webp')
    expect(out.type).toBe('image/webp')
    expect(image.closed).toBe(true)
  })

  it('falls back to JPEG 0.85 when the browser answers null', async () => {
    const image = fakeImage(2000, 2000)
    const { io, calls } = fakeIo(image, [null, blobOf('image/jpeg')])
    const out = await compressDealImage(file('deal.png', 'image/png'), io)

    expect(calls.map((c) => c.type)).toEqual(['image/webp', 'image/jpeg'])
    expect(calls[1]).toEqual({ width: 1600, height: 1600, type: 'image/jpeg', quality: DEAL_IMAGE_JPEG_QUALITY })
    expect(DEAL_IMAGE_JPEG_QUALITY).toBe(0.85)
    expect(out.name).toBe('deal.jpg')
    expect(out.type).toBe('image/jpeg')
  })

  it('falls back to JPEG when a WebP ask comes back as another type (old Safari answered PNG)', async () => {
    const image = fakeImage(1800, 1200)
    const { io, calls } = fakeIo(image, [blobOf('image/png'), blobOf('image/jpeg')])
    const out = await compressDealImage(file(), io)

    expect(calls.map((c) => c.type)).toEqual(['image/webp', 'image/jpeg'])
    expect(out.name).toBe('IMG_0490.jpg')
    expect(out.type).toBe('image/jpeg')
  })

  it('a small image is re-encoded at its own size, not blown up', async () => {
    const image = fakeImage(900, 600)
    const { io, calls } = fakeIo(image, [blobOf('image/webp')])
    await compressDealImage(file(), io)
    expect(calls[0]).toMatchObject({ width: 900, height: 600 })
  })

  it('throws when neither codec produces bytes, so the uploader shows its error', async () => {
    const image = fakeImage(2000, 1000)
    const { io } = fakeIo(image, [null, null])
    await expect(compressDealImage(file(), io)).rejects.toThrow()
    expect(image.closed).toBe(true)
  })

  it('decodes once', async () => {
    const image = fakeImage(2000, 1000)
    const { io } = fakeIo(image, [blobOf('image/webp')])
    await compressDealImage(file(), io)
    expect(io.decode).toHaveBeenCalledTimes(1)
  })
})

describe('the browser codec is named in exactly one place', () => {
  // The default argument is the ONLY place the browser APIs appear, so a unit
  // test can never reach createImageBitmap or a canvas by accident.
  const src = readFileSync(join(process.cwd(), 'lib/deal-image-compress.ts'), 'utf8')

  it('createImageBitmap and the canvas appear once each', () => {
    expect(src.split('createImageBitmap').length - 1).toBe(1)
    expect(src.split("createElement('canvas')").length - 1).toBe(1)
    expect(src.split('toBlob').length - 1).toBe(1)
  })
})
