// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { createFakeDb, FIXTURE_DEALS } from './helpers/fake-deals-db'
import type { Deal } from '@/lib/types'

// TICKET-066 §B — the data path of `hero.position`.
//
// Two DIFFERENT ways the field can vanish, and so two separate mutants:
//   5. `save` writes `ref.set(doc)` where `doc` is the output of
//      validateDealInput — a field that does not pass through there is deleted
//      on EVERY save, even one that never touched the hero;
//   6. `toDeal` builds the hero field by field, so a field it does not know is
//      dropped on READ.
// And one that is green from birth and therefore needs its own proof:
//   7. `reorder` writes `batch.update(...)`. Were it a `set`, a drag in the
//      admin list would replace the whole document and take the position with
//      it.
//
// Each is read from a different layer on purpose: mutant 5 from the raw store
// after a save, mutant 6 from a SEEDED store read back out (so it cannot ride on
// the save path), mutant 7 from the raw store after a reorder.
//
// `toDeal` is also the data boundary: a position is kept only when it is an
// integer ≥ 1. A Firestore document can be hand-edited, and `position: 0` or
// `-1` must degrade to «first», never to a negative index in the arrangement.

const h = vi.hoisted(() => ({
  fake: null as unknown as ReturnType<typeof import('./helpers/fake-deals-db').createFakeDb>,
  verifyIdToken: vi.fn(),
}))

vi.mock('@/lib/firebase-admin', () => ({
  get adminDb() {
    return h.fake.db
  },
  adminAuth: { verifyIdToken: h.verifyIdToken },
}))

import { POST } from '@/app/api/admin/deals/route'
import { getHeroDeals } from '@/lib/deals-server'
import { toDeal, validateDealInput } from '@/lib/deals'

const ADMIN = { email: 'badfos2002@gmail.com', email_verified: true }

function post(body: unknown) {
  return POST(
    new NextRequest('https://badfos.co.il/api/admin/deals', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer good' },
      body: JSON.stringify(body),
    })
  )
}

const validDeal = { title: 'מבצע חדש', slug: 'מבצע-חדש', shortText: 'טקסט קצר', isActive: true, sortOrder: 5 }
/** The hero of a stored document, read straight out of the fake store. */
const storedHero = (id: string) => h.fake.store.get(id)?.hero as Record<string, unknown> | undefined

beforeEach(() => {
  h.fake = createFakeDb(FIXTURE_DEALS)
  h.verifyIdToken.mockReset()
  h.verifyIdToken.mockImplementation(async () => ADMIN)
})

describe('validateDealInput — the position survives the admin payload (mutant 5)', () => {
  const parse = (hero: Record<string, unknown>) => {
    const res = validateDealInput({ ...validDeal, hero })
    expect(res.ok, `rejected: ${JSON.stringify(!res.ok && res.errors)}`).toBe(true)
    return (res as { ok: true; value: { hero?: Record<string, unknown> } }).value.hero!
  }

  it('keeps an integer position', () => {
    expect(parse({ enabled: true, position: 3 }).position).toBe(3)
  })

  it('accepts an explicit 1 — the client omits it, the server still takes it', () => {
    expect(parse({ enabled: true, position: 1 }).position).toBe(1)
  })

  it('a hero with no position carries no such key (never `undefined`)', () => {
    const hero = parse({ enabled: true, title: 'כותרת' })
    expect(hero).not.toHaveProperty('position')
    expect(hero).toEqual({ enabled: true, title: 'כותרת' })
  })

  it('rejects anything that is not an integer ≥ 1', () => {
    for (const position of [0, -1, 2.5, '3', true, null]) {
      const res = validateDealInput({ ...validDeal, hero: { enabled: true, position } })
      expect(res.ok, `accepted ${JSON.stringify(position)}`).toBe(false)
      expect((res as { ok: false; errors: Record<string, string> }).errors.heroPosition).toBeTruthy()
    }
  })
})

describe('toDeal — the position survives the read, and garbage does not (mutant 6)', () => {
  it('keeps an integer position', () => {
    expect(toDeal('x', { hero: { enabled: true, position: 4 } }).hero?.position).toBe(4)
  })

  it('a stored hero with no position carries no such key', () => {
    const hero = toDeal('x', { hero: { enabled: true, title: 'כותרת' } }).hero!
    expect(hero).not.toHaveProperty('position')
    expect(hero).toEqual({ enabled: true, title: 'כותרת' })
  })

  // The boundary: a hand-edited document must degrade to «first», and a
  // negative index must never reach the arrangement.
  it('drops a position that is not an integer ≥ 1', () => {
    for (const position of [0, -1, 2.5, '3', true, null, {}]) {
      const hero = toDeal('x', { hero: { enabled: true, position } }).hero!
      expect(hero, `kept ${JSON.stringify(position)}`).not.toHaveProperty('position')
    }
  })

  it('keeps the other hero fields beside the position', () => {
    expect(toDeal('x', { hero: { enabled: true, title: 'כ', text: 'ט', ctaLabel: 'ל', position: 2 } }).hero).toEqual({
      enabled: true, title: 'כ', text: 'ט', ctaLabel: 'ל', position: 2,
    })
  })
})

describe('POST save — the position reaches Firestore (mutant 5, from the raw store)', () => {
  it('a save with a position stores it', async () => {
    const res = await post({ action: 'save', deal: { ...validDeal, hero: { enabled: true, position: 3 } } })
    expect(res.status).toBe(200)
    const { deal } = await res.json()
    expect(storedHero(deal.id)).toEqual({ enabled: true, position: 3 })
    expect(deal.hero.position).toBe(3)
  })

  it('a save with an out-of-range position is a 400 and writes nothing', async () => {
    const res = await post({ action: 'save', deal: { ...validDeal, hero: { enabled: true, position: 0 } } })
    expect(res.status).toBe(400)
    expect((await res.json()).errors.heroPosition).toBeTruthy()
    expect(h.fake.writes).toHaveLength(0)
  })

  // The route writes `ref.set()` of exactly what it was sent — that is what
  // clears a cleared field, and it is why the FORM has to send the position
  // back on every save (tests/hero-position-admin.test.tsx pins that). Read
  // correctly, this is the route doing its job; it is not a place to «fix».
  it('a payload whose hero omits the position clears a stored one (set, by design)', async () => {
    h.fake = createFakeDb({ ...FIXTURE_DEALS, live1: { ...FIXTURE_DEALS.live1, hero: { enabled: true, position: 3 } } })
    await post({ action: 'save', deal: { ...validDeal, id: 'live1', slug: 'מבצע-חורף', hero: { enabled: true } } })
    expect(storedHero('live1')).not.toHaveProperty('position')
  })
})

describe('reading back — a stored position comes out of the collection (mutant 6, seeded)', () => {
  beforeEach(() => {
    h.fake = createFakeDb({ ...FIXTURE_DEALS, live1: { ...FIXTURE_DEALS.live1, hero: { enabled: true, position: 2 } } })
  })

  it('getHeroDeals carries the position of every hero deal', async () => {
    const deals = await getHeroDeals()
    expect(deals.map((d) => d.id)).toEqual(['live2', 'live1'])
    expect(deals.find((d) => d.id === 'live1')!.hero!.position).toBe(2)
    expect(deals.find((d) => d.id === 'live2')!.hero).not.toHaveProperty('position')
  })

  it('the admin list carries it too', async () => {
    const { deals } = await (await post({ action: 'list' })).json()
    expect(deals.find((d: Deal) => d.id === 'live1').hero.position).toBe(2)
  })

  it('round trip: saved, read back, same value', async () => {
    const { deal } = await (await post({ action: 'save', deal: { ...validDeal, hero: { enabled: true, position: 5 } } })).json()
    const { deals } = await (await post({ action: 'list' })).json()
    expect(deals.find((d: Deal) => d.id === deal.id).hero.position).toBe(5)
  })
})

describe('reorder keeps the position (mutant 7 — green from birth, proved anyway)', () => {
  beforeEach(() => {
    h.fake = createFakeDb({ ...FIXTURE_DEALS, live1: { ...FIXTURE_DEALS.live1, hero: { enabled: true, position: 3 } } })
  })

  it('dragging the list changes sortOrder and leaves hero.position alone', async () => {
    const res = await post({ action: 'reorder', ids: ['live1', 'live2', 'expired', 'inactive'] })
    expect(res.status).toBe(200)
    expect(h.fake.store.get('live1')?.sortOrder).toBe(0)
    expect(storedHero('live1')).toEqual({ enabled: true, position: 3 })
    // the title is the canary for the whole document: a `set` would drop it too
    expect(h.fake.store.get('live1')?.title).toBe('מבצע חורף')
  })

  it('every reorder write is an update, never a set', async () => {
    await post({ action: 'reorder', ids: ['live1', 'live2'] })
    expect(h.fake.writes.length).toBeGreaterThan(0)
    expect(h.fake.writes.every((w) => w.op === 'update')).toBe(true)
  })
})
