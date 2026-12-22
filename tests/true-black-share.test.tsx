import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, waitFor , cleanup } from '@testing-library/react'
import { TRUE_BLACK_ID } from '@/lib/constants'

/**
 * TICKET-050 — קישור השיתוף. סקיצה שנשמרה עם «שחור אמיתי» חייבת להגיע לבמה
 * עם **שני** הנשאים: colorHex='#000000' (שממנו isDarkFabric גוזר קווי-מתאר
 * לבנים) וגם trueBlack=true. סקיצה ישנה — בלי הדגל.
 */

const dyn = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }))
vi.mock('next/dynamic', () => ({
  default: () => function StageStub(props: Record<string, unknown>) {
    dyn.props.push(props)
    return <div data-testid="stage" />
  },
}))

const share = vi.hoisted(() => ({ doc: null as Record<string, unknown> | null }))
vi.mock('@/lib/db', () => ({
  getSharedDesign: vi.fn(async () => share.doc),
}))
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'doc1' }) }))

import ShareClient from '@/app/share/[id]/ShareClient'

const docWith = (color: string) => ({
  id: 'doc1',
  productType: 'tshirt',
  fabricType: 'cotton',
  color,
  designs: [{ area: 'front_full', imageBase64: 'https://firebasestorage.googleapis.com/v0/b/b/o/designs%2Fs%2Fa.png?alt=media' }],
})

const lastStage = () => dyn.props[dyn.props.length - 1]

afterEach(() => cleanup())

beforeEach(() => {
  dyn.props.length = 0
  share.doc = null
})

describe('TICKET-050 — ShareClient', () => {
  it('סקיצת שחור אמיתי מגיעה לבמה עם hex שחור וגם עם הדגל', async () => {
    share.doc = docWith(TRUE_BLACK_ID)
    render(<ShareClient />)
    await waitFor(() => expect(dyn.props.length).toBeGreaterThan(0))
    expect(lastStage().colorHex).toBe('#000000')
    expect(lastStage().trueBlack).toBe(true)
  })

  // נעילת-המשלים: הפריסט black נותן את אותו hex בדיוק, ולכן הדגל הוא המבחין
  // היחיד בין השניים.
  it('סקיצה ישנה עם הפריסט black — אותו hex, הדגל כבוי', async () => {
    share.doc = docWith('black')
    render(<ShareClient />)
    await waitFor(() => expect(dyn.props.length).toBeGreaterThan(0))
    expect(lastStage().colorHex).toBe('#000000')
    expect(lastStage().trueBlack).toBe(false)
  })

  it('סקיצה ישנה בצבע אחר — ה-hex שלה, הדגל כבוי', async () => {
    share.doc = docWith('red')
    render(<ShareClient />)
    await waitFor(() => expect(dyn.props.length).toBeGreaterThan(0))
    expect(lastStage().colorHex).not.toBe('#000000')
    expect(lastStage().trueBlack).toBe(false)
  })
})
