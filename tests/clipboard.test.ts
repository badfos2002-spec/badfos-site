import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// TICKET-038 — העוזר שהיה מקומי ב-/admin/lockers עובר ל-lib/clipboard.ts כדי
// שכרטיס ההזמנה ישתמש בו גם הוא. שני המסלולים נבדקים: ה-API המודרני, והנפילה
// ל-textarea + execCommand (דפדפן ישן או הקשר לא מאובטח) — זאת כל הסיבה
// שהעוזר קיים ולא קריאה ישירה ל-navigator.clipboard.

import { copyToClipboard } from '@/lib/clipboard'

const originalClipboard = (navigator as { clipboard?: unknown }).clipboard

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true, writable: true })
}

afterEach(() => {
  setClipboard(originalClipboard)
  delete (document as unknown as { execCommand?: unknown }).execCommand
  vi.restoreAllMocks()
})

describe('copyToClipboard — מסלול navigator.clipboard', () => {
  let writeText: ReturnType<typeof vi.fn>

  beforeEach(() => {
    writeText = vi.fn(async () => {})
    setClipboard({ writeText })
  })

  it('כותב את הטקסט דרך writeText', async () => {
    await copyToClipboard('0501234567')

    expect(writeText).toHaveBeenCalledWith('0501234567')
  })

  it('לא נוגע ב-execCommand ולא משאיר שדה בדום', async () => {
    const execCommand = vi.fn(() => true)
    ;(document as unknown as { execCommand: unknown }).execCommand = execCommand

    await copyToClipboard('אליהו איתן')

    expect(execCommand).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')).toBeNull()
  })
})

describe('copyToClipboard — נפילה ל-execCommand', () => {
  it('מעתיק דרך textarea נסתר ומסלק אותו אחרי ההעתקה', async () => {
    setClipboard(undefined)
    let valueAtCopy: string | undefined
    let fieldAtCopy: HTMLTextAreaElement | null = null
    const execCommand = vi.fn(() => {
      fieldAtCopy = document.querySelector('textarea')
      valueAtCopy = fieldAtCopy?.value
      return true
    })
    ;(document as unknown as { execCommand: unknown }).execCommand = execCommand

    await copyToClipboard('ראשון לציון')

    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(valueAtCopy).toBe('ראשון לציון')
    expect(fieldAtCopy).not.toBeNull()
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('נופל גם כשיש clipboard בלי writeText', async () => {
    setClipboard({})
    const execCommand = vi.fn(() => true)
    ;(document as unknown as { execCommand: unknown }).execCommand = execCommand

    await copyToClipboard('12')

    expect(execCommand).toHaveBeenCalledWith('copy')
  })
})
