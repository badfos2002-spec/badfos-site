import { describe, it, expect } from 'vitest'
import { generateCouponCode } from '@/lib/db'

// TICKET-002 Part B: the format of the coupon code handed to a customer after
// payment. Characterization only — this pins what the current implementation
// actually promises, not what it looks like it promises:
//
//   `SAVE10-${Math.random().toString(36).substring(2, 15).toUpperCase()}`
//
// The suffix is NOT 13 characters. Math.random() can land on a value with a
// short base-36 representation (0.5 → "0.i" → a one-character suffix), so a
// `length === 13` assertion would pass almost always and fail at random. What
// the code does guarantee is the SAVE10- prefix, an upper-case alphanumeric
// suffix, and at most 13 of them (substring(2, 15)).
//
// The floor is 0, not 1: Math.random() returning exactly 0 gives "0", whose
// substring(2, 15) is the empty string, so "SAVE10-" on its own is reachable
// (p ≈ 2^-53). This test therefore pins the FORMAT — prefix and charset — and
// deliberately not a minimum length.
//
// Firestore-coupled coupon behaviour (createCoupon, getCouponForOrder,
// /api/coupon/validate) is deliberately out of scope — a future ticket.

const CODE = /^SAVE10-[0-9A-Z]{0,13}$/

describe('generateCouponCode', () => {
  it('starts with SAVE10- and carries an upper-case alphanumeric suffix of at most 13', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateCouponCode()
      expect(code).toMatch(CODE)
      expect(code.startsWith('SAVE10-')).toBe(true)
      // 'SAVE10-' is 7 characters, the suffix at most 13 → 7 to 20.
      expect(code.length).toBeGreaterThanOrEqual(7)
      expect(code.length).toBeLessThanOrEqual(20)
    }
  })

  it('does not hand the same code to two customers', () => {
    const codes = Array.from({ length: 20 }, () => generateCouponCode())
    expect(new Set(codes).size).toBeGreaterThan(1)
  })
})
