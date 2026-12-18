/**
 * TICKET-045 — מספר הלוקר הוא שם המנעול ב-TTLock («1», «2»…), בלי טבלת מיפוי.
 * שם שאינו מספר שלם חיובי = מנעול שאי אפשר לשייך להזמנה.
 */
export function lockerNumberFromName(name: string): number | null {
  const trimmed = (name ?? '').trim()
  if (!/^\d+$/.test(trimmed)) return null
  const n = Number(trimmed)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}
