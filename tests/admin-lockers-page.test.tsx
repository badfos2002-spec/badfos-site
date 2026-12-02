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

import AdminLockersPage from '@/app/admin/lockers/page'

const LOCKS = [
  { lockId: 532323, name: 'מנעול לוקר 1', battery: 55, mac: 'C5:40:E0:9C:8C:C1' },
  { lockId: 991100, name: 'מנעול לוקר 2', battery: 12, mac: 'AA:BB:CC:DD:EE:FF' },
]
const CODE = { id: 10236, code: '0563456', start: 1_764_000_000_000, end: 1_764_021_600_000 }

type Posted = { url: string; body: Record<string, unknown>; auth?: string }
let posted: Posted[]
let passcodeResponse: () => Response

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      if (String(url).includes('/api/admin/ttlock/locks')) {
        posted.push({ url: String(url), body: {}, auth })
        return new Response(JSON.stringify({ locks: LOCKS }))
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
  passcodeResponse = () => new Response(JSON.stringify(CODE))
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
