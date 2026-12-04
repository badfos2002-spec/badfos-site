import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

// TICKET-023 — THE INVARIANT. A `loading.tsx` turns its segment's children into
// an implicit <Suspense>. A dynamically rendered page below such a boundary is
// no longer part of the React shell: Next finishes the shell (layout + the
// spinner fallback), flushes it and writes HTTP 200 to the socket, and only
// afterwards does the page's notFound() throw arrive inside the boundary. Next
// sets the 404 only in the catch around the SHELL render
// (next/dist/server/app-render/app-render.js — `if (isNotFoundError(err))
// res.statusCode = 404`), which a throw inside a Suspense boundary never
// reaches. Result: /deals/<unknown-slug> answered 200 with the not-found page —
// a soft 404, which Google indexes. It is silent, because the not-found UI still
// renders correctly and only the status code is wrong.
//
// `app/loading.tsx` was therefore removed and re-added, byte-identical, at
// app/designer/ and app/cart/ — the heavy mobile routes where the navigation
// spinner earns its keep and which have no notFound() descendant.
//
// So: no loading file may sit in a directory that is an ancestor of (or the same
// directory as) a route that calls notFound(). This test derives both sides from
// disk instead of hard-coding paths, so a notFound() added to a new route, or a
// loading.tsx added above one, fails the suite. Proof matrix and the probe
// results: .tickets/EXEC-023-rootcause.md
//
// If you need a loading fallback, put it on a leaf segment that never 404s.
//
// TICKET-024 — the same invariant, through the two doors the original walk left
// open. A `loading.tsx` is only one way to get an implicit boundary:
//   (A) a notFound() call site OUTSIDE app/ — a component under components/,
//       lib/ or hooks/ imported by a page that sits below a loading file —
//       reintroduces the soft 404 without a single line changing under app/.
//   (B) a HAND-WRITTEN <Suspense> in a layout/template above such a route does
//       exactly what the loading file did; nothing about the bug needs the
//       loading convention.
// Both are zero today (greps in the ticket), so these are characterization
// assertions: they are green now and go red on the regression. Each therefore
// carries its own non-vacuity check, because a broken walk would otherwise pass
// forever.

const ROOT = join(__dirname, '..')
const APP = join(ROOT, 'app')
// notFound() can be imported from anywhere; these are the three roots outside
// app/ that hold importable source.
const OUT_OF_APP_ROOTS = ['components', 'lib', 'hooks']
const LOADING_FILES = ['loading.tsx', 'loading.ts', 'loading.jsx', 'loading.js']
const SOURCE_RE = /\.(tsx|ts|jsx|js)$/
const BOUNDARY_FILE_RE = /^(layout|template)\.(tsx|ts|jsx|js)$/

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const files = walk(APP)
const rel = (f: string, base = APP) => relative(base, f).split(sep).join('/')

// Directories (relative to app/, '' = app/ itself) that hold a loading file.
const loadingDirs = files
  .filter((f) => LOADING_FILES.includes(rel(f).split('/').pop() as string))
  .map((f) => rel(f).split('/').slice(0, -1).join('/'))

// A file that 404s at runtime: it must both import `notFound` from
// next/navigation AND call it. Both halves are needed — app/share/[id] and
// app/share/cart/[id] keep a client `notFound` useState and would otherwise
// match on the name alone. Outside app/ the same two live false positives make
// the import half non-negotiable: components/admin/OrderZipButton.tsx has a
// local `const notFound: string[]` (notFound.push(...), notFound.length) and
// lib/upscale-order.ts a local `let notFound = false`. Neither imports from
// next/navigation, so neither is a call site — and the import half is what keeps
// that true through the next refactor.
function callsNotFound(file: string): boolean {
  const src = readFileSync(file, 'utf8')
  return (
    /import\s*\{[^}]*\bnotFound\b[^}]*\}\s*from\s*['"]next\/navigation['"]/.test(src) &&
    /\bnotFound\(\)/.test(src)
  )
}

const notFoundRoutes = files
  .filter((f) => SOURCE_RE.test(f))
  .filter(callsNotFound)
  .map((f) => rel(f))

// TICKET-024 (A) — every source file outside app/, and the subset of them that
// is a real notFound() call site.
const outOfAppFiles = OUT_OF_APP_ROOTS.flatMap((dir) => walk(join(ROOT, dir)))
const outOfAppScanned = outOfAppFiles.map((f) => rel(f, ROOT))
const outOfAppNotFoundCallers = outOfAppFiles
  .filter((f) => SOURCE_RE.test(f))
  .filter(callsNotFound)
  .map((f) => rel(f, ROOT))

// TICKET-024 (B) — layout/template files under app/, and those that hand-write
// a <Suspense>. Paths stay relative to app/ so the violation message reads like
// the loading one.
const boundaryFiles = files.filter((f) =>
  BOUNDARY_FILE_RE.test(rel(f).split('/').pop() as string)
)
const boundaryFilesRel = boundaryFiles.map((f) => rel(f))
const suspenseBoundaries = boundaryFiles
  .filter((f) => /<Suspense\b/.test(readFileSync(f, 'utf8')))
  .map((f) => rel(f))

/** app/, app/deals and app/deals/[slug] for 'deals/[slug]/page.tsx'. */
function ancestorDirsOf(routeFile: string): string[] {
  const parts = routeFile.split('/').slice(0, -1)
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).concat('')
}

describe('nothing suspends a notFound() route: no loading file above it, no <Suspense> in a layout above it, and no notFound() caller outside app/ (TICKET-023/024 soft 404)', () => {
  it('the walk really found the notFound() routes (a vacuous pass would hide everything)', () => {
    expect(notFoundRoutes).toContain('deals/[slug]/page.tsx')
    expect(notFoundRoutes).toContain('[slug]/page.tsx')
  })

  it('app/loading.tsx does not exist', () => {
    expect(existsSync(join(APP, 'loading.tsx'))).toBe(false)
  })

  it('no loading file is an ancestor-or-self of a notFound() route', () => {
    const violations: string[] = []
    for (const route of notFoundRoutes) {
      for (const dir of ancestorDirsOf(route)) {
        if (loadingDirs.includes(dir)) {
          violations.push(`app/${dir ? `${dir}/` : ''}loading.tsx is above app/${route}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  // TICKET-024 (B).
  it('the walk really found the app/ layout files, the root one included', () => {
    expect(boundaryFilesRel).toContain('layout.tsx')
  })

  it('no layout/template with a <Suspense> is an ancestor-or-self of a notFound() route', () => {
    const violations: string[] = []
    for (const route of notFoundRoutes) {
      const ancestors = ancestorDirsOf(route)
      for (const boundary of suspenseBoundaries) {
        const dir = boundary.split('/').slice(0, -1).join('/')
        if (ancestors.includes(dir)) {
          violations.push(`<Suspense> in app/${boundary} is above app/${route}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  // TICKET-024 (A).
  it('the walk really visited components/, lib/ and hooks/, the two local-`notFound` files included', () => {
    const componentTsx = outOfAppScanned.filter(
      (f) => f.startsWith('components/') && f.endsWith('.tsx')
    )
    expect(componentTsx.length).toBeGreaterThanOrEqual(50) // 94 today

    // Not a comment about hypothetical false positives: these two files hold a
    // local `notFound` variable today, they are inside the scanned set, and the
    // assertion below must still come back empty.
    expect(outOfAppScanned).toContain('components/admin/OrderZipButton.tsx')
    expect(outOfAppScanned).toContain('lib/upscale-order.ts')
  })

  it('no file outside app/ imports notFound from next/navigation and calls it', () => {
    expect(outOfAppNotFoundCallers).toEqual([])
  })
})

// The spinner was relocated, not dropped: these two routes keep it.
describe('the loading spinner still exists where it matters', () => {
  afterEach(() => cleanup())

  // Static import paths: a template literal makes vite's dynamic-import-vars
  // plugin warn on every run.
  const SPINNERS = [
    ['designer', () => import('@/app/designer/loading')],
    ['cart', () => import('@/app/cart/loading')],
  ] as const

  for (const [segment, load] of SPINNERS) {
    it(`app/${segment}/loading.tsx renders the «טוען...» spinner`, async () => {
      const { default: Loading } = await load()
      render(<Loading />)
      expect(screen.getByText('טוען...')).toBeInTheDocument()
    })
  }
})
