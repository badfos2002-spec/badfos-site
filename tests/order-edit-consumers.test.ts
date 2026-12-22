// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { aggregateDaily, type SiteOrderLike } from '@/lib/daily-orders'
import { buildOrderEdit } from '@/lib/order-edit'

// TICKET-051 §4.6 + §4.7 — who reads the quantity, and which quantity they get.
//
// The split this ticket rests on:
//   * `totalQuantity` is a MONEY field. `totalPrice = pricePerUnit ×
//     totalQuantity`, and the admin card prints that product
//     (orders/page.tsx:1027). Frozen at what was paid.
//   * `sizes` is the PRODUCTION truth, and the daily production summary already
//     sums it (daily-orders.ts:170-171), so it follows an edit by itself.
//
// A reader that multiplies a price by an EDITED quantity would be a defect. The
// guard below pins every production file that mentions `totalQuantity` so a new
// one cannot appear unclassified, and the behavioural cases below prove the
// production summary really moves while the order's money does not.

const ROOT = join(__dirname, '..')
const SCANNED = ['app', 'lib', 'components', 'hooks']

/**
 * Comments out, code only. Without this the scan matches prose: this ticket's
 * own files explain the money freeze in their doc comments and would be listed
 * as readers of a field their code never names — and `totalPrice = pricePerUnit
 * × totalQuantity`, written in a comment to explain WHY it is frozen, would
 * read as an assignment.
 *
 * Only block comments and whole-line `//` are removed, never a trailing `//`:
 * cutting from a `//` inside a string would also cut `https://…` and silently
 * drop whatever followed it on that line.
 */
const stripComments = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter(l => !l.trimStart().startsWith('//'))
    .join('\n')

/** Every source file under SCANNED whose CODE mentions totalQuantity, repo-relative. */
function filesMentioningTotalQuantity(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = `${dir}/${name}`
      if (name === 'node_modules' || name.startsWith('.')) continue
      if (statSync(join(ROOT, rel)).isDirectory()) {
        walk(rel)
        continue
      }
      if (!/\.(ts|tsx)$/.test(name)) continue
      if (stripComments(readFileSync(join(ROOT, rel), 'utf8')).includes('totalQuantity')) out.push(rel)
    }
  }
  SCANNED.forEach(walk)
  return out.sort()
}

/**
 * The classification §4.6 asks for. The question that sorts a reader is not
 * "money or production" in the abstract but **can it run after an edit** — an
 * email sent once at checkout is a historical record, not a live consumer.
 *
 *   money     — reads the quantity that was PAID. Correct to stay frozen.
 *   checkout  — runs before the order document exists (cart, designer, pricing,
 *               payment verification). Unreachable after an edit.
 *   once      — sent once at payment and never re-sent. design_mockup is
 *               claimOnce'd and /api/send-email refuses the type outright.
 *   payload   — validates an INCOMING payload, not our stored document.
 *   type      — a type or constant declaration, no reader at all.
 */
const CLASSIFIED: Record<string, 'money' | 'checkout' | 'once' | 'payload' | 'type'> = {
  'app/admin/orders/page.tsx': 'money',
  'app/payment/success/page.tsx': 'checkout',
  'app/designer/baby/page.tsx': 'checkout',
  'app/designer/sweatshirt/page.tsx': 'checkout',
  'app/api/order-sync/route.ts': 'payload',
  'components/cart/CartItem.tsx': 'checkout',
  'components/cart/CartPage.tsx': 'checkout',
  'components/cart/OrderSummary.tsx': 'checkout',
  'components/cart/ShippingForm.tsx': 'checkout',
  'components/designer/PriceSummary.tsx': 'checkout',
  'components/designer/SizeQuantityStep.tsx': 'checkout',
  'hooks/useCart.ts': 'checkout',
  'lib/constants.ts': 'checkout',
  'lib/manual-order.ts': 'checkout',
  'lib/order-sanitize.ts': 'checkout',
  'lib/payment-verify.ts': 'checkout',
  'lib/pricing.ts': 'checkout',
  'lib/server-tracking.ts': 'once',
  'lib/telegram.ts': 'once',
  'lib/order-emails.ts': 'once',
  'lib/email-templates/design-mockup.tsx': 'once',
  'lib/email-templates/order-confirmation.tsx': 'once',
  'lib/types.ts': 'type',
}

describe('§4.6 — every reader of totalQuantity is classified', () => {
  it('no unclassified reader exists anywhere under app/ lib/ components/ hooks/', () => {
    // A new file that reads the money quantity turns this red and forces the
    // question "money or production?" to be answered before it ships.
    expect(filesMentioningTotalQuantity()).toEqual(Object.keys(CLASSIFIED).sort())
  })

  it('the only reader that can run after an edit and show a quantity is the admin card, and it shows the PAID one', () => {
    const live = Object.entries(CLASSIFIED).filter(([, kind]) => kind === 'money')
    expect(live.map(([file]) => file)).toEqual(['app/admin/orders/page.tsx'])

    const src = readFileSync(join(ROOT, 'app/admin/orders/page.tsx'), 'utf8')
    // The money line really is a product of price and quantity — which is why
    // the quantity must not follow the edit: 11 × ₪37 beside a sum paid for 10.
    const moneyLine = src.split('\n').find(l => l.includes('item.totalQuantity') && l.includes('pricePerUnit'))
    expect(moneyLine).toBeDefined()
  })

  it('the production consumer reads sizes and never totalQuantity', () => {
    // This is the whole load-bearing claim of §3ב, asserted at the source: if
    // daily-orders ever starts reading totalQuantity, production silently goes
    // back to printing what was PAID instead of what was edited.
    const src = stripComments(readFileSync(join(ROOT, 'lib/daily-orders.ts'), 'utf8'))
    expect(src).not.toContain('totalQuantity')
    expect(src).toContain('item.sizes')
  })

  it('the editor itself never names a money field', () => {
    // order-edit preserves the money by spreading the STORED item, not by
    // copying named fields — so it cannot be taught to write one by accident.
    const code = stripComments(readFileSync(join(ROOT, 'lib/order-edit.ts'), 'utf8'))
    for (const field of ['totalQuantity', 'totalPrice', 'pricePerUnit', 'subtotal', 'paymentSum']) {
      expect(code).not.toMatch(new RegExp(`${field}\\s*[:=]`))
    }
    // The control: the RAW file does contain what reads as an assignment —
    // `totalPrice =` appears in the doc comment explaining why it is frozen.
    // Without this line, a stripComments that returned an empty string would
    // leave every assertion above green by luck.
    expect(readFileSync(join(ROOT, 'lib/order-edit.ts'), 'utf8')).toMatch(/totalPrice\s*=/)
  })
})

describe('§4.7 — the daily production summary follows the edit', () => {
  const BUCKET = 'badfos-test.appspot.com'

  const paidOrder = () => ({
    status: 'paid',
    items: [{
      productType: 'tshirt',
      fabricType: 'cotton',
      color: 'white',
      sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }],
      designs: [],
      pricePerUnit: 37,
      totalQuantity: 10,
      totalPrice: 370,
    }],
  })

  const unitsFor = (order: SiteOrderLike) => aggregateDaily([order], []).total
  const sizeRow = (order: SiteOrderLike, size: string) =>
    aggregateDaily([order], []).groups[0].sizes.find(s => s.size === size)?.quantity

  it('counts one more unit after the edit, per size, without the order being re-saved anywhere else', () => {
    const before = paidOrder()
    expect(unitsFor(before)).toBe(10)
    expect(sizeRow(before, 'L')).toBe(4)

    const edited = buildOrderEdit(before, {
      items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }],
    }, BUCKET)
    if (!edited.ok) throw new Error(edited.error)
    const after = { ...before, items: edited.items } as unknown as SiteOrderLike

    // The summary moved because it sums `sizes` — no change was needed in it.
    expect(unitsFor(after)).toBe(11)
    expect(sizeRow(after, 'L')).toBe(5)
    // And the item's money did not move with it.
    expect((edited.items[0] as { totalQuantity: number }).totalQuantity).toBe(10)
    expect((edited.items[0] as { totalPrice: number }).totalPrice).toBe(370)
  })

  it('a removed size leaves the production summary, and the money still says ten', () => {
    const before = paidOrder()
    const edited = buildOrderEdit(before, { items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }] }] }, BUCKET)
    if (!edited.ok) throw new Error(edited.error)
    const after = { ...before, items: edited.items } as unknown as SiteOrderLike

    expect(unitsFor(after)).toBe(6)
    expect(sizeRow(after, 'L')).toBeUndefined()
    expect((edited.items[0] as { totalQuantity: number }).totalQuantity).toBe(10)
  })

  it('the summary carries no money field for an edit to corrupt', () => {
    // §4.7 asks that "the sums in it do not move". Stated as measured: there
    // are no money sums in it to move — `total`/`site`/`manual` are UNIT counts
    // and SiteOrderLike carries no money at all, so the daily page shows none.
    // Asserting "the money did not change" here would be an assertion about a
    // field that does not exist. The money claim is enforced where the money
    // lives: on the order document, in order-edit-api.test.ts.
    const summary = aggregateDaily([paidOrder()], [])
    expect(Object.keys(summary).sort()).toEqual(
      ['groups', 'manual', 'manualOrders', 'site', 'siteOrders', 'total', 'voice', 'voiceOrders'].sort()
    )
    // `total` is a count of garments, and it equals the units, not the shekels.
    expect(summary.total).toBe(10)
  })
})
