import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CAP_TYPES,
  FABRIC_TYPES,
  PRODUCT_CATEGORIES,
  SWEATSHIRT_TYPES,
  TOTE_TYPES,
  getModel3D,
} from '@/lib/constants'
import { VARIANTS } from '@/components/designer/three/placements'
import { MODEL_FAMILIES, familyUrls } from '@/components/designer/three/model-families'

// TICKET-037: the designer warmed all 15 GLBs (11.5 MB) four seconds after
// load, on a phone too. It now warms only the family of the product the page
// shows. The families are DERIVED from getModel3D, and every expectation here
// is hardcoded on purpose — deriving both sides from the same source would
// make these tests pass for any derivation, including a wrong one.

const url = (name: string) => `/models/${name}-web.glb`

/** Exactly what `preloadAllModels()` warmed before this ticket (Tshirt3DModel.tsx:763-777). */
const WARMED_BEFORE = [
  'tshirt', 'polo', 'oversized', 'longsleeve', 'cap', 'sweatshirt', 'hoodie', 'ziphoodie',
  'tote-volume', 'meshcap', 'buff', 'vest', 'baby', 'apron', 'dsbag',
].map(url)

const TSHIRT_FAMILY = ['tshirt', 'polo', 'oversized', 'longsleeve'].map(url)
const SWEATSHIRT_FAMILY = ['sweatshirt', 'hoodie', 'ziphoodie'].map(url)
const CAP_FAMILY = ['cap', 'meshcap'].map(url)
const TOTE_FAMILY = ['tote-volume', 'dsbag'].map(url)

const sorted = (a: string[]) => [...a].sort()

/** Every sub-type id a product can carry (the union getTypeLabel resolves names from), plus «none». */
const SUB_TYPES: (string | undefined)[] = [
  undefined,
  ...[...FABRIC_TYPES, ...CAP_TYPES, ...SWEATSHIRT_TYPES, ...TOTE_TYPES].map((t) => t.id as string),
]

/** Every variant any product+sub-type pair can actually put on the stage. */
const producible = new Set<string>()
for (const p of PRODUCT_CATEGORIES) {
  for (const sub of SUB_TYPES) {
    const m = getModel3D(p.id, sub)
    if (m) producible.add(m.variant)
  }
}

describe('familyUrls — one product family, not all 15 models', () => {
  it('the tshirt page warms exactly its four cuts', () => {
    expect(sorted(familyUrls('tshirt'))).toEqual(sorted(TSHIRT_FAMILY))
  })

  it('every cut of the tshirt family asks for the same four', () => {
    for (const v of ['polo', 'oversized', 'longsleeve']) {
      expect(sorted(familyUrls(v))).toEqual(sorted(TSHIRT_FAMILY))
    }
  })

  it('the sweatshirt family is the three hoodie cuts', () => {
    for (const v of ['sweatshirt', 'hoodie', 'ziphoodie']) {
      expect(sorted(familyUrls(v))).toEqual(sorted(SWEATSHIRT_FAMILY))
    }
  })

  it('cap → two, tote → two', () => {
    expect(sorted(familyUrls('cap'))).toEqual(sorted(CAP_FAMILY))
    expect(sorted(familyUrls('meshcap'))).toEqual(sorted(CAP_FAMILY))
    expect(sorted(familyUrls('totevolume'))).toEqual(sorted(TOTE_FAMILY))
    expect(sorted(familyUrls('dsbag'))).toEqual(sorted(TOTE_FAMILY))
  })

  it('buff, vest, baby and apron warm themselves only', () => {
    for (const v of ['buff', 'vest', 'baby', 'apron']) {
      expect(familyUrls(v)).toEqual([url(v)])
    }
  })

  it('every variant a product can show belongs to exactly one family', () => {
    expect(producible.size).toBe(15)
    for (const v of producible) {
      const hits = MODEL_FAMILIES.filter((f) => v in f)
      expect(hits, `variant ${v}`).toHaveLength(1)
    }
  })

  it('the union of the families is exactly the 15 GLBs warmed before the ticket', () => {
    const union = MODEL_FAMILIES.flatMap((f) => Object.values(f))
    expect(sorted([...new Set(union)])).toEqual(sorted(WARMED_BEFORE))
    expect(union).toHaveLength(WARMED_BEFORE.length) // no URL in two families
  })

  it('an unknown variant warms nothing and does not throw', () => {
    expect(familyUrls('nope')).toEqual([])
  })
})

describe('the 3D registry and the families stay in step', () => {
  // `tote` is a leftover placement key for the flat /models/tote-web.glb:
  // getModel3D('tote', …) returns totevolume or dsbag and NEVER null, so the
  // `?? { variant: 'tote' }` fallback in app/designer/tote/page.tsx is dead and
  // nothing can put the `tote` variant on the stage. Asserted as a set, so a
  // new placement key — or an existing one going unreachable — goes red.
  const KNOWN_UNREACHABLE = ['tote']

  it('VARIANTS keys, minus the one known-unreachable key, are exactly the producible variants', () => {
    const keys = Object.keys(VARIANTS).filter((k) => !KNOWN_UNREACHABLE.includes(k))
    expect(sorted(keys)).toEqual(sorted([...producible]))
  })

  it('getModel3D never returns null for a tote, which is why the `tote` variant is unreachable', () => {
    for (const sub of SUB_TYPES) expect(getModel3D('tote', sub)).not.toBeNull()
    expect(familyUrls('tote')).toEqual([])
  })
})

describe('the call sites', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')
  const MODEL = 'components/designer/three/Tshirt3DModel.tsx'
  const STAGE = 'components/designer/three/Preview3DStage.tsx'

  it('Preview3DStage warms the shown variant’s family, not everything', () => {
    const src = read(STAGE)
    expect(src).toContain('preloadFamily(variant)')
    expect(src).not.toContain('preloadAllModels')
    expect(src).toMatch(/\}, \[warmAll, variant\]\)/)
  })

  it('Tshirt3DModel no longer exports the all-models warm-up, and holds no hardcoded model list', () => {
    const src = read(MODEL)
    expect(src).not.toContain('preloadAllModels')
    expect(src).toContain('export function preloadFamily(')
    expect(src).not.toMatch(/useGLTF\.preload\('\/models\//)
  })

  it('a stage with no variant warms nothing: preloadFamily tolerates the optional prop', () => {
    // Preview3DStage's `variant` prop is optional (the share pages do not always
    // pass one), so the warm-up has to be total. It cannot be imported in jsdom
    // — the module pulls in three/drei — hence the source gate.
    const src = read(MODEL)
    expect(src).toContain('export function preloadFamily(variant: string | undefined)')
    expect(src).toMatch(/if \(!variant\) return;/)
  })

  it('the share page still downloads one model: the file holds exactly one preload call, inside preloadFamily', () => {
    const src = read(MODEL)
    // Counted over the WHOLE file and bounded by preloadFamily's own closing
    // brace: drei preloads conventionally sit at the bottom of a module, and a
    // module-scope `useGLTF.preload(someUrl)` added down there — no '/models/'
    // literal to catch it — is exactly the regression the comment above
    // preloadFamily guards against (the share page must fetch ONE model).
    const start = src.indexOf('export function preloadFamily(')
    const body = src.slice(start, src.indexOf('\n}', start))
    expect(body).toContain('useGLTF.preload(')
    expect(src.split('useGLTF.preload(').length - 1).toBe(1)
  })
})
