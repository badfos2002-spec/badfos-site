import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

// TICKET-066, mutant 3 — «N is a literal 5 instead of the array's length».
//
// Inside lib/hero-slides.ts that mutant is EQUIVALENT: `5` and
// `HERO_PRODUCT_SLIDES.length` are the same value, the array is module-local,
// and ESM does not redirect a module's reference to its own export — so no test
// can tell the two apart there. That part is a source-level claim, not a
// behavioural one, and it is declared as such rather than dressed up as a kill.
//
// What a test CAN reach is the mutation that actually costs the owner something:
// a hardcoded 5 in the CONSUMER. «שתמיד יציג את כמות התמונות המדויקת הקיימת
// בהירו» means the day a sixth product photo joins the array, the list offers
// seven slots without anybody editing the admin. That is measured here by giving
// the module a six-photo array — array and count together, so the two never
// disagree — and asking the list what it offers.

vi.mock('@/lib/hero-slides', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/hero-slides')>()
  // Declared inside the factory: vi.mock is hoisted above every top-level
  // const, and a reference to one from here throws before a single test runs.
  const HERO_PRODUCT_SLIDES = [
    ...actual.HERO_PRODUCT_SLIDES,
    { id: '6', image: '/assets/sixth.webp', alt: 'תמונה שישית', dwellMs: 5000 },
  ]
  return {
    ...actual,
    HERO_PRODUCT_SLIDES,
    // Kept in step with the array on purpose: the claim under test is that the
    // CONSUMER asks the module, not that the module can count.
    heroSlotCount: (n: number) => HERO_PRODUCT_SLIDES.length + n,
  }
})
vi.mock('@/lib/firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'test-token' } },
}))
vi.mock('@/lib/storage', () => ({ uploadSiteImage: vi.fn() }))
vi.mock('@/lib/deal-image-compress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/deal-image-compress')>()),
  compressDealImage: vi.fn(async (f: File) => f),
}))

import DealsManager from '@/components/admin/DealsManager'
import type { Deal } from '@/lib/types'

const heroDeal = (id: string): Deal => ({
  id, slug: id, title: `מבצע ${id}`, shortText: 'טקסט', isActive: true, sortOrder: 0,
  hero: { enabled: true }, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '',
})

let listed: Deal[] = []

beforeEach(() => {
  listed = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      if (body.action === 'list') return new Response(JSON.stringify({ deals: listed }))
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
const optionValues = () =>
  Array.from((screen.getByLabelText(/מיקום בהירו/) as HTMLSelectElement).options).map((o) => o.value)

describe('a sixth product photo moves the list on its own', () => {
  it('six photos and no other hero deal: the list offers 1..7', async () => {
    await openNew()
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  })

  it('six photos and one other live hero deal: 1..8', async () => {
    listed = [heroDeal('a')]
    await openNew()
    expect(optionValues()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
  })

  it('the hint counts the photos from the array too', async () => {
    await openNew()
    expect(screen.getByText(/הקרוסלה מציגה 7 שקופיות \(6 תמונות קבועות/)).toBeInTheDocument()
  })
})
