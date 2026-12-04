import {
  CAP_TYPES,
  FABRIC_TYPES,
  PRODUCT_CATEGORIES,
  SWEATSHIRT_TYPES,
  TOTE_TYPES,
  getModel3D,
} from '@/lib/constants'

/**
 * Which GLBs belong together, DERIVED from `getModel3D` — the registry that
 * already decides which model a product+sub-type shows. Nothing is listed by
 * hand here, so a new cut (a fabric, a cap type) joins its family the moment
 * `getModel3D` knows about it, and can never be left out of the warm-up.
 *
 * Pure data + pure functions on purpose: no three/drei import, so the designer's
 * warm-up logic is testable without a WebGL context.
 */

/** Every sub-type id a product can carry — the union `getTypeLabel` resolves names from. */
const SUB_TYPES: (string | undefined)[] = [
  undefined,
  ...[...FABRIC_TYPES, ...CAP_TYPES, ...SWEATSHIRT_TYPES, ...TOTE_TYPES].map((t) => t.id as string),
]

/**
 * One entry per product category: `{ variant: url }` for every model that
 * category can show. A sub-type a product does not know (cap + 'polo') falls
 * back to that product's own default, which is already in its own family, so
 * walking the full product × sub-type grid cannot leak a model across families.
 */
export const MODEL_FAMILIES: readonly Readonly<Record<string, string>>[] = PRODUCT_CATEGORIES
  .map((product) => {
    const family: Record<string, string> = {}
    for (const sub of SUB_TYPES) {
      const model = getModel3D(product.id, sub)
      if (model) family[model.variant] = model.url
    }
    return family
  })
  .filter((family) => Object.keys(family).length > 0)

/**
 * The GLBs of the product family this variant belongs to — `[]` for a variant no
 * product can put on the stage (nothing to warm, never throws).
 */
export function familyUrls(variant: string): string[] {
  const family = MODEL_FAMILIES.find((f) => variant in f)
  return family ? Object.values(family) : []
}
