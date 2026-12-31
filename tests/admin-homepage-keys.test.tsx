import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

// TICKET-069D §3 — /admin/homepage after the home page was rebuilt.
//
// Three of the four areas the form edited are gone (למה לבחור בנו, איך זה עובד,
// קריאה לפעולה בסוף הדף), so their 21 keys have no reader left in the codebase and
// the fields that edit them are gone with them. What stays is 8: the seven hero_*
// and `why_videoUrl` — the video address survives its old area because
// HomePrintsSection («מהדפוס שלנו») reads exactly that key.
//
// The second half of this file is the one that matters more. page.tsx loads
// `{ ...HOMEPAGE_DEFAULTS, ...snap.data() }` and saves `setDoc(..., values)` with NO
// merge, so every key in the stored document rides in state and is written straight
// back even though nothing renders it. That is what makes it safe to drop 21 fields
// from a form that saves the whole document. It is a PROPERTY, not a coincidence, and
// a later refactor to `setDoc(..., pick(values, FORM_KEYS))` would silently erase every
// key the form no longer shows — including data the owner typed for an area that may
// come back. These tests exist to make that refactor fail loudly.

const h = vi.hoisted(() => ({ getDoc: vi.fn(), setDoc: vi.fn(), doc: vi.fn(() => ({ path: 'settings/homepage' })) }))
vi.mock('firebase/firestore', () => ({ getDoc: h.getDoc, setDoc: h.setDoc, doc: h.doc }))
vi.mock('@/lib/firebase', () => ({ db: {} }))

import AdminHomepagePage from '@/app/admin/homepage/page'

const HERO_KEYS = [
  'hero_badge', 'hero_title1', 'hero_title2', 'hero_subtitle',
  'hero_desc1', 'hero_desc2', 'hero_ctaText',
]
const REMOVED_KEYS = [
  'why_title', 'why_subtitle', 'why_b1_title', 'why_b1_desc', 'why_b2_title', 'why_b2_desc',
  'why_b3_title', 'why_b3_desc',
  'hiw_title', 'hiw_subtitle', 'hiw_s1_title', 'hiw_s1_desc', 'hiw_s2_title', 'hiw_s2_desc',
  'hiw_s3_title', 'hiw_s3_desc', 'hiw_ctaText',
  'cta_title', 'cta_subtitle', 'cta_buttonText', 'cta_footnote',
]

const snap = (data: Record<string, string> | null) => ({ exists: () => data !== null, data: () => data })

beforeEach(() => {
  h.getDoc.mockReset()
  h.setDoc.mockReset()
  h.setDoc.mockResolvedValue(undefined)
})
afterEach(() => cleanup())

/** Renders and waits out the load, so the form is on screen and not the spinner. */
async function mount(stored: Record<string, string> | null) {
  h.getDoc.mockResolvedValueOnce(snap(stored))
  const view = render(<AdminHomepagePage />)
  await waitFor(() => expect(screen.queryByText('ניהול תוכן דף הבית')).toBeInTheDocument())
  return view
}

/** The document the form actually wrote. */
const written = () => h.setDoc.mock.calls[0][1] as Record<string, string>

async function save() {
  fireEvent.click(screen.getByRole('button', { name: /שמור הכל/ }))
  await waitFor(() => expect(h.setDoc).toHaveBeenCalled())
}

describe('§3 /admin/homepage — 8 keys of the 29 stay', () => {
  it('writes the seven hero keys and why_videoUrl, and none of the 21 retired ones, from a bare document', async () => {
    await mount({})
    await save()
    const keys = Object.keys(written()).sort()
    expect(keys).toEqual([...HERO_KEYS, 'why_videoUrl'].sort())
    expect(h.setDoc).toHaveBeenCalledTimes(1)
  })

  it('renders a field for each of the 8 and for none of the 21', async () => {
    const { container } = await mount({})
    // Every editable key is reachable as a form control; count the controls instead of
    // trusting labels, which an area heading could duplicate.
    const controls = container.querySelectorAll('input, textarea')
    expect(controls).toHaveLength(8)
  })

  it('the three retired areas are gone from the screen', async () => {
    await mount({})
    for (const heading of ['למה לבחור בנו', 'איך זה עובד', 'קריאה לפעולה — סוף דף']) {
      expect(screen.queryByText(heading), `«${heading}» is still on the page`).not.toBeInTheDocument()
    }
    // and the one area that stays, so this is not vacuously green
    expect(screen.getByText(/Hero/)).toBeInTheDocument()
  })

  it('the video field is labelled for its new area, not for the retired one', async () => {
    await mount({})
    const label = screen.getByText(/קישור וידאו/)
    expect(label.textContent).toMatch(/מהדפוס שלנו/)
  })
})

describe('§3 a saved document keeps the keys the form no longer shows', () => {
  it('writes back the stored value of a retired key, not the default it was loaded over', async () => {
    const stored = { ...Object.fromEntries(REMOVED_KEYS.map((k) => [k, `נשמר-${k}`])), hero_badge: 'תג שמור' }
    await mount(stored)
    await save()
    const out = written()
    for (const k of REMOVED_KEYS) {
      expect(out[k], `${k} was dropped by the save`).toBe(`נשמר-${k}`)
    }
    expect(out.hero_badge).toBe('תג שמור')
    expect(h.setDoc).toHaveBeenCalledTimes(1)
  })

  it('writes back a key the form never knew about at all', async () => {
    await mount({ future_area_title: 'אזור עתידי', hero_badge: 'תג' })
    await save()
    expect(written().future_area_title).toBe('אזור עתידי')
  })

  it('an edit to a shown field does not disturb the hidden keys', async () => {
    await mount({ cta_title: 'כותרת ישנה', hero_badge: 'לפני' })
    const badge = screen.getAllByRole('textbox')[0] as HTMLInputElement
    fireEvent.change(badge, { target: { value: 'אחרי' } })
    await save()
    const out = written()
    expect(out.cta_title).toBe('כותרת ישנה')
    expect(Object.values(out)).toContain('אחרי')
  })
})
