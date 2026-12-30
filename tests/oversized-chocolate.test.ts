import { describe, it, expect } from 'vitest'
import { FABRIC_COLOR_FILTER, TSHIRT_COLORS } from '@/lib/constants'
import { getSeoPage } from '@/lib/seo-pages'

// TICKET-068: «חום שוקולד» becomes orderable on oversized. The id and the hex already
// existed (cotton stocks it); what changes is FABRIC_COLOR_FILTER.oversized plus the two
// SEO paragraphs that spell the oversized palette out to the customer.

const MARKER = 'חולצת אוברסייז'

const oversizedIds = FABRIC_COLOR_FILTER.oversized
const nameOf = (id: string) => TSHIRT_COLORS.find(c => c.id === id)!.name
const stockedNames = oversizedIds.map(nameOf)
// Derived, NOT a literal like «אדום». A hardcoded absent colour would stay green when the
// filter is reverted to three ids while the copy still says four — i.e. it would not detect
// the half of the change that actually gates ordering. The exclusion set must follow the filter.
const notStockedNames = TSHIRT_COLORS.filter(c => !oversizedIds.includes(c.id)).map(c => c.name)

/** The oversized clause only — from «חולצת אוברסייז» to the first full stop after it.
 *  Measuring the whole paragraph is not a detector: on חולצות-למסיבת-רווקים the cotton
 *  sentence in the same paragraph already lists «חום שוקולד» today, so a paragraph-level
 *  assertion is green before any change there and red on the other page — the same test
 *  behaving oppositely in the two places it is meant to guard. */
function oversizedClause(slug: string, paragraphTitle: string): string {
  const page = getSeoPage(slug)
  expect(page, `SEO page ${slug} is missing`).toBeDefined()
  const matches = page!.paragraphs.filter(p => p.title === paragraphTitle)
  expect(matches, `paragraph «${paragraphTitle}» on ${slug}`).toHaveLength(1)
  const text = matches[0].text
  // Pin the marker to one occurrence: the clause is sliced from the first hit, so a second
  // «חולצת אוברסייז» in the same paragraph would silently move what we measure.
  expect(text.split(MARKER).length - 1, `«${MARKER}» occurrences on ${slug}`).toBe(1)
  const start = text.indexOf(MARKER)
  const stop = text.indexOf('.', start)
  expect(stop, `no full stop closes the clause on ${slug}`).toBeGreaterThan(start)
  return text.slice(start, stop + 1)
}

describe('TICKET-068 — chocolate on oversized', () => {
  it('the colour lists are non-empty, so the loops below cannot pass vacuously', () => {
    expect(stockedNames.length).toBeGreaterThan(0)
    expect(notStockedNames.length).toBeGreaterThan(0)
  })

  it('oversized stocks chocolate — this is what lets a customer pick the swatch', () => {
    expect(FABRIC_COLOR_FILTER.oversized).toContain('chocolate')
  })

  it('chocolate keeps its id, Hebrew name and hex (TICKET-034: never lighten a dark swatch by editing the hex)', () => {
    expect(TSHIRT_COLORS.find(c => c.id === 'chocolate')).toMatchObject({
      id: 'chocolate',
      name: 'חום שוקולד',
      hex: '#6B4332',
    })
  })

  it('chocolate stays out of dri-fit, polo and long-sleeve', () => {
    for (const fabric of ['dri-fit', 'polo', 'long-sleeve']) {
      expect(FABRIC_COLOR_FILTER[fabric], fabric).not.toContain('chocolate')
    }
  })

  // One `it` per page: a single loop would stop at the first failure and hide whether the
  // copy is wrong in one place or in both.
  it('חולצות-למסיבת-רווקים: the oversized clause names every stocked colour and no other', () => {
    const clause = oversizedClause('חולצות-למסיבת-רווקים', 'איזה בד לאיזו מסיבה')
    for (const name of stockedNames) expect(clause, name).toContain(name)
    for (const name of notStockedNames) expect(clause, name).not.toContain(name)
  })

  it('חולצות-ליום-גיבוש: the oversized clause names every stocked colour and no other', () => {
    const clause = oversizedClause('חולצות-ליום-גיבוש', 'כותנה או דרייפיט — לפי סוג הפעילות')
    for (const name of stockedNames) expect(clause, name).toContain(name)
    for (const name of notStockedNames) expect(clause, name).not.toContain(name)
  })
})
