'use client'

/**
 * TICKET-006 — הכפתור בכרטיס הפריט ב-/admin/orders: "תצוגה תלת-ממדית".
 *
 * מוצג רק לפריטים שיש להם מודל תלת-ממד — כלומר לכל מוצר בקטלוג חוץ מ«אחר»
 * (TICKET-039; קודם חולצה/סווטשרט בלבד) — והתצוגה עצמה נטענת בעצלתיים כדי
 * שחבילת עמוד ההזמנות לא תגדל עד שמנהל באמת מבקש תלת-ממד.
 */

import { useState } from 'react'
import nextDynamic from 'next/dynamic'
import { Box, X } from 'lucide-react'
import { getModel3D } from '@/lib/constants'
import type { OrderItem } from '@/lib/types'

/** three + drei + טעינת ה-GLB נכנסים רק בלחיצה; ssr:false — זה WebGL. */
const OrderItem3DViewer = nextDynamic(() => import('@/components/admin/OrderItem3DViewer'), {
  ssr: false,
  loading: () => <p className="text-sm text-gray-500">טוען תצוגה תלת-ממדית…</p>,
})

export default function OrderItem3DButton({
  item,
  orderNumber,
  index,
  className = '',
}: {
  item: OrderItem
  orderNumber: number
  index: number
  className?: string
}) {
  const [open, setOpen] = useState(false)
  // The single gate: the viewer resolves its model with exactly this call, so a
  // product can never get a button that opens onto nothing. «אחר» (manual
  // orders) and an unknown type still get nothing.
  if (!getModel3D(item.productType, item.fabricType)) return null

  const btn = 'inline-flex min-h-[44px] items-center gap-1 rounded-lg border px-3 text-sm font-semibold'
  return (
    // The item card sits inside a clickable order row — a press here must not
    // collapse the order underneath it (same guard as SketchLinkButton).
    <div className={`space-y-2 ${className}`} onClick={e => e.stopPropagation()}>
      {open ? (
        <>
          <OrderItem3DViewer item={item} orderNumber={orderNumber} index={index} />
          <button
            type="button"
            onClick={() => setOpen(false)}
            className={`${btn} border-gray-300 bg-white text-gray-700`}
          >
            <X className="h-4 w-4" /> סגירת התצוגה
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`${btn} border-blue-600 bg-white text-blue-700 hover:bg-blue-50`}
        >
          <Box className="h-4 w-4" /> תצוגה תלת-ממדית
        </button>
      )}
    </div>
  )
}
