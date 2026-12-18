import { describe, it, expect } from 'vitest'
import { lockerNumberFromName } from '@/lib/lockers'

// TICKET-045 — the locker number IS the lock's name in the TTLock app («1», «2»…),
// with no mapping table (the user's decision of 2.12.2026). So this one function
// decides which locks the admin may assign at all, and the consequence nobody is
// to "fix" is asserted below: today's names («מנעול לוקר 1») are not numeric, so
// every lock in the account is unassignable until the user renames them.
describe('lockerNumberFromName', () => {
  it.each([
    ['1', 1],
    [' 2 ', 2],
    ['007', 7],
  ])('%j is locker %i', (name, expected) => {
    expect(lockerNumberFromName(name)).toBe(expected)
  })

  it.each([
    ["today's TTLock names, which carry a number but are not one", 'מנעול לוקר 1'],
    ['an empty name', ''],
    ['whitespace only', '   '],
    ['zero — there is no locker 0', '0'],
    ['a negative number', '-1'],
    ['a fraction', '1.5'],
    ['exponent notation, which Number() would otherwise accept', '1e3'],
    ['a plus sign, which Number() would otherwise accept', '+1'],
    ['a number with a thousands separator', '1,2'],
    ['a trailing letter', '1a'],
  ])('%s is not assignable (%j → null)', (_label, name) => {
    expect(lockerNumberFromName(name)).toBeNull()
  })

  it('treats a missing name as not assignable instead of throwing', () => {
    expect(lockerNumberFromName(undefined as unknown as string)).toBeNull()
    expect(lockerNumberFromName(null as unknown as string)).toBeNull()
  })
})
