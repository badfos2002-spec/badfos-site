import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEO_PAGES, getSeoPage } from '@/lib/seo-pages'
import { validateSeoPage } from '@/lib/seo-price-tokens'

// TICKET-053 test 5 — no string a customer reads still promises 4XL.
//
// This is the case that catches the 26 lines in lib/seo-pages.ts without
// anybody squinting at a diff. It is also the single easiest test in this
// ticket to fake: a scan over an empty collection passes in silence. So every
// sweep below first asserts that it SCANNED SOMETHING — a page count, a string
// count, a file count — and only then that what it scanned is clean. A bare
// `expect(hits).toEqual([])` over an empty glob is not a detector, it is a
// decoration that reads like one.
//
// Scope, deliberately: SEO_PAGES plus the SEO layout copy, exactly as the
// ticket's §4.5 defines it. The cart's new blocking message is NOT in scope and
// necessarily names 4XL — it has to tell the customer which line to change.
// That string goes to the user for approval at the R35 checkpoint instead.

/** Every string reachable inside a page object, with a path for the failure message. */
function strings(node: unknown, path: string, out: { path: string; value: string }[] = []) {
  if (typeof node === 'string') {
    out.push({ path, value: node })
  } else if (Array.isArray(node)) {
    node.forEach((v, i) => strings(v, `${path}[${i}]`, out))
  } else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) strings(v, `${path}.${k}`, out)
  }
  return out
}

describe('SEO_PAGES — no page promises a size we do not sell to customers', () => {
  it('scanned every page and every string in it', () => {
    // The guard on the guard: if SEO_PAGES ever arrives empty (a bad import, a
    // renamed export), the cleanliness assertion below would pass vacuously.
    expect(SEO_PAGES.length).toBeGreaterThan(20)
    const all = strings(SEO_PAGES, 'SEO_PAGES')
    expect(all.length).toBeGreaterThan(500)
  })

  it('no string contains 4XL', () => {
    const hits = strings(SEO_PAGES, 'SEO_PAGES').filter(s => s.value.includes('4XL'))
    expect(hits.map(h => h.path)).toEqual([])
  })

  // The control: 3XL is still sold and still quoted. Without this, deleting
  // every size mention from every page would also make the case above pass.
  it('pages still quote 3XL — the range did not vanish, it moved', () => {
    const threeXl = strings(SEO_PAGES, 'SEO_PAGES').filter(s => s.value.includes('3XL'))
    expect(threeXl.length).toBeGreaterThan(10)
  })

  it('the sweatshirt page says XS…3XL and no longer carves out the kangaroo', () => {
    const page = getSeoPage('הדפסה-על-סווטשרטים')!
    expect(page.metaDescription).not.toContain('4XL')
    expect(page.heroText).not.toContain('4XL')
    // «XS עד 4XL (קנגרו עד 3XL)» is nonsense once the ceiling is 3XL for every
    // cut — the parenthetical has to go, not just the numeral.
    expect(page.metaDescription).not.toContain('קנגרו עד 3XL')
    expect(page.heroText).not.toContain('קנגרו עד 3XL')
  })
})

describe('the SEO layout copy — the strings that live in components, not in the registry', () => {
  const dir = join(process.cwd(), 'components/seo/layouts')
  const files = readdirSync(dir).filter(f => f.endsWith('.tsx'))

  it('scanned the layout files', () => {
    // Family, EndOfYear and Soldiers are the three that carried «XS–4XL».
    expect(files.length).toBeGreaterThan(5)
    expect(files).toContain('FamilyLayout.tsx')
    expect(files).toContain('EndOfYearLayout.tsx')
    expect(files).toContain('SoldiersLayout.tsx')
  })

  it('no layout file contains 4XL', () => {
    const hits = files.filter(f => readFileSync(join(dir, f), 'utf8').includes('4XL'))
    expect(hits).toEqual([])
  })

  it('the layouts still state a range — they were not simply emptied', () => {
    const withRange = files.filter(f => readFileSync(join(dir, f), 'utf8').includes('3XL'))
    expect(withRange.length).toBeGreaterThan(0)
  })
})

// ───────────────────────────────────────────────────────────────────────────
// The guard, INVERTED. It used to prove a page may not quote a size that is
// not sold, with 4XL-on-putter as a legal example. From now on it proves 4XL
// is not offered ANYWHERE. A guard left standing on the old claim is worse
// than no guard: it actively certifies the thing we just removed.
// ───────────────────────────────────────────────────────────────────────────

describe('the SEO price-token guard now refuses 4XL everywhere', () => {
  const page = (example: { productType: 'tshirt' | 'sweatshirt'; fabric: string; size: string }) => ({
    slug: 'בדיקה',
    productType: example.productType,
    heroText: '',
    benefits: [],
    paragraphs: [],
    faq: [],
    priceExamples: [
      {
        label: 'דוגמה',
        productType: example.productType,
        fabric: example.fabric,
        areas: ['front_full'],
        quantity: 15,
        size: example.size,
      },
    ],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any

  // putter and zip are the detectors: until today the guard ACCEPTED 4XL on
  // them. kangaroo already threw, so a kangaroo-only case proves nothing new.
  it('throws «not offered» for 4XL on putter, zip and a cotton tee', () => {
    expect(() => validateSeoPage(page({ productType: 'sweatshirt', fabric: 'putter', size: '4XL' }), true))
      .toThrow(/not offered/)
    expect(() => validateSeoPage(page({ productType: 'sweatshirt', fabric: 'zip', size: '4XL' }), true))
      .toThrow(/not offered/)
    expect(() => validateSeoPage(page({ productType: 'tshirt', fabric: 'cotton', size: '4XL' }), true))
      .toThrow(/not offered/)
  })

  it('still accepts 3XL where the cut offers it, and still refuses the narrower gaps', () => {
    expect(() => validateSeoPage(page({ productType: 'sweatshirt', fabric: 'putter', size: '3XL' }), true))
      .not.toThrow()
    expect(() => validateSeoPage(page({ productType: 'tshirt', fabric: 'cotton', size: '3XL' }), true))
      .not.toThrow()
    expect(() => validateSeoPage(page({ productType: 'tshirt', fabric: 'oversized', size: 'XS' }), true))
      .toThrow(/not offered/)
    expect(() => validateSeoPage(page({ productType: 'tshirt', fabric: 'long-sleeve', size: '3XL' }), true))
      .toThrow(/not offered/)
  })

  // Every real page has to survive the inverted guard, or the build breaks.
  it('every shipped page passes the inverted guard', () => {
    expect(SEO_PAGES.length).toBeGreaterThan(20)
    for (const p of SEO_PAGES) {
      expect(() => validateSeoPage(p, true), `page ${p.slug}`).not.toThrow()
    }
  })
})
