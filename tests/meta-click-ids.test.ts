import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// TICKET-040 — Meta click ids on the client, mirroring gclid.
// _fbp can only ever come from Meta's own cookie: it is a random browser id the
// Pixel generates, so inventing one would send a value the browser never had.
// _fbc we may build ourselves from a fbclid URL param, because its format is
// specified: fb.1.<creationTime ms>.<fbclid>.

import { getFbp, getFbc, captureFbclid, sendMetaPurchaseEvent } from '@/lib/tracking'

function clearCookies() {
  for (const c of document.cookie.split('; ')) {
    const name = c.split('=')[0]
    if (name) document.cookie = `${name}=; max-age=0; path=/`
  }
}

beforeEach(() => {
  clearCookies()
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  delete (window as { fbq?: unknown }).fbq
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('getFbp', () => {
  it('returns the _fbp cookie Meta wrote', () => {
    document.cookie = '_fbp=fb.1.1765190000000.1234567890; path=/'
    expect(getFbp()).toBe('fb.1.1765190000000.1234567890')
  })

  it('returns undefined when the cookie is absent — an fbp is never invented', () => {
    window.history.replaceState({}, '', '/?fbclid=AbC_123')
    expect(getFbp()).toBeUndefined()
  })

  it('rejects a cookie with a bad charset or over the length cap', () => {
    document.cookie = '_fbp=fb.1.123.<script>; path=/'
    expect(getFbp()).toBeUndefined()
    clearCookies()
    document.cookie = `_fbp=${'a'.repeat(260)}; path=/`
    expect(getFbp()).toBeUndefined()
  })
})

describe('getFbc', () => {
  it("returns Meta's own _fbc cookie when it exists", () => {
    document.cookie = '_fbc=fb.1.1765190000000.IwAR0abc; path=/'
    expect(getFbc()).toBe('fb.1.1765190000000.IwAR0abc')
  })

  it('builds fb.1.<ms>.<fbclid> from the URL param when no cookie exists', () => {
    window.history.replaceState({}, '', '/?fbclid=IwAR0abc-DEF_123')
    const before = Date.now()
    const fbc = getFbc()!
    const [prefix, version, ts, id] = fbc.split('.')
    expect(prefix).toBe('fb')
    expect(version).toBe('1')
    expect(Number(ts)).toBeGreaterThanOrEqual(before)
    expect(id).toBe('IwAR0abc-DEF_123')
  })

  it('keeps the fbclid case exactly as it arrived', () => {
    window.history.replaceState({}, '', '/?fbclid=IwAR_MiXeD_CaSe')
    expect(getFbc()).toContain('.IwAR_MiXeD_CaSe')
  })

  it('prefers a persisted value over the URL param — first value wins', () => {
    localStorage.setItem('fbc', 'fb.1.1700000000000.FIRST_CLICK')
    window.history.replaceState({}, '', '/?fbclid=SECOND_CLICK')
    expect(getFbc()).toBe('fb.1.1700000000000.FIRST_CLICK')
  })

  it("prefers Meta's _fbc cookie over our persisted copy", () => {
    localStorage.setItem('fbc', 'fb.1.1700000000000.OURS')
    document.cookie = '_fbc=fb.1.1765190000000.METAS; path=/'
    expect(getFbc()).toBe('fb.1.1765190000000.METAS')
  })

  it('falls back to our own fbc cookie when localStorage was cleared', () => {
    document.cookie = 'fbc=fb.1.1700000000000.FROM_COOKIE; path=/'
    expect(getFbc()).toBe('fb.1.1700000000000.FROM_COOKIE')
  })

  it('returns undefined with no cookie and no param, and drops an invalid fbclid', () => {
    expect(getFbc()).toBeUndefined()
    window.history.replaceState({}, '', '/?fbclid=' + encodeURIComponent('bad value!'))
    expect(getFbc()).toBeUndefined()
  })
})

describe('captureFbclid', () => {
  it('persists the BUILT fbc to localStorage and a cookie, so it survives navigation', () => {
    window.history.replaceState({}, '', '/?fbclid=IwAR0abc')
    captureFbclid()

    const stored = localStorage.getItem('fbc')!
    expect(stored).toMatch(/^fb\.1\.\d+\.IwAR0abc$/)
    expect(document.cookie).toContain(`fbc=${stored}`)
  })

  it('never overwrites an already stored value — the first click keeps its timestamp', () => {
    localStorage.setItem('fbc', 'fb.1.1700000000000.FIRST')
    window.history.replaceState({}, '', '/?fbclid=SECOND')

    captureFbclid()

    expect(localStorage.getItem('fbc')).toBe('fb.1.1700000000000.FIRST')
  })

  it('does nothing without a fbclid param', () => {
    captureFbclid()
    expect(localStorage.getItem('fbc')).toBeNull()
  })

  it('does nothing for an invalid fbclid', () => {
    window.history.replaceState({}, '', '/?fbclid=' + encodeURIComponent('no spaces allowed'))
    captureFbclid()
    expect(localStorage.getItem('fbc')).toBeNull()
  })
})

describe('sendMetaPurchaseEvent — browser/server deduplication', () => {
  it('passes { eventID: purchase_<orderId> } as the FOURTH fbq argument', () => {
    const fbq = vi.fn()
    ;(window as { fbq?: unknown }).fbq = fbq

    sendMetaPurchaseEvent(185, 'abc123')

    expect(fbq).toHaveBeenCalledTimes(1)
    const args = fbq.mock.calls[0]
    expect(args[0]).toBe('track')
    expect(args[1]).toBe('Purchase')
    expect(args[2]).toEqual({ value: 185, currency: 'ILS', order_id: 'abc123' })
    expect(args[3]).toEqual({ eventID: 'purchase_abc123' })
  })

  it('still sends the browser event, with no eventID, when there is no orderId', () => {
    const fbq = vi.fn()
    ;(window as { fbq?: unknown }).fbq = fbq

    sendMetaPurchaseEvent(99)

    expect(fbq).toHaveBeenCalledTimes(1)
    expect(fbq.mock.calls[0][3]).toBeUndefined()
  })

  it('is a silent no-op when the consent-gated pixel never loaded', () => {
    expect(() => sendMetaPurchaseEvent(1, 'x')).not.toThrow()
  })
})

// ── wiring guards: the call sites, which no behavioural test can reach ───────

describe('the capture and the order payload are actually wired up', () => {
  const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8')

  it('TrackingScripts captures the fbclid in the same effect as the gclid', () => {
    const src = read('components', 'common', 'TrackingScripts.tsx')
    expect(src).toContain('captureFbclid')
  })

  it('CartPage sends fbp, fbc and the user agent on both paths that WRITE the order', () => {
    const src = read('components', 'cart', 'CartPage.tsx')
    // Three places send the gclid, but only two of them write the order doc:
    // createOrder and the /api/order-sync self-heal. The third is the
    // /api/payment/create body — see the next case.
    expect(src.split('gclid: getGclid()').length - 1).toBe(3)
    expect(src.split('fbp: getFbp()').length - 1).toBe(2)
    expect(src.split('fbc: getFbc()').length - 1).toBe(2)
    expect(src.split('userAgent: navigator.userAgent').length - 1).toBe(2)
  })

  it('the /api/payment/create body does NOT carry them — that route cannot write the order', () => {
    // It only forwards the gclid to Make. Putting fbp/fbc there would look like
    // capture and store nothing, which is exactly the trap this pins shut.
    const src = read('components', 'cart', 'CartPage.tsx')
    const start = src.indexOf('const paymentBody = {')
    expect(start).toBeGreaterThan(-1)
    const block = src.slice(start, src.indexOf('\n    }', start))
    expect(block).toContain('gclid: getGclid()')
    for (const key of ['getFbp()', 'getFbc()', 'navigator.userAgent']) expect(block).not.toContain(key)
  })

  it('the order type carries the new fields next to gclid', () => {
    const src = read('lib', 'types.ts')
    for (const field of ['fbp?', 'fbc?', 'userAgent?']) expect(src).toContain(field)
  })
})
