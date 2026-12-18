'use client'

import { useState, useEffect, useRef } from 'react'
import { Copy, Check } from 'lucide-react'
import { copyToClipboard } from '@/lib/clipboard'

/** כמה זמן ה-✓ נשאר אחרי לחיצה (TICKET-038) */
const COPY_FEEDBACK_MS = 1500

// TICKET-038 — הבעלים מקליד את פרטי המשלוח במערכת של חברת השליחויות, ולכן ליד כל
// שדה מוצג אייקון העתקה. דסקטופ בלבד (`hidden md:inline-flex`) — בטלפון אין לאן
// להדביק, וכך גם אין שינוי בכרטיס במובייל. ה-✓ הוא state של הכפתור עצמו, ולכן
// הוא תמיד רק בשדה שנלחץ.
//
// TICKET-045B — הועבר כמו שהוא מ-app/admin/orders/page.tsx לקובץ משלו, כדי
// שגם בלוק הלוקר (OrderLockerBlock) ישתמש בו במקום לשכפל אותו. ייבוא מהעמוד
// עצמו היה יוצר ייבוא מעגלי — העמוד מייבא את הבלוק.
export default function CopyFieldButton({ value, field }: { value: string; field: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const label = `העתק ${field}`

  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => {
        copyToClipboard(value.trim()).catch(console.error)
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPY_FEEDBACK_MS)
      }}
      className="hidden md:inline-flex items-center justify-center align-middle p-2 text-gray-400 hover:text-gray-700 transition-colors"
    >
      {copied ? <Check className="w-4 h-4 text-green-600" /> : <Copy className="w-4 h-4" />}
    </button>
  )
}
