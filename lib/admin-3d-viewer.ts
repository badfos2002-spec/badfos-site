/**
 * TICKET-006 — everything the admin order-card 3D viewer can decide without a
 * canvas: which angles the producer gets a button for, what the saved PNG is
 * called, and how the order's stored designs become `ShirtDesign[]`.
 *
 * Pure module (no React, no three) so it can be unit-tested directly.
 */

import { VARIANTS, angleForArea } from '@/components/designer/three/placements'
import type { ShirtVariant } from '@/components/designer/three/placements'
import type { ShirtDesign } from '@/components/designer/three/Tshirt3DModel'
import { getModel3D } from '@/lib/constants'
import { to3DDesigns } from '@/lib/enlarge'
import type { OrderItem } from '@/lib/types'

export interface ViewerAngle {
  /** The side this angle faces, as a stable button key and the area whose
   *  placement the label names. It is the SIDE, not necessarily an area the
   *  item prints on: a zip hoodie faces front for its chest logos and a buff
   *  for its centre print, and both say `front_full`. */
  area: string
  /** Hebrew button label, and the suffix of the saved file name. */
  label: string
  /** Turntable angle, straight from TICKET-004's `angleForArea`. */
  angle: number
}

/** A shoulder is only worth a button when something is actually printed on it. */
const SHOULDERS: readonly { area: string; label: string }[] = [
  { area: 'shoulder_right', label: 'כתף ימין' },
  { area: 'shoulder_left', label: 'כתף שמאל' },
]

/**
 * The two sides a garment can be turned to, in reading order. These are the
 * only labels there are, so a placement at any other yaw would get no button —
 * guarded by tests/admin-3d-all-products.test.ts, which fails if a future
 * placement faces anywhere but 0 or π.
 */
const SIDES: readonly ViewerAngle[] = [
  { area: 'front_full', label: 'קדימה', angle: 0 },
  { area: 'back', label: 'גב', angle: Math.PI },
]

/** The item's 3D variant — the same mapping the designers use. */
function variantOf(item: OrderItem): ShirtVariant | undefined {
  return getModel3D(item.productType, item.fabricType)?.variant as ShirtVariant | undefined
}

/** The placement keys this variant actually has — its own table, never a list
 *  written again here. An unknown variant has none. */
function placementKeys(variant: ShirtVariant | undefined): string[] {
  if (!variant) return []
  const areas = (VARIANTS[variant] as { areas?: Record<string, unknown> } | undefined)?.areas
  return areas ? Object.keys(areas) : []
}

/**
 * A button per side the garment can really be turned to, plus a quarter turn
 * for each shoulder that carries a print.
 *
 * The sides are DERIVED from the variant's own placements (TICKET-039): front
 * and back used to be hard-coded, which gave a cap, a buff, an apron and a
 * drawstring bag two buttons that both turned the model to 0 — «גב» was a lie,
 * because `angleForArea` answers 0 for an area the variant cannot print. A
 * variant with no back-facing placement now gets no «גב».
 *
 * The angles themselves are NEVER derived here: `angleForArea` owns the
 * relation between a placement's projector rotation and the turntable, so a
 * shoulder's sign can only ever be wrong in one place.
 *
 * NEVER EMPTY. `OrderItem3DViewer` reads `angles[0].angle` in a `useState`
 * initialiser, so an unknown variant (a manual «אחר» item that reached the
 * viewer anyway) must still get the front button rather than crash the card.
 */
export function anglesForItem(item: OrderItem): ViewerAngle[] {
  const variant = variantOf(item)
  const designs = Array.isArray(item.designs) ? item.designs : []
  const keys = placementKeys(variant)
  const faces = new Set(
    keys.filter(a => !SHOULDERS.some(s => s.area === a)).map(a => angleForArea(variant, a))
  )

  const angles = SIDES.filter(side => faces.has(side.angle))
  if (angles.length === 0) angles.push(SIDES[0])

  for (const shoulder of SHOULDERS) {
    // The variant has to agree: a corrupt `shoulder_right` on a cap would
    // otherwise add a second button at angle 0.
    if (keys.includes(shoulder.area) && designs.some(d => d?.area === shoulder.area)) {
      angles.push({ ...shoulder, angle: angleForArea(variant, shoulder.area) })
    }
  }
  return angles
}

/** Path separators and the characters macOS / Windows refuse in a file name. */
const UNSAFE_IN_FILENAME = /[\\/:*?"<>|]/g

/** `הזמנה-1592-פריט-1-כתף ימין.png` — items are numbered from 1 for the producer. */
export function snapshotFileName(orderNumber: number, index: number, angleLabel: string): string {
  return `הזמנה-${orderNumber}-פריט-${index + 1}-${angleLabel}.png`.replace(UNSAFE_IN_FILENAME, '-')
}

/**
 * Firebase Storage serves design images without CORS headers, so a WebGL
 * texture cannot read them — and a cross-origin texture also TAINTS the canvas,
 * which would make `toBlob` throw on the one action this feature exists for.
 * Same rule and same proxy as `Tshirt3DModel.useArtworkTexture`; rewriting here
 * is idempotent, because the rewritten url no longer matches that regex.
 */
function sameOriginUrl(url: string): string {
  return /^https:\/\/firebasestorage\.googleapis\.com\//.test(url)
    ? `/api/design-proxy?url=${encodeURIComponent(url)}`
    : url
}

/**
 * The order's stored designs, as the 3D stage wants them.
 *
 * The enlargement is NOT computed here: `to3DDesigns` (lib/enlarge.ts) is the
 * mapping every other Preview3DStage caller goes through, and it carries both
 * halves of the rule this viewer must not be alone in disagreeing with — the
 * 3-step ceiling (`enlarge: 7` is 1.3, never 1.7) and the product AND area gate
 * (only `front_full` / `back` of t-shirts and sweatshirts). The admin sees the
 * print at the size the customer paid for, or it is a bug.
 */
export function viewerDesignsFor(item: OrderItem): ShirtDesign[] {
  const designs = Array.isArray(item.designs) ? item.designs : []
  return to3DDesigns(
    item.productType,
    designs
      .filter(d => d?.imageUrl)
      .map(d => ({ area: d.area, url: sameOriginUrl(d.imageUrl), enlarge: d.enlarge }))
  )
}
