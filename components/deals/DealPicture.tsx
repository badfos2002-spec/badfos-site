import { Tag } from 'lucide-react'
import { dealImage, type DealImageVariant } from '@/lib/deals'
import { dealImageAttrs } from '@/lib/deal-image-props'
import type { Deal } from '@/lib/types'

type Props = {
  deal: Pick<Deal, 'title' | 'imageSquare' | 'imageMobile' | 'imageDesktop'>
  /** Force one shape everywhere (admin preview). Default: mobile < 768px, desktop ≥ 768px. */
  variant?: DealImageVariant
  /** Per-breakpoint shape instead of the default pair (TICKET-025A). */
  shapes?: { base: DealImageVariant; md: DealImageVariant }
  /** Aspect box classes; default 4:5 on mobile, 16:10 from md. */
  aspect?: string
  className?: string
  eager?: boolean
  /** The box this picture really fills, for the optimizer (TICKET-037). */
  sizes?: string
}

const BOX: Record<DealImageVariant, string> = { square: 'aspect-square', mobile: 'aspect-[4/5]', desktop: 'aspect-[16/10]' }

/**
 * The /deals grid column: one card under 768 (container px-4), two to 1023
 * (px-6, gap-6), three to 1279 (px-8, gap-6), and from 1280 the container is
 * capped at max-w-7xl → (1280 - 64 - 48) / 3 = 389 px.
 */
export const DEAL_CARD_SIZES =
  '(max-width: 767px) calc(100vw - 32px), (max-width: 1023px) calc(50vw - 36px), (max-width: 1279px) calc(33.3vw - 38px), 389px'

/** Deal graphic in a fixed aspect box, centre-cropped (`object-cover`). */
export default function DealPicture({ deal, variant, shapes, aspect, className = '', eager, sizes = DEAL_CARD_SIZES }: Props) {
  const { base, md } = variant ? { base: variant, md: variant } : shapes ?? { base: 'mobile' as const, md: 'desktop' as const }
  const src = dealImage(deal, base)
  const mdSrc = dealImage(deal, md)
  const box = aspect ?? (variant ? BOX[variant] : 'aspect-[4/5] md:aspect-[16/10]')
  // Through the Next optimizer, resized to the box (TICKET-037). `null` = a URL
  // the optimizer cannot serve; then this renders exactly what it did before.
  const attrs = src ? dealImageAttrs({ src, mdSrc, alt: deal.title, sizes, eager }) : null

  return (
    <div className={`relative w-full overflow-hidden bg-gradient-to-br from-yellow-100 to-orange-100 ${box} ${className}`}>
      {src ? (
        <picture>
          {attrs
            ? attrs.source && <source media="(min-width: 768px)" srcSet={attrs.source.srcSet} sizes={attrs.source.sizes} />
            : mdSrc && mdSrc !== src && <source media="(min-width: 768px)" srcSet={mdSrc} />}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            {...(attrs?.img ?? {
              src,
              alt: deal.title,
              loading: eager ? 'eager' : 'lazy',
              fetchPriority: eager ? 'high' : undefined,
              decoding: 'async',
            })}
            className="absolute inset-0 h-full w-full object-cover object-center"
          />
        </picture>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center">
          <Tag className="h-12 w-12 text-yellow-500/60" aria-hidden="true" />
        </div>
      )}
    </div>
  )
}
