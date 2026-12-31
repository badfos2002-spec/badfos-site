import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// TICKET-069D §5 — the page scrollbar is hidden on phones, and nowhere else.
//
// app/globals.css already styles `::-webkit-scrollbar` as a GLOBAL rule (8px, grey
// thumb) that applies to every element. The ticket asks for two separate things and
// they must not be confused:
//   · below 768px the PAGE has no scrollbar — and only the page, i.e. `html`
//   · the horizontal strips have none at ANY width — that one is per-component
//     (`[scrollbar-width:none] [&::-webkit-scrollbar]:hidden`), already on
//     HomeDealsSection and pinned by home-deals-prints «לפס המבצעים אין סרגל גלילה»
// Widening the global rule would do both at once and take the desktop page scrollbar
// with it, which the ticket forbids. So the new rule is scoped to `html` inside a
// max-width query, and this file is what keeps it that way.
//
// What a source test can and cannot do: it pins the SHAPE of the rule. Whether a
// scrollbar actually appears at 768 and disappears at 767 is a browser measurement,
// and Playwright must run with `ignoreDefaultArgs: ['--hide-scrollbars']` or every
// width reports a clean page and the measurement is green from birth.

const css = readFileSync(join(__dirname, '..', 'app', 'globals.css'), 'utf8')

/** The text of the @media block whose condition matches, braces balanced. */
function mediaBlock(condition: RegExp): string | null {
  const m = css.match(new RegExp(`@media[^{]*${condition.source}[^{]*\\{`))
  if (!m || m.index === undefined) return null
  let depth = 0
  for (let i = m.index + m[0].length - 1; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return css.slice(m.index, i + 1)
  }
  return null
}

describe('§5 the page scrollbar is hidden on phones only', () => {
  it('a max-width:767px block hides the page scrollbar', () => {
    const block = mediaBlock(/max-width:\s*767px/)
    expect(block, 'no @media (max-width: 767px) block in globals.css').not.toBeNull()
    expect(block).toMatch(/scrollbar-width:\s*none/)
    expect(block).toMatch(/::-webkit-scrollbar/)
    expect(block).toMatch(/display:\s*none/)
  })

  it('it is scoped to html — not to body, not to a bare universal selector', () => {
    const block = mediaBlock(/max-width:\s*767px/)!
    // every selector inside the block must start at `html`
    const selectors = [...block.matchAll(/(?:^|\n)\s*([^{}\n@]+)\{/g)].map((m) => m[1].trim()).slice(1)
    expect(selectors.length).toBeGreaterThan(0)
    for (const sel of selectors) {
      expect(sel, `«${sel}» is not scoped to html`).toMatch(/^html\b/)
    }
    expect(block).not.toMatch(/(^|\s)\*\s*(,|\{)/)
  })

  it('the global 8px scrollbar rule is untouched and stays outside any media query', () => {
    // the desktop page keeps its scrollbar: the ticket forbids hiding it
    expect(css).toMatch(/::-webkit-scrollbar\s*\{\s*width:\s*8px;\s*height:\s*8px;\s*\}/)
    const phone = mediaBlock(/max-width:\s*767px/)!
    expect(phone).not.toMatch(/width:\s*8px/)
  })

  it('does not reach for min-width on the phone rule: the desktop path stays the default', () => {
    const block = mediaBlock(/max-width:\s*767px/)!
    expect(block).not.toMatch(/min-width/)
  })
})
