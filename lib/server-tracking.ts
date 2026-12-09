/**
 * Server-side conversion tracking for Google Analytics 4 (Measurement Protocol).
 *
 * Used as a backup when the client-side (browser) tracking doesn't fire
 * (e.g., customer closes browser before returning to success page).
 *
 * Meta is NOT here. It used to be, with its own sendMetaPurchase on Graph v18.0,
 * no dedupe and no timeout, and it never fired because its env var was never
 * set. It now has exactly ONE sender — lib/meta-capi.ts, claimed once per order
 * by lib/meta-purchase.ts — so a purchase can never be reported to Meta twice.
 * Do not add a Meta call back into this file (TICKET-040).
 *
 * Required env vars:
 *   GA4_API_SECRET          — from GA4 Admin → Data Streams → Measurement Protocol API secrets
 *   NEXT_PUBLIC_GA_MEASUREMENT_ID — e.g. G-4P6F1YWVN5
 */

const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || 'G-4P6F1YWVN5'
const GA_API_SECRET = process.env.GA4_API_SECRET

interface PurchaseData {
  orderId: string
  total: number
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  items?: Array<{ productType: string; totalQuantity: number; pricePerUnit: number }>
}

/**
 * Send purchase event to GA4 via Measurement Protocol (server-side).
 * Docs: https://developers.google.com/analytics/devguides/collection/protocol/ga4
 */
async function sendGA4Purchase(data: PurchaseData): Promise<void> {
  if (!GA_API_SECRET) {
    console.log('Server tracking: GA4_API_SECRET not set, skipping GA4 purchase event')
    return
  }

  const url = `https://www.google-analytics.com/mp/collect?measurement_id=${GA_MEASUREMENT_ID}&api_secret=${GA_API_SECRET}`

  const payload = {
    client_id: `server.${data.orderId}`,
    events: [
      {
        name: 'purchase',
        params: {
          transaction_id: data.orderId,
          value: data.total,
          currency: 'ILS',
          items: (data.items || []).map((item) => ({
            item_id: item.productType,
            item_name: item.productType,
            quantity: item.totalQuantity,
            price: item.pricePerUnit,
          })),
        },
      },
    ],
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    console.error('Server tracking: GA4 purchase failed, status:', res.status)
  } else {
    console.log(`Server tracking: GA4 purchase sent for order ${data.orderId}`)
  }
}

/**
 * Send all server-side purchase conversions.
 * Call this from /api/payment/confirm after updating order to 'paid'.
 * Non-blocking — errors are logged but don't affect the response.
 * GA4 only; the Meta Purchase goes through lib/meta-purchase.ts.
 */
export async function sendServerConversions(data: PurchaseData): Promise<void> {
  await Promise.allSettled([sendGA4Purchase(data)])
}
