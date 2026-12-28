import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import type { Deal } from '@/lib/types'

// TICKET-066 §C — «מיקום בהירו» in the deals admin.
//
// The owner's own words: «שתמיד יציג את כמות התמונות המדויקת הקיימת בהירו…
// שלא ייתן לי אופציה לשים מקום 8 כשיש 5 תמונות בלעדי המבצע». So the list is a
// select of exactly 1..N, where N = the fixed product photos (derived from the
// array, never a literal) + the live deals marked «בהירו», the edited one
// counted exactly once.
//
// This file is also where the UPPER bound is measured. In the arrangement a
// position past the end is unobservable — it finds nothing free at or after it
// and falls back to the last free slot, which is what clamping would produce.
// Here it is visible: the list must offer no 8th option and must show the
// clamped value, and a save that never touched the list must keep it.
//
// And the third drop point, the one §B does not list: the FORM. The route
// writes `ref.set()` of whatever it is sent, so «a save that did not touch the
// hero keeps the position» is only real if `formFromDeal` loads the field and
// `payload` sends it back.

vi.mock('@/lib/firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'test-token' } },
}))
vi.mock('@/lib/storage', () => ({ uploadSiteImage: vi.fn() }))
vi.mock('@/lib/deal-image-compress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/deal-image-compress')>()),
  compressDealImage: vi.fn(async (f: File) => f),
}))

import DealsManager from '@/components/admin/DealsManager'
import { HERO_PRODUCT_SLIDES } from '@/lib/hero-slides'

const base = (over: Partial<Deal>): Deal => ({
  id: 'x', slug: 'x', title: 'מבצע', shortText: 'טקסט', isActive: true, sortOrder: 0,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '', ...over,
})

/** A live deal riding in the hero. */
const heroDeal = (id: string, position?: number): Deal =>
  base({ id, slug: id, title: `מבצע ${id}`, hero: { enabled: true, ...(position ? { position } : {}) } })
/** Live, but not marked for the hero. */
const plainDeal = (id: string): Deal => base({ id, slug: id, title: `מבצע ${id}` })

let listed: Deal[] = []
const calls: Record<string, any>[] = []

beforeEach(() => {
  calls.length = 0
  listed = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      calls.push(body)
      if (body.action === 'list') return new Response(JSON.stringify({ deals: listed }))
      if (body.action === 'save') return new Response(JSON.stringify({ deal: { ...body.deal, id: body.deal.id ?? 'new1' } }))
      return new Response(JSON.stringify({ ok: true }))
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const openNew = async () => {
  render(<DealsManager measure={async () => ({ width: 0, height: 0 })} />)
  await screen.findByRole('button', { name: /מבצע חדש/ })
  fireEvent.click(screen.getByRole('button', { name: /מבצע חדש/ }))
}
const openEdit = async (title: string) => {
  render(<DealsManager measure={async () => ({ width: 0, height: 0 })} />)
  const rows = await screen.findAllByTestId('admin-deal-row')
  const row = rows.find((r) => within(r).queryByText(title))!
  expect(row, `no row for ${title}`).toBeTruthy()
  fireEvent.click(within(row).getByRole('button', { name: /עריכה/ }))
}

const positionSelect = () => screen.getByLabelText(/מיקום בהירו/) as HTMLSelectElement
const optionValues = () => Array.from(positionSelect().options).map((o) => o.value)
const savedHero = () => calls.find((c) => c.action === 'save')!.deal.hero
const fillRequired = () => {
  fireEvent.change(screen.getByLabelText('כותרת'), { target: { value: 'מבצע חדש' } })
  fireEvent.change(screen.getByLabelText('טקסט קצר'), { target: { value: 'טקסט' } })
}
const clickSave = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'שמור' }))
  await waitFor(() => expect(calls.some((c) => c.action === 'save')).toBe(true))
}

describe('the list offers exactly the slots that exist', () => {
  it('a new deal with no other hero deal: 1..6 — the five photos plus itself', async () => {
    listed = [plainDeal('a')]
    await openNew()
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(optionValues()).toHaveLength(HERO_PRODUCT_SLIDES.length + 1)
    expect(positionSelect().value).toBe('1') // «absent» shows as 1, never an empty choice
    expect(optionValues()).not.toContain('')
  })

  it('one other live hero deal: 1..7, and the edited deal is still counted once', async () => {
    listed = [heroDeal('a'), plainDeal('b')]
    await openNew()
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  })

  it('editing a deal that is ALREADY in the hero counts it once, not twice', async () => {
    listed = [heroDeal('a'), plainDeal('b')]
    await openEdit('מבצע a')
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('ticking «בהירו» on a stored deal grows N by one straight away, before any save', async () => {
    listed = [heroDeal('a'), plainDeal('b')]
    await openEdit('מבצע b')
    expect(screen.queryByLabelText(/מיקום בהירו/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('הצג את המבצע בהירו של דף הבית'))
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  })

  it('an inactive or expired hero deal is not a slot', async () => {
    listed = [
      heroDeal('a'),
      base({ id: 'off', slug: 'off', title: 'מבצע כבוי', isActive: false, hero: { enabled: true } }),
      base({ id: 'old', slug: 'old', title: 'מבצע שנגמר', endsAt: '2020-01-01', hero: { enabled: true } }),
    ]
    await openNew()
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  })

  // TICKET-066 follow-up (Eitan's finding 2): §C says an inactive or expired deal
  // is not a slot. That rule was enforced on the OTHER deals and not on the edited
  // one, whose `+ 1` was unconditional — so the list offered a slot that does not
  // exist in the hero. The edited deal counts only when its OWN form state would
  // make it live.
  it('the edited deal is not a slot while «פעיל» is unticked', async () => {
    listed = [heroDeal('a'), plainDeal('b')]
    await openNew()
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    fireEvent.click(screen.getByLabelText('פעיל'))
    // five photos + the one other live hero deal; the edited deal is not in the hero
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('re-ticking «פעיל» brings its slot back', async () => {
    listed = []
    await openNew()
    fireEvent.click(screen.getByLabelText('פעיל'))
    const off = optionValues()
    fireEvent.click(screen.getByLabelText('פעיל'))
    // paired on purpose: a rule that always answers «not live» would pass the first
    // half alone, and that is not a detector
    expect([off, optionValues()]).toEqual([
      ['1', '2', '3', '4', '5'],
      ['1', '2', '3', '4', '5', '6'],
    ])
  })

  it('an end date already past takes its slot away, an empty one does not', async () => {
    listed = []
    await openNew()
    fireEvent.change(screen.getByLabelText(/תאריך סיום/), { target: { value: '2020-01-01' } })
    const expired = optionValues()
    fireEvent.change(screen.getByLabelText(/תאריך סיום/), { target: { value: '' } })
    // empty means «no expiry», not «expired» — the pair proves both directions
    expect([expired, optionValues()]).toEqual([
      ['1', '2', '3', '4', '5'],
      ['1', '2', '3', '4', '5', '6'],
    ])
  })

  it('editing a stored deal that is itself inactive does not give it a slot', async () => {
    listed = [
      heroDeal('a'),
      base({ id: 'off', slug: 'off', title: 'מבצע כבוי', isActive: false, hero: { enabled: true } }),
    ]
    await openEdit('מבצע כבוי')
    // the live hero deal «a» is the only slot beyond the photos
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('the select is only there while «בהירו» is ticked', async () => {
    listed = []
    await openNew()
    expect(positionSelect()).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('הצג את המבצע בהירו של דף הבית'))
    expect(screen.queryByLabelText(/מיקום בהירו/)).not.toBeInTheDocument()
  })

  it('the select is a 44 px tap target', async () => {
    listed = []
    await openNew()
    expect(positionSelect().className).toContain('h-11')
  })
})

describe('a stored value past N', () => {
  it('shows the clamped value and offers no 8th slot', async () => {
    listed = [heroDeal('a', 8)]
    await openEdit('מבצע a')
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(positionSelect().value).toBe('6')
  })

  it('a save that never touched the list stores the clamped value', async () => {
    listed = [heroDeal('a', 8)]
    await openEdit('מבצע a')
    await clickSave()
    expect(savedHero().position).toBe(6)
  })
})

describe('the form carries the position through a save', () => {
  it('editing a deal with a position and saving keeps it (the third drop point)', async () => {
    listed = [heroDeal('a', 3), heroDeal('b'), heroDeal('c')]
    await openEdit('מבצע a')
    expect(positionSelect().value).toBe('3')
    await clickSave()
    expect(savedHero().position).toBe(3)
  })

  it('choosing a slot sends that slot', async () => {
    listed = []
    await openNew()
    fillRequired()
    fireEvent.change(positionSelect(), { target: { value: '4' } })
    expect(positionSelect().value).toBe('4')
    await clickSave()
    expect(savedHero().position).toBe(4)
  })

  // «No value» and 1 are the same slot under the arrangement rule, so slot 1 is
  // sent as no field at all — today's documents keep no position and do not
  // change. `toEqual` would pass with `position: undefined` too; «no key at
  // all» is the claim here.
  it('slot 1 is sent as no field at all', async () => {
    listed = []
    await openNew()
    fillRequired()
    expect(positionSelect().value).toBe('1')
    await clickSave()
    expect(savedHero()).not.toHaveProperty('position')
    expect(savedHero().enabled).toBe(true)
  })

  it('a deal moved back to slot 1 drops the stored field', async () => {
    listed = [heroDeal('a', 4), heroDeal('b')]
    await openEdit('מבצע a')
    fireEvent.change(positionSelect(), { target: { value: '1' } })
    await clickSave()
    expect(savedHero()).not.toHaveProperty('position')
  })

  // LOCKED, not changed (§C): unticking «בהירו» with no hero overrides drops the
  // whole hero object — so the position is forgotten exactly as the override
  // texts already are. Today's behaviour, raised to the owner as a line.
  it('unticking «בהירו» with no overrides drops the hero object, position included', async () => {
    listed = [heroDeal('a', 4), heroDeal('b')]
    await openEdit('מבצע a')
    fireEvent.click(screen.getByLabelText('הצג את המבצע בהירו של דף הבית'))
    await clickSave()
    expect(calls.find((c) => c.action === 'save')!.deal).not.toHaveProperty('hero')
  })
})
