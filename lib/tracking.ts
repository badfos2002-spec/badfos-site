/**
 * Google Ads & Meta Pixel conversion tracking helpers
 */

const GOOGLE_ADS_ID = 'AW-17871272500'
const CONVERSION_LABEL = 'AW-17871272500/cEpjCIyrqOobELT018lC' // ליד
const PURCHASE_CONVERSION_LABEL = 'AW-17871272500/qnLZCLa5hpwcELT018lC' // רכישה

/** Push to dataLayer even if gtag not loaded yet — GTM will pick it up */
function gtagSafe(...args: any[]) {
  if (typeof window === 'undefined') return
  if (window.gtag) {
    window.gtag(...args)
  } else {
    window.dataLayer = window.dataLayer || []
    window.dataLayer.push(arguments)
  }
}

/**
 * Ensure gtag.js is loaded — loads the script directly if not already present.
 * Used on payment/success page where we can't wait for cookie consent delay.
 * Returns a promise that resolves when gtag is ready.
 */
export function ensureGtagLoaded(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()

  // Already loaded
  if (window.gtag) return Promise.resolve()

  return new Promise((resolve) => {
    // Check if script tag already exists
    const existing = document.querySelector(`script[src*="gtag/js?id=${GOOGLE_ADS_ID}"]`)
    if (existing) {
      // Script exists but gtag not ready yet — wait for it
      const check = setInterval(() => {
        if (window.gtag) { clearInterval(check); resolve() }
      }, 100)
      setTimeout(() => { clearInterval(check); resolve() }, 5000)
      return
    }

    // Load gtag.js directly
    const script = document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GOOGLE_ADS_ID}`
    script.onload = () => {
      window.dataLayer = window.dataLayer || []
      function gtag(..._args: any[]) { window.dataLayer.push(arguments) }
      window.gtag = gtag
      gtag('js', new Date())
      gtag('config', GOOGLE_ADS_ID)
      gtag('config', 'G-4P6F1YWVN5')
      resolve()
    }
    script.onerror = () => resolve() // Don't block on failure
    document.head.appendChild(script)
  })
}

/**
 * Set user data for Enhanced Conversions — gtag hashes automatically.
 * Must be called BEFORE the conversion event.
 */
export function setEnhancedConversionData(data: { email?: string; phone?: string; firstName?: string; lastName?: string }) {
  const userData: Record<string, any> = {}
  if (data.email) userData.email = data.email.trim().toLowerCase()
  if (data.phone) {
    // Normalize to E.164 format (+972...)
    let phone = data.phone.replace(/[\s\-()]/g, '')
    if (phone.startsWith('0')) phone = '+972' + phone.slice(1)
    else if (!phone.startsWith('+')) phone = '+972' + phone
    userData.phone_number = phone
  }
  if (data.firstName) userData.address = { ...userData.address, first_name: data.firstName.trim() }
  if (data.lastName) userData.address = { ...userData.address, last_name: data.lastName.trim() }

  if (Object.keys(userData).length > 0) {
    gtagSafe('set', 'user_data', userData)
  }
}

export function sendGoogleAdsConversion(value = 1.0, transactionId?: string) {
  const gclid = getGclid()
  gtagSafe('event', 'conversion', {
    send_to: CONVERSION_LABEL,
    value,
    currency: 'ILS',
    ...(transactionId && { transaction_id: transactionId }),
    ...(gclid && { gclid }),
  })
}

/** Purchase conversion — fires on payment/success page */
export function sendGoogleAdsPurchase(value: number, transactionId: string) {
  const gclid = getGclid()
  gtagSafe('event', 'conversion', {
    send_to: PURCHASE_CONVERSION_LABEL,
    value,
    currency: 'ILS',
    transaction_id: transactionId,
    ...(gclid && { gclid }),
  })
}

export function sendGenerateLeadEvent(source: string) {
  const gclid = getGclid()
  gtagSafe('event', 'generate_lead', {
    currency: 'ILS',
    value: 1.0,
    source,
    ...(gclid && { gclid }),
  })
  // Push explicit dataLayer event for GTM triggers
  pushDataLayerEvent('lead_form_submit', {
    source,
    currency: 'ILS',
    value: 1.0,
    ...(gclid && { gclid }),
  })
}

export function sendPurchaseEvent(transactionId: string, value: number, items: Array<{ id: string; name: string; category: string; price: number; quantity: number }>) {
  const gclid = getGclid()
  gtagSafe('event', 'purchase', {
    transaction_id: transactionId,
    value,
    currency: 'ILS',
    ...(gclid && { gclid }),
    items: items.map(item => ({
      item_id: item.id,
      item_name: item.name,
      item_category: item.category,
      price: item.price,
      quantity: item.quantity,
    })),
  })
  // Push explicit dataLayer event for GTM triggers
  pushDataLayerEvent('purchase_complete', {
    transaction_id: transactionId,
    value,
    currency: 'ILS',
    ...(gclid && { gclid }),
    items_count: items.reduce((sum, i) => sum + i.quantity, 0),
  })
}

/** Push a custom event to dataLayer for GTM/Zapier consumption */
function pushDataLayerEvent(event: string, data: Record<string, any>) {
  if (typeof window === 'undefined') return
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({ event, ...data })
}

export function sendMetaLeadEvent() {
  if (typeof window !== 'undefined' && window.fbq) {
    window.fbq('track', 'Lead')
  }
}

export function sendMetaPurchaseEvent(value = 1.0, orderId?: string) {
  if (typeof window !== 'undefined' && window.fbq) {
    window.fbq(
      'track',
      'Purchase',
      {
        value,
        currency: 'ILS',
        ...(orderId && { order_id: orderId }),
      },
      // 4th fbq argument. The server sends the same event with the same
      // event_id (lib/meta-capi.ts: `purchase_<orderId>`), so Meta keeps one
      // Purchase instead of two. The browser event stays — Meta recommends
      // sending both, and the eventID is what makes that safe.
      ...(orderId ? [{ eventID: `purchase_${orderId}` }] : [])
    )
  }
}

export function trackWhatsAppClick(source: string) {
  if (typeof window === 'undefined') return
  sendGoogleAdsConversion()
  sendGenerateLeadEvent(`whatsapp_${source}`)
  gtagSafe('event', 'click_whatsapp', { source })
  window.fbq?.('track', 'Contact')
}

export function trackPhoneClick() {
  if (typeof window === 'undefined') return
  gtagSafe('event', 'click_phone')
  window.fbq?.('track', 'Contact')
}

/** Send lead data to Zapier/Make via server-side webhook */
export function sendLeadWebhook(data: {
  name: string
  phone: string
  email?: string
  message?: string
  source: string
  gclid?: string
}) {
  if (typeof window === 'undefined') return
  fetch('/api/lead-webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  }).catch(err => console.error('Lead webhook failed:', err))
}

// ── Meta click ids (TICKET-040) ─────────────────────────────────────────────
// Stored on the order next to gclid and sent to the Conversions API, so a paid
// order is reported even when the consent-gated Pixel never loaded.

/** Charset + length, and the `fb.<version>.<ms>.<id>` shape Meta specifies. */
function isValidFbId(value: string): boolean {
  return value.length <= 200 && /^[A-Za-z0-9._-]+$/.test(value) && /^fb\.\d+\.\d+\..+$/.test(value)
}

/** A fbclid is URL-safe base64-ish; the case is meaningful and is never changed. */
function isValidFbclid(value: string): boolean {
  return value.length > 0 && value.length <= 150 && /^[A-Za-z0-9._-]+$/.test(value)
}

function readCookie(name: string): string | undefined {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]+)`))
  if (!match) return undefined
  try {
    return decodeURIComponent(match[1]).trim()
  } catch {
    return match[1].trim()
  }
}

/**
 * Meta's `_fbp` browser id. ONLY from Meta's own cookie: it is a random value
 * the Pixel generates, so there is nothing to derive it from — inventing one
 * would send a value this browser never had. Absent is fine; the order is still
 * reported.
 */
export function getFbp(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const fromCookie = readCookie('_fbp')
    return fromCookie && isValidFbId(fromCookie) ? fromCookie : undefined
  } catch {
    return undefined
  }
}

/**
 * Meta's `_fbc` click id. Unlike fbp this one has a specified format
 * (`fb.1.<creationTime ms>.<fbclid>`), so when the Pixel never wrote the cookie
 * — which is the normal case here, because the Pixel is consent-gated — it can
 * be built from the fbclid URL parameter.
 *
 * Order: Meta's own cookie, then our persisted copy (first click wins), then
 * a value built from the URL on the spot.
 */
export function getFbc(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const metas = readCookie('_fbc')
    if (metas && isValidFbId(metas)) return metas

    const stored = localStorage.getItem('fbc')?.trim()
    if (stored && isValidFbId(stored)) return stored

    const ours = readCookie('fbc')
    if (ours && isValidFbId(ours)) return ours

    return buildFbc()
  } catch {
    return buildFbc()
  }
}

/** `fb.1.<now ms>.<fbclid>` from the URL parameter, or undefined. */
function buildFbc(): string | undefined {
  try {
    const fbclid = new URLSearchParams(window.location.search).get('fbclid')?.trim()
    return fbclid && isValidFbclid(fbclid) ? `fb.1.${Date.now()}.${fbclid}` : undefined
  } catch {
    return undefined
  }
}

/**
 * Persist the fbc on the landing page, the way the gclid is persisted, so it
 * survives navigation to the cart. The BUILT value is stored rather than the
 * bare fbclid, because the timestamp in it means "when the click was first
 * seen" — building it later at checkout would stamp the wrong time.
 *
 * First value wins: an existing value is never overwritten.
 */
export function captureFbclid(): void {
  if (typeof window === 'undefined') return
  try {
    const existing = localStorage.getItem('fbc')?.trim() || readCookie('fbc')
    if (existing && isValidFbId(existing)) return
    const fbc = buildFbc()
    if (!fbc) return
    try {
      localStorage.setItem('fbc', fbc)
    } catch {}
    document.cookie = `fbc=${fbc}; max-age=${90 * 24 * 60 * 60}; path=/; SameSite=Lax`
  } catch {}
}

/** Validate GCLID format — must be base64-like string, typically starts with EAI */
function isValidGclid(gclid: string): boolean {
  return gclid.length >= 30 && /^[A-Za-z0-9_-]+$/.test(gclid)
}

/** Get stored GCLID from localStorage, cookie, or URL — always returns clean trimmed value */
export function getGclid(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const fromStorage = localStorage.getItem('gclid')?.trim()
    if (fromStorage && isValidGclid(fromStorage)) return fromStorage

    const fromUrl = new URLSearchParams(window.location.search).get('gclid')?.trim()
    if (fromUrl && isValidGclid(fromUrl)) return fromUrl

    // Fallback: read from cookie (survives localStorage clearing)
    const match = document.cookie.match(/(?:^|; )gclid=([^;]+)/)
    if (match) {
      // Try decodeURIComponent for backwards compat, but also handle raw values
      let val: string
      try { val = decodeURIComponent(match[1]).trim() } catch { val = match[1].trim() }
      if (isValidGclid(val)) return val
    }
    return undefined
  } catch {
    const fromUrl = new URLSearchParams(window.location.search).get('gclid')?.trim()
    return fromUrl && isValidGclid(fromUrl) ? fromUrl : undefined
  }
}
