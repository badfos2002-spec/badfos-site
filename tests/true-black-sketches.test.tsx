import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within , cleanup } from '@testing-library/react'
import { TSHIRT_COLORS, FABRIC_TYPES, FABRIC_COLOR_FILTER, TRUE_BLACK_ID, TRUE_BLACK_LABEL } from '@/lib/constants'
import { SKETCH_PRODUCTS } from '@/lib/sketch-products'

/**
 * TICKET-050 — «שחור אמיתי» בעמוד הסקיצות.
 *
 * החוזה המרכזי: **הדגל לעולם אינו הנשא היחיד.** בכל נקודה שמזהה את
 * TRUE_BLACK_ID פותרים גם colorHex='#000000' וגם מעבירים trueBlack. הסיבה אינה
 * אסתטית: ל-hex יש קורא שני ב-Tshirt3DModel (isDarkFabric) שקובע אם קווי
 * המתאר לבנים או אפורים, ו-'#d1d5db' — ברירת המחדל שהחיפוש מחזיר כשהוא מחטיא —
 * נותן false, כלומר קווים אפורים על בגד שחור-באמת.
 */

const dyn = vi.hoisted(() => ({
  /** הפרופס שהבמה קיבלה, בכל רנדר, לפי הסדר. */
  props: [] as Record<string, unknown>[],
}))

// אותו אידיום כמו tests/admin-orders-3d-button.test.tsx — ונבדק מול הקובץ
// הזה: עמוד הסקיצות קורא ל-nextDynamic פעם אחת בלבד (Preview3DStage), ולכן
// כל רשומה כאן היא רנדר של הבמה ולא של רכיב עצל אחר.
vi.mock('next/dynamic', () => ({
  default: () => function StageStub(props: Record<string, unknown>) {
    dyn.props.push(props)
    return <div data-testid="stage" />
  },
}))

const db = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  history: [] as Record<string, unknown>[],
}))

vi.mock('@/lib/db', () => ({
  createSharedDesign: vi.fn(async (p: Record<string, unknown>) => { db.created.push(p); return 'new-id' }),
  updateSharedDesign: vi.fn(async (_id: string, p: Record<string, unknown>) => { db.updated.push(p); return undefined }),
  getRecentSharedDesigns: vi.fn(async () => ({ items: db.history, nextCursor: null })),
  deleteDocument: vi.fn(async () => undefined),
}))
vi.mock('@/lib/storage', () => ({
  uploadDesignFile: vi.fn(async () => 'https://firebasestorage.googleapis.com/v0/b/b/o/designs%2Fs%2Fa.png?alt=media'),
  generateUniqueFileName: vi.fn(() => 'a.png'),
  deleteFile: vi.fn(async () => undefined),
}))
vi.mock('@/lib/sketch-preview', () => ({ captureSketchPreview: vi.fn(async () => null) }))
vi.mock('@/lib/sketch-image', () => ({
  compressSketchImage: vi.fn(async (f: unknown) => f),
  sketchUploadErrorMessage: vi.fn(() => 'שגיאה'),
}))

import AdminSketchesPage from '@/app/admin/sketches/page'

const STORAGE_URL = 'https://firebasestorage.googleapis.com/v0/b/b/o/designs%2Fs%2Fa.png?alt=media'
const lastStage = () => dyn.props[dyn.props.length - 1]

// העמוד מזכיר שמות מוצרים וסוגים גם ברשימת ההיסטוריה, ולכן כל שאילתה מכוונת
// לכרטיס שלה — אחרת «חולצה» מוצא כמה כפתורים ו-getByRole זורק.
const productCard = () => screen.getByRole('heading', { name: 'מוצר' }).parentElement!
const colorCard = () => screen.getByRole('heading', { name: /^צבע/ }).parentElement!
const pickProduct = (name: string) => fireEvent.click(within(productCard()).getByRole('button', { name }))
const pickType = (name: string) => fireEvent.click(within(productCard()).getByRole('button', { name }))
const circle = () => within(colorCard()).getByRole('button', { name: TRUE_BLACK_LABEL })
const colorHeading = () => screen.getByRole('heading', { name: /^צבע/ }).textContent ?? ''

afterEach(() => cleanup())

beforeEach(() => {
  // jsdom has no matchMedia; useCoarsePointer calls it on mount. Same stub
  // idiom as tests/hero-carousel.test.tsx, with the listener pair the hook
  // actually uses — without it every case here dies in the environment and
  // the red would say nothing about the feature.
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
  dyn.props.length = 0
  db.created.length = 0
  db.updated.length = 0
  db.history.length = 0
})

describe('TICKET-050 — הפלטה המקורית אינה זזה', () => {
  // המלכודת המסוכנת בטיקט: ענף ה-!filter ב-allowedColors מחזיר את
  // product.colors **עצמו**, ול-FABRIC_COLOR_FILTER אין מפתח cotton — כלומר
  // **מצב הפתיחה** (tshirt/cotton) כבר רץ בענף הזה. push שם היה מזהם את
  // TSHIRT_COLORS, שנצרך ב-ColorStep, TshirtDesigner, עמוד הסווטשירט
  // ו-manual-order — כלומר עיגול «שחור אמיתי» אצל הלקוחות ובטופס ההזמנה הידנית.
  // structuredClone ולא [...] — העתק רדוד חולק אלמנטים, ומוטציה בשדה הייתה
  // משווה אובייקט לעצמו ועוברת.
  it('רנדר של מצב הפתיחה אינו משנה את TSHIRT_COLORS', async () => {
    const before = structuredClone(TSHIRT_COLORS as unknown as object[])
    render(<AdminSketchesPage />)
    await screen.findByRole('button', { name: TRUE_BLACK_LABEL })
    expect(structuredClone(TSHIRT_COLORS as unknown as object[])).toEqual(before)
  })
})

describe('TICKET-050 — העיגול קיים בכל מוצר ובכל סוג-בד', () => {
  it('מופיע לכל אחד משמונת מוצרי הסקיצה', async () => {
    render(<AdminSketchesPage />)
    for (const p of SKETCH_PRODUCTS) {
      pickProduct(p.name)
      expect(circle()).toBeInTheDocument()
    }
    expect(SKETCH_PRODUCTS).toHaveLength(8)
  })

  it('שורד כל סוג-בד של החולצה — הפילטר אינו מסתיר אותו', async () => {
    render(<AdminSketchesPage />)
    for (const t of FABRIC_TYPES) {
      pickType(t.name)
      expect(circle()).toBeInTheDocument()
    }
  })

  it('נבחר — נושא סימן-וי לבן', async () => {
    render(<AdminSketchesPage />)
    const btn = circle()
    fireEvent.click(btn)
    const svg = btn.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg!.getAttribute('class') ?? '').toContain('text-white')
  })
})

describe('TICKET-050 — מעבר סוג-בד אינו מאפס את הבחירה', () => {
  // הגלאי היחיד של הפטור ב-selectType: בלעדיו התנאי «לא hex ולא ברשימה»
  // מאפס את הבחירה בכל מעבר בד, כי 'true-black' אינו hex ואינו באף colorFilter.
  it('בחירת שחור אמיתי שורדת מעבר לפולו', async () => {
    render(<AdminSketchesPage />)
    fireEvent.click(circle())
    expect(colorHeading()).toContain(TRUE_BLACK_LABEL)

    const polo = FABRIC_TYPES.find(t => t.id === 'polo')!
    pickType(polo.name)
    expect(colorHeading()).toContain(TRUE_BLACK_LABEL)
  })

  it('בקרה: פריסט שאינו בפילטר של פולו כן מתאפס', async () => {
    render(<AdminSketchesPage />)
    // פריסט שאינו ברשימת הפולו (white/black/gray) אמור כן להתאפס — זה מה
    // שמוכיח שהבדיקה שמעל מודדת את הפטור ולא פילטר מת.
    const control = TSHIRT_COLORS.find(c => !FABRIC_COLOR_FILTER.polo.includes(c.id))!
    fireEvent.click(within(colorCard()).getByRole('button', { name: control.name }))
    expect(colorHeading()).toContain(control.name)
    const polo = FABRIC_TYPES.find(t => t.id === 'polo')!
    pickType(polo.name)
    expect(colorHeading()).toContain('(חובה)')
  })
})

describe('TICKET-050 — הבמה מקבלת גם את ה-hex וגם את הדגל', () => {
  it('שחור אמיתי נבחר → colorHex #000000 וגם trueBlack דלוק', async () => {
    render(<AdminSketchesPage />)
    fireEvent.click(circle())
    await waitFor(() => expect(dyn.props.length).toBeGreaterThan(0))
    expect(lastStage().colorHex).toBe('#000000')
    expect(lastStage().trueBlack).toBe(true)
    expect(colorHeading()).toContain(TRUE_BLACK_LABEL)
  })

  // נעילת-המשלים. מרגע ששני הצבעים הם #000000, **הדגל הוא המבחין היחיד** —
  // וגבול שנבדק מצד אחד בלבד אינו גבול.
  it('הפריסט black נבחר → אותו hex, אבל הדגל כבוי', async () => {
    render(<AdminSketchesPage />)
    const black = TSHIRT_COLORS.find(c => c.id === 'black')!
    fireEvent.click(within(colorCard()).getByRole('button', { name: black.name }))
    await waitFor(() => expect(dyn.props.length).toBeGreaterThan(0))
    expect(lastStage().colorHex).toBe('#000000')
    expect(lastStage().trueBlack).toBe(false)
  })
})

describe('TICKET-050 — שמירה, פתיחה לעריכה ושכפול', () => {
  const docWith = (color: string) => ({
    id: 'doc1',
    productType: 'tshirt',
    fabricType: 'cotton',
    color,
    designs: [{ area: 'front_full', areaName: 'הדפסה מלאה קדימה', imageBase64: STORAGE_URL }],
  })

  // חצי survival guard: loadForEdit אינו עובר ב-selectType, ולכן הוא אינו
  // יכול להתאפס ע"י הפטור. מה שהוא כן מוכיח: הערך הסינתטי קיים ב-allowedColors
  // גם אחרי טעינה, אחרת הכותרת הייתה ריקה.
  it('«פתח לעריכה» של מסמך שחור-אמיתי מחזיר את הבחירה', async () => {
    db.history.push(docWith(TRUE_BLACK_ID))
    render(<AdminSketchesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /פתח לעריכה/ }))
    await waitFor(() => expect(colorHeading()).toContain(TRUE_BLACK_LABEL))
  })

  it('«שכפל» כותב color: true-black', async () => {
    db.history.push(docWith(TRUE_BLACK_ID))
    render(<AdminSketchesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /פתח לעריכה/ }))
    await waitFor(() => expect(colorHeading()).toContain(TRUE_BLACK_LABEL))
    fireEvent.click(screen.getByRole('button', { name: 'שכפל' }))
    await waitFor(() => expect(db.created).toHaveLength(1))
    expect(db.created[0].color).toBe(TRUE_BLACK_ID)
  })
})

// /share/[id] — בקובץ נפרד: tests/true-black-share.test.tsx
