import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'fs'
import path from 'path'

// TICKET-035 — /admin/lockers: the pilot page. Lists the account's locks through
// GET /api/admin/ttlock/locks and generates a passcode through
// POST /api/admin/ttlock/passcode. The code is read off the phone while standing
// at the locker, so it renders large, ltr, mono and select-all.
// For a one-time code the window is fixed by the TTLock doc ("only valid for once
// within 6 hours from the Start Time"), so the hours input is disabled and the
// Hebrew text states the doc's 6 hours rather than the chosen hours.

vi.mock('@/lib/firebase', () => ({
  auth: { currentUser: { getIdToken: async () => 'test-token' } },
}))
// next/link is stubbed so jsdom renders a plain <a> without the App Router
// context Next 14 expects (same stub as tests/product-selector.test.tsx).
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

import AdminLockersPage from '@/app/admin/lockers/page'

const LOCKS = [
  { lockId: 532323, name: 'מנעול לוקר 1', battery: 55, mac: 'C5:40:E0:9C:8C:C1' },
  { lockId: 991100, name: 'מנעול לוקר 2', battery: 12, mac: 'AA:BB:CC:DD:EE:FF' },
  // TICKET-036 F3 — the client now reports an unknown battery as null instead of NaN.
  { lockId: 773300, name: 'מנעול לוקר 3', battery: null as number | null, mac: 'FF:EE:DD:CC:BB:AA' },
]
const CODE = { id: 10236, code: '0563456', start: 1_764_000_000_000, end: 1_764_021_600_000 }

// TICKET-045C — the holder line. The pilot's locks are all named «מנעול לוקר N», and
// that is not a locker number (contract §2 — the number IS the lock's name), so the
// occupancy cases get their own fixture with numeric names.
const NUMERIC_LOCKS = [
  { lockId: 1001, name: '1', battery: 80, mac: '11:11:11:11:11:11' },
  { lockId: 1002, name: '2', battery: 70, mac: '22:22:22:22:22:22' },
  { lockId: 1003, name: 'מנעול לוקר 1', battery: 60, mac: '33:33:33:33:33:33' },
]
/**
 * TICKET-048B — `end` joined the row (contract §4 still holds: no code, no
 * passcodeId). R38 — relative to the clock and in the SAFE direction: a fixed future
 * stamp silently becomes a past one, and this fixture's whole meaning is «not
 * expired», so it would come to assert the opposite of what it was written for and
 * fail against a CORRECT implementation.
 */
const LIVE_END = Date.now() + 6 * 3_600_000
const ASSIGNMENTS = [
  { lockId: 1001, number: 1, orderId: 'o1', orderNumber: 1601, customerName: 'ישראל ישראלי', end: LIVE_END },
]

type Posted = { url: string; body: Record<string, unknown>; auth?: string }
let posted: Posted[]
let passcodeResponse: () => Response
let locksResponse: () => Response
/** TICKET-045C — GET /api/admin/ttlock/assignments (045A owns the route). */
let assignmentsResponse: () => Response | Promise<Response>
/** Kept out of `posted` on purpose: the pilot's posted[0]/posted[1] indexes stay as they were. */
let assignmentsCalls: Posted[]
/** TICKET-046D — POST /api/admin/ttlock/locker-delete-retry, also out of `posted`. */
let retryCalls: Posted[]
let retryResponse: () => Response

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      if (String(url).includes('/api/admin/ttlock/locks')) {
        posted.push({ url: String(url), body: {}, auth })
        return locksResponse()
      }
      if (String(url).includes('/api/admin/ttlock/assignments')) {
        assignmentsCalls.push({ url: String(url), body: {}, auth })
        return assignmentsResponse()
      }
      if (String(url).includes('/api/admin/ttlock/locker-delete-retry')) {
        retryCalls.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')), auth })
        return retryResponse()
      }
      if (String(url).includes('/api/admin/ttlock/passcode')) {
        posted.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')), auth })
        return passcodeResponse()
      }
      throw new Error(`unexpected fetch ${url}`)
    })
  )
}

/** The card for one lock — the per-lock controls must not leak into its neighbour. */
function card(lockId: number): HTMLElement {
  const el = document.querySelector(`[data-lock-id="${lockId}"]`)
  if (!el) throw new Error(`no card for lock ${lockId}`)
  return el as HTMLElement
}

async function renderAndWait() {
  render(<AdminLockersPage />)
  await screen.findByText('מנעול לוקר 1')
}

beforeEach(() => {
  posted = []
  assignmentsCalls = []
  retryCalls = []
  retryResponse = () => new Response(JSON.stringify({ cleared: true }))
  passcodeResponse = () => new Response(JSON.stringify(CODE))
  locksResponse = () => new Response(JSON.stringify({ locks: LOCKS }))
  assignmentsResponse = () => new Response(JSON.stringify({ assignments: [] }))
  stubFetch()
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
    writable: true,
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // TICKET-048B — `vi.setSystemTime` is NOT undone by `restoreAllMocks`; measured,
  // not assumed: with the two lines above and without this one, a test that pins the
  // clock leaves `Date.now()` frozen for every test after it in this file. The
  // boundary case below pins the clock on purpose, and today the freeze is invisible
  // because it pins it to roughly now — which is exactly what makes it a trap rather
  // than a bug: it goes off for whoever adds a time-dependent test after it (R38).
  vi.useRealTimers()
})

describe('/admin/lockers — the lock list', () => {
  it('lists every lock with its name, battery percentage and lockId, using the admin token', async () => {
    await renderAndWait()

    expect(screen.getByText('מנעול לוקר 2')).toBeInTheDocument()
    expect(within(card(532323)).getByText(/55/)).toBeInTheDocument()
    expect(within(card(532323)).getByText(/532323/)).toBeInTheDocument()
    expect(within(card(991100)).getByText(/12/)).toBeInTheDocument()
    expect(posted[0].auth).toBe('Bearer test-token')
  })

  it('shows the error in red when the list call fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'ttlock_not_configured' }), { status: 503 })))
    render(<AdminLockersPage />)

    const err = await screen.findByRole('alert')
    expect(err.className).toMatch(/text-red/)
  })

  it('says so when the account has no locks yet', async () => {
    // TICKET-045C: this stub answers EVERY url with {locks: []}, so the assignments
    // call gets a body with no assignments array too and the page now also shows its
    // Hebrew error here. That is the fixture, not the site — a real empty account
    // returns an empty array and no error — and the behaviour on a malformed body is
    // the one we want. Left as it is on purpose (יואב, 18.12.2026).
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ locks: [] }))))
    render(<AdminLockersPage />)

    expect(await screen.findByText(/אין מנעולים/)).toBeInTheDocument()
  })
})

describe('/admin/lockers — generating a code', () => {
  it('posts the chosen type and hours for the lock whose button was clicked', async () => {
    await renderAndWait()
    const scope = within(card(991100))

    fireEvent.change(scope.getByLabelText(/סוג קוד/), { target: { value: 'period' } })
    fireEvent.change(scope.getByLabelText(/שעות/), { target: { value: '24' } })
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted[1].url).toContain('/api/admin/ttlock/passcode')
    expect(posted[1].body).toEqual({ lockId: 991100, type: 'period', hours: 24 })
    expect(posted[1].auth).toBe('Bearer test-token')
  })

  it('the default (one_time) click still posts hours — the route validates it either way', async () => {
    // Dropping hours while the input is disabled would take a 400 from the real
    // route; the fake fetch here answers 200 to anything, so this must be pinned.
    await renderAndWait()
    fireEvent.click(within(card(532323)).getByRole('button', { name: 'צור קוד' }))

    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted[1].body).toEqual({ lockId: 532323, type: 'one_time', hours: 72 })
  })

  it('defaults the hours input to 72', async () => {
    await renderAndWait()
    expect(within(card(532323)).getByLabelText(/שעות/)).toHaveValue(72)
  })

  it('renders the code large, ltr, mono and select-all', async () => {
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    const code = await scope.findByText('0563456')
    expect(code).toHaveAttribute('dir', 'ltr')
    expect(code.className).toMatch(/font-mono/)
    expect(code.className).toMatch(/text-3xl/)
    expect(code.className).toMatch(/select-all/)
  })

  it('the copy button writes the code to the clipboard', async () => {
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))
    await scope.findByText('0563456')

    fireEvent.click(scope.getByRole('button', { name: 'העתק' }))
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('0563456'))
  })

  it('falls back to execCommand when the clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true, writable: true })
    const execCommand = vi.fn(() => true)
    ;(document as unknown as { execCommand: unknown }).execCommand = execCommand

    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))
    await scope.findByText('0563456')
    fireEvent.click(scope.getByRole('button', { name: 'העתק' }))

    await waitFor(() => expect(execCommand).toHaveBeenCalledWith('copy'))
  })

  it('shows the route error in red and no code', async () => {
    passcodeResponse = () => new Response(JSON.stringify({ error: 'ttlock_error', errcode: -1003, errmsg: 'Lock does not exist' }), { status: 502 })
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    const err = await scope.findByRole('alert')
    expect(err.className).toMatch(/text-red/)
    expect(scope.queryByText('0563456')).not.toBeInTheDocument()
  })
})

describe('/admin/lockers — the one-time window comes from the doc, not from the hours input', () => {
  it('חד-פעמי is the default and it disables the hours input', async () => {
    await renderAndWait()
    const scope = within(card(532323))

    expect(scope.getByLabelText(/סוג קוד/)).toHaveValue('one_time')
    expect(scope.getByLabelText(/שעות/)).toBeDisabled()
  })

  it('switching to לתקופה enables the hours input again', async () => {
    await renderAndWait()
    const scope = within(card(532323))

    fireEvent.change(scope.getByLabelText(/סוג קוד/), { target: { value: 'period' } })
    expect(scope.getByLabelText(/שעות/)).toBeEnabled()
  })

  it('states the doc-fixed 6 hours for a one-time code and never the chosen hours', async () => {
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))
    await scope.findByText('0563456')

    expect(scope.getByText(/6 שעות/)).toBeInTheDocument()
    expect(scope.queryByText(/72 שעות/)).not.toBeInTheDocument()
  })

  it('states the chosen window for a period code', async () => {
    await renderAndWait()
    const scope = within(card(532323))

    fireEvent.change(scope.getByLabelText(/סוג קוד/), { target: { value: 'period' } })
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))
    await scope.findByText('0563456')

    expect(scope.getByText(/72 שעות/)).toBeInTheDocument()
  })
})

describe('TICKET-036 — a broken answer never looks like a code', () => {
  /** The big ltr code box — its absence is what proves no empty code was shown. */
  const codeBox = (lockId: number) => card(lockId).querySelector('span[dir="ltr"]')

  it.each([
    ['an empty code string', { ...CODE, code: '' }],
    // A blank code box with «תקף 72 שעות» under it is the F2 screenshot itself.
    ['a whitespace-only code', { ...CODE, code: '   ' }],
    ['no code field at all', { id: 10236, start: CODE.start, end: CODE.end }],
    ['a non-string code', { ...CODE, code: 123456 }],
  ])('shows «TTLock לא החזיר קוד» and no code box when the 200 body has %s', async (_label, payload) => {
    passcodeResponse = () => new Response(JSON.stringify(payload))
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    const err = await scope.findByRole('alert')
    expect(err).toHaveTextContent('TTLock לא החזיר קוד')
    expect(codeBox(532323)).toBeNull()
    // ...and no window text either — that pairing is exactly what faked a code.
    expect(scope.queryByText(/תקף/)).not.toBeInTheDocument()
  })

  it('shows «סוללה: לא ידוע» for a lock with an unknown battery, and no percent sign', async () => {
    await renderAndWait()

    expect(within(card(773300)).getByText(/סוללה: לא ידוע/)).toBeInTheDocument()
    expect(within(card(773300)).queryByText(/%/)).not.toBeInTheDocument()
    // The known batteries still render as a percentage.
    expect(within(card(532323)).getByText(/סוללה: 55%/)).toBeInTheDocument()
  })

  it.each([
    ['non_json_response', 'TTLock החזיר תשובה לא תקינה'],
    ['malformed_passcode_response', 'TTLock לא החזיר קוד'],
    ['timeout', 'TTLock לא ענה בזמן (15 שניות)'],
  ])('turns the %s token from a 502 into its Hebrew text', async (errmsg, text) => {
    passcodeResponse = () =>
      new Response(JSON.stringify({ error: 'ttlock_error', errcode: 0, errmsg }), { status: 502 })
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    const err = await scope.findByRole('alert')
    expect(err).toHaveTextContent(text)
    // The generic line must not leak through for these tokens.
    expect(err).not.toHaveTextContent('החזיר שגיאה')
  })

  it.each([
    [-1003, 'Lock does not exist', 'TTLock החזיר שגיאה -1003 — Lock does not exist'],
    // An errmsg that happens to name a prototype member must not be looked up as
    // one: an inherited function is truthy, and React renders it as nothing —
    // a blank red box instead of a readable error (דניאל, review of a3a1828).
    [5, 'toString', 'TTLock החזיר שגיאה 5 — toString'],
    [5, 'constructor', 'TTLock החזיר שגיאה 5 — constructor'],
    [5, 'hasOwnProperty', 'TTLock החזיר שגיאה 5 — hasOwnProperty'],
  ])('keeps the generic text for ttlock_error %i / %s', async (errcode, errmsg, text) => {
    passcodeResponse = () =>
      new Response(JSON.stringify({ error: 'ttlock_error', errcode, errmsg }), { status: 502 })
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    const err = await scope.findByRole('alert')
    expect(err).toHaveTextContent(text)
    expect(err.textContent?.trim()).not.toBe('')
  })

  it('keeps the generic text when errmsg is not a string at all', async () => {
    passcodeResponse = () =>
      new Response(JSON.stringify({ error: 'ttlock_error', errcode: 5, errmsg: 42 }), { status: 502 })
    await renderAndWait()
    const scope = within(card(532323))
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    expect(await scope.findByRole('alert')).toHaveTextContent('TTLock החזיר שגיאה 5 — 42')
  })

  it('shows the non_json_response text on the list call too', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'ttlock_error', errcode: 200, errmsg: 'non_json_response' }), { status: 502 }))
    )
    render(<AdminLockersPage />)

    expect(await screen.findByRole('alert')).toHaveTextContent('TTLock החזיר תשובה לא תקינה')
    // A failed list call must never read as «אין מנעולים בחשבון עדיין».
    expect(screen.queryByText(/אין מנעולים/)).not.toBeInTheDocument()
  })
})

describe('TICKET-036 — the client-side hours guard', () => {
  /** Switch the card to לתקופה (the hours field is disabled for a one-time code). */
  function setPeriodHours(lockId: number, value: string) {
    const scope = within(card(lockId))
    fireEvent.change(scope.getByLabelText(/סוג קוד/), { target: { value: 'period' } })
    fireEvent.change(scope.getByLabelText(/שעות/), { target: { value } })
    return scope
  }

  it.each([['0'], ['169'], ['']])('shows the inline error and sends NO request for hours "%s"', async (value) => {
    await renderAndWait()
    const scope = setPeriodHours(532323, value)
    // One fetch so far: the lock list on mount.
    expect(posted).toHaveLength(1)

    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    const err = await scope.findByRole('alert')
    expect(err).toHaveTextContent('שעות תוקף: בין 1 ל-168')
    expect(posted).toHaveLength(1)
    // TICKET-045C — two requests on mount now: the lock list and the assignments.
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([['1'], ['168']])('accepts the edge %s and posts it', async (value) => {
    await renderAndWait()
    const scope = setPeriodHours(532323, value)
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted[1].body).toEqual({ lockId: 532323, type: 'period', hours: Number(value) })
  })

  it('never blocks a one-time code — its window is doc-fixed and the field is disabled', async () => {
    await renderAndWait()
    // Leave 0 behind in the card's state, then switch back to חד-פעמי.
    const scope = setPeriodHours(532323, '0')
    fireEvent.change(scope.getByLabelText(/סוג קוד/), { target: { value: 'one_time' } })
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    await scope.findByText('0563456')
    expect(scope.queryByText(/שעות תוקף: בין/)).not.toBeInTheDocument()
  })

  it('clears a previous hours error once a valid value is generated', async () => {
    await renderAndWait()
    const scope = setPeriodHours(532323, '0')
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))
    await scope.findByRole('alert')

    fireEvent.change(scope.getByLabelText(/שעות/), { target: { value: '24' } })
    fireEvent.click(scope.getByRole('button', { name: 'צור קוד' }))

    await scope.findByText('0563456')
    expect(scope.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('TICKET-045C — מי יושב בכל לוקר', () => {
  /** The occupancy cases need numeric lock names; the pilot's fixture has none. */
  async function renderNumeric() {
    locksResponse = () => new Response(JSON.stringify({ locks: NUMERIC_LOCKS }))
    render(<AdminLockersPage />)
    await waitFor(() => card(1001))
  }

  const held = () => new Response(JSON.stringify({ assignments: ASSIGNMENTS }))

  it('shows the holding order and customer as a link to that order', async () => {
    assignmentsResponse = held
    await renderNumeric()

    const link = await within(card(1001)).findByRole('link', {
      name: 'הזמנה #1601 · ישראל ישראלי',
    })
    expect(link).toHaveAttribute('href', '/admin/orders?q=1601')
  })

  describe('TICKET-048B — a code that expired on a locker the order still holds', () => {
    const expired = (end: number) =>
      new Response(JSON.stringify({ assignments: [{ ...ASSIGNMENTS[0], end }] }))

    it('says «הקוד פג» on that lock card, beside the holder and not instead of it', async () => {
      assignmentsResponse = () => expired(Date.now() - 1)
      await renderNumeric()

      // Expiry releases nothing — the parcel is physically inside and the order still
      // holds the locker — so the locker is NOT «פנוי» and the holder stays.
      await waitFor(() => expect(within(card(1001)).getByText('הקוד פג')).toBeInTheDocument())
      expect(within(card(1001)).getByRole('link')).toBeInTheDocument()
      expect(within(card(1001)).queryByText('פנוי')).not.toBeInTheDocument()
    })

    it('and the holder link keeps its own accessible name', async () => {
      assignmentsResponse = () => expired(Date.now() - 1)
      await renderNumeric()

      await waitFor(() => expect(within(card(1001)).getByText('הקוד פג')).toBeInTheDocument())
      // The killer for rendering «הקוד פג» INSIDE the <Link>: a screen reader would
      // then read one run — «הזמנה #1601 · ישראל ישראלי הקוד פג» — which is a false
      // claim about the order's name, and it would silently break every assertion in
      // this file that matches the holder by that name.
      expect(
        within(card(1001)).getByRole('link', { name: 'הזמנה #1601 · ישראל ישראלי' })
      ).toBeInTheDocument()
    })

    it('is absent while the code is still live', async () => {
      assignmentsResponse = held
      await renderNumeric()

      await waitFor(() => expect(within(card(1001)).getByRole('link')).toBeInTheDocument())
      expect(within(card(1001)).queryByText('הקוד פג')).not.toBeInTheDocument()
    })

    it('treats `end` exactly now as expired, like the order card does', async () => {
      const now = Date.now()
      assignmentsResponse = () => expired(now)
      vi.setSystemTime(now)
      await renderNumeric()

      // One boundary, two screens, both `<=`: a code must not read as live here and
      // expired on the order card at the very same instant (R66).
      await waitFor(() => expect(within(card(1001)).getByText('הקוד פג')).toBeInTheDocument())
    })

    it('ומשאיר את השעון חי לבדיקות שאחריו', async () => {
      // The detector for the `vi.useRealTimers()` in this file's afterEach. Measured:
      // removing that line reddened NOTHING before this case existed — a fix the
      // suite did not enforce, which is the same family as the defect it repairs.
      //
      // `setSystemTime` is not undone by `restoreAllMocks`, and real timers keep
      // firing while `Date.now()` stays pinned — so «did the clock advance?» is the
      // question that separates a restored clock from a frozen one. Pinning to «now»
      // makes the freeze invisible to every other assertion, which is why it needs
      // its own.
      const before = Date.now()
      await new Promise((r) => setTimeout(r, 25))

      expect(Date.now()).toBeGreaterThan(before)
    })

    it('says nothing at all when the row carries no `end`', async () => {
      assignmentsResponse = () => {
        const { end: _end, ...withoutEnd } = ASSIGNMENTS[0]
        return new Response(JSON.stringify({ assignments: [withoutEnd] }))
      }
      await renderNumeric()

      // An old document, or a route that stopped sending the field: unknown is not
      // expired. `!holder.end` or `(holder.end ?? 0)` would turn silence into a red
      // claim about every locker on the page — exactly the 045C rule that an unknown
      // state must not read as a known one.
      await waitFor(() => expect(within(card(1001)).getByRole('link')).toBeInTheDocument())
      expect(within(card(1001)).queryByText('הקוד פג')).not.toBeInTheDocument()
    })

    it('marks only the lock whose own holder expired', async () => {
      assignmentsResponse = () =>
        new Response(
          JSON.stringify({
            assignments: [
              { ...ASSIGNMENTS[0], end: Date.now() - 1 },
              { lockId: 1002, number: 2, orderId: 'o2', orderNumber: 1602, customerName: 'דנה לוי', end: LIVE_END },
            ],
          })
        )
      await renderNumeric()

      // Per holder, not per page: one flag hoisted out of the per-card render would
      // mark the live holder too.
      await waitFor(() => expect(within(card(1001)).getByText('הקוד פג')).toBeInTheDocument())
      expect(within(card(1002)).queryByText('הקוד פג')).not.toBeInTheDocument()
      expect(within(card(1002)).getByRole('link', { name: 'הזמנה #1602 · דנה לוי' })).toBeInTheDocument()
    })
  })

  it('shows «פנוי» on a numeric lock that no order holds', async () => {
    assignmentsResponse = held
    await renderNumeric()

    await waitFor(() => expect(within(card(1002)).getByText('פנוי')).toBeInTheDocument())
    expect(within(card(1001)).queryByText('פנוי')).not.toBeInTheDocument()
  })

  it('shows «לא משויך» and never «פנוי» for a lock whose name is not a locker number', async () => {
    assignmentsResponse = held
    await renderNumeric()

    await waitFor(() => expect(within(card(1003)).getByText('לא משויך')).toBeInTheDocument())
    expect(within(card(1003)).queryByText('פנוי')).not.toBeInTheDocument()
  })

  it('claims no locker is free while the assignments request is still in flight', async () => {
    let answer: (res: Response) => void = () => {}
    assignmentsResponse = () =>
      new Promise<Response>((resolve) => {
        answer = resolve
      })
    await renderNumeric()

    // An unknown state must not read as an empty locker.
    expect(screen.queryByText('פנוי')).not.toBeInTheDocument()
    expect(within(card(1001)).queryByRole('link')).not.toBeInTheDocument()

    answer(held())
    await waitFor(() => expect(within(card(1002)).getByText('פנוי')).toBeInTheDocument())
  })

  it('shows the Hebrew error and still renders every card when the assignments call fails', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ error: 'admin_sdk_unavailable' }), { status: 503 })
    await renderNumeric()

    expect(await screen.findByRole('alert')).toHaveTextContent('חיבור האדמין לא זמין כרגע')
    expect(card(1002)).toBeInTheDocument()
    expect(card(1003)).toBeInTheDocument()
    // Unknown is not free here either.
    expect(screen.queryByText('פנוי')).not.toBeInTheDocument()
  })

  it('ignores an assignment naming a lockId that is not in the account', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [
            { lockId: 999999, number: 9, orderId: 'oX', orderNumber: 1700, customerName: 'מישהו אחר' },
            ...ASSIGNMENTS,
          ],
        })
      )
    await renderNumeric()

    await waitFor(() => expect(within(card(1002)).getByText('פנוי')).toBeInTheDocument())
    expect(within(card(1001)).getByRole('link')).toHaveAttribute('href', '/admin/orders?q=1601')
    expect(screen.queryByText(/1700/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('leaves out the separator when the row carries no customer name', async () => {
    // Contract §4: customerName is `firstName lastName` trimmed, possibly ''.
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [{ ...ASSIGNMENTS[0], customerName: '' }] }))
    await renderNumeric()

    const link = await within(card(1001)).findByRole('link', { name: 'הזמנה #1601' })
    expect(link).toHaveAttribute('href', '/admin/orders?q=1601')
  })

  it('fetches the assignments exactly once, with the admin token', async () => {
    assignmentsResponse = held
    await renderNumeric()

    await waitFor(() => expect(assignmentsCalls).toHaveLength(1))
    expect(assignmentsCalls[0].url).toContain('/api/admin/ttlock/assignments')
    expect(assignmentsCalls[0].auth).toBe('Bearer test-token')
  })

  it('leaves «צור קוד» exactly as it is on an occupied lock', async () => {
    assignmentsResponse = held
    await renderNumeric()
    const scope = within(card(1001))
    await scope.findByRole('link')

    const button = scope.getByRole('button', { name: 'צור קוד' })
    expect(button).toBeEnabled()
    fireEvent.click(button)

    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted[1].body).toEqual({ lockId: 1001, type: 'one_time', hours: 72 })
    await scope.findByText('0563456')
  })

  it('treats a 200 without an assignments array as a failure, not as «all free»', async () => {
    // The TICKET-036 lesson on this page: a 200 whose body is unusable must never
    // render as a working answer. An empty Map here would mark every locker free.
    assignmentsResponse = () => new Response(JSON.stringify({ ok: true }))
    await renderNumeric()

    expect(await screen.findByRole('alert')).toHaveTextContent('לא הצלחנו לטעון את השיוכים ללוקרים')
    expect(screen.queryByText('פנוי')).not.toBeInTheDocument()
    expect(card(1002)).toBeInTheDocument()
  })

  it('shows the Hebrew text and no «פנוי» when the assignments request throws', async () => {
    assignmentsResponse = () => Promise.reject(new Error('network down'))
    await renderNumeric()

    expect(await screen.findByRole('alert')).toHaveTextContent('לא הצלחנו לטעון את השיוכים ללוקרים')
    expect(screen.queryByText('פנוי')).not.toBeInTheDocument()
    expect(card(1003)).toBeInTheDocument()
  })

  it('shows one alert — the lock list error — when BOTH calls fail', async () => {
    // דניאל (Reviewer): pin the suppression the lead approved, so it cannot grow.
    locksResponse = () =>
      new Response(JSON.stringify({ error: 'ttlock_not_configured' }), { status: 503 })
    assignmentsResponse = () =>
      new Response(JSON.stringify({ error: 'admin_sdk_unavailable' }), { status: 503 })
    render(<AdminLockersPage />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('משתני הסביבה של TTLock חסרים בשרת')
    await waitFor(() => expect(assignmentsCalls).toHaveLength(1))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.queryByText('פנוי')).not.toBeInTheDocument()
  })

  it('gives the holder link a touch target of at least 44px', async () => {
    assignmentsResponse = held
    await renderNumeric()

    const link = await within(card(1001)).findByRole('link')
    expect(link.className).toMatch(/min-h-\[44px\]/)
  })

  it('drops that floor from the sm breakpoint up, so the line matches «פנוי» on desktop', async () => {
    // Measured at 1280 before this: the 44px link pushed the occupied card's form
    // rows 24px below its neighbours' (select top 318 vs 294). The repo's pattern for
    // a touch floor that must not reach desktop is min-h-[44px] sm:min-h-0
    // (app/admin/leads/page.tsx); the vertical padding has to come off with it, or the
    // line is still 36px against the 20px «פנוי» paragraph.
    assignmentsResponse = held
    await renderNumeric()

    const link = await within(card(1001)).findByRole('link')
    expect(link.className).toMatch(/sm:min-h-0/)
    expect(link.className).toMatch(/sm:py-0/)
  })

  it('links with the Next <Link> component', () => {
    const page = readFileSync(path.join(process.cwd(), 'app/admin/lockers/page.tsx'), 'utf8')
    expect(page).toMatch(/import Link from 'next\/link'/)
  })
})

describe('the admin nav', () => {
  const layout = readFileSync(path.join(process.cwd(), 'app/admin/AdminLayout.tsx'), 'utf8')

  it('has a «לוקרים» item pointing at /admin/lockers with the lucide Lock icon', () => {
    expect(layout).toMatch(/icon:\s*Lock\s*,\s*label:\s*'לוקרים'\s*,\s*href:\s*'\/admin\/lockers'/)
  })

  it('imports Lock from lucide-react', () => {
    const end = layout.indexOf("from 'lucide-react'")
    expect(end).toBeGreaterThan(0)
    expect(layout.slice(0, end)).toMatch(/^\s*Lock,$/m)
  })
})

// ---------------------------------------------------------------------------
// TICKET-046D — the screen finally reads what the route already writes.
// Two sync tokens (§7/R56/R60) and the amber «live code» line (R15/R62).
// Fixtures are relative to Date.now() on purpose (R38): a fixed epoch `end`
// is already in the past, and every assertion here turns on end > now.
// ---------------------------------------------------------------------------

const SYNC_FAILED_TEXT = 'לא הצלחנו לבדוק מול המנעולים כרגע — הרשימה עשויה להיות לא מעודכנת'
const SYNC_PARTIAL_TEXT = 'לא הצלחנו לקרוא את כל ההיסטוריה של הלוקר — שחררו ידנית'

/** A debt the owner must act on: the code was never deleted and still opens. */
function liveDebt(lockId: number) {
  return { lockId, end: Date.now() + 3_600_000, reason: 'ttlock_delete_failed', orderId: 'o1' }
}

/** A settled record on the same lock, owed by a DIFFERENT order. */
function settledDebtOf(lockId: number, orderId: string, end = Date.now() + 3_600_000) {
  return { lockId, end, reason: 'cleanup_failed', orderId }
}

/** The same formatter the screens use — the assertion is on what the owner reads. */
function fmtEnd(end: number): string {
  return new Date(end).toLocaleString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

describe('/admin/lockers — the two sync warnings (TICKET-046D)', () => {
  it('maps sync_failed to its settled Hebrew', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], syncWarning: 'sync_failed' }))
    await renderAndWait()

    expect(await screen.findByText(SYNC_FAILED_TEXT)).toBeInTheDocument()
  })

  it('maps sync_partial to its settled Hebrew, which is a different sentence', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], syncWarning: 'sync_partial' }))
    await renderAndWait()

    expect(await screen.findByText(SYNC_PARTIAL_TEXT)).toBeInTheDocument()
    // Not the other one: two tokens that rendered the same sentence would make
    // «history unreadable» and «locks unreachable» indistinguishable to the owner.
    expect(screen.queryByText(SYNC_FAILED_TEXT)).toBeNull()
  })

  it('an unknown token renders «תקלת סנכרון» and never the token itself (R35)', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], syncWarning: 'sync_something_new' }))
    await renderAndWait()

    expect(await screen.findByText('תקלת סנכרון')).toBeInTheDocument()
    // The raw token is English debug text in a Hebrew admin screen, and R35 bans
    // it outright: whatever the route grows next, the owner never reads a token.
    expect(screen.queryByText(/sync_something_new/)).toBeNull()
    expect(document.body.textContent).not.toContain('sync_something_new')
  })

  it('no syncWarning key at all means no warning — absence, not a falsy value', async () => {
    assignmentsResponse = () => new Response(JSON.stringify({ assignments: [] }))
    await renderAndWait()

    expect(screen.queryByText(SYNC_FAILED_TEXT)).toBeNull()
    expect(screen.queryByText(SYNC_PARTIAL_TEXT)).toBeNull()
    expect(screen.queryByText('תקלת סנכרון')).toBeNull()
  })
})

describe('/admin/lockers — the amber «live code» line (TICKET-046D)', () => {
  it('shows «קוד ישן עדיין תקף עד» on the card of a lock that owes a live code', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    await renderAndWait()

    expect(await within(card(532_323)).findByText(/קוד ישן עדיין תקף עד/)).toBeInTheDocument()
  })

  it('shows it on a FREE locker — a locker owing a code is by definition unoccupied', async () => {
    // NUMERIC_LOCKS, not LOCKS: «פנוי» is only ever rendered for a lock whose name
    // IS a locker number (contract §2). With the pilot's «מנעול לוקר 1» names the
    // line reads «לא משויך» instead, and this case would have gone red for a
    // reason that has nothing to do with the debt.
    locksResponse = () => new Response(JSON.stringify({ locks: NUMERIC_LOCKS }))
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(1001)] }))
    render(<AdminLockersPage />)
    await waitFor(() => card(1001))

    const one = within(card(1001))
    // Both at once: the locker is free to let AND a stale code still opens it.
    // That pair is the whole decision the owner is making on this card.
    expect(await one.findByText('פנוי')).toBeInTheDocument()
    expect(one.getByText(/קוד ישן עדיין תקף עד/)).toBeInTheDocument()
  })

  it('a cleanup_failed debt never claims validity, because that code WAS deleted (R62)', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [],
          pendingDeletes: [
            {
              lockId: 532_323,
              end: Date.now() + 3_600_000,
              reason: 'cleanup_failed',
              orderId: 'o1',
            },
          ],
        })
      )
    await renderAndWait()

    const one = within(card(532_323))
    // The delete really did succeed there (locker-release.ts:274-277) and only our
    // own cleanup write failed, so the end is in the future while NO live code
    // opens the locker. Saying «עדיין תקף» here is a false claim on screen.
    expect(one.queryByText(/עדיין תקף/)).toBeNull()
    expect(
      await one.findByText('הקוד כבר נמחק מהמנעול — נשאר רישום אצלנו שלא נוקה')
    ).toBeInTheDocument()
    // R66 — and the action is «נקה את הרישום», not «נסה שוב למחוק». R29 clears a
    // cleanup_failed debt LOCALLY, with no gateway call at all, because we hold our
    // own positive record that the delete succeeded. A button offering to retry a
    // delete, on a row that says the code is already gone, contradicts itself in
    // front of the owner — and there is nothing left on the lock to delete.
    expect(await one.findByRole('button', { name: 'נקה את הרישום' })).toBeInTheDocument()
    expect(one.queryByRole('button', { name: 'נסה שוב למחוק' })).toBeNull()
  })

  it('a live debt keeps «נסה שוב למחוק», because there a gateway call really is sent (R66)', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    await renderAndWait()

    const one = within(card(532_323))
    // Two rows, two actions, two names: the same principle as R60's per-leg default.
    // One label over both states would be a false sentence on one of them.
    expect(await one.findByRole('button', { name: 'נסה שוב למחוק' })).toBeInTheDocument()
    expect(one.queryByRole('button', { name: 'נקה את הרישום' })).toBeNull()
  })

  it('a lapsed debt shows nothing: end <= now opens no door', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [],
          pendingDeletes: [
            {
              lockId: 532_323,
              end: Date.now() - 1,
              reason: 'ttlock_delete_failed',
              orderId: 'o1',
            },
          ],
        })
      )
    await renderAndWait()

    expect(within(card(532_323)).queryByText(/עדיין תקף/)).toBeNull()
  })

  it('the debt lands on its own lock only', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    await renderAndWait()

    expect(within(card(991_100)).queryByText(/עדיין תקף/)).toBeNull()
    expect(within(card(773_300)).queryByText(/עדיין תקף/)).toBeNull()
  })

  it('asks the route only about the locks it is showing (array-contains-any needs them)', async () => {
    await renderAndWait()

    await waitFor(() => expect(assignmentsCalls.length).toBeGreaterThan(0))
    const asked = new URL(assignmentsCalls[0].url, 'https://badfos.co.il')
    const ids = (asked.searchParams.get('lockIds') ?? '').split(',').filter(Boolean)
    expect(ids.sort()).toEqual(['532323', '773300', '991100'])
  })
})

describe('/admin/lockers — live wins the ROW and the TIME (TICKET-046D)', () => {
  it('shows the LIVE debt\'s end, not the longer-running settled record\'s', async () => {
    // The sentence alone was pinned, the timestamp was not — and a hybrid that
    // takes both kinds while leaving `isLive` on `live.length > 0` kept the live
    // WORDING with the settled record's TIME, and stayed green. The owner would
    // read a window that belongs to a code that is already gone.
    const liveEnd = Date.now() + 3_600_000
    const settledEnd = Date.now() + 7_200_000
    // Guard: a fixture whose two ends format alike would make this vacuous.
    expect(fmtEnd(liveEnd)).not.toBe(fmtEnd(settledEnd))

    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [],
          pendingDeletes: [
            { lockId: 532_323, end: liveEnd, reason: 'ttlock_delete_failed', orderId: 'o2' },
            settledDebtOf(532_323, 'o1', settledEnd),
          ],
        })
      )
    await renderAndWait()

    expect(
      await within(card(532_323)).findByText(`קוד ישן עדיין תקף עד ${fmtEnd(liveEnd)}`)
    ).toBeInTheDocument()
    expect(within(card(532_323)).queryByText(new RegExp(fmtEnd(settledEnd)))).toBeNull()
  })
})

describe('/admin/lockers — the words match the ACTION, not the record (R71)', () => {
  /** A retry that never answers, so the in-flight wording can be read. */
  const pending = () => new Promise(() => {}) as unknown as Response

  it('says «מוחק…» while deleting a live code at the lock', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    retryResponse = pending
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))

    expect(await within(card(532_323)).findByText('מוחק…')).toBeInTheDocument()
  })

  it('says «מנקה…» while clearing a settled record', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({ assignments: [], pendingDeletes: [settledDebtOf(532_323, 'o1')] })
      )
    retryResponse = pending
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נקה את הרישום' }))

    expect(await within(card(532_323)).findByText('מנקה…')).toBeInTheDocument()
  })

  it('a failed DELETE says the code may still open — not that a record went uncleaned', async () => {
    // The whole point of R71: on a live row the action is deleting a code at the
    // lock, and «הרישום לא נוקה» hides the one thing the owner has to know.
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    retryResponse = () => new Response(JSON.stringify({ cleared: false, reason: 'ttlock_delete_failed' }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))

    expect(
      await within(card(532_323)).findByText('המחיקה לא הצליחה — הקוד עדיין עשוי לפתוח')
    ).toBeInTheDocument()
  })

  it('a failed CLEAR says the record is still there', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({ assignments: [], pendingDeletes: [settledDebtOf(532_323, 'o1')] })
      )
    retryResponse = () => new Response(JSON.stringify({ cleared: false }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נקה את הרישום' }))

    expect(
      await within(card(532_323)).findByText('לא הצלחנו לנקות את הרישום — נסו שוב')
    ).toBeInTheDocument()
  })
})

describe('/admin/lockers — one order\'s clear must not erase another\'s (TICKET-046D, F3)', () => {
  it('leaves the other order\'s record standing after clearing this one', async () => {
    // Reachable today: a `cleanup_failed` row does NOT block assignment
    // (locker-release counts it settled), so one lock can carry order o2's LIVE
    // debt beside order o1's settled record. Keyed on lockId alone, clearing the
    // live one wipes BOTH from the screen — and o1's row comes back on reload,
    // because the server never cleared it. The screen would be discarding a row
    // on its own authority.
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [],
          pendingDeletes: [
            { ...liveDebt(532_323), orderId: 'o2' },
            settledDebtOf(532_323, 'o1'),
          ],
        })
      )
    retryResponse = () => new Response(JSON.stringify({ cleared: true }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))
    await waitFor(() => expect(retryCalls).toHaveLength(1))

    // o1's record survives, and the row now speaks for IT.
    expect(
      await within(card(532_323)).findByText('הקוד כבר נמחק מהמנעול — נשאר רישום אצלנו שלא נוקה')
    ).toBeInTheDocument()
  })

  it('clears only the row it acted on when both belong to the same order', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [],
          pendingDeletes: [liveDebt(532_323), settledDebtOf(991_100, 'o1')],
        })
      )
    retryResponse = () => new Response(JSON.stringify({ cleared: true }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))
    await waitFor(() => expect(retryCalls).toHaveLength(1))

    await waitFor(() =>
      expect(within(card(532_323)).queryByText(/עדיין תקף/)).toBeNull()
    )
    expect(
      within(card(991_100)).getByText('הקוד כבר נמחק מהמנעול — נשאר רישום אצלנו שלא נוקה')
    ).toBeInTheDocument()
  })
})

describe('/admin/lockers — the stale-code row actually acts (TICKET-046D)', () => {
  it('«נסה שוב למחוק» posts orderId and lockId, which is all the retry route accepts', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))

    await waitFor(() => expect(retryCalls).toHaveLength(1))
    // The route checks both and answers 400 without them, so a button that posted
    // anything else would be a control that cannot do what its label says.
    expect(retryCalls[0].body).toEqual({ orderId: 'o1', lockId: 532_323 })
  })

  it('«נקה את הרישום» posts the same two fields — one route, three jobs (R29)', async () => {
    assignmentsResponse = () =>
      new Response(
        JSON.stringify({
          assignments: [],
          pendingDeletes: [
            {
              lockId: 532_323,
              end: Date.now() + 3_600_000,
              reason: 'cleanup_failed',
              orderId: 'o7',
            },
          ],
        })
      )
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נקה את הרישום' }))

    await waitFor(() => expect(retryCalls).toHaveLength(1))
    expect(retryCalls[0].body).toEqual({ orderId: 'o7', lockId: 532_323 })
  })

  it('the row goes away only on cleared: true', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))

    await waitFor(() =>
      expect(within(card(532_323)).queryByText(/קוד ישן עדיין תקף עד/)).toBeNull()
    )
  })

  it('an answer that did NOT clear leaves the warning standing — the code may still open', async () => {
    assignmentsResponse = () =>
      new Response(JSON.stringify({ assignments: [], pendingDeletes: [liveDebt(532_323)] }))
    retryResponse = () => new Response(JSON.stringify({ cleared: false, reason: 'ttlock_error' }))
    await renderAndWait()

    fireEvent.click(await within(card(532_323)).findByRole('button', { name: 'נסה שוב למחוק' }))

    await waitFor(() => expect(retryCalls).toHaveLength(1))
    // Removing the line on a failed clear would tell the owner the locker is clean
    // while a live code still opens it — the one mistake that costs a parcel.
    expect(within(card(532_323)).getByText(/קוד ישן עדיין תקף עד/)).toBeInTheDocument()
  })
})

/**
 * TICKET-072 — סדר מספרי ותגית סוללה.
 *
 * Every test below needs a fixture of its own, because the two fixtures at the top of this
 * file are BLIND to a sort: `LOCKS` is three «מנעול לוקר N» names, so `lockerNumberFromName`
 * returns null for all three and they keep their arrival order either way, and `NUMERIC_LOCKS`
 * is already ['1', '2', non-numeric] — numeric-ascending with the non-numeric last. A correct
 * sort changes neither of them, so a test leaning on them would be green from birth.
 */
type Fixture072 = { lockId: number; name: string; battery: number | null; mac: string }

/** The cards in render order. `data-lock-id` is the card's own handle and nothing else carries it. */
const cardOrder = (): number[] =>
  Array.from(document.querySelectorAll('section[data-lock-id]')).map((el) =>
    Number((el as HTMLElement).dataset.lockId)
  )

/**
 * `renderAndWait` waits for «מנעול לוקר 1», which none of these fixtures contains, so the wait
 * is on the card count instead.
 */
async function renderLocks(locks: Fixture072[]) {
  locksResponse = () => new Response(JSON.stringify({ locks }))
  render(<AdminLockersPage />)
  await waitFor(() => expect(cardOrder()).toHaveLength(locks.length))
}

/** One numbered lock, so that the battery is the only thing a test varies. */
const batteryFixture = (battery: number | null): Fixture072[] => [
  { lockId: 4242, name: '4', battery, mac: '42:42:42:42:42:42' },
]

describe('TICKET-072 — the cards are ordered by locker number', () => {
  // Arrival order 3, 8, 2, 1, 10 — the owner's screen shows TTLock's order, not a sorted one.
  // «10» is the whole reason the comparison has to be numeric: a string sort puts it between
  // «1» and «2».
  const ORDER_LOCKS: Fixture072[] = [
    { lockId: 303, name: '3', battery: 100, mac: '03:03:03:03:03:03' },
    { lockId: 308, name: '8', battery: 19, mac: '08:08:08:08:08:08' },
    { lockId: 302, name: '2', battery: 49, mac: '02:02:02:02:02:02' },
    { lockId: 301, name: '1', battery: 90, mac: '01:01:01:01:01:01' },
    { lockId: 310, name: '10', battery: 0, mac: '10:10:10:10:10:10' },
  ]

  // Three non-numeric names, interleaved with numbered ones and in neither Hebrew-alphabetical
  // nor reverse order: «מנעול המחסן» arrives first and sorts LAST alphabetically (מ > ל > א), so a
  // `localeCompare` fallback would give [901, 903, 902] and a reversed tail [903, 901, 902].
  // Both differ from the arrival order the ticket asks to keep, and from the base's own order.
  const MIXED_LOCKS: Fixture072[] = [
    { lockId: 902, name: 'מנעול המחסן', battery: 50, mac: '90:02:00:00:00:00' },
    { lockId: 302, name: '2', battery: 49, mac: '02:02:02:02:02:02' },
    { lockId: 901, name: 'אחסון ישן', battery: 20, mac: '90:01:00:00:00:00' },
    { lockId: 301, name: '1', battery: 90, mac: '01:01:01:01:01:01' },
    { lockId: 903, name: 'ללא שם', battery: null, mac: '90:03:00:00:00:00' },
  ]

  it('sorts 3, 8, 2, 1, 10 into 1, 2, 3, 8, 10 — numerically, so 10 lands after 8', async () => {
    await renderLocks(ORDER_LOCKS)
    expect(cardOrder()).toEqual([301, 302, 303, 308, 310])
  })

  it('puts every non-numeric name after all the numbered ones, in its arrival order', async () => {
    await renderLocks(MIXED_LOCKS)
    expect(cardOrder()).toEqual([301, 302, 902, 901, 903])
  })
})

describe('TICKET-072 — the battery tag', () => {
  /** [battery, background class, text class] — the two thresholds, from both sides. */
  const TONE_CASES: Array<[number, string, string]> = [
    [50, 'bg-green-100', 'text-green-900'],
    [49, 'bg-orange-100', 'text-orange-900'],
    [20, 'bg-orange-100', 'text-orange-900'],
    [19, 'bg-red-100', 'text-red-900'],
    [0, 'bg-red-100', 'text-red-900'],
  ]

  it.each(TONE_CASES)('paints a %i percent battery %s / %s — the 50/49 and 20/19 boundaries', async (battery, bg, fg) => {
    await renderLocks(batteryFixture(battery))
    const tag = within(card(4242)).getByText(`סוללה: ${battery}%`)
    expect(tag).toHaveClass(bg)
    expect(tag).toHaveClass(fg)
  })

  it('paints an unknown battery grey, says «לא ידוע» and draws no fill', async () => {
    await renderLocks(batteryFixture(null))
    const tag = within(card(4242)).getByText('סוללה: לא ידוע')
    expect(tag).toHaveClass('bg-gray-100')
    expect(tag).toHaveClass('text-gray-700')
    expect(tag.querySelector('[data-battery-fill]')).toBeNull()
  })

  it('treats 0% as a reading and never as «לא ידוע»', async () => {
    await renderLocks(batteryFixture(0))
    expect(within(card(4242)).getByText('סוללה: 0%')).toBeInTheDocument()
    expect(within(card(4242)).queryByText(/לא ידוע/)).not.toBeInTheDocument()
  })

  /** [battery, the width the fill is drawn at] — a runtime width cannot be a Tailwind class. */
  const FILL_CASES: Array<[number, string]> = [
    [90, '90%'],
    [0, '0%'],
  ]

  it.each(FILL_CASES)('fills the battery drawing to the %i percent reading', async (battery, width) => {
    await renderLocks(batteryFixture(battery))
    const fill = card(4242).querySelector('[data-battery-fill]') as HTMLElement | null
    expect(fill).not.toBeNull()
    expect(fill!.style.width).toBe(width)
  })

  it('writes «סוללה: 90%» in bold, in one element whose entire text that is', async () => {
    await renderLocks(batteryFixture(90))
    const tag = within(card(4242)).getByText('סוללה: 90%')
    expect(tag).toHaveClass('font-semibold')
    // One element, not «סוללה: » and «90%» in two: split, the four older assertions in this
    // file («55», «12», «סוללה: 55%», «סוללה: לא ידוע») stop matching a single element.
    expect(tag.textContent).toBe('סוללה: 90%')
    // Decorative — the percentage is always written out, so the drawing adds no information
    // and must not reach the accessible name.
    expect(tag.querySelector('[aria-hidden="true"]')).not.toBeNull()
  })

  it('leaves «מזהה» alone in the small grey line', async () => {
    await renderLocks(batteryFixture(90))
    const idLine = within(card(4242)).getByText('מזהה: 4242')
    expect(idLine).toHaveClass('text-gray-500')
    expect(idLine.textContent).toBe('מזהה: 4242')
  })

  it('sits in one flex row beside the lock name, on the opposite side', async () => {
    await renderLocks(batteryFixture(90))
    const scope = within(card(4242))
    const tag = scope.getByText('סוללה: 90%')
    const name = scope.getByRole('heading', { level: 2 })
    // jsdom can only see the STRUCTURE. The geometry — same row, no overlap, no horizontal
    // overflow at 390/320/1280 — is the browser pass's claim and not this file's.
    expect(tag.parentElement).toBe(name.parentElement)
    expect(tag.parentElement).toHaveClass('flex')
    expect(tag.parentElement).toHaveClass('justify-between')
    expect(tag).toHaveClass('shrink-0')
  })
})
