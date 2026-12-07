import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import OrderItem3DViewer from '@/components/admin/OrderItem3DViewer'
import { VARIANTS, angleForArea } from '@/components/designer/three/placements'
import type { ShirtVariant } from '@/components/designer/three/placements'
import type { DesignArea, DesignAreaType, OrderItem, ProductType } from '@/lib/types'

// TICKET-006: the live viewer inside an admin order card. The WebGL stage is
// mocked away — what is tested here is the control surface around it: one
// button per angle, the angle actually handed to the stage, and a PNG that
// lands on the admin's own device and NOWHERE else (no Storage, no Firestore,
// no network at all).

const stage = vi.hoisted(() => ({
  props: [] as Record<string, unknown>[],
  throws: false,
}))

vi.mock('@/components/designer/three/Preview3DStage', () => ({
  default: (props: Record<string, unknown>) => {
    stage.props.push(props)
    // How "no WebGL" arrives in real life: the Canvas throws on mount and
    // ThreeErrorBoundary catches it.
    if (stage.throws) throw new Error('WebGL context could not be created')
    return <canvas data-testid="stage-canvas" />
  },
}))

// Only the pixel-waiting capture is mocked (it needs a real GL canvas);
// `saveBlobAs` — the part that decides HOW the file reaches the admin — stays
// real, because that is what these tests are about.
const snap = vi.hoisted(() => ({ capture: vi.fn() }))
vi.mock('@/lib/order-snapshot', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/order-snapshot')>()),
  captureStagePng: snap.capture,
}))

const STORAGE = 'https://firebasestorage.googleapis.com/v0/b/badfos-test.firebasestorage.app/o'
const OBJECT_URL = 'blob:http://localhost:3109/stub-object-url'

function design(area: DesignAreaType): DesignArea {
  return {
    area,
    areaName: area,
    imageUrl: `${STORAGE}/designs%2F${area}.png?alt=media&token=abc123`,
    fileName: `${area}.png`,
  }
}

function item(designs: DesignArea[], over: Partial<OrderItem> = {}): OrderItem {
  return {
    productType: 'tshirt',
    fabricType: 'cotton',
    color: 'black',
    sizes: [{ size: 'L', quantity: 3 }],
    designs,
    pricePerUnit: 47,
    totalQuantity: 3,
    totalPrice: 141,
    ...over,
  }
}

const PNG = () => new Blob(['pretend-png-bytes'], { type: 'image/png' })

let clickedAnchors: HTMLAnchorElement[]
let anchorClick: ReturnType<typeof vi.spyOn>
let openSpy: ReturnType<typeof vi.spyOn>
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  stage.props.length = 0
  stage.throws = false
  snap.capture.mockReset()
  snap.capture.mockResolvedValue(PNG())

  // jsdom implements neither of these.
  ;(URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => OBJECT_URL)
  ;(URL as unknown as Record<string, unknown>).revokeObjectURL = vi.fn()

  clickedAnchors = []
  anchorClick = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function mockClick(this: HTMLAnchorElement) {
      clickedAnchors.push(this)
    })
  openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
  // tests/setup.ts already makes fetch throw; the spy is here so the "never
  // talks to the network" assertion can be made directly.
  fetchSpy = vi.spyOn(globalThis, 'fetch')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const lastStageProps = () => stage.props[stage.props.length - 1]

/** The angle row, in the order the producer reads it. «קדימה» always exists. */
const angleLabels = () => {
  const row = screen.getByRole('button', { name: 'קדימה' }).parentElement as HTMLElement
  return [...row.querySelectorAll('button')].map(b => b.textContent?.trim())
}

/** A design served from our own origin — no proxy rewrite, so the url the
 *  stage receives is exactly the one the order carries. */
function localDesign(area: string): DesignArea {
  return {
    area,
    areaName: area,
    imageUrl: `/designs/${area}.png`,
    fileName: `${area}.png`,
  } as DesignArea
}

describe('OrderItem3DViewer — the angle buttons', () => {
  it('renders one button per angle the item has, and only those', () => {
    render(
      <OrderItem3DViewer
        item={item([design('front_full'), design('shoulder_right')])}
        orderNumber={1592}
        index={0}
      />
    )

    expect(screen.getByRole('button', { name: 'קדימה' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'גב' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'כתף ימין' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'כתף שמאל' })).toBeNull()
  })

  it('opens facing the front, and marks that button as the selected one', () => {
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    expect(lastStageProps().focusAngle).toBe(0)
    expect(screen.getByRole('button', { name: 'קדימה' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'גב' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('pressing גב turns the stage to π', () => {
    render(<OrderItem3DViewer item={item([design('back')])} orderNumber={1592} index={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'גב' }))

    expect(lastStageProps().focusAngle).toBe(Math.PI)
    expect(screen.getByRole('button', { name: 'גב' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('pressing כתף ימין turns the stage to angleForArea — the sign is never re-derived here', () => {
    render(
      <OrderItem3DViewer item={item([design('shoulder_right')])} orderNumber={1592} index={0} />
    )

    fireEvent.click(screen.getByRole('button', { name: 'כתף ימין' }))

    expect(lastStageProps().focusAngle).toBe(angleForArea('tshirt', 'shoulder_right'))
  })

  it('pressing the selected button again still sends the stage a fresh angle', () => {
    // The producer spins the shirt by hand and then taps "קדימה" to get back.
    // Same orientation, different number (coterminal) — otherwise the prop
    // never changes and the press does nothing.
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    const front = screen.getByRole('button', { name: 'קדימה' })
    fireEvent.click(front)
    const first = lastStageProps().focusAngle as number
    fireEvent.click(front)
    const second = lastStageProps().focusAngle as number

    expect(second).not.toBe(first)
    expect(Math.abs(second - first) % (Math.PI * 2)).toBeCloseTo(0, 10)
  })

  it('hands the stage the item colour, model and proxied designs', () => {
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    const props = lastStageProps()
    expect(props.variant).toBe('tshirt')
    expect(props.modelUrl).toBe('/models/tshirt-web.glb')
    expect(props.colorHex).toBe('#000000')
    const designs = props.designs as { url: string }[]
    expect(designs).toHaveLength(1)
    expect(designs[0].url.startsWith('/api/design-proxy?url=')).toBe(true)
  })
})

describe('OrderItem3DViewer — שמור תמונה', () => {
  it('captures the rendered stage and downloads it with the exact Hebrew name', async () => {
    render(<OrderItem3DViewer item={item([design('back')])} orderNumber={1592} index={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'גב' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמור תמונה' }))

    await waitFor(() => expect(snap.capture).toHaveBeenCalledTimes(1))
    // The capture is handed the element that holds the canvas — the frame, not
    // a timeout, is what it waits on.
    expect(snap.capture.mock.calls[0][0]).toContainElement(screen.getByTestId('stage-canvas'))

    await waitFor(() => expect(clickedAnchors).toHaveLength(1))
    expect(clickedAnchors[0].getAttribute('download')).toBe('הזמנה-1592-פריט-1-גב.png')
    expect(clickedAnchors[0].getAttribute('href')).toBe(OBJECT_URL)
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('names the file after the item index + 1 and the angle on screen', async () => {
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1600} index={2} />)

    fireEvent.click(screen.getByRole('button', { name: 'שמור תמונה' }))

    await waitFor(() => expect(clickedAnchors).toHaveLength(1))
    expect(clickedAnchors[0].getAttribute('download')).toBe('הזמנה-1600-פריט-3-קדימה.png')
  })

  it('cannot be fired twice into two captures while the first is still running', async () => {
    let finish: (b: Blob | null) => void = () => {}
    snap.capture.mockImplementation(() => new Promise(res => { finish = res }))
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    const save = screen.getByRole('button', { name: 'שמור תמונה' })
    fireEvent.click(save)
    await waitFor(() => expect(save).toBeDisabled())
    fireEvent.click(save)

    expect(snap.capture).toHaveBeenCalledTimes(1)
    await act(async () => { finish(PNG()) })
    expect(save).not.toBeDisabled()
  })

  it('iOS Safari / blocked download: falls back to opening the image in a new tab', async () => {
    anchorClick.mockImplementation(() => { throw new Error('download blocked') })
    const tab = {} as Window
    openSpy.mockReturnValue(tab)
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'שמור תמונה' }))

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    expect(openSpy.mock.calls[0][0]).toBe(OBJECT_URL)
  })

  it('even the new tab blocked (popup blocker): the image is offered as a link, never silently lost', async () => {
    anchorClick.mockImplementation(() => { throw new Error('download blocked') })
    openSpy.mockReturnValue(null)
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'שמור תמונה' }))

    const link = await screen.findByRole('link', { name: 'פתח את התמונה' })
    expect(link).toHaveAttribute('href', OBJECT_URL)
    expect(link).toHaveAttribute('download', 'הזמנה-1592-פריט-1-קדימה.png')
  })

  it('a blank / failed capture says so in Hebrew instead of downloading nothing', async () => {
    snap.capture.mockResolvedValue(null)
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    fireEvent.click(screen.getByRole('button', { name: 'שמור תמונה' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('שמירת התמונה נכשלה, נסו שוב')
    expect(clickedAnchors).toHaveLength(0)
  })
})

describe('OrderItem3DViewer — no WebGL, and no network', () => {
  it('a stage that cannot start shows a plain Hebrew message instead of crashing', () => {
    stage.throws = true
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    // React re-dispatches a boundary-caught error as a window error event; left
    // alone, jsdom prints the (expected) stack and the run stops being pristine.
    const swallow = (e: ErrorEvent) => e.preventDefault()
    window.addEventListener('error', swallow)

    expect(() =>
      render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)
    ).not.toThrow()

    expect(screen.getByText('התצוגה התלת-ממדית אינה נתמכת בדפדפן הזה')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'שמור תמונה' })).toBeNull()
    window.removeEventListener('error', swallow)
    errors.mockRestore()
  })

  it('rendering, turning and saving never touch the network — zero storage cost', async () => {
    render(
      <OrderItem3DViewer
        item={item([design('front_full'), design('shoulder_left')])}
        orderNumber={1592}
        index={0}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'כתף שמאל' }))
    fireEvent.click(screen.getByRole('button', { name: 'שמור תמונה' }))
    await waitFor(() => expect(clickedAnchors).toHaveLength(1))

    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('OrderItem3DViewer — phone first', () => {
  it('the stage is square and full width on a phone, wider on desktop', () => {
    render(<OrderItem3DViewer item={item([design('front_full')])} orderNumber={1592} index={0} />)

    const box = screen.getByTestId('stage-canvas').parentElement as HTMLElement
    expect(box.className).toMatch(/\bw-full\b/)
    expect(box.className).toMatch(/\baspect-square\b/)
    expect(box.className).toMatch(/sm:aspect-/)
  })

  it('שמור תמונה does not ride the scrolling angle row off the side of a 390 px phone', () => {
    // Seen at 390: four angles fill the row, so a save button inside it sits
    // past the right edge and the producer never finds it.
    render(
      <OrderItem3DViewer
        item={item([design('front_full'), design('shoulder_right'), design('shoulder_left')])}
        orderNumber={1592}
        index={0}
      />
    )

    const row = screen.getByRole('button', { name: 'קדימה' }).parentElement as HTMLElement
    expect(row.className).toMatch(/overflow-x-auto/)
    expect(row).not.toContainElement(screen.getByRole('button', { name: 'שמור תמונה' }))
  })

  it('every control is a 44 px touch target', () => {
    render(
      <OrderItem3DViewer
        item={item([design('front_full'), design('shoulder_right')])}
        orderNumber={1592}
        index={0}
      />
    )

    for (const name of ['קדימה', 'גב', 'כתף ימין', 'שמור תמונה']) {
      expect(screen.getByRole('button', { name }).className).toMatch(/min-h-\[44px\]/)
    }
  })
})

// TICKET-039 — the viewer is no longer shirts-only. One row per product /
// sub-type a real order can carry, carrying EVERY area that product's own
// designer offers (the ids come from `*_DESIGN_AREAS` + the designer filters,
// see tests/admin-3d-all-products.test.ts), with one local design image each.
//
// Two things are asserted per row, and they are the two ways this could be
// silently wrong:
//   - the stage gets every design back, on the variant whose placement table
//     actually has that area — `Tshirt3DModel` drops a decal whose area is
//     missing from `VARIANTS[variant].areas` with no error at all;
//   - the angle row says what the garment really has. «גב» on a cap or a buff
//     is a lie: both buttons would turn the model to 0.
const SHIRT_ANGLES = ['קדימה', 'גב', 'כתף ימין', 'כתף שמאל']

const PRODUCT_ROWS: readonly {
  label: string
  productType: ProductType
  fabricType?: string
  variant: ShirtVariant
  modelUrl: string
  areas: string[]
  angles: string[]
}[] = [
  {
    label: 'חולצת כותנה',
    productType: 'tshirt',
    fabricType: 'cotton',
    variant: 'tshirt',
    modelUrl: '/models/tshirt-web.glb',
    areas: ['front_full', 'back', 'chest_logo', 'chest_logo_right', 'chest_logo_center', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'פולו',
    productType: 'tshirt',
    fabricType: 'polo',
    variant: 'polo',
    modelUrl: '/models/polo-web.glb',
    // No centre-chest logo on the polo — the button placket runs down it.
    areas: ['front_full', 'back', 'chest_logo', 'chest_logo_right', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'אוברסייז',
    productType: 'tshirt',
    fabricType: 'oversized',
    variant: 'oversized',
    modelUrl: '/models/oversized-web.glb',
    areas: ['front_full', 'back', 'chest_logo', 'chest_logo_right', 'chest_logo_center', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'שרוול ארוך',
    productType: 'tshirt',
    fabricType: 'long-sleeve',
    variant: 'longsleeve',
    modelUrl: '/models/longsleeve-web.glb',
    areas: ['front_full', 'back', 'chest_logo', 'chest_logo_right', 'chest_logo_center', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'פוטר',
    productType: 'sweatshirt',
    fabricType: 'putter',
    variant: 'sweatshirt',
    modelUrl: '/models/sweatshirt-web.glb',
    areas: ['front_full', 'back', 'chest_logo', 'chest_logo_right', 'chest_logo_center', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'קפוצ׳ון קנגרו',
    productType: 'sweatshirt',
    fabricType: 'kangaroo',
    variant: 'hoodie',
    modelUrl: '/models/hoodie-web.glb',
    areas: ['front_full', 'back', 'chest_logo', 'chest_logo_right', 'chest_logo_center', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'קפוצ׳ון רוכסן',
    productType: 'sweatshirt',
    fabricType: 'zip',
    variant: 'ziphoodie',
    modelUrl: '/models/ziphoodie-web.glb',
    // No full-front print — the zipper runs down the centre. The chest logos
    // still face front, so «קדימה» stays a real angle.
    areas: ['back', 'chest_logo', 'chest_logo_right', 'shoulder_right', 'shoulder_left'],
    angles: SHIRT_ANGLES,
  },
  {
    label: 'כובע טמבל',
    productType: 'cap',
    fabricType: 'tembel',
    variant: 'cap',
    modelUrl: '/models/cap-web.glb',
    areas: ['center', 'center_wide'],
    angles: ['קדימה'],
  },
  {
    label: 'כובע רשת',
    productType: 'cap',
    fabricType: 'mesh',
    variant: 'meshcap',
    modelUrl: '/models/meshcap-web.glb',
    areas: ['center'],
    angles: ['קדימה'],
  },
  {
    label: 'תיק קנבס',
    productType: 'tote',
    fabricType: 'volume',
    variant: 'totevolume',
    modelUrl: '/models/tote-volume-web.glb',
    areas: ['front_full', 'back'],
    angles: ['קדימה', 'גב'],
  },
  {
    label: 'תיק שרוכים',
    productType: 'tote',
    fabricType: 'drawstring',
    variant: 'dsbag',
    modelUrl: '/models/dsbag-web.glb',
    // The cords run down the back — front panel only, so one angle.
    areas: ['front_full'],
    angles: ['קדימה'],
  },
  {
    label: 'באף',
    productType: 'buff',
    fabricType: undefined,
    variant: 'buff',
    modelUrl: '/models/buff-web.glb',
    areas: ['center'],
    angles: ['קדימה'],
  },
  {
    label: 'סינר',
    productType: 'apron',
    fabricType: undefined,
    variant: 'apron',
    modelUrl: '/models/apron-web.glb',
    areas: ['center'],
    angles: ['קדימה'],
  },
  {
    label: 'בגד גוף',
    productType: 'baby',
    fabricType: undefined,
    variant: 'baby',
    modelUrl: '/models/baby-web.glb',
    areas: ['front_full', 'back'],
    angles: ['קדימה', 'גב'],
  },
  {
    label: 'וסט',
    productType: 'vest',
    fabricType: undefined,
    variant: 'vest',
    modelUrl: '/models/vest-web.glb',
    // Big print on the back, small logos on the chest panels — both sides.
    areas: ['back', 'chest_logo', 'chest_logo_right'],
    angles: ['קדימה', 'גב'],
  },
]

describe('OrderItem3DViewer — every product that has a 3D model', () => {
  it.each(PRODUCT_ROWS)(
    '$label opens on $variant with $angles.length angle button(s)',
    ({ productType, fabricType, variant, modelUrl, areas, angles }) => {
      render(
        <OrderItem3DViewer
          item={item(areas.map(localDesign), { productType, fabricType })}
          orderNumber={1592}
          index={0}
        />
      )

      const props = lastStageProps()
      expect(props.variant).toBe(variant)
      expect(props.modelUrl).toBe(modelUrl)

      // Projected fields only — the transform is lib/enlarge.ts's business.
      const designs = props.designs as { area: string; url: string }[]
      expect(designs.map(d => ({ area: d.area, url: d.url }))).toEqual(
        areas.map(area => ({ area, url: `/designs/${area}.png` }))
      )
      // No decal silently dropped: the model this item opens on has a
      // placement for every area the item can carry.
      const placements = Object.keys(VARIANTS[variant].areas)
      expect(designs.filter(d => !placements.includes(d.area)).map(d => d.area)).toEqual([])

      expect(angleLabels()).toEqual(angles)
      expect(props.focusAngle).toBe(0)
    }
  )

  it('a cap has no «גב» button — it would turn the model to the same 0', () => {
    render(
      <OrderItem3DViewer
        item={item([localDesign('center')], { productType: 'cap', fabricType: 'tembel' })}
        orderNumber={1592}
        index={0}
      />
    )

    expect(screen.queryByRole('button', { name: 'גב' })).toBeNull()
    expect(angleForArea('cap', 'back')).toBe(angleForArea('cap', 'center'))
  })

  it('a corrupt shoulder design on a cap adds no second front button', () => {
    // A shoulder gets a button from the item's designs, so the variant has to
    // agree: `cap` has no shoulder placement, and `angleForArea` would answer 0.
    render(
      <OrderItem3DViewer
        item={item([localDesign('center'), localDesign('shoulder_right')], {
          productType: 'cap',
          fabricType: 'tembel',
        })}
        orderNumber={1592}
        index={0}
      />
    )

    expect(angleLabels()).toEqual(['קדימה'])
  })
})

describe('OrderItem3DViewer — an item with no 3D model at all', () => {
  it('still gets exactly one «קדימה» at 0, instead of crashing on angles[0]', () => {
    // `OrderItem3DViewer` dereferences `angles[0].angle` in `useState`, so an
    // empty angle list is a crash — and a second button labelled «גב» that
    // turns to the same 0 is the lie this ticket removes.
    expect(() =>
      render(
        <OrderItem3DViewer
          item={item([localDesign('front_full')], { productType: 'other' as ProductType })}
          orderNumber={1592}
          index={0}
        />
      )
    ).not.toThrow()

    expect(angleLabels()).toEqual(['קדימה'])
    expect(lastStageProps().focusAngle).toBe(0)
    expect(lastStageProps().variant).toBeUndefined()
    expect(lastStageProps().modelUrl).toBeUndefined()
  })
})
