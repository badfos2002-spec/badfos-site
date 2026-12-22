// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { buildOrderEdit } from '@/lib/order-edit'
import { MAX_QUANTITY } from '@/lib/manual-order'

// TICKET-051 — the PURE core of editing a site order: sizes and print areas move,
// money does not. This suite is about the decision function alone (no Firestore,
// no auth, no network); the route's own invariants live in order-edit-api.test.ts.
//
// What it exists to stop:
//  * The money fields following the edit. `totalPrice = pricePerUnit ×
//    totalQuantity` and the admin card PRINTS that product (orders/page.tsx:1027),
//    so a totalQuantity that tracks the edit makes the card lie: 11 × ₪37 beside a
//    sum paid for 10. The physical count lives in `sizes` — which is already how
//    the only production consumer reads it (daily-orders.ts:170-171).
//  * A payload writing money or identity at all. The function rebuilds every item
//    from the STORED document and takes only sizes + explicit area operations, so
//    a hostile `pricePerUnit` has nowhere to land. The §4.3 case asserts the exact
//    key SET of each item, not just a few fields: "the money is unchanged" passes
//    trivially against a function that returns the stored items untouched, so the
//    same case also proves the sizes really moved.
//  * The stale-4x trap (§4.8). `upscales` is keyed `${itemIdx}_${areaId}`
//    (upscale-order.ts:260, 540), so a removed area leaves an orphan record and
//    re-adding the same areaId INHERITS it — the print zip would ship the old
//    design at 4x and nobody would see it. Every touched area yields its key for
//    deletion, replacements and fresh adds alike.
const BUCKET = 'badfos-test.appspot.com'

/** A canonical getDownloadURL-shaped URL on our own bucket — the only shape
 *  isOwnDesignUrl accepts (lib/manual-order.ts:225). */
const url = (file: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(`designs/order-1/${file}`)}?alt=media&token=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`

/** The admin's existing wording for a request the UI cannot produce. */
const BAD_REQUEST = 'בקשה לא תקינה — רעננו את הדף ונסו שוב'

const OLD_FRONT = url('front-old.png')
const NEW_FRONT = url('front-new.png')
const NEW_BACK = url('back-new.png')

/** A paid site order: 10 units at ₪37, one printed area, one upscale record. */
function storedOrder() {
  return {
    source: undefined,
    status: 'paid',
    items: [
      {
        productType: 'tshirt',
        fabricType: 'cotton',
        color: 'white',
        sizes: [
          { size: 'M', quantity: 6 },
          { size: 'L', quantity: 4 },
        ],
        designs: [
          { area: 'front_full', areaName: 'קידמי מלא', imageUrl: OLD_FRONT, fileName: 'front-old.png', enlarge: 2 },
        ],
        pricePerUnit: 37,
        totalQuantity: 10,
        totalPrice: 370,
      },
      {
        productType: 'tshirt',
        fabricType: 'oversized',
        color: 'black',
        sizes: [{ size: 'XL', quantity: 3 }],
        designs: [{ area: 'back', areaName: 'גב', imageUrl: url('b.png'), fileName: 'b.png' }],
        pricePerUnit: 47,
        totalQuantity: 3,
        totalPrice: 141,
      },
    ],
  }
}

const ok = (r: ReturnType<typeof buildOrderEdit>) => {
  if (!r.ok) throw new Error(`expected ok, got error: ${r.error}`)
  return r
}

describe('buildOrderEdit — what moves', () => {
  it('replaces the sizes of the named item and leaves every other item byte-identical', () => {
    const stored = storedOrder()
    const r = ok(buildOrderEdit(stored, { items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }] }, BUCKET))

    expect(r.items[0].sizes).toEqual([
      { size: 'M', quantity: 6 },
      { size: 'L', quantity: 5 },
    ])
    // The untouched item is not merely "equal-ish" — it is the stored value.
    expect(r.items[1]).toEqual(stored.items[1])
    expect(r.changed).toBe(true)
  })

  it('adds a print area with the catalog areaName, and the new area yields an upscale key', () => {
    const r = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 0, areas: [{ area: 'back', op: 'set', imageUrl: NEW_BACK, fileName: 'back-new.png' }] }],
    }, BUCKET))

    expect(r.items[0].designs).toHaveLength(2)
    expect(r.items[0].designs[1]).toEqual({
      area: 'back',
      areaName: 'גב', // from areaOptions, never from the payload
      imageUrl: NEW_BACK,
      fileName: 'back-new.png',
    })
    // A FRESH add yields its key too. Nothing of ours should be there to delete —
    // but if an orphan survives from any earlier path, this is what stops the
    // re-added area from inheriting it, which is the whole 4x defect.
    expect(r.upscaleKeysToDelete).toEqual(['0_back'])
  })

  it('replacing a file keeps enlarge and drops the stale upscale record', () => {
    const r = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 0, areas: [{ area: 'front_full', op: 'set', imageUrl: NEW_FRONT, fileName: 'front-new.png' }] }],
    }, BUCKET))

    expect(r.items[0].designs).toEqual([
      // enlarge:2 is the print enlargement the customer paid for. It is absent
      // from the payload by design (the editor does not touch it) and must
      // survive a file swap — writing it back as undefined would throw in
      // Firestore, and dropping it silently reprints the design at 100%.
      { area: 'front_full', areaName: 'קידמי מלא', imageUrl: NEW_FRONT, fileName: 'front-new.png', enlarge: 2 },
    ])
    expect(r.upscaleKeysToDelete).toEqual(['0_front_full'])
  })

  it('removes an area and drops its upscale record', () => {
    const r = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 0, areas: [{ area: 'front_full', op: 'remove' }] }],
    }, BUCKET))

    expect(r.items[0].designs).toEqual([])
    expect(r.upscaleKeysToDelete).toEqual(['0_front_full'])
  })

  it('keys the upscale deletions by the item index they belong to', () => {
    // Two items both carry `back`. Only item 1's record may go: a function that
    // keyed on the area alone would delete item 0's print file from the zip.
    const r = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 1, areas: [{ area: 'back', op: 'set', imageUrl: NEW_BACK, fileName: 'back-new.png' }] }],
    }, BUCKET))

    expect(r.upscaleKeysToDelete).toEqual(['1_back'])
  })

  it('reports no change for a payload asking for exactly what is stored, and a change for one unit more', () => {
    // Both verdicts in ONE case, deliberately. `changed: false` alone passes
    // against any function that always answers false — it is a claim about the
    // CONTENT of the answer with nothing asserting the question was asked. The
    // pair is the detector: the same function must say false here and true there.
    const noop = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 4 }] }],
    }, BUCKET))
    expect(noop.changed).toBe(false)
    expect(noop.upscaleKeysToDelete).toEqual([])

    // Re-ordered rows are the same garment: a naive JSON.stringify comparison
    // would call this an edit and stamp «נערכה» on an order nobody touched.
    const reordered = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 0, sizes: [{ size: 'L', quantity: 4 }, { size: 'M', quantity: 6 }] }],
    }, BUCKET))
    expect(reordered.changed).toBe(false)

    const moved = ok(buildOrderEdit(storedOrder(), {
      items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }],
    }, BUCKET))
    expect(moved.changed).toBe(true)
  })
})

describe('buildOrderEdit — the money does not move (§4.3)', () => {
  it('carries every money field byte-for-byte while the sizes change under them', () => {
    const stored = storedOrder()
    const r = ok(buildOrderEdit(stored, {
      items: [{ index: 0, sizes: [{ size: 'M', quantity: 6 }, { size: 'L', quantity: 5 }] }],
    }, BUCKET))

    // The edit really happened: 10 paid units, 11 to print.
    expect(r.items[0].sizes.reduce((n, s) => n + s.quantity, 0)).toBe(11)
    // And the money still says 10 — including totalQuantity, which is a MONEY
    // field here (totalPrice = pricePerUnit × totalQuantity, printed as a
    // product on the card). The physical count lives in `sizes`.
    expect(r.items[0].pricePerUnit).toBe(37)
    expect(r.items[0].totalQuantity).toBe(10)
    expect(r.items[0].totalPrice).toBe(370)
  })

  it('ignores money and identity fields arriving in the payload', () => {
    const stored = storedOrder()
    const r = ok(buildOrderEdit(stored, {
      // Everything a hostile or stale client could send.
      total: 1,
      subtotal: 1,
      discount: 99,
      couponCode: 'FREE',
      paymentSum: 1,
      items: [{
        index: 0,
        sizes: [{ size: 'M', quantity: 1 }],
        pricePerUnit: 1,
        totalQuantity: 999,
        totalPrice: 1,
        productType: 'cap',
        fabricType: 'mesh',
        color: 'red',
        designs: [{ area: 'back', areaName: 'גב', imageUrl: NEW_BACK, fileName: 'x.png' }],
      }],
    }, BUCKET))

    // The exact key set, so a field smuggled in by a future payload shape shows
    // up here as a failure instead of landing in Firestore unnoticed.
    expect(Object.keys(r.items[0]).sort()).toEqual(
      ['color', 'designs', 'fabricType', 'pricePerUnit', 'productType', 'sizes', 'totalPrice', 'totalQuantity'].sort()
    )
    expect(r.items[0]).toEqual({
      ...stored.items[0],
      sizes: [{ size: 'M', quantity: 1 }], // the ONE thing the payload may move
    })
    // `designs` in the payload is not an operation list — it is ignored outright.
    expect(r.items[0].designs).toEqual(stored.items[0].designs)
  })
})

describe('buildOrderEdit — validation', () => {
  const edit = (payload: unknown, bucket: string | undefined = BUCKET) => buildOrderEdit(storedOrder(), payload, bucket)
  const err = (payload: unknown, bucket?: string) => {
    const r = edit(payload, bucket)
    if (r.ok) throw new Error('expected a rejection, got ok')
    return r.error
  }

  it('rejects a size the fabric does not have, naming it', () => {
    // Item 1 is oversized — S..XXL only, no XS (lib/constants.ts cuts).
    expect(err({ items: [{ index: 1, sizes: [{ size: 'XS', quantity: 2 }] }] }))
      .toBe('שורה 2: מידה XS לא קיימת למוצר/סוג/צבע הזה')
  })

  it('rejects the same size twice', () => {
    expect(err({ items: [{ index: 0, sizes: [{ size: 'M', quantity: 1 }, { size: 'M', quantity: 2 }] }] }))
      .toBe('שורה 1: מידה M מופיעה פעמיים')
  })

  it('rejects a non-integer, negative or over-cap quantity', () => {
    expect(err({ items: [{ index: 0, sizes: [{ size: 'M', quantity: 1.5 }] }] }))
      .toBe(`שורה 1: כמות לא תקינה במידה M (1 עד ${MAX_QUANTITY})`)
    expect(err({ items: [{ index: 0, sizes: [{ size: 'M', quantity: -1 }] }] }))
      .toBe(`שורה 1: כמות לא תקינה במידה M (1 עד ${MAX_QUANTITY})`)
    expect(err({ items: [{ index: 0, sizes: [{ size: 'M', quantity: MAX_QUANTITY + 1 }] }] }))
      .toBe(`שורה 1: כמות לא תקינה במידה M (1 עד ${MAX_QUANTITY})`)
  })

  it('rejects an item left with zero units', () => {
    // A zero is how the editor spells "none of this size", as in the manual form.
    expect(err({ items: [{ index: 0, sizes: [{ size: 'M', quantity: 0 }, { size: 'L', quantity: 0 }] }] }))
      .toBe('שורה 1: הזינו כמות לפחות במידה אחת')
  })

  it('rejects an area the product does not have', () => {
    expect(err({ items: [{ index: 0, areas: [{ area: 'brim', op: 'set', imageUrl: NEW_BACK, fileName: 'x.png' }] }] }))
      .toBe('שורה 1: אזור הדפסה לא חוקי למוצר הזה')
  })

  it('rejects two operations on one area', () => {
    expect(err({ items: [{ index: 0, areas: [
      { area: 'back', op: 'set', imageUrl: NEW_BACK, fileName: 'x.png' },
      { area: 'back', op: 'remove' },
    ] }] })).toBe('שורה 1: שני עיצובים לאותו אזור')
  })

  it('rejects removing an area the item does not print', () => {
    expect(err({ items: [{ index: 0, areas: [{ area: 'back', op: 'remove' }] }] })).toBe(BAD_REQUEST)
  })

  describe('design files', () => {
    it('rejects blob:, data: and a foreign bucket — and accepts ours in the SAME setup', () => {
      // The positive control is the point: isOwnDesignUrl returns false for
      // EVERYTHING when the bucket is unset, so each rejection below would pass
      // against a function that accepts nothing at all.
      const good = ok(buildOrderEdit(storedOrder(), {
        items: [{ index: 0, areas: [{ area: 'back', op: 'set', imageUrl: NEW_BACK, fileName: 'ok.png' }] }],
      }, BUCKET))
      expect(good.items[0].designs[1].imageUrl).toBe(NEW_BACK)

      const bad = 'שורה 1: קובץ העיצוב לא הועלה כראוי — העלו שוב'
      for (const bogus of [
        'blob:https://badfos.co.il/9f8e7d6c',
        'data:image/png;base64,iVBORw0KGgo=',
        'http://firebasestorage.googleapis.com/v0/b/x/o/designs%2Forder-1%2Fa.png?alt=media',
        url('a.png').replace(BUCKET, 'someone-else.appspot.com'),
      ]) {
        expect(err({ items: [{ index: 0, areas: [{ area: 'back', op: 'set', imageUrl: bogus, fileName: 'x.png' }] }] }))
          .toBe(bad)
      }
    })

    it('rejects a design file when the bucket is not configured', () => {
      // Called directly, NOT through err(): an optional parameter cannot carry
      // "explicitly undefined" past a default, so err(payload, undefined) ran
      // with the real bucket and the case passed while testing nothing.
      const r = buildOrderEdit(
        storedOrder(),
        { items: [{ index: 0, areas: [{ area: 'back', op: 'set', imageUrl: NEW_BACK, fileName: 'x.png' }] }] },
        undefined,
      )
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toBe('שורה 1: קובץ העיצוב לא הועלה כראוי — העלו שוב')
    })
  })

  // Shapes the editor cannot produce get the admin's existing wording for a
  // malformed request (manual-order/route.ts:48, :100) rather than a new string
  // invented per case — R35, and the same thing the admin already reads.
  it('rejects an item index that is not in the order', () => {
    expect(err({ items: [{ index: 2, sizes: [{ size: 'M', quantity: 1 }] }] })).toBe(BAD_REQUEST)
    expect(err({ items: [{ index: -1, sizes: [{ size: 'M', quantity: 1 }] }] })).toBe(BAD_REQUEST)
    expect(err({ items: [{ index: 1.5, sizes: [{ size: 'M', quantity: 1 }] }] })).toBe(BAD_REQUEST)
  })

  it('rejects the same item twice in one payload', () => {
    expect(err({ items: [{ index: 0, sizes: [{ size: 'M', quantity: 1 }] }, { index: 0, sizes: [{ size: 'L', quantity: 1 }] }] }))
      .toBe(BAD_REQUEST)
  })

  it('rejects a payload with nothing to do', () => {
    expect(err({ items: [] })).toBe(BAD_REQUEST)
    expect(err({})).toBe(BAD_REQUEST)
    expect(err(null)).toBe(BAD_REQUEST)
  })

  // Lead's decision: only what CHANGED is validated against today's catalog.
  // Blanket validation would make an old order uneditable — the exact opposite
  // of the request. A size or area the item already carries is grandfathered.
  describe('an order that predates a catalog cut stays editable', () => {
    /** Oversized lost XS/3XL/4XL; this order was paid when 3XL was still sold. */
    const legacy = () => ({
      status: 'paid',
      items: [{
        productType: 'tshirt',
        fabricType: 'oversized',
        color: 'black',
        sizes: [{ size: 'XL', quantity: 2 }, { size: '3XL', quantity: 1 }],
        designs: [{ area: 'back', areaName: 'גב', imageUrl: url('b.png'), fileName: 'b.png' }],
        pricePerUnit: 47,
        totalQuantity: 3,
        totalPrice: 141,
      }],
    })

    it('edits another size while the no-longer-sold one rides along', () => {
      const r = buildOrderEdit(legacy(), {
        items: [{ index: 0, sizes: [{ size: 'XL', quantity: 5 }, { size: '3XL', quantity: 1 }] }],
      }, BUCKET)
      if (!r.ok) throw new Error(`a legacy size made the order uneditable: ${r.error}`)
      expect(r.items[0].sizes).toEqual([{ size: 'XL', quantity: 5 }, { size: '3XL', quantity: 1 }])
    })

    it('lets the no-longer-sold size change quantity, and lets it be dropped', () => {
      const changed = buildOrderEdit(legacy(), {
        items: [{ index: 0, sizes: [{ size: 'XL', quantity: 2 }, { size: '3XL', quantity: 4 }] }],
      }, BUCKET)
      if (!changed.ok) throw new Error(`a stored size could not change quantity: ${changed.error}`)
      expect(changed.items[0].sizes).toEqual([{ size: 'XL', quantity: 2 }, { size: '3XL', quantity: 4 }])

      const dropped = ok(buildOrderEdit(legacy(), { items: [{ index: 0, sizes: [{ size: 'XL', quantity: 2 }] }] }, BUCKET))
      expect(dropped.items[0].sizes).toEqual([{ size: 'XL', quantity: 2 }])
    })

    it('still refuses to ADD a size the fabric no longer has', () => {
      // The grandfather clause is not a hole: 4XL was never on this order, so it
      // is judged by today's catalog like any other new size.
      const r = buildOrderEdit(legacy(), {
        items: [{ index: 0, sizes: [{ size: 'XL', quantity: 2 }, { size: '4XL', quantity: 1 }] }],
      }, BUCKET)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toBe('שורה 1: מידה 4XL לא קיימת למוצר/סוג/צבע הזה')
    })
  })

  it('refuses a manual order — that path prices itself and has its own route', () => {
    const manual = { ...storedOrder(), source: 'manual' }
    const r = buildOrderEdit(manual, { items: [{ index: 0, sizes: [{ size: 'M', quantity: 1 }] }] }, BUCKET)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toBe('אפשר לערוך כאן רק הזמנות אתר')
  })
})
