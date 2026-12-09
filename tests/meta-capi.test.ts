// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// TICKET-040: server-side Purchase to Meta's Conversions API. No real network —
// fetch is stubbed in every test and tests/setup.ts blocks it otherwise. The
// access token NEVER exists on a dev machine: every test uses a fake value and
// the last case asserts that value never reaches a log line.

import { sendMetaPurchase, META_CAPI_TIMEOUT_MS } from '@/lib/meta-capi'

const TOKEN = 'FAKE_TOKEN_f0f0f0_do_not_log'
const PIXEL = '877576361459806'
const URL_V27 = `https://graph.facebook.com/v27.0/${PIXEL}/events`

// SHA-256 vectors computed OUTSIDE this code base (`printf '%s' <v> | shasum -a 256`),
// never by calling the module under test:
//   test@example.com  973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b
//   972501234567      1b28f71583657cd11ff8ad48a922f9a3b051fdb267ffc4fe88c47db2338629f4
//   yossi             83b785034e1602efc9c8581de971d2311876dcf02abfbd725a380b427de4c196
//   cohen             ce4e149f7e786b226e23bbefe9e0075a96b4abcda9dfb36a08a136205386d21c
const SHA = {
  email: '973dfe463ec85785f5f95af5ba3906eedb2d931c24e69824a89ea65dba4e813b',
  phone: '1b28f71583657cd11ff8ad48a922f9a3b051fdb267ffc4fe88c47db2338629f4',
  first: '83b785034e1602efc9c8581de971d2311876dcf02abfbd725a380b427de4c196',
  last: 'ce4e149f7e786b226e23bbefe9e0075a96b4abcda9dfb36a08a136205386d21c',
}

const ORDER = {
  orderId: 'abc123',
  value: 185,
  eventTime: 1765200000,
  email: '  Test@Example.COM ',
  phone: '050-1234567',
  firstName: ' Yossi ',
  lastName: 'Cohen',
}

let fetchMock: ReturnType<typeof vi.fn>
let logs: string[]

function okFetch(status = 200, body = '{"events_received":1}') {
  return vi.fn(async () => new Response(body, { status }))
}

/**
 * The multipart body of call #n. Meta's own documented in-body transport is a
 * FORM: `-F 'data=[...]' -F 'access_token=...'` on both the "Using the API" and
 * the offline-events pages. A top-level access_token inside a JSON body is not
 * documented anywhere we could read, so it is not what we send.
 */
function sentForm(n = 0): FormData {
  const body = fetchMock.mock.calls[n][1].body
  if (!(body instanceof FormData)) throw new Error(`call ${n} body is not FormData: ${typeof body}`)
  return body
}

/** Event #0 out of the form's `data` field. */
function sentEvent(n = 0) {
  return JSON.parse(sentForm(n).get('data') as string)[0]
}

beforeEach(() => {
  logs = []
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(a => (a instanceof Error ? `${a.name} ${a.message} ${a.stack}` : String(a))).join(' '))
    })
  }
  process.env.META_CAPI_ACCESS_TOKEN = TOKEN
  delete process.env.META_CAPI_TEST_EVENT_CODE
  fetchMock = okFetch()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete process.env.META_CAPI_ACCESS_TOKEN
  delete process.env.META_CAPI_TEST_EVENT_CODE
})

describe('sendMetaPurchase — request', () => {
  it('POSTs to the pinned Graph API version over https with the exact payload shape', async () => {
    const result = await sendMetaPurchase(ORDER)

    expect(result).toBe('sent')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(URL_V27)
    expect(String(url).startsWith('https://')).toBe(true)
    expect(new URL(String(url)).search).toBe('')
    expect(init.method).toBe('POST')
    // No manual Content-Type: fetch must write the multipart boundary itself.
    expect(init.headers?.['Content-Type']).toBeUndefined()

    const form = sentForm()
    expect([...form.keys()].sort()).toEqual(['access_token', 'data'])
    expect(form.get('access_token')).toBe(TOKEN)
    expect(JSON.parse(form.get('data') as string)).toEqual([
      {
        event_name: 'Purchase',
        event_time: 1765200000,
        event_id: 'purchase_abc123',
        action_source: 'website',
        event_source_url: 'https://badfos.co.il/payment/success',
        user_data: { em: SHA.email, ph: SHA.phone, fn: SHA.first, ln: SHA.last },
        custom_data: { currency: 'ILS', value: 185, order_id: 'abc123' },
      },
    ])
  })

  it('carries the pinned version v27.0 in the URL path', async () => {
    await sendMetaPurchase(ORDER)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/v27.0/')
  })

  it('puts the token in the request body and never in the URL', async () => {
    await sendMetaPurchase(ORDER)
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).not.toContain(TOKEN)
    expect(new URL(url).search).toBe('')
    expect(sentForm().get('access_token')).toBe(TOKEN)
  })

  it('builds event_id as purchase_<orderId>', async () => {
    await sendMetaPurchase({ ...ORDER, orderId: 'XyZ-987' })
    expect(sentEvent().event_id).toBe('purchase_XyZ-987')
  })

  it('sends the paid sum as value, ILS as currency and the order id in custom_data', async () => {
    await sendMetaPurchase({ ...ORDER, value: 412.5 })
    expect(sentEvent().custom_data).toEqual({ currency: 'ILS', value: 412.5, order_id: 'abc123' })
  })

  it('defaults event_time to now when none is given', async () => {
    const before = Math.floor(Date.now() / 1000)
    await sendMetaPurchase({ orderId: 'o1', value: 10 })
    const t = sentEvent().event_time
    expect(t).toBeGreaterThanOrEqual(before)
    expect(t).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1)
  })
})

describe('sendMetaPurchase — hashing', () => {
  it('hashes em, ph, fn and ln as SHA-256 of the trimmed lower-cased value', async () => {
    await sendMetaPurchase(ORDER)
    expect(sentEvent().user_data).toEqual({
      em: SHA.email,
      ph: SHA.phone,
      fn: SHA.first,
      ln: SHA.last,
    })
  })

  it('normalises 050-1234567 and +972-50-123-4567 to the same 972501234567 hash', async () => {
    await sendMetaPurchase({ orderId: 'a', value: 1, phone: '050-1234567' })
    await sendMetaPurchase({ orderId: 'b', value: 1, phone: '+972-50-123-4567' })
    expect(sentEvent(0).user_data.ph).toBe(SHA.phone)
    expect(sentEvent(1).user_data.ph).toBe(SHA.phone)
  })

  it('omits user_data keys whose source value is missing or blank', async () => {
    await sendMetaPurchase({ orderId: 'a', value: 1, email: '   ', firstName: '' })
    expect(sentEvent().user_data).toEqual({})
  })
})

describe('sendMetaPurchase — fbp / fbc / user agent', () => {
  const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'

  it('passes a valid fbp, fbc and user agent through raw and unhashed', async () => {
    await sendMetaPurchase({
      ...ORDER,
      fbp: 'fb.1.1765190000000.1234567890',
      fbc: 'fb.1.1765190000000.IwAR0abc-DEF_123',
      userAgent: UA,
    })
    const ud = sentEvent().user_data
    expect(ud.fbp).toBe('fb.1.1765190000000.1234567890')
    expect(ud.fbc).toBe('fb.1.1765190000000.IwAR0abc-DEF_123')
    expect(ud.client_user_agent).toBe(UA)
  })

  it('drops an fbp with a bad charset and still sends the event', async () => {
    const result = await sendMetaPurchase({ ...ORDER, fbp: 'fb.1.123.<script>', fbc: 'fb.1.123.ok' })
    expect(result).toBe('sent')
    const ud = sentEvent().user_data
    expect(ud.fbp).toBeUndefined()
    expect(ud.fbc).toBe('fb.1.123.ok')
  })

  it('drops an over-long fbc and a control-char user agent, and still sends the event', async () => {
    const result = await sendMetaPurchase({
      ...ORDER,
      fbc: 'fb.1.123.' + 'a'.repeat(500),
      userAgent: `bad\u0000ua`,
    })
    expect(result).toBe('sent')
    const ud = sentEvent().user_data
    expect(ud.fbc).toBeUndefined()
    expect(ud.client_user_agent).toBeUndefined()
    expect(ud.em).toBe(SHA.email)
  })

  it('drops an over-long user agent', async () => {
    await sendMetaPurchase({ ...ORDER, userAgent: 'M'.repeat(2000) })
    expect(sentEvent().user_data.client_user_agent).toBeUndefined()
  })
})

describe('sendMetaPurchase — a malformed order document', () => {
  // The BROWSER writes the order doc and firestore.rules validates no field on
  // it, so any of these can be a number, an object or an array. The contract is
  // that sendMetaPurchase never rejects — a TypeError here would reject, and
  // the caller's claim would then never be released.
  const JUNK: unknown[] = [12345, { evil: true }, ['a'], true]

  it('resolves and still sends when an identity field is not a string', async () => {
    for (const junk of JUNK) {
      fetchMock.mockClear()
      await expect(
        sendMetaPurchase({ orderId: 'abc123', value: 10, email: junk as string })
      ).resolves.toBe('sent')
      expect(sentEvent().user_data.em).toBeUndefined()
    }
  })

  it('resolves for a non-string phone, first name and last name', async () => {
    await expect(
      sendMetaPurchase({
        orderId: 'abc123',
        value: 10,
        phone: 501234567 as unknown as string,
        firstName: { a: 1 } as unknown as string,
        lastName: [] as unknown as string,
      })
    ).resolves.toBe('sent')
    expect(sentEvent().user_data).toEqual({})
  })

  it('still reports the good fields when only one is junk', async () => {
    await sendMetaPurchase({ ...ORDER, phone: 999 as unknown as string })
    const ud = sentEvent().user_data
    expect(ud.em).toBe(SHA.email)
    expect(ud.fn).toBe(SHA.first)
    expect(ud.ph).toBeUndefined()
  })
})

describe('sendMetaPurchase — fbp / fbc must have the right SHAPE', () => {
  it('drops a charset-clean but malformed fbp and fbc', async () => {
    // 'notarealfbp' passes charset and length; it is not an fbp.
    await sendMetaPurchase({ ...ORDER, fbp: 'notarealfbp', fbc: 'fb.1.abc.xyz' })
    const ud = sentEvent().user_data
    expect(ud.fbp).toBeUndefined()
    expect(ud.fbc).toBeUndefined()
  })

  it('requires the fb.<version>.<milliseconds>. prefix', async () => {
    for (const bad of ['fb.1.1765190000000', 'fb..1765190000000.x', 'xb.1.1765190000000.x', '1.1.1765190000000.x']) {
      fetchMock.mockClear()
      await sendMetaPurchase({ ...ORDER, fbp: bad })
      expect(sentEvent().user_data.fbp, bad).toBeUndefined()
    }
  })

  it('accepts a well-shaped fbp and fbc', async () => {
    await sendMetaPurchase({ ...ORDER, fbp: 'fb.1.1765190000000.998877', fbc: 'fb.2.1765190000000.IwAR0abc' })
    const ud = sentEvent().user_data
    expect(ud.fbp).toBe('fb.1.1765190000000.998877')
    expect(ud.fbc).toBe('fb.2.1765190000000.IwAR0abc')
  })
})

describe('sendMetaPurchase — configuration', () => {
  it('never calls fetch, resolves and logs NOTHING when no token is configured', async () => {
    delete process.env.META_CAPI_ACCESS_TOKEN
    const result = await sendMetaPurchase(ORDER)
    expect(result).toBe('skipped')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(logs).toEqual([])
  })

  it('sends test_event_code only when META_CAPI_TEST_EVENT_CODE is set', async () => {
    await sendMetaPurchase(ORDER)
    expect(sentForm(0).get('test_event_code')).toBeNull()

    process.env.META_CAPI_TEST_EVENT_CODE = 'TEST12345'
    await sendMetaPurchase(ORDER)
    expect(sentForm(1).get('test_event_code')).toBe('TEST12345')
  })

  it('test_event_code rides the SAME multipart transport as data and the token', async () => {
    // This is the first-purchase safety net: the Orchestrator verifies the live
    // event in Events Manager -> Test events. If it travelled any other way it
    // would be verified through a path production never uses.
    process.env.META_CAPI_TEST_EVENT_CODE = 'TEST12345'

    await sendMetaPurchase(ORDER)

    const form = sentForm()
    expect([...form.keys()].sort()).toEqual(['access_token', 'data', 'test_event_code'])
    expect(form.get('test_event_code')).toBe('TEST12345')
    expect(new URL(String(fetchMock.mock.calls[0][0])).search).toBe('')
  })
})

describe('sendMetaPurchase — failure handling', () => {
  it('resolves and logs exactly [META_CAPI_FAILED] <orderId> <status> on a non-2xx response', async () => {
    fetchMock = okFetch(400, '{"error":{"message":"bad"}}')
    vi.stubGlobal('fetch', fetchMock)

    const result = await sendMetaPurchase(ORDER)

    expect(result).toBe('failed')
    // toEqual, not toContain: one line and nothing else. toContain would let a
    // log-then-throw variant, or an extra line carrying the body, live.
    expect(logs).toEqual(['[META_CAPI_FAILED] abc123 400'])
  })

  it('resolves instead of throwing when fetch rejects', async () => {
    fetchMock = vi.fn(async () => {
      throw new Error('socket hang up')
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(sendMetaPurchase(ORDER)).resolves.toBe('failed')
  })

  it('resolves by the timeout when fetch hangs', async () => {
    vi.useFakeTimers()
    fetchMock = vi.fn(
      (_url: unknown, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )
    vi.stubGlobal('fetch', fetchMock)

    const pending = sendMetaPurchase(ORDER)
    await vi.advanceTimersByTimeAsync(META_CAPI_TIMEOUT_MS + 10)

    await expect(pending).resolves.toBe('failed')
    // the fixed word distinguishes a timeout from a transport error
    expect(logs).toEqual(['[META_CAPI_FAILED] abc123 timeout'])
  })

  it('logs network_error, not timeout, when fetch rejects on its own', async () => {
    fetchMock = vi.fn(async () => {
      throw new Error('socket hang up')
    })
    vi.stubGlobal('fetch', fetchMock)

    await sendMetaPurchase(ORDER)

    expect(logs).toEqual(['[META_CAPI_FAILED] abc123 network_error'])
  })

  it('never leaks the token into a logged string, a thrown message or the error body', async () => {
    // non-2xx whose BODY contains the token
    fetchMock = okFetch(401, JSON.stringify({ error: { message: `Invalid token ${TOKEN}` } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(sendMetaPurchase(ORDER)).resolves.toBe('failed')

    // fetch rejecting with an error whose MESSAGE contains the token
    fetchMock = vi.fn(async () => {
      throw new Error(`request to ...?access_token=${TOKEN} failed`)
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(sendMetaPurchase(ORDER)).resolves.toBe('failed')

    expect(logs.length).toBeGreaterThan(0)
    expect(logs.join('\n')).not.toContain(TOKEN)
  })
})
