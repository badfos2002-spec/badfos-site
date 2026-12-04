import { getImageProps } from 'next/image'

/**
 * The Next image optimizer's attributes for a deal graphic, or `null` when the
 * URL cannot be optimized (TICKET-037).
 *
 * Deal image URLs come out of Firestore, so DATA decides what gets rendered. For
 * a host outside `images.remotePatterns`, `getImageProps` throws — but only in
 * DEVELOPMENT: `next/dist/shared/lib/image-loader.js` gates the whole check on
 * `NODE_ENV !== 'production'` (line 13) and the hostname match additionally on
 * `NODE_ENV !== 'test'` (line 46). So:
 *
 *   - in `next dev` — including this project's mandatory pre-production
 *     Playwright pass against a dev server — one malformed document would throw
 *     during render, i.e. a 500 on the home page and on /deals;
 *   - in production nothing throws: the URL is built, `/_next/image` answers 400
 *     for the bad host, and the page shows a broken IMAGE, not a dead page.
 *
 * `null` therefore buys a dev server that keeps rendering through bad data, with
 * exactly the markup these components had before this ticket. It does not
 * prevent a production outage, because there is none to prevent. Nothing wider:
 * no retry, no logging.
 */

export const DEAL_IMAGE_QUALITY = 75

export type DealImageAttrs = {
  /** Spread onto the `<img>`: src, srcSet, sizes, decoding, fetchPriority/loading, style. */
  img: Record<string, unknown>
  /** For a `<source>`: the same picture at another art-directed shape. */
  source?: { srcSet?: string; sizes?: string }
}

type Args = {
  src: string
  /** The ≥768px graphic, when it differs from `src`. */
  mdSrc?: string
  alt: string
  sizes: string
  /** The LCP candidate: fetchPriority="high" and never lazy. */
  eager?: boolean
}

export function dealImageAttrs({ src, mdSrc, alt, sizes, eager }: Args): DealImageAttrs | null {
  try {
    const shared = {
      alt,
      sizes,
      fill: true,
      quality: DEAL_IMAGE_QUALITY,
      // `priority` yields fetchPriority="high" and no `loading` at all, which is
      // exactly the eager semantics these components had before.
      ...(eager ? { priority: true } : { loading: 'lazy' as const }),
    }
    const img = getImageProps({ ...shared, src }).props as Record<string, unknown>
    if (!mdSrc || mdSrc === src) return { img }
    const md = getImageProps({ ...shared, src: mdSrc }).props
    return { img, source: { srcSet: md.srcSet, sizes: md.sizes } }
  } catch {
    return null
  }
}
