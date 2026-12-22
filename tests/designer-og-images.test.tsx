import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import sharp from 'sharp'
import type { Metadata } from 'next'
import ProductSelector from '@/components/designer/ProductSelector'

import TshirtLayout, { metadata as tshirtMeta } from '@/app/designer/tshirt/layout'
import SweatshirtLayout, { metadata as sweatshirtMeta } from '@/app/designer/sweatshirt/layout'
import CapLayout, { metadata as capMeta } from '@/app/designer/cap/layout'
import ToteLayout, { metadata as toteMeta } from '@/app/designer/tote/layout'
import VestLayout, { metadata as vestMeta } from '@/app/designer/vest/layout'
import BuffLayout, { metadata as buffMeta } from '@/app/designer/buff/layout'
import ApronLayout, { metadata as apronMeta } from '@/app/designer/apron/layout'
import BabyLayout, { metadata as babyMeta } from '@/app/designer/baby/layout'

// TICKET-052: the share preview of every designer page must show that page's own
// product. Four pages (tshirt, sweatshirt, buff, apron) ship pointing at the
// generic og/designer.jpg — the bug the user reported: "I send a client the cap
// or apron page and a default shirt shows up".
//
// This file asserts ONLY what holds under BOTH options the lead is deciding
// between (derive new jpgs from the ProductSelector art, vs. re-point at the
// og/<product>.jpg files already in public/og). The pairing rule — ticket item
// (ד), "the og image is the card image or a derivative of it" — is deliberately
// ABSENT: it is true under the first option and false under the second, so
// committing it now would mean rewriting the test to match the answer, which is
// how a test stops being evidence. Same for whether JSON-LD must EQUAL the og
// image; only its hygiene is pinned here.
//
// Same reason ProductSelector is rendered rather than imported from: once a
// shared module feeds both the component and the layouts, comparing the module
// against itself is green forever. The artifact is the component's own rendered
// src, so a future edit that bypasses the module in the component goes red.
//
// next/image and next/link are stubbed so jsdom renders a plain <img>/<a>
// without the App Router context Next 14 expects. The cards call warmModel() ->
// fetch on hover/tap/click and tests/setup.ts makes fetch throw synchronously,
// so this file never fires user events.
vi.mock('next/image', () => ({
  default: ({
    fill: _fill,
    priority: _priority,
    loader: _loader,
    ...props
  }: Record<string, unknown>) => <img {...props} />,
}))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string
    children: React.ReactNode
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

// vitest.config.mts does not set `globals`, so Testing Library's automatic
// cleanup is not registered — unmount by hand between tests.
afterEach(cleanup)

const GENERIC = 'https://badfos.co.il/og/designer.jpg'
const SITE = 'badfos.co.il'
const repoRoot = join(__dirname, '..')

type LayoutModule = {
  metadata: Metadata
  Layout: (props: { children: React.ReactNode }) => JSX.Element
}

const LAYOUTS: Record<string, LayoutModule> = {
  tshirt: { metadata: tshirtMeta, Layout: TshirtLayout },
  sweatshirt: { metadata: sweatshirtMeta, Layout: SweatshirtLayout },
  cap: { metadata: capMeta, Layout: CapLayout },
  tote: { metadata: toteMeta, Layout: ToteLayout },
  vest: { metadata: vestMeta, Layout: VestLayout },
  buff: { metadata: buffMeta, Layout: BuffLayout },
  apron: { metadata: apronMeta, Layout: ApronLayout },
  baby: { metadata: babyMeta, Layout: BabyLayout },
}

const PRODUCTS = Object.keys(LAYOUTS).sort()

/** The eight ids taken from the component's OWN rendered hrefs, not from the map. */
function renderedProductIds(): string[] {
  render(<ProductSelector />)
  const ids = screen
    .getAllByRole('link')
    .map((link) => link.getAttribute('href') ?? '')
    .filter((href) => href.startsWith('/designer/'))
    .map((href) => href.slice('/designer/'.length))
  return ids.sort()
}

/** Designer routes that own a layout.tsx — the pages that can carry an og tag. */
function designerRoutesOnDisk(): string[] {
  const base = join(repoRoot, 'app', 'designer')
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => existsSync(join(base, entry.name, 'layout.tsx')))
    .map((entry) => entry.name)
    .sort()
}

function ogImage(metadata: Metadata) {
  const images = metadata.openGraph?.images as {
    url: string
    width: number
    height: number
  }[]
  return images[0]
}

/** public/ path of an absolute image URL, with %xx undone so the file is found. */
function publicPath(url: string): string {
  return join(repoRoot, 'public', decodeURIComponent(new URL(url).pathname))
}

function jsonLdImages(product: string): string[] {
  const { Layout } = LAYOUTS[product]
  const html = renderToStaticMarkup(<Layout>{null}</Layout>)
  const match = html.match(/ld\+json">([\s\S]*?)<\/script>/)
  expect(match, `${product} renders a JSON-LD script`).not.toBeNull()
  const data = JSON.parse(match![1]) as { image: string | string[] }
  return Array.isArray(data.image) ? data.image : [data.image]
}

describe('the eight designer pages are locked to the artifact, not to a literal', () => {
  it('every category the selector links to owns a layout on disk', () => {
    expect(renderedProductIds()).toEqual(designerRoutesOnDisk())
  })

  // A ninth designer page cannot be born without joining this file.
  it('this file covers exactly those pages', () => {
    expect(PRODUCTS).toEqual(designerRoutesOnDisk())
  })
})

/** Designer routes deliberately outside the per-product share-image contract.
 *  Written down rather than left silent: an exemption nobody can see is the
 *  same as no rule at all. Key is the directory under app/designer. */
const EXEMPT_FROM_SHARE_CONTRACT: Record<string, string> = {
  '3d': 'internal R3F configurator, exports no metadata — inherits og/home.jpg',
  'tshirt-3d': 'internal R3F configurator, exports no metadata — inherits og/home.jpg',
}

describe('no designer route can carry a share image nobody checks', () => {
  // GREEN BY DESIGN, and counted here rather than swallowed by the passing
  // total. The inventory lock above ties card <-> layout.tsx <-> map, so a
  // route with only a page.tsx was invisible to it — which is how /designer/3d
  // and /designer/tshirt-3d sit on og/home.jpg unmeasured. This closes that
  // shape: own a layout, or be named above with a reason.
  it('every routed directory owns a layout or is a named exemption', () => {
    const base = join(repoRoot, 'app', 'designer')
    const unaccounted = readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => existsSync(join(base, entry.name, 'page.tsx')))
      .filter((entry) => !existsSync(join(base, entry.name, 'layout.tsx')))
      .map((entry) => entry.name)
      .filter((name) => !(name in EXEMPT_FROM_SHARE_CONTRACT))
    expect(unaccounted).toEqual([])
  })

  // app/designer/page.tsx is the chooser, not a product page, and the brief
  // keeps it on its current image — the user's report was about "the design
  // page of a hoodie or a cap or an apron". It is not a subdirectory, so the
  // scan above never sees it; it is pinned here so the exemption is written.
  // The second line is not trivia: a layout added at app/designer/ would become
  // the metadata parent of all eight product pages and of both 3d routes.
  it('the /designer chooser is exempt on purpose and owns no layout', () => {
    expect(existsSync(join(repoRoot, 'app', 'designer', 'page.tsx'))).toBe(true)
    expect(existsSync(join(repoRoot, 'app', 'designer', 'layout.tsx'))).toBe(false)
  })
})

describe('og:image exists and is served from badfos.co.il over https', () => {
  it.each(PRODUCTS)('%s — the declared og:image file exists under public/', (product) => {
    const og = ogImage(LAYOUTS[product].metadata)
    expect(existsSync(publicPath(og.url)), og.url).toBe(true)
  })

  it.each(PRODUCTS)('%s — og:image is absolute https on badfos.co.il', (product) => {
    const url = new URL(ogImage(LAYOUTS[product].metadata).url)
    expect({ protocol: url.protocol, host: url.host }).toEqual({
      protocol: 'https:',
      host: SITE,
    })
  })

  // A URL that survives its own parse unchanged needs no percent-encoding fix:
  // `cap` ships a raw Hebrew filename in the declaration, so this is red today.
  it.each(PRODUCTS)('%s — og:image URL carries no unencoded character', (product) => {
    const raw = ogImage(LAYOUTS[product].metadata).url
    expect(new URL(raw).href).toBe(raw)
  })
})

describe('og:image shows the page product, not the generic designer shirt', () => {
  // The exemption tshirt held while the image source was undecided is GONE: the
  // user chose option A, so every product gets a derivative of its own category
  // card — tshirt included, and tshirt's card is not og/designer.jpg.
  it.each(PRODUCTS)('%s — does not fall back to og/designer.jpg', (product) => {
    expect(ogImage(LAYOUTS[product].metadata).url).not.toBe(GENERIC)
  })
})

describe('the declared size is the size of the file on disk', () => {
  // Measured from the bytes, never from a second constant: `cap` and `baby`
  // declare 800x800 over files that are 1604x2000, so this is red today.
  it.each(PRODUCTS)('%s — width/height equal the real pixels', async (product) => {
    const og = ogImage(LAYOUTS[product].metadata)
    const meta = await sharp(publicPath(og.url)).metadata()
    expect({ width: meta.width, height: meta.height }).toEqual({
      width: og.width,
      height: og.height,
    })
  })
})

describe('og:image is really a jpeg, measured from the bytes', () => {
  // Read from the file, not from the name: webp bytes saved under a .jpg name
  // would sail past a filename check, and the whole point of the rule is which
  // decoder a crawler needs. Holds under both options the lead is deciding
  // between — a derived share image is written as jpeg, and every file already
  // in public/og measures as jpeg. Red today on cap and baby. NOTE cap's red is
  // png bytes, which is not the webp-support gamble the ticket names; it is
  // still the wrong format for a share image, but for a different reason.
  it.each(PRODUCTS)('%s — the og:image file is jpeg', async (product) => {
    const file = publicPath(ogImage(LAYOUTS[product].metadata).url)
    expect((await sharp(file).metadata()).format).toBe('jpeg')
  })
})

describe('twitter:image does not drift away from og:image', () => {
  it.each(PRODUCTS)('%s — twitter image is the og image', (product) => {
    const { metadata } = LAYOUTS[product]
    expect(metadata.twitter?.images).toEqual([ogImage(metadata).url])
  })
})

describe('JSON-LD product images are reachable', () => {
  // Hygiene only. Whether JSON-LD must EQUAL the og image is the lead's open
  // question: equality would replace tshirt's three real product photos with
  // one share crop, so it is not asserted here either way.
  it.each(PRODUCTS)('%s — every JSON-LD image exists, https, and URL-safe', (product) => {
    const images = jsonLdImages(product)
    expect(images.length).toBeGreaterThan(0)
    for (const image of images) {
      const url = new URL(image)
      expect({ protocol: url.protocol, host: url.host }, image).toEqual({
        protocol: 'https:',
        host: SITE,
      })
      expect(new URL(image).href, image).toBe(image)
      expect(existsSync(publicPath(image)), image).toBe(true)
    }
  })
})


/**
 * Option A, as the user decided it: each /designer/<product> shows ITS OWN
 * category card from ProductSelector, as an ASCII-named jpg derivative under
 * public/og/, with true declared dimensions and under the byte budget.
 *
 * The module is imported lazily and its absence is asserted, not thrown: a bare
 * top-level import of a module that does not exist yet aborts the whole file,
 * and `Tests no tests` is not evidence of anything. These must fail as claims.
 */
const SOURCE_OF_TRUTH = '@/lib/designer-og'
const OG_BYTE_BUDGET = 300 * 1024

type OgEntry = {
  source: string
  og: string
  width: number
  height: number
  sourceHash: string
  ogHash: string
}

async function designerOg(): Promise<Record<string, OgEntry>> {
  const loaded = await import(/* @vite-ignore */ SOURCE_OF_TRUTH).catch(() => null)
  expect(loaded, `${SOURCE_OF_TRUTH} must exist and export DESIGNER_OG`).not.toBeNull()
  return (loaded as { DESIGNER_OG: Record<string, OgEntry> }).DESIGNER_OG
}

/** product -> the card image the COMPONENT actually renders, read from the DOM. */
function renderedCardImages(): Map<string, string> {
  render(<ProductSelector />)
  const byProduct = new Map<string, string>()
  for (const link of screen.getAllByRole('link')) {
    const href = link.getAttribute('href') ?? ''
    if (!href.startsWith('/designer/')) continue
    const img = link.querySelector('img')
    byProduct.set(href.slice('/designer/'.length), img?.getAttribute('src') ?? '')
  }
  return byProduct
}

describe('(ד) the share image is the page own category card, or derived from it', () => {
  it('the module covers exactly the eight designer products', async () => {
    expect(Object.keys(await designerOg()).sort()).toEqual(PRODUCTS)
  })

  // cap is NOT exempt here, and the earlier exemption was a trap. `source` means
  // "the card ProductSelector shows" — true for cap as much as for the rest. If
  // cap's answer is "derive from the page's own tembel photo", the tempting edit
  // is to point `source` at that photo, which would silently change the CARD on
  // the live chooser. Binding all eight forces that answer to arrive as a
  // separate derivation field instead of as a quiet swap of the category image.
  // cap stays exempt only from the og rules, which the questionnaire decides.
  it.each(PRODUCTS)('%s — the module names the card the component renders', async (product) => {
    const entry = (await designerOg())[product]
    expect(renderedCardImages().get(product)).toBe(entry.source)
  })

  it.each(PRODUCTS)('%s — the layout serves exactly the module image', async (product) => {
    const entry = (await designerOg())[product]
    expect(ogImage(LAYOUTS[product].metadata).url).toBe(`https://badfos.co.il${entry.og}`)
  })

  // Either the card file itself (already an ASCII jpg: tote and vest) or a
  // derivative at ONE predictable ASCII path. "Any jpg under /og/" was too loose:
  // public/og/ is where the blog's share images live, so that rule accepted
  // og/sweatshirts.jpg — the exact thing the decision rules out — without a word.
  it.each(PRODUCTS)('%s — the image is the card itself or this product derivative', async (product) => {
    const entry = (await designerOg())[product]
    if (entry.og === entry.source) return
    expect(entry.og).toBe(`/og/designer-${product}.jpg`)
  })

  it.each(PRODUCTS)('%s — the served image is within the byte budget', async (product) => {
    const entry = (await designerOg())[product]
    expect(statSync(join(repoRoot, 'public', decodeURIComponent(entry.og))).size)
      .toBeLessThanOrEqual(OG_BYTE_BUDGET)
  })
})

describe('a derivative cannot quietly go stale behind its source', () => {
  // The module pins NAMES; only a hash pins PIXELS. Overwriting a category image
  // in place — the ordinary way to change one — leaves every name untouched, so
  // without this the derivative would keep showing last season's product with no
  // diff for anyone to see. Red here means: re-run the derive script.
  it.each(PRODUCTS)('%s — the recorded sourceHash is the card file today', async (product) => {
    const entry = (await designerOg())[product]
    const bytes = readFileSync(join(repoRoot, 'public', decodeURIComponent(entry.source)))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sourceHash)
  })

  // sourceHash alone proves only what the jpg was derived FROM, never that the
  // jpg on disk IS that derivative: hand-swap the file, leave the hash, and
  // every check stayed green. The served bytes need their own pin.
  it.each(PRODUCTS)('%s — the served file is the derivative that was recorded', async (product) => {
    const entry = (await designerOg())[product]
    const bytes = readFileSync(join(repoRoot, 'public', decodeURIComponent(entry.og)))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.ogHash)
  })
})

/**
 * The product photographs each page listed in its JSON-LD before this ticket
 * touched it, read off 9a680c5^. They are written down here on purpose: this is
 * the only record that they ever existed, and a test that reads them from the
 * code it checks could not tell "preserved" from "deleted".
 */
const PRODUCT_PHOTOS: Record<string, string[]> = {
  tshirt: [
    'https://badfos.co.il/assets/64ab08d41_IMG_3252.jpg',
    'https://badfos.co.il/assets/17c316b38_a3e2972a-35b1-4c08-a15d-c61ebe4f68712.jpg',
    'https://badfos.co.il/assets/a189e74e3_IMG_0490.jpg',
  ],
  sweatshirt: [
    `https://badfos.co.il${encodeURI('/assets/סווטשרט חזית.webp')}`,
    `https://badfos.co.il${encodeURI('/assets/סווטשירט גב.webp')}`,
  ],
  buff: [
    `https://badfos.co.il${encodeURI('/assets/באף אדום.webp')}`,
    `https://badfos.co.il${encodeURI('/assets/באף כחול.webp')}`,
    `https://badfos.co.il${encodeURI('/assets/באף ירוק.webp')}`,
  ],
  apron: [
    `https://badfos.co.il${encodeURI('/assets/סינר שחור.webp')}`,
    `https://badfos.co.il${encodeURI('/assets/סינר לבן.webp')}`,
    `https://badfos.co.il${encodeURI('/assets/סינר נייבי.webp')}`,
  ],
  baby: ['https://badfos.co.il/assets/baby-white.webp'],
  // cap's photograph is listed ENCODED although the page emitted it raw. The
  // file is the same file: preservation is about the photograph, not about
  // copying a defective reference to it forward. cap alone hand-builds its
  // JSON-LD and never called encodeURI, which is the unencoded-character bug
  // this suite already reports separately — so demanding the raw string here
  // would have pinned the bug in place and called that "preserved".
  cap: [`https://badfos.co.il${encodeURI('/assets/כובע טמבל שחור.png')}`],
  tote: ['https://badfos.co.il/assets/tote-category.jpg'],
  vest: ['https://badfos.co.il/assets/vest-category.jpg'],
}

describe('JSON-LD gains the share image without losing the product photographs', () => {
  // The user's complaint was about the WhatsApp preview, and that reads
  // og:image — never JSON-LD. So carrying the category image here costs nothing
  // only if it is ADDED: replacing the arrays would have deleted 11 real product
  // photographs to fix a preview that does not read them.
  it.each(PRODUCTS)('%s — the JSON-LD carries the share image', async (product) => {
    const entry = (await designerOg())[product]
    expect(jsonLdImages(product)).toContain(`https://badfos.co.il${entry.og}`)
  })

  // A preservation claim, not a count and not "contains": it reddens if a photo
  // is dropped, swapped for another, or reordered. "Exactly one" was my own
  // tightening and would have forbidden the right answer; "contains" would have
  // let all 11 disappear one at a time.
  it.each(PRODUCTS)('%s — every product photograph it had before is still there', (product) => {
    const images = jsonLdImages(product)
    expect(images.filter((url) => PRODUCT_PHOTOS[product].includes(url)))
      .toEqual(PRODUCT_PHOTOS[product])
  })

  // The canonical product shot stays first: a 1.91:1 share crop is not the
  // canonical photograph, and the first entry is the hint for which one is.
  it.each(PRODUCTS)('%s — the share crop never displaces the first photograph', (product) => {
    expect(jsonLdImages(product)[0]).toBe(PRODUCT_PHOTOS[product][0])
  })
})
