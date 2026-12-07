/**
 * העתקה ללוח. הועבר כמו שהוא מ-app/admin/lockers/page.tsx (TICKET-038) כדי
 * שכרטיס ההזמנה באדמין ישתמש באותו עוזר — כולל הנפילה ל-textarea, שהיא כל
 * הסיבה שהעוזר קיים ולא קריאה ישירה ל-navigator.clipboard.
 */
export async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  // Fallback for browsers (or an insecure context) without the clipboard API.
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.appendChild(field)
  field.select()
  document.execCommand('copy')
  document.body.removeChild(field)
}
