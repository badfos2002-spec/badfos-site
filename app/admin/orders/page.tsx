'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { Search, Download, Trash2, Package, Loader2, MapPin, Phone, Mail, User, ChevronUp, ChevronDown, StickyNote, MessageCircle, Star, Navigation, Pencil } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { getAllOrders, updateOrderStatus, deleteDocument, createCoupon, createRecoveryCoupon, updateDocument, deductInventory, markAbandonedOrders, onOrdersSnapshot } from '@/lib/db'
import { Timestamp } from 'firebase/firestore'
import { buildWazeLink } from '@/lib/url-validation'
import { auth } from '@/lib/firebase'
import type { Order, DesignUpscale, OrderLocker } from '@/lib/types'
import ManualOrderForm from '@/components/admin/ManualOrderForm'
import OrderEditForm from '@/components/admin/OrderEditForm'
import { isManualOrder, paymentMethodLabel } from '@/lib/manual-order'
import SketchLinkButton from '@/components/admin/SketchLinkButton'
import OrderItem3DButton from '@/components/admin/OrderItem3DButton'
import OrderZipButton from '@/components/admin/OrderZipButton'
import CopyFieldButton from '@/components/admin/CopyFieldButton'
import OrderLockerBlock, { releaseLocker } from '@/components/admin/OrderLockerBlock'
import type { LockSummary } from '@/lib/ttlock'
import { sizeLabel } from '@/lib/daily-orders'
import { typeLabelAfterNoun } from '@/lib/constants'
import { adminFetch } from '@/lib/admin-fetch'
import { buildDesignDownloadNames, extFor, filenameFromContentDisposition } from '@/lib/design-download-name'
import { enlargeLabel, normalizeEnlarge } from '@/lib/enlarge'

// TICKET-060 — `stripe` הוא פס הסטטוס של הכרטיס המכווץ במובייל, ויושב כאן
// ולא במפה שנייה: התווית, צבע הבורר והפס חייבים להיפרד יחד או בכלל לא.
// שני אילוצים שנמצאו לפני המימוש ושהגלאי נועל:
// 1. `color` מחזיק גוון 100 — כפס 6px הוא כמעט בלתי נראה. `stripe` רווי
//    (500–800), ובדיקה אוכפת את הטווח כדי שערך חיוור לא ייכנס בשקט.
// 2. `cart_abandoned` ו-`cancelled` זהים לחלוטין ב-`color` — כאן הם נבדלים,
//    ובדיקה אוכפת שכל שמונת הערכים ייחודיים.
// `color` עצמו לא נגע: הוא מה שהדסקטופ מציג, ושם נדרש אפס הפרש.
const statusLabels: Record<string, { label: string; color: string; stripe: string }> = {
  pending_payment: { label: 'ממתין לתשלום', color: 'bg-yellow-100 text-yellow-800', stripe: 'bg-yellow-500' },
  cart_abandoned:  { label: 'נטש עגלה',      color: 'bg-red-100 text-red-700',       stripe: 'bg-rose-500' },
  paid:            { label: 'שולם',           color: 'bg-green-100 text-green-700',   stripe: 'bg-green-600' },
  file_emailed:    { label: 'קובץ במייל',     color: 'bg-teal-100 text-teal-700',     stripe: 'bg-teal-600' },
  in_production:   { label: 'בייצור',         color: 'bg-blue-100 text-blue-700',     stripe: 'bg-blue-600' },
  shipped:         { label: 'נשלח',           color: 'bg-purple-100 text-purple-700', stripe: 'bg-purple-600' },
  completed:       { label: 'הושלם',          color: 'bg-gray-100 text-gray-700',     stripe: 'bg-gray-500' },
  cancelled:       { label: 'בוטל',           color: 'bg-red-100 text-red-700',       stripe: 'bg-red-800' },
}

const productLabels: Record<string, string> = {
  tshirt: 'חולצה',
  sweatshirt: 'סווטשרט',
  buff: 'באף',
  cap: 'כובע',
  apron: 'סינר',
  baby: 'בגד גוף תינוק',
  tote: 'תיק',
  vest: 'וסט זוהר',
}

const fabricLabels: Record<string, string> = {
  cotton: 'כותנה',
  'dri-fit': 'דרייפיט',
  polo: 'פולו',
  oversized: 'אוברסייז',
  'long-sleeve': 'חולצת שרוול ארוך',
  mesh: 'רשת',
  tembel: 'טמבל',
  kangaroo: 'קפוצ׳ון קנגרו',
  putter: 'פוטר',
  zip: 'קפוצ׳ון עם רוכסן',
  classic: 'קלאסי',
  volume: 'קנבס',
}

const colorLabels: Record<string, string> = {
  white: 'לבן', black: 'שחור', gray: 'אפור', red: 'אדום',
  navy: 'נייבי', beige: 'בז׳', burgundy: 'בורדו', olive: 'זית',
  blue: 'כחול', green: 'ירוק', purple: 'סגול', orange: 'כתום',
  turquoise: 'טורקיז', lightblue: 'תכלת', pink: 'ורוד',
  melange: 'אפור מלאנג', babypink: 'ורוד בייבי', bottlegreen: 'ירוק בקבוק',
  neonyellow: 'צהוב זוהר', neonorange: 'כתום זוהר',
  brown: 'חום', khaki: 'חאקי', royalblue: 'כחול רויל', yellow: 'צהוב',
}

// Human-readable Hebrew label for a NON-done upscale entry, so the admin can see
// why a design has no "פי 4" print file. Returns null when status is 'done'
// (that case is fully handled by the download buttons).
function upscaleStatusInfo(u?: DesignUpscale): { text: string; tone: 'muted' | 'error' | 'warn' } | null {
  if (!u) return { text: 'ℹ️ ללא רשומת הגדלה', tone: 'muted' }
  if (u.status === 'done') return null            // handled by the download buttons
  if (u.status === 'pending') return { text: '⏳ בהגדלה…', tone: 'muted' }
  if (u.status === 'failed') {
    const why = u.error ? `: ${u.error}` : ''
    return { text: `❌ הגדלה נכשלה${why} (ניסיון ${u.attempts ?? 1})`, tone: 'error' }
  }
  if (u.status === 'gave_up') {
    if (u.error === 'no_source_image') return { text: '⚠️ אין קובץ מקור להגדלה (הקובץ לא נשמר בעת ההזמנה)', tone: 'warn' }
    const why = u.error ? `: ${u.error}` : ''
    return { text: `⚠️ הגדלה לא בוצעה${why}`, tone: 'warn' }
  }
  return { text: `ℹ️ סטטוס הגדלה: ${String(u.status)}`, tone: 'muted' }
}

export default function AdminOrdersPage() {
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState('')
  const [filterStatus, setFilterStatus] = useState('all')
  const [filterShipping, setFilterShipping] = useState<'all' | 'delivery' | 'pickup'>('all')
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null)
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null)
  const [retryingUpscaleOrderId, setRetryingUpscaleOrderId] = useState<string | null>(null)
  // TICKET-032 — ג׳וב זיפ אחד בעמוד בכל רגע, כמו downloadingKey
  const [zipOrderId, setZipOrderId] = useState<string | null>(null)
  const [showManualForm, setShowManualForm] = useState(false)
  const [editingOrder, setEditingOrder] = useState<Order | null>(null)
  // TICKET-051 — עריכת הזמנת אתר (מידות ואזורי הדפסה). מסלול נפרד מהעריכה הידנית.
  const [editingSiteOrder, setEditingSiteOrder] = useState<Order | null>(null)
  // TICKET-045B — רשימת המנעולים נטענת פעם אחת לכל ביקור בעמוד, מתוך העמוד
  // ולא מתוך הכרטיס: כמה כרטיסים פתוחים לא פותחים כמה קריאות, ושומרת העצלנות
  // היא שעמוד שלא נגעו בו בלוקר שלו לא מדבר עם TTLock בכלל.
  const [locks, setLocks] = useState<LockSummary[] | null>(null)
  const [locksError, setLocksError] = useState<string | null>(null)
  const locksRequested = useRef(false)
  // TICKET-045B (החלטה A) — שאלת השחרור אחרי מעבר ל«הושלם». הסטטוס כבר שמור
  // כשהדיאלוג נפתח, ולכן אף תשובה לא יכולה לגלגל אותו אחורה.
  const [lockerDialog, setLockerDialog] = useState<
    { orderId: string; number: number; busy: boolean; error: string | null } | null
  >(null)

  // Real-time listener — orders update automatically when payment confirmed
  useEffect(() => {
    const unsubscribe = onOrdersSnapshot((updatedOrders) => {
      setOrders(updatedOrders)
      setLoading(false)
    })
    return () => unsubscribe()
  }, [])

  // TICKET-045B — ?q=<מספר הזמנה>, כדי שהקישור מעמוד הלוקרים ינחת על ההזמנה.
  // לא useSearchParams(): הוא כופה גבול Suspense ועלול להפיל את next build.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q')
    if (q) setSearchTerm(q)
  }, [])

  // כל כשל (אין תשובה, !ok, גוף לא תקין) הוא אותה הודעה אחת — העיקר שלא תהיה
  // דחייה לא מטופלת בתוך כרטיס פתוח.
  const loadLocks = useCallback(async () => {
    if (locksRequested.current) return
    locksRequested.current = true
    try {
      const res = await adminFetch('/api/admin/ttlock/locks')
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setLocksError('לא הצלחנו לטעון את רשימת המנעולים')
        setLocks([])
        return
      }
      setLocks(Array.isArray(body.locks) ? body.locks : [])
    } catch {
      setLocksError('לא הצלחנו לטעון את רשימת המנעולים')
      setLocks([])
    }
  }, [])

  // אותו אידיום של handleStatusChange: הכרטיס מתעדכן מיד, בלי להמתין
  // לסנאפשוט של Firestore. שחרור מוחק את השדה — בדיוק כמו בשרת.
  const handleLockerChange = useCallback((orderId: string, locker: OrderLocker | null) => {
    setOrders(prev => prev.map(o => {
      if (o.id !== orderId) return o
      if (locker) return { ...o, locker }
      const { locker: _released, ...rest } = o
      return { ...rest, lockerReleasedAt: Date.now() }
    }))
  }, [])

  const confirmLockerRelease = async () => {
    if (!lockerDialog) return
    setLockerDialog(prev => (prev ? { ...prev, busy: true, error: null } : prev))
    const result = await releaseLocker(lockerDialog.orderId)
    if (!result.ok) {
      setLockerDialog(prev => (prev ? { ...prev, busy: false, error: result.message } : prev))
      return
    }
    handleLockerChange(lockerDialog.orderId, null)
    setLockerDialog(null)
  }

  const handleStatusChange = async (orderId: string, newStatus: string) => {
    const order = orders.find(o => o.id === orderId)
    if (!order) return
    try {
      // →paid by admin: stamp paidAt if missing (24h webhook catch-up window and daily report key off it)
      const paidAtPatch = newStatus === 'paid' && !(order as any).paidAt ? { paidAt: new Date() } : undefined
      await updateOrderStatus(orderId, newStatus, paidAtPatch)
      setOrders(prev => prev.map(o => o.id === orderId ? { ...o, status: newStatus as any } : o))

      // TICKET-045B (החלטה A) — ההזמנה הושלמה והיא מחזיקה לוקר: שואלים. זה
      // יושב כאן, אחרי השמירה ולפני בלוק הוואטסאפ שמתחתיו, כי שני התפריטים
      // (שורת הכותרת ו«עדכון סטטוס» שבכרטיס) עוברים דרך הפונקציה הזאת.
      if (newStatus === 'completed' && order.locker) {
        setLockerDialog({ orderId, number: order.locker.number, busy: false, error: null })
      }

      // Pickup order completed → auto WhatsApp "ready for pickup" (once per order) — גם בהזמנה ידנית
      if (newStatus === 'completed' && order.shipping?.method === 'pickup' && !(order as any).pickupReadySentAt) {
        try {
          const res = await adminFetch('/api/pickup-ready', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderId }),
          })
          const result = await res.json().catch(() => null)
          if (result?.whatsapp?.sent || result?.alreadySent) {
            const pickupReadySentAt = Timestamp.now()
            setOrders(prev => prev.map(o => o.id === orderId ? ({ ...o, pickupReadySentAt } as any) : o))
          } else {
            alert(`הודעת 'מוכן לאיסוף' לא נשלחה אוטומטית (${result?.whatsapp?.reason || result?.error || 'שגיאה לא ידועה'}) — שלחו ללקוח הודעה ידנית`)
          }
        } catch (err) {
          console.error(err)
          alert("הודעת 'מוכן לאיסוף' לא נשלחה אוטומטית — שלחו ללקוח הודעה ידנית")
        }
      }

      // הזמנה ידנית: השותף מול הלקוח — בלי קופון, מיילים או הורדת מלאי (רק 'מוכן לאיסוף' למעלה).
      if (isManualOrder(order)) return

      if (newStatus === 'paid') {
        const couponCode = await createCoupon(orderId)
        adminFetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'order_confirmation', data: order, couponCode }),
        }).catch(console.error)
      }

      if (newStatus === 'in_production') {
        deductInventory(order.items).catch(console.error)
        adminFetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'order_in_production', data: order }),
        }).catch(console.error)
      }

      if (newStatus === 'shipped') {
        adminFetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'order_shipped', data: order }),
        }).catch(console.error)
      }
    } catch (e) {
      console.error(e)
      alert('שגיאה בעדכון סטטוס')
    }
  }

  // Eligible for cart recovery: abandoned, or pending_payment older than 10 minutes
  // (matches the client-side abandonment delay in CartPage)
  const isRecoveryEligible = (order: Order) => {
    if (order.status === 'cart_abandoned') return true
    if (order.status === 'pending_payment') {
      const created = order.createdAt?.toDate?.()
      if (!created) return false
      return Date.now() - created.getTime() > 10 * 60 * 1000
    }
    return false
  }

  // Recovered customer: recovery WhatsApp was sent and the order was later completed/paid,
  // OR this is a NEW order linked (via BACK5 coupon redemption) to an abandoned one
  const isRecoveredCustomer = (order: Order) =>
    (Boolean((order as any).recoverySentAt) || Boolean((order as any).recoveredFromOrderId)) &&
    ['paid', 'file_emailed', 'in_production', 'shipped', 'completed'].includes(order.status)

  const handleRowRecovery = (order: Order) => {
    // Open WhatsApp first — handleRecoveryWhatsApp opens the tab synchronously (popup-blocker safe)
    handleRecoveryWhatsApp(order)
    if (order.status === 'pending_payment') {
      updateOrderStatus(order.id, 'cart_abandoned')
        .then(() => setOrders(prev => prev.map(o => o.id === order.id ? { ...o, status: 'cart_abandoned' as any } : o)))
        .catch(console.error)
    }
  }

  const handleRecoveryWhatsApp = async (order: Order) => {
    // Open the tab synchronously so popup blockers don't kill it
    const win = window.open('', '_blank')
    const digits = order.customer.phone.replace(/\D/g, '')
    const waNumber = digits.startsWith('0') ? `972${digits.slice(1)}` : digits
    const buildMessage = (couponCode?: string) =>
      `היי ${order.customer.firstName} 👋 כאן בדפוס!\n` +
      `שמנו לב שהתחלת הזמנה באתר ולא הספקת לסיים — שמרנו לך את העגלה 🛒\n` +
      (couponCode ? `מגיע לך קופון 5% הנחה להשלמת ההזמנה: ${couponCode}\n` : '') +
      `להשלמת ההזמנה: https://badfos.co.il/cart\n` +
      `נשמח לעזור בכל שאלה 🙂`

    try {
      const couponCode = await createRecoveryCoupon(order.id, order.customer.phone)
      if (win) win.location.href = `https://wa.me/${waNumber}?text=${encodeURIComponent(buildMessage(couponCode))}`
    } catch (e) {
      console.error(e)
      // Never leave a blank tab — send the message without the coupon line
      if (win) win.location.href = `https://wa.me/${waNumber}?text=${encodeURIComponent(buildMessage())}`
    }

    try {
      const recoverySentAt = Timestamp.now()
      await updateDocument('orders', order.id, { recoverySentAt } as any)
      setOrders(prev => prev.map(o => o.id === order.id ? ({ ...o, recoverySentAt } as any) : o))
    } catch (e) {
      console.error(e)
    }
  }

  const handleReviewRequest = async (order: Order) => {
    // Open the tab synchronously so popup blockers don't kill it
    const win = window.open('', '_blank')
    const digits = order.customer.phone.replace(/\D/g, '')
    const waNumber = digits.startsWith('0') ? `972${digits.slice(1)}` : digits
    const message =
      `היי ${order.customer.firstName}, תודה שהזמנתם אצלנו בבדפוס! 💛\n` +
      `נשמח אם תשאירו לנו ביקורת קצרה בגוגל: https://search.google.com/local/writereview?placeid=ChIJdWBwSp2984gRNGbFgb-Kykc`

    if (win) win.location.href = `https://wa.me/${waNumber}?text=${encodeURIComponent(message)}`

    try {
      const reviewRequestSentAt = Timestamp.now()
      await updateDocument('orders', order.id, { reviewRequestSentAt } as any)
      setOrders(prev => prev.map(o => o.id === order.id ? ({ ...o, reviewRequestSentAt } as any) : o))
    } catch (e) {
      console.error(e)
    }
  }

  // Download a design file through the same-origin, admin-authenticated proxy.
  // The proxy streams with Content-Disposition: attachment, and blob: URLs are
  // same-origin so the `download` attribute is honored (cross-origin Storage
  // URLs silently ignore `download` and open in a new tab instead).
  const downloadDesign = async (
    orderId: string,
    itemIdx: number,
    area: string,
    variant: 'source' | 'upscale',
    order: Order,
  ) => {
    const key = `${orderId}_${itemIdx}_${area}_${variant}`
    if (downloadingKey) return
    setDownloadingKey(key)
    try {
      const token = await auth?.currentUser?.getIdToken()
      if (!token) { alert('נדרשת התחברות מחדש כדי להוריד קבצים'); return }
      const res = await fetch(
        `/api/admin/download-design?orderId=${encodeURIComponent(orderId)}&itemIdx=${itemIdx}&area=${encodeURIComponent(area)}&variant=${variant}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        if (data?.error === 'file_swept_storage') {
          alert("קבצי ההזמנה נמחקו ע\"י ניקוי חירום של אחסון מלא (תקלה שתוקנה) — ניתן לייצר מחדש את קבצי ההדפסה בכפתור 'נסה שוב הגדלה'.")
        } else if (data?.error === 'file_swept') {
          alert('הקבצים של הזמנה זו נמחקו מהאחסון לפי מדיניות 30 הימים (הזמנות ישנות). ההעלאה המקורית של הלקוח אינה זמינה יותר להורדה.')
        } else if (data?.error === 'file_missing') {
          alert('לא נמצא קובץ עיצוב שמור להזמנה הזו — ייתכן שהקובץ לא נשמר בעת ההזמנה. פנה/י לתמיכה.')
        } else {
          alert('ההורדה נכשלה, נסה/י שוב בעוד רגע')
        }
        return
      }
      const blob = await res.blob()
      // blob downloads ignore the response's Content-Disposition — take the
      // server-built name ("{first} {last} {areaName}.{ext}") from the header.
      const filename =
        filenameFromContentDisposition(res.headers.get('content-disposition')) ??
        buildDesignDownloadNames(order, orderId, itemIdx, area, variant, extFor(blob.type)).filename
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(objectUrl)
    } catch {
      alert('ההורדה נכשלה, נסה/י שוב בעוד רגע')
    } finally {
      setDownloadingKey(null)
    }
  }

  const retryUpscale = async (orderId: string) => {
    if (retryingUpscaleOrderId) return
    setRetryingUpscaleOrderId(orderId)
    try {
      const token = await auth?.currentUser?.getIdToken()
      if (!token) { alert('נדרשת התחברות מחדש'); return }
      const res = await fetch('/api/admin/retry-upscale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orderId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (data?.error === 'order_not_paid') alert('אי אפשר להגדיל — ההזמנה לא שולמה')
        else if (data?.error === 'designs_deleted') alert('אי אפשר להגדיל — קבצי העיצוב של ההזמנה הזו נמחקו בניקוי האחסון (הזמנה סגורה), ואין קובץ מקור להגדיל ממנו.')
        else alert('ההפעלה נכשלה, נסה/י שוב בעוד רגע')
        return
      }
      if ((data.created ?? 0) === 0 && (data.sourceMissing ?? 0) > 0) {
        alert('אי אפשר להגדיל — קובץ המקור של העיצוב כבר לא קיים באחסון.')
      } else if ((data.created ?? 0) > 0) {
        alert(`הופעלו ${data.created} הגדלות. ייקח דקה־שתיים — רענן/י את העמוד ותראה/י "פי 4".`)
      } else if ((data.healed ?? 0) + (data.skipped ?? 0) > 0) {
        alert('העיצובים סומנו כמוכנים לדפוס (איכות מקורית גבוהה). רענן/י את העמוד.')
      } else {
        alert('אין עיצובים חדשים להגדלה (כבר קיימת הגדלה, או שאין קובץ מקור שמור).')
      }
    } catch {
      alert('ההפעלה נכשלה, נסה/י שוב בעוד רגע')
    } finally {
      setRetryingUpscaleOrderId(null)
    }
  }

  const handleDelete = async (orderId: string) => {
    if (!confirm('למחוק את ההזמנה?')) return
    try {
      // Only the document goes. The design files are NOT deleted here: an
      // abandoned duplicate and its paid sibling point at the same Storage
      // URLs (re-checkout reuses them), so deleting them with the duplicate
      // destroyed the paid order's print files. Files nothing references any
      // more are collected by the storage cleanup (/admin/costs), which checks
      // every reference first.
      await deleteDocument('orders', orderId)
      setOrders(prev => prev.filter(o => o.id !== orderId))
      if (expandedOrderId === orderId) setExpandedOrderId(null)
    } catch (e) {
      console.error(e)
      alert('שגיאה במחיקת הזמנה')
    }
  }

  const handleExportCSV = () => {
    const rows = [
      ['מספר הזמנה', 'שם לקוח', 'טלפון', 'אימייל', 'תאריך', 'פריטים', 'סכום', 'סטטוס', 'משלוח', 'ניווט בוויז'],
      ...filtered.map(o => [
        `#${o.orderNumber}`,
        `${o.customer.firstName} ${o.customer.lastName}`,
        o.customer.phone,
        o.customer.email || '',
        o.createdAt?.toDate?.()?.toLocaleDateString('he-IL') ?? '',
        String(o.items.reduce((s, i) => s + i.totalQuantity, 0)),
        `₪${o.total}`,
        statusLabels[o.status]?.label ?? o.status,
        o.shipping?.method === 'pickup' ? 'איסוף עצמי' : 'משלוח',
        buildWazeLink(o.shipping)?.url ?? '',
      ])
    ]
    const csv = rows.map(r => r.map(c => `"${c}"`).join(',')).join('\n')
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `orders-${new Date().toISOString().split('T')[0]}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const filtered = orders.filter(o => {
    const matchSearch = !searchTerm ||
      `${o.customer.firstName} ${o.customer.lastName}`.includes(searchTerm) ||
      String(o.orderNumber).includes(searchTerm) ||
      o.customer.phone.includes(searchTerm)
    const matchStatus = filterStatus === 'all' || o.status === filterStatus
    const matchShipping = filterShipping === 'all' || o.shipping?.method === filterShipping
    return matchSearch && matchStatus && matchShipping
  })

  // TICKET-045B — תפוסת הלוקרים מההזמנות שכבר בזיכרון: lockId → מספר ההזמנה
  // שמחזיקה אותו. מקור אמת אחד (שדה locker על ההזמנה), בלי קריאה נוספת.
  const lockerHolders: Record<number, number> = {}
  for (const o of orders) {
    if (o.locker) lockerHolders[o.locker.lockId] = o.orderNumber
  }

  const shippingTabs: { key: 'all' | 'delivery' | 'pickup'; label: string }[] = [
    { key: 'all', label: 'הכל' },
    { key: 'delivery', label: 'משלוח' },
    { key: 'pickup', label: 'איסוף עצמי' },
  ]

  return (
    <div dir="rtl">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-gray-900 mb-2">ניהול הזמנות</h1>
          <p className="text-gray-600">צפייה וניהול כל ההזמנות במערכת</p>
        </div>
        <Button className="bg-gray-900 hover:bg-gray-800 text-white min-h-[44px]" onClick={() => setShowManualForm(true)}>
          + הזמנה ידנית חדשה
        </Button>
      </div>

      {showManualForm && (
        <ManualOrderForm
          onClose={() => setShowManualForm(false)}
          onCreated={(orderNumber) => {
            setShowManualForm(false)
            alert(`הזמנה ידנית #${orderNumber} נשמרה`)
          }}
        />
      )}

      {/* TICKET-045B (החלטה A) — אין דרך סגירה חוץ משני הכפתורים: בלי לחיצה
          על הרקע, בלי Esc ובלי confirm(). הסטטוס שמור בשני המקרים. */}
      {lockerDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="locker-release-question"
            className="w-full max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-xl"
          >
            <p id="locker-release-question" className="text-base font-semibold text-gray-900">
              ההזמנה משויכת ללוקר {lockerDialog.number}. לשחרר את הלוקר?
            </p>
            {lockerDialog.error && (
              <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-700">
                {lockerDialog.error}
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={confirmLockerRelease}
                disabled={lockerDialog.busy}
                className="h-11 w-full rounded-lg bg-gray-900 px-4 text-base font-semibold text-white disabled:opacity-60 sm:flex-1"
              >
                {lockerDialog.busy ? 'משחרר…' : 'שחרר'}
              </button>
              <button
                type="button"
                onClick={() => setLockerDialog(null)}
                className="h-11 w-full rounded-lg border border-gray-300 px-4 text-base font-medium sm:flex-1"
              >
                השאר משויך
              </button>
            </div>
          </div>
        </div>
      )}

      {/* עריכת הזמנה ידנית — הכרטיס מתעדכן לבד מה-onSnapshot */}
      {editingOrder && (
        <ManualOrderForm
          key={editingOrder.id}
          order={editingOrder}
          onClose={() => setEditingOrder(null)}
          onCreated={(orderNumber) => {
            setEditingOrder(null)
            alert(`הזמנה #${orderNumber} עודכנה`)
          }}
        />
      )}

      {/* TICKET-051 — עריכת הזמנת אתר; הכרטיס מתעדכן לבד מה-onSnapshot */}
      {editingSiteOrder && (
        <OrderEditForm
          key={editingSiteOrder.id}
          order={editingSiteOrder}
          onClose={() => setEditingSiteOrder(null)}
          onSaved={() => setEditingSiteOrder(null)}
        />
      )}

      <div className="bg-white rounded-2xl shadow-lg p-6 mb-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="relative">
            <Search className="absolute right-3 top-3 h-5 w-5 text-gray-400" />
            <Input
              placeholder="חיפוש לפי מספר הזמנה, שם לקוח..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pr-10"
            />
          </div>
          <select
            className="border-2 border-gray-200 rounded-lg px-4 py-2 focus:border-yellow-500 focus:outline-none"
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="all">כל הסטטוסים</option>
            {Object.entries(statusLabels).map(([val, { label }]) => (
              <option key={val} value={val}>{label}</option>
            ))}
          </select>
          <div className="flex gap-2">
            <Button className="bg-yellow-500 hover:bg-yellow-600 text-white" onClick={handleExportCSV}>
              <Download className="w-4 h-4 ml-2" />
              ייצוא לCSV
            </Button>
            <Button
              variant="outline"
              className="border-orange-300 text-orange-700 hover:bg-orange-50"
              onClick={async () => {
                const count = await markAbandonedOrders(60)
                if (count > 0) {
                  alert(`${count} הזמנות סומנו כנטושות`)
                  const refreshed = await getAllOrders()
                  setOrders(refreshed)
                } else {
                  alert('אין הזמנות ממתינות ישנות לסימון')
                }
              }}
            >
              סמן נטושים
            </Button>
          </div>
        </div>
      </div>

      {/* Shipping filter tabs */}
      <div className="flex gap-2 mb-4">
        {shippingTabs.map(tab => (
          <button
            key={tab.key}
            onClick={() => setFilterShipping(tab.key)}
            className={`px-5 py-2 rounded-full text-sm font-semibold shadow-md transition-all ${
              filterShipping === tab.key
                ? 'bg-yellow-400 text-white shadow-yellow-200'
                : 'bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            {tab.label}
            <span className={`mr-1.5 text-xs ${filterShipping === tab.key ? 'text-yellow-100' : 'text-gray-400'}`}>
              ({orders.filter(o => tab.key === 'all' || o.shipping?.method === tab.key).length})
            </span>
          </button>
        ))}
      </div>

      {/* Orders List */}
      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-8 h-8 animate-spin text-yellow-500" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-gray-500">
          <Package className="w-12 h-12 mx-auto mb-4 text-gray-300" />
          <p className="text-lg font-medium">אין הזמנות</p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((order) => {
            const isExpanded = expandedOrderId === order.id
            const date = order.createdAt?.toDate?.()?.toLocaleDateString('he-IL') ?? ''
            // TICKET-056 §2 — שעה באותו אזור זמן שהתאריך כבר מוצג בו (ברירת
            // המחדל המקומית), he-IL, 24 שעות. hour12:false ולא hourCycle:
            // המפרט ממפה אותו ל-h23, כלומר חצות היא 00:05 ולא 24:05.
            const time = order.createdAt?.toDate?.()?.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false }) ?? ''
            const customerName = `${order.customer.firstName} ${order.customer.lastName}`
            // שורת התגיות מרונדרת רק כשיש בה תגית — חמשת התנאים כאן הם בדיוק
            // חמשת התנאים של התגיות עצמן, ולכן הם נקראים יחד ונשברים יחד.
            const hasTags = isManualOrder(order) || Boolean(order.shipping?.express) || isRecoveredCustomer(order) || Boolean(order.customer.notes) || Boolean(order.editedAt)
            const waze = buildWazeLink(order.shipping)

            return (
              <div key={order.id} className={`rounded-xl border bg-white shadow overflow-hidden ${order.shipping?.express ? 'border-orange-400 bg-orange-50/70 ring-1 ring-orange-300' : isRecoveredCustomer(order) ? 'border-yellow-400 bg-yellow-50/60 ring-1 ring-yellow-300' : ''}`}>
                {/* Card Header */}
                {/* TICKET-060 — הכותרת המכווצת. במובייל: פס צבע לסטטוס בקצה
                    ההתחלה, ולצידו שלוש שורות גריד — (1) שם הלקוח + הסכום,
                    (2) המטא ואחריו פקד הסטטוס, (3) התגיות + אייקוני הפעולה.
                    **סרגל הכלים של 058 ותא ה-chevron ירדו מהמובייל**:
                    הקשה על הכרטיס פותחת, כהיום.

                    בדסקטופ (sm+) כל העטיפות הופכות ל-contents/flex וחוזרות
                    בדיוק לשורה האחת של efe3526/bcdea55, ולכן כל פקד כאן קיים
                    פעם אחת בלבד — אותו handler, אותו stopPropagation ואותם
                    aria/title. מחלקות המיקום ברשת (row-start/col-start/
                    col-span/justify-self) מתעלמות בתוך flex, ולכן אין להן
                    תאום sm:.

                    למה השמה בגריד ולא מבנה עץ: שורות 1 ו-2 מערבבות את שני
                    צדי האשכול (השם מצד אחד, הסכום ופקד הסטטוס מהשני), ולכן
                    סדר העץ נשאר כפי שהדסקטופ דורש אותו — אין להחליף בין
                    פריטים «כדי שייקראו לפי הסדר». */}
                <div
                  className="relative p-4 sm:p-6 hover:bg-gray-50 transition-colors cursor-pointer sm:static"
                  onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                >
                  {/* פס הסטטוס. `sm:static` על הכותרת הוא חלק מההבטחה ולא
                      קישוט: בלעדיו הכותרת נשארת `relative` גם בדסקטופ, וזה
                      שינוי סגנון מחושב שמפר «אפס הפרש». הצבע נקרא
                      מ-`statusLabels.stripe` — מקור אמת אחד עם התווית ועם
                      צבע הבורר; מפה מקבילה במקום אחר תיפרד מהם בשקט. */}
                  <span
                    data-testid="order-status-stripe"
                    aria-hidden="true"
                    className={`absolute inset-y-0 start-0 w-1.5 sm:hidden ${statusLabels[order.status]?.stripe ?? 'bg-gray-300'}`}
                  />
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 sm:flex sm:items-start sm:justify-between sm:gap-3">
                    <div className="contents sm:flex sm:flex-col sm:flex-1 sm:min-w-0">
                      <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2 sm:min-w-0 sm:text-lg sm:font-semibold">
                        {/* «הזמנה #N» הוא טקסט הדסקטופ בלבד; העתקת המובייל
                            («#N») יושבת בשורת המטא שלמטה, וכל אחת חבויה
                            בנקודת עצירה הפוכה. שתי המחרוזות נבדקות זו מול
                            זו כדי שלא יוכלו להיפרד בשקט, והדסקטופית קפואה:
                            ארבעה קבצי בדיקות מאתרים את הכרטיס דרך
                            getByText('הזמנה #N'), ו-getNodeText קורא טקסט
                            ישיר בלבד. */}
                        <span className="hidden sm:inline">הזמנה #{order.orderNumber}</span>
                        {hasTags && (
                          <div data-testid="order-tags" className="col-start-1 row-start-3 flex flex-wrap items-center gap-1.5 min-w-0 sm:contents">
                            {isManualOrder(order) && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-gray-900 text-white text-xs font-bold px-2.5 py-0.5 whitespace-nowrap">
                                ✍️ ידנית · {paymentMethodLabel((order as any).paymentMethod)}
                              </span>
                            )}
                            {order.shipping?.express && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-orange-500 text-white text-xs font-bold px-2.5 py-0.5 ring-2 ring-orange-300 shadow-sm whitespace-nowrap">⚡ אקספרס</span>
                            )}
                            {isRecoveredCustomer(order) && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-yellow-300 text-yellow-950 text-xs font-bold px-2.5 py-0.5 ring-2 ring-yellow-400 shadow-sm whitespace-nowrap">🎉 לקוח חזר אחרי קופון</span>
                            )}
                            {order.customer.notes && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-400 text-amber-950 text-xs font-bold px-2.5 py-0.5 ring-2 ring-amber-300 shadow-sm animate-pulse">
                                <StickyNote className="w-3.5 h-3.5 shrink-0" />
                                הערה
                              </span>
                            )}
                            {/* TICKET-051 — «נערכה» היא כל הסימן: אין רשימת שינויים, אין
                                היסטוריה ואין הודעה ללקוח. הכמות הערוכה כבר גלויה בשורת
                                «מידה» שמתחת, ולכן אין כאן טקסט נוסף. */}
                            {order.editedAt && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full bg-slate-700 text-white text-xs font-bold px-2.5 py-0.5 ring-2 ring-slate-400 shadow-sm whitespace-nowrap"
                                title={`נערכה ${order.editedAt.toDate?.()?.toLocaleDateString('he-IL') ?? ''}`}
                              >
                                נערכה
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                      {/* בדסקטופ זו שורה אחת מתכווצת, כמו היום: השם ראשון ואחריו
                          התאריך, והחיתוך נופל על סוף השורה. שני פריטי flex כאן
                          נמדדו כתקלה — התאריך הוא nowrap ואינו יורד מתחת למינימום
                          שלו, ולכן כל ההתכווצות נפלה על השם עד 0px ב-768 וב-1024.

                          ⚠️ TICKET-063 — `sm:text-sm` ו-`sm:mt-0.5` כאן אינם
                          קישוט ואינם כפילות של הילדים: הבלוק הזה **הוא**
                          `<p className="text-sm text-gray-600 mt-0.5 truncate">`
                          של a6d0dc3. ה-font-size יושב עליו בגלל ה-strut של תיבת
                          השורה — בלעדיו נמדדו בדפדפן 24px גם כששני הילדים 14px,
                          כלומר שורה גבוהה ב-4px, כרטיס גבוה ב-2px, ומחיקה «…»
                          בגודל ובצבע של טקסט אחר. גם `sm:text-gray-600` כאן הוא
                          של הבלוק ולא כפילות: ה-«…» מצויר ע"י האלמנט שנושא את
                          `text-overflow`, ולכן הוא נצבע בצבעו של הבלוק — לא
                          בצבעו של הילד שאת הטקסט שלו הוא חותך. */}
                      <div className="contents sm:mt-0.5 sm:block sm:min-w-0 sm:truncate sm:text-sm sm:text-gray-600">
                        {/* תא שורה 1 במובייל: «#<מספר> <שם הלקוח>» — בקשת
                            המשתמש («תעלה את המספר הזמנה לשורה של השם של
                            המזמין ובאותו הפונט»), ולכן שתי המחרוזות נושאות
                            את אותם טוקני טיפוגרפיה בדיוק ויש על כך טענת
                            קבוצה-מול-קבוצה.

                            העטיפה היא `sm:contents`: בדסקטופ אין לה תיבה
                            בכלל, ושני הילדים חוזרים להיות ילדי הבלוק
                            המתכווץ (`sm:block sm:min-w-0 sm:truncate`)
                            בדיוק כמו היום. תיבה נוספת בתוך אותו בלוק היא
                            התקלה של 056 — השם ירד שם ל-0px ב-768.

                            ⚠️ `shrink-0` על המספר ו-`min-w-0` על השם הם
                            דרישת עדיפות-התכווצות ולא קישוט: «השם רשאי
                            להיחתך או להישבר — המספר תמיד נראה במלואו».
                            **סדר בעץ אינו מספיק** — ב-056 פריט nowrap סירב
                            להתכווץ וכל ההתכווצות נפלה על השם דווקא משום
                            שהוא היה הראשון.

                            ⚠️ TICKET-063 — שלושת ה-`sm:` על השם
                            (`sm:text-sm sm:font-normal sm:text-gray-600`) מבטלים
                            את שלושת טוקני המובייל שלידם, וזה נראה כמו שארית של
                            ניקוי שלא הושלם. הוא ההפך: המשתמש פסל את השם המודגש
                            **בדסקטופ בלבד** («אמרתי לך לא»), ובמובייל הוא חייב
                            להישאר באותו פונט של המספר שלידו — בקשת 061. אין
                            לאחד את שני הצדדים: הסרת צד אחד מחזירה טיקט. */}
                        <div className="col-start-1 row-start-1 flex min-w-0 items-baseline gap-1.5 sm:contents">
                          <span className="shrink-0 font-bold text-base text-gray-900 sm:hidden">#{order.orderNumber}</span>
                          <span className="min-w-0 font-bold text-base text-gray-900 break-words sm:font-normal sm:text-sm sm:text-gray-600">{customerName}</span>
                        </div>
                        {/* שורת המטא של הדסקטופ: «&bull; תאריך» בלבד. TICKET-063
                            ביטל את השעה שהוסיפה 056 — העתקת המובייל (שורה 2, ליד
                            פקד הסטטוס) היא היחידה שנושאת אותה, ושתיהן נגזרות
                            מאותו `date`. שתי העתקות ולא אחת, כי שני הצדדים באים
                            מתת-עצים שונים ואי אפשר לצרף אותם לתיבה אחת בלי להזיז
                            את הדסקטופ.

                            ⚠️ הרווחים סביב ה-&bull; הם רווחי טקסט בכוונה,
                            ולא `mx` על אלמנט מפריד: ב-a6d0dc3 זו שורה אחת
                            (`{customerName} &bull; {date}`), והמרווח נמדד 12.2px
                            מול 17.3px של `sm:mx-1.5`. הרווח הפותח כתוב כביטוי
                            (`{' '}`) ולא כתו רווח, כדי שעריכה או פורמוט לא
                            יבלעו אותו — הוא הרווח שהפריד שם בין השם למפריד. */}
                        <span className="hidden text-xs text-gray-600 whitespace-nowrap sm:inline sm:text-sm">{' '}&bull; {date}</span>
                      </div>
                    </div>
                    <div className="contents sm:flex sm:items-center sm:gap-2 sm:shrink-0">
                      {/* שורה 3 במובייל: אשכול הפעולות, **אייקון בלבד**, נעוץ
                          לסוף השורה מול התגיות שבהתחלה. בדסקטופ העטיפה היא
                          sm:contents — אין לה תיבה בכלל, ולכן הכפתורים חוזרים
                          להיות פריטי flex של האשכול של efe3526 בלי אף מחלקת
                          ביטול.

                          כל כפתור הוא ריבוע 44px (h-11 w-11) שנפתח בדסקטופ
                          ל-sm:w-auto עם התווית. מחלקות המראה — רקע, צבע טקסט,
                          פינה וצל — יושבות על הבסיס ולא מתחת ל-sm:, כי המובייל
                          והדסקטופ חולקים אותן בדיוק; מה שנשאר sm: הוא רק מה
                          שהמובייל משנה (גובה, רוחב, ריפוד, gap).

                          גבול: היום המקסימום הוא שלוש פעולות — «קופון 5%» דורש
                          נטישת עגלה ו«בקשת ביקורת» דורשת נשלח/הושלם, והם
                          סותרים. פעולה רביעית שתוכל להופיע יחד עם האחרות תרחיב
                          את הטור השני של הגריד ותצמצם את טור השם; למדוד ב-360
                          לפני הוספה. */}
                      <div data-testid="order-actions" className="relative z-10 col-start-2 row-start-3 justify-self-end flex items-center gap-1.5 sm:contents">
                        {/* הכפתור נלחץ בטלפון ליד הרכב, לרוב בשמש ישירה — ולכן האייקון כהה
                            (slate-900 על התכלת של וויז, ניגודיות ~9.5:1) בשני הרוחבים. לא
                            להחליף את צבע הטקסט לתכלת הבהירה "בשביל המיתוג": #33CCFF על
                            רקע בהיר הוא ~1.8:1. */}
                        {waze && (
                          <a
                            href={waze.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`נווט לכתובת בוויז: ${waze.address}`}
                            aria-label={`נווט לכתובת בוויז: ${waze.address}`}
                            className="min-w-0 inline-flex items-center justify-center gap-0.5 h-11 w-11 rounded-lg bg-[#33CCFF] hover:bg-[#1fb6e8] text-slate-900 shadow-sm transition-colors sm:flex-none sm:gap-1 sm:h-8 sm:w-auto sm:px-2.5 sm:min-h-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Navigation className="w-4 h-4 shrink-0" />
                            <span className="hidden text-xs font-bold whitespace-nowrap sm:inline">נווט</span>
                          </a>
                        )}
                        {isRecoveryEligible(order) && !(order as any).recoverySentAt && (
                          <button
                            className="relative min-w-0 inline-flex items-center justify-center gap-0.5 h-11 w-11 rounded-lg bg-green-600 hover:bg-green-700 text-white shadow-sm sm:flex-none sm:gap-1 sm:h-8 sm:w-auto sm:px-2.5 sm:min-h-0"
                            title="קופון 5% החזרת לקוח בוואטסאפ"
                            onClick={(e) => { e.stopPropagation(); handleRowRecovery(order) }}
                          >
                            <MessageCircle className="w-4 h-4" />
                            {/* העתקה אחת לתווית, חבויה במובייל: שתי ההעתקות של
                                058 ירדו יחד עם הסרגל, ואיתן הזוג שיכול היה
                                להיפרד. ה-handler, ה-title וה-aria קיימים פעם
                                אחת ממילא. */}
                            <span className="hidden text-xs font-bold whitespace-nowrap sm:inline">קופון 5% החזרת לקוח</span>
                          </button>
                        )}
                        {isRecoveryEligible(order) && (order as any).recoverySentAt && (
                          <span className="hidden sm:inline text-xs font-bold text-green-600 whitespace-nowrap">✓ נשלחה תזכורת אוטומטית</span>
                        )}
                        {['shipped', 'completed'].includes(order.status) && (
                          <button
                            className="relative min-w-0 inline-flex items-center justify-center gap-0.5 h-11 w-11 rounded-lg bg-amber-500 hover:bg-amber-600 text-white shadow-sm sm:flex-none sm:gap-1 sm:h-8 sm:w-auto sm:px-2.5 sm:min-h-0"
                            title="בקשת ביקורת בוואטסאפ"
                            onClick={(e) => { e.stopPropagation(); handleReviewRequest(order) }}
                          >
                            <Star className="w-4 h-4" />
                            {/* במובייל אין תווית שתישא את ה-✓, ולכן הוא נושא את
                                עצמו כתו נפרד ליד האייקון. שלושת הסימנים (התו,
                                התווית בדסקטופ והנקודה) נגזרים מאותו שדה ונבדקים
                                יחד — ✓ שיישאר רק באחד מהם הוא בדיוק הדריפט
                                שהכפילות מסכנת בו. */}
                            {(order as any).reviewRequestSentAt && (
                              <span className="text-[11px] font-bold leading-none sm:hidden" aria-hidden="true">✓</span>
                            )}
                            <span className="hidden text-xs font-bold whitespace-nowrap sm:inline">בקשת ביקורת{(order as any).reviewRequestSentAt ? ' ✓' : ''}</span>
                            {(order as any).reviewRequestSentAt && (
                              // הסרגל ירד והכפתור צף שוב, ולכן הנקודה חוזרת
                              // לפינה שמחוץ לכפתור בשני הרוחבים — כמו ב-efe3526,
                              // ובלי בן-זוג ב-sm:.
                              <span className="absolute -top-1 -left-1 w-2.5 h-2.5 rounded-full bg-amber-300 ring-2 ring-white" />
                            )}
                          </button>
                        )}
                        {/* כפתור העריכה של הזמנת אתר הוא 44px גם בדסקטופ
                            (TICKET-051), ולכן sm:h-11 ולעולם לא sm:h-8 —
                            היוצא מן הכלל היחיד באשכול. */}
                        {!isManualOrder(order) && (
                          <button
                            className="min-w-0 inline-flex items-center justify-center gap-0.5 h-11 w-11 rounded-lg bg-gray-900 hover:bg-gray-800 text-white shadow-sm sm:flex-none sm:gap-1 sm:h-11 sm:w-auto sm:px-2.5 sm:min-h-0"
                            title={`עריכת הזמנה #${order.orderNumber}`}
                            aria-label={`עריכת הזמנה #${order.orderNumber}`}
                            onClick={(e) => { e.stopPropagation(); setEditingSiteOrder(order) }}
                          >
                            <Pencil className="w-4 h-4" />
                            <span className="hidden text-xs font-bold whitespace-nowrap sm:inline">ערוך</span>
                          </button>
                        )}
                        {isManualOrder(order) && (
                          <button
                            className="min-w-0 inline-flex items-center justify-center gap-0.5 h-11 w-11 rounded-lg bg-gray-900 hover:bg-gray-800 text-white shadow-sm sm:flex-none sm:gap-1 sm:h-8 sm:w-auto sm:px-2.5 sm:min-h-0"
                            title="עריכת ההזמנה הידנית"
                            aria-label="עריכת ההזמנה הידנית"
                            onClick={(e) => { e.stopPropagation(); setEditingOrder(order) }}
                          >
                            <Pencil className="w-4 h-4" />
                            <span className="hidden text-xs font-bold whitespace-nowrap sm:inline">ערוך</span>
                          </button>
                        )}
                      </div>
                      {/* שורה 2 במובייל: תאריך ושעה ואחריהם גלולת הסטטוס,
                          באותה תיבה. בדסקטופ העטיפה היא sm:contents והמטא
                          שבתוכה `sm:hidden`, ולכן היא אינה מוסיפה לאשכול אף
                          פריט — פריט עם display:none אינו יוצר גם gap.

                          מספר ההזמנה עזב את השורה הזאת לשורה 1 (TICKET-061),
                          ואיתו שני המפרידים: זה שלפניו, וזה שאחרי השעה —
                          הוא חיבר שני רצפי טקסט, ולפני גלולה עם מסגרת ורקע
                          הוא נקודה תלויה באוויר. */}
                      <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-x-1 sm:contents">
                        <span className="text-xs text-gray-600 whitespace-nowrap sm:hidden">{date} {time}</span>
                        {/* ⚠️ העטיפה הזאת היא מה שמונע מהכרטיס להיפתח כששינו
                            סטטוס — הדרישה המפורשת של הטיקט. היא עובדת מאז
                            a6d0dc3, ולכן קל להסיר אותה «כי היא מיותרת»: מוטנט
                            שהסיר אותה הפיל את הטענה עליה (TICKET-060), כלומר
                            יש לה גלאי. אין להסיר. */}
                        <div className="relative" onClick={(e) => e.stopPropagation()}>
                          {/* הגלולה חזרה (TICKET-061, בלשון המשתמש «שים את
                              הסטטוס בתוך אמבטיה כמו מקודם … תחזיר את
                              האמבטיה»): הבורר **עצמו** הוא מה שנראה, עם רקע
                              `color` של הסטטוס, פינה, מסגרת ו-ChevronDown
                              בתוכו — בשני הרוחבים, כפי שהיה עד 060.

                              ⚠️ ואין כאן `-my-3.5`, בכוונה. ב-060 תיבת
                              ההקשה הייתה שקופה (בורר ב-opacity-0 פרוס על
                              תווית טקסט), ולכן גלישה של 14px לכל צד לא
                              נראתה והשוליים השליליים קיצצו רק את תרומתה
                              לשורה. הגלולה **צבועה**, ולכן אותה גלישה הייתה
                              נראית: נמדד על הבסיס 46e1869 באותו סקריפט
                              (boxes/m061) שהתיבה הגולשת חופפת את כפתורי
                              הפעולה ב-8px ואת דיו השם ב-5px — ב-390, ב-360
                              וב-320 — וההקשות עליהם ניצלו רק בזכות ה-`z-10`
                              על אשכול הפעולות. אחרי המעבר: אפס חפיפות
                              ב-360 וב-390. לכן הגלולה תופסת את מקומה בשורה,
                              והמחיר הוא גובה הכרטיס (130→158) — כפי ששולם
                              לפני 060. אין להחזיר את `-my-3.5` «כדי לכווץ
                              את הכרטיס»; יש על כך טענה ב-
                              order-card-mobile-stripe.test.tsx. */}
                          <select
                            className={`appearance-none rounded-lg pl-7 pr-3 py-1.5 h-11 sm:h-auto text-xs font-semibold whitespace-nowrap cursor-pointer border border-gray-200 shadow-sm outline-none focus:ring-2 focus:ring-yellow-400 focus:border-yellow-400 ${statusLabels[order.status]?.color ?? 'bg-gray-100 text-gray-700'}`}
                            value={order.status}
                            onChange={(e) => handleStatusChange(order.id, e.target.value)}
                          >
                            {Object.entries(statusLabels).map(([val, { label }]) => (
                              <option key={val} value={val} disabled={val === 'pending_payment'}>{label}</option>
                            ))}
                          </select>
                          <ChevronDown className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
                        </div>
                      </div>
                      {/* שורה 1 בטור השני: הסכום. נעוץ לקצה (justify-self-end)
                          ולכן הוא באותו מקום בכל כרטיס גם כשרוחב הסכום משתנה —
                          ₪370 מול ₪1234.5. העטיפה היא sm:contents: בדסקטופ אין
                          לה תיבה בכלל, וקבוצת הסכום נשארת פריט flex אחד עם
                          ה-gap-1.5 שלה. **אין למסס את הקבוצה הפנימית** — ה-gap
                          שלה היה מתחלף ב-sm:gap-2 של האשכול, כלומר 2px הזזה
                          בדסקטופ בכל כרטיס עם 🎟️ (ממצא TICKET-057).

                          ה-chevron חזר לכאן מהסרגל של 058 — אבל **דסקטופ
                          בלבד**: במובייל אין chevron כלל, וההקשה על הכרטיס היא
                          מה שפותח. אין לו handler משלו גם בדסקטופ. */}
                      <div className="col-start-2 row-start-1 justify-self-end sm:contents">
                        <div className="flex items-center gap-1.5 whitespace-nowrap">
                          {order.couponCode && (
                            <span className="hidden sm:inline-flex items-center bg-green-100 text-green-800 font-bold px-2 py-0.5 rounded-full text-xs" title={`קופון ${order.couponCode}`}>🎟️</span>
                          )}
                          <span className="font-bold text-base sm:text-lg">₪{(order as any).paymentSum || order.total}</span>
                        </div>
                        <div className="hidden p-1 shrink-0 sm:block sm:order-last">
                          {isExpanded ? <ChevronUp className="w-5 h-5 text-gray-400" /> : <ChevronDown className="w-5 h-5 text-gray-400" />}
                        </div>
                      </div>
                      <button
                        className="h-8 rounded-md text-red-500 hover:text-red-700 hover:bg-red-50 p-1.5 hidden sm:block"
                        title="מחק הזמנה"
                        aria-label="מחק הזמנה"
                        onClick={(e) => { e.stopPropagation(); handleDelete(order.id) }}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
                {/* Expanded Content */}
                {isExpanded && (
                  <div className="p-4 sm:p-6 pt-0 border-t bg-gray-50">
                    {order.shipping?.express && (
                      <div className="mt-4 sm:mt-6 mb-2 rounded-xl border-2 border-orange-500 bg-orange-50 px-4 py-3 shadow-lg shadow-orange-200/60">
                        <span className="text-orange-700 font-extrabold text-base sm:text-lg">⚡ אקספרס — 1-2 ימי עסקים!</span>
                        <span className="mr-2 text-sm font-bold text-red-600">
                          {isManualOrder(order)
                            ? `(הזמנה ידנית • ${order.shipping.method === 'pickup' ? 'איסוף עצמי' : 'משלוח'})`
                            : `(+₪${order.shipping.expressCost ?? 50} • איסוף עצמי בתיאום מראש)`}
                        </span>
                      </div>
                    )}
                    {order.customer.notes && (
                      <div className="mt-4 sm:mt-6 mb-2 rounded-xl border-2 border-amber-500 bg-amber-50 shadow-lg shadow-amber-200/60 overflow-hidden animate-note-flash">
                        <div className="flex items-center gap-2 bg-amber-400 px-4 py-2.5 text-amber-950 font-extrabold text-base sm:text-lg">
                          <StickyNote className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" />
                          <span>הערות</span>
                        </div>
                        <p className="px-4 py-3 text-amber-900 font-bold text-base sm:text-lg whitespace-pre-wrap break-words leading-relaxed">
                          {order.customer.notes}
                        </p>
                      </div>
                    )}
                    {(order as any).recoveredFromOrderId && (
                      <div className="mt-4 sm:mt-6 mb-2 text-sm font-bold text-yellow-800">
                        🎉 חזר מעגלה נטושה{(order as any).recoveredFromOrderNumber ? ` #${(order as any).recoveredFromOrderNumber}` : ''}
                      </div>
                    )}
                    {isRecoveryEligible(order) && (
                      <div className="mt-4 sm:mt-6 mb-2 flex flex-wrap items-center gap-3 rounded-xl border-2 border-green-500 bg-green-50 p-4">
                        {!(order as any).recoverySentAt ? (
                          <button
                            className="inline-flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg px-5 py-2.5 shadow-md transition-colors"
                            onClick={() => handleRowRecovery(order)}
                          >
                            <MessageCircle className="w-5 h-5" />
                            🛒 שחזור עגלה בוואטסאפ
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 bg-green-100 text-green-800 text-xs font-bold px-2.5 py-1 rounded-full">
                            ✓ נשלחה תזכורת אוטומטית
                            {(order as any).recoverySentAt?.toDate?.() && (
                              <span className="font-normal">
                                ({(order as any).recoverySentAt.toDate().toLocaleDateString('he-IL')})
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    )}
                    {(order as any).syncHealedAt && (
                      <div className="mt-4 sm:mt-6 mb-2">
                        <span className="inline-flex items-center gap-1 bg-amber-100 text-amber-800 text-xs font-bold px-2.5 py-1 rounded-full">
                          ⚠️ סנכרון עיצובים תוקן אוטומטית בתשלום
                          {(order as any).syncHealedAt?.toDate?.() && (
                            <span className="font-normal">
                              ({(order as any).syncHealedAt.toDate().toLocaleDateString('he-IL')})
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    {order.shipping?.method === 'pickup' && (order as any).pickupReadySentAt && (
                      <div className="mt-4 sm:mt-6 mb-2">
                        <span className="inline-flex items-center gap-1 bg-green-100 text-green-800 text-xs font-bold px-2.5 py-1 rounded-full">
                          📦 נשלחה הודעת מוכן לאיסוף ✓
                          {(order as any).pickupReadySentAt?.toDate?.() && (
                            <span className="font-normal">
                              ({(order as any).pickupReadySentAt.toDate().toLocaleDateString('he-IL')})
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 pt-4 sm:pt-6">
                      {/* Left Column: Customer + Shipping + Status */}
                      <div className="space-y-6">
                        {/* Customer Details */}
                        <div>
                          <h3 className="font-semibold text-gray-900 mb-4 flex items-center">
                            <User className="w-5 h-5 ml-2" />
                            פרטי לקוח
                          </h3>
                          <div className="space-y-3 bg-white p-4 rounded-lg">
                            <div className="flex items-center">
                              <User className="w-4 h-4 text-gray-400 ml-2" />
                              <span>{customerName}</span>
                              {customerName.trim() && <CopyFieldButton value={customerName} field="שם" />}
                            </div>
                            {/* הכפתור הוא אח של הקישור ולא בתוכו — כפתור בתוך <a href="tel:…"> גם מעתיק וגם מחייג.
                                העטיפה היא flex רק מ-md: מתחת לזה היא div רגיל, והקישור (שהוא עצמו flex) ממלא
                                את השורה כמו לפני הטיקט, כדי שלא יתכווץ שטח הלחיצה לחיוג בטלפון */}
                            <div className="md:flex md:items-center">
                              <a href={`tel:${order.customer.phone}`} className="flex items-center hover:text-blue-600">
                                <Phone className="w-4 h-4 text-gray-400 ml-2" />
                                <span>{order.customer.phone}</span>
                              </a>
                              {order.customer.phone && <CopyFieldButton value={order.customer.phone} field="טלפון" />}
                            </div>
                            {order.customer.email && (
                              <div className="md:flex md:items-center">
                                <a href={`mailto:${order.customer.email}`} className="flex items-center hover:text-blue-600">
                                  <Mail className="w-4 h-4 text-gray-400 ml-2" />
                                  <span>{order.customer.email}</span>
                                </a>
                                <CopyFieldButton value={order.customer.email} field="אימייל" />
                              </div>
                            )}
                            {/* TICKET-038 — טלפון משני נשמר בהזמנות ידניות מאז ומעולם ולא הוצג כאן */}
                            {order.customer.phoneSecondary && (
                              <div className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
                                <span className="font-semibold text-gray-700">טלפון משני:</span>
                                <div className="md:flex md:items-center">
                                  <a href={`tel:${order.customer.phoneSecondary}`} className="text-gray-900 hover:text-blue-600 flex items-center">
                                    <Phone className="w-4 h-4 text-gray-400 ml-2" />
                                    <span>{order.customer.phoneSecondary}</span>
                                  </a>
                                  <CopyFieldButton value={order.customer.phoneSecondary} field="טלפון משני" />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Shipping */}
                        <div>
                          <h3 className="font-semibold text-gray-900 mb-4 flex items-center">
                            <MapPin className="w-5 h-5 ml-2" />
                            משלוח
                          </h3>
                          <div className="bg-white p-4 rounded-lg">
                            {order.shipping?.method === 'pickup' ? (
                              <div className="space-y-2">
                                <div className="font-medium text-green-600">איסוף עצמי</div>
                                <div className="text-gray-600">ראשון לציון</div>
                                {order.shipping.express && (
                                  <div className="font-bold text-orange-600">⚡ אקספרס — 1-2 ימי עסקים!</div>
                                )}
                              </div>
                            ) : order.shipping?.address ? (
                              <div className="space-y-2">
                                <div className="font-medium text-blue-600 mb-2">משלוח עד הבית</div>
                                {/* אקספרס במשלוח — רק בהזמנה ידנית (באתר אקספרס הוא לאיסוף בלבד) */}
                                {order.shipping.express && (
                                  <div className="font-bold text-orange-600">⚡ אקספרס</div>
                                )}
                                {(() => {
                                  const addr = order.shipping.address as any
                                  // For old orders: if `number` contains "/" (e.g. "1/59"), split into building/apartment
                                  let buildingNum = addr.number || ''
                                  let aptNum = addr.apartment || ''
                                  if (!aptNum && buildingNum.includes('/')) {
                                    const [b, a] = buildingNum.split('/')
                                    buildingNum = b.trim()
                                    aptNum = a.trim()
                                  }
                                  return (
                                    <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
                                      {/* TICKET-038 — הכפתור יושב בתוך תא הערך, אחרי הערך, ולא כעמודה שלישית */}
                                      <span className="font-semibold text-gray-700">רחוב:</span>
                                      <span className="text-gray-900">{addr.street || '—'}{addr.street && <CopyFieldButton value={addr.street} field="רחוב" />}</span>

                                      <span className="font-semibold text-gray-700">מספר:</span>
                                      <span className="text-gray-900">{buildingNum || '—'}{buildingNum && <CopyFieldButton value={buildingNum} field="מספר" />}</span>

                                      <span className="font-semibold text-gray-700">דירה:</span>
                                      <span className="text-gray-900">{aptNum || '—'}{aptNum && <CopyFieldButton value={aptNum} field="דירה" />}</span>

                                      <span className="font-semibold text-gray-700">קומה:</span>
                                      <span className="text-gray-900">{addr.floor || '—'}{addr.floor && <CopyFieldButton value={addr.floor} field="קומה" />}</span>

                                      <span className="font-semibold text-gray-700">כניסה:</span>
                                      <span className="text-gray-900">{addr.entrance || '—'}{addr.entrance && <CopyFieldButton value={addr.entrance} field="כניסה" />}</span>

                                      <span className="font-semibold text-gray-700">עיר:</span>
                                      <span className="text-gray-900">{addr.city || '—'}{addr.city && <CopyFieldButton value={addr.city} field="עיר" />}</span>
                                    </div>
                                  )
                                })()}
                                {/* אייקון כהה בכוונה (ראו ההערה בכרטיס ההזמנה) — קריאות בשמש חשובה כאן מהמיתוג */}
                                {waze && (
                                  <a
                                    href={waze.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={`נווט לכתובת בוויז: ${waze.address}`}
                                    aria-label={`נווט לכתובת בוויז: ${waze.address}`}
                                    className="inline-flex items-center justify-center gap-2 bg-[#33CCFF] hover:bg-[#1fb6e8] text-slate-900 font-bold rounded-lg px-5 min-h-[44px] shadow-md transition-colors mt-2"
                                  >
                                    <Navigation className="w-5 h-5 shrink-0" />
                                    נווט בוויז
                                  </a>
                                )}
                                {order.shipping.additionalPhone && (
                                  <div className="grid grid-cols-[auto_1fr] gap-x-3 text-sm pt-1">
                                    <span className="font-semibold text-gray-700">טלפון נוסף:</span>
                                    <div className="md:flex md:items-center">
                                      <a href={`tel:${order.shipping.additionalPhone}`} className="text-gray-900 hover:text-blue-600 flex items-center">
                                        <Phone className="w-4 h-4 text-gray-400 ml-2" />
                                        <span>{order.shipping.additionalPhone}</span>
                                      </a>
                                      <CopyFieldButton value={order.shipping.additionalPhone} field="טלפון נוסף" />
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <p className="text-sm text-gray-500">—</p>
                            )}
                          </div>
                        </div>

                        {/* TICKET-045B — «לוקר», בהזמנת איסוף עצמי בלבד */}
                        {order.shipping?.method === 'pickup' && (
                          <OrderLockerBlock
                            order={order}
                            locks={locks}
                            locksError={locksError}
                            occupiedBy={lockerHolders}
                            onRequestLocks={loadLocks}
                            onLockerChange={handleLockerChange}
                          />
                        )}

                        {/* Status Update */}
                        <div>
                          <h3 className="font-semibold text-gray-900 mb-4">עדכון סטטוס</h3>
                          <select
                            className="w-full border border-gray-200 rounded-md px-3 py-2 text-sm bg-white shadow-sm focus:outline-none focus:ring-1 focus:ring-yellow-400"
                            value={order.status}
                            onChange={(e) => handleStatusChange(order.id, e.target.value)}
                          >
                            {Object.entries(statusLabels).map(([val, { label }]) => (
                              <option key={val} value={val} disabled={val === 'pending_payment'}>{label}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Right Column: Order Items */}
                      <div>
                        <h3 className="font-semibold text-gray-900 mb-4 flex items-center">
                          <Package className="w-5 h-5 ml-2" />
                          פרטי הזמנה
                        </h3>
                        {/* TICKET-032 — כל קבצי הדפוס של ההזמנה בזיפ אחד, לחיצה אחת:
                            רטריי הגדלה, המתנה שההגדלות ייגמרו, ואז הורדה ואריזה */}
                        <OrderZipButton
                          className="mb-4"
                          order={order}
                          active={zipOrderId === order.id}
                          locked={zipOrderId !== null && zipOrderId !== order.id}
                          onStart={() => setZipOrderId(order.id)}
                          onEnd={() => setZipOrderId(null)}
                        />
                        <div className="space-y-4">
                          {order.items.map((item, idx) => {
                            const fabricName = item.fabricType ? (fabricLabels[item.fabricType] ?? item.fabricType) : ''
                            // מוצר "אחר" מהזמנה ידנית (productType:'other', lib/manual-order.ts): שם חופשי — מוצג כמו שהוא
                            const isOther = (item.productType as string) === 'other'
                            const productName = isOther ? (item.specialProductName ?? '') : `${productLabels[item.productType] ?? item.productType}${fabricName ? ` ${typeLabelAfterNoun(item.fabricType!, fabricName)}` : ''} ${item.productType === 'tshirt' ? 'מעוצבת' : 'מעוצב'}`

                            return (
                              <div key={idx} className="bg-white border rounded-lg p-4">
                                {/* Item Header */}
                                <div className="flex justify-between items-start mb-3">
                                  <h4 className="font-medium">{productName}</h4>
                                  {!isManualOrder(order) && <div className="text-left">
                                    <div className="font-bold">₪{Math.round((item.totalPrice ?? 0) * 100) / 100}</div>
                                    <div className="text-sm text-gray-500">{item.totalQuantity} יח&apos; &times; ₪{Math.round((item.pricePerUnit ?? 0) * 100) / 100}</div>
                                  </div>}
                                </div>

                                {/* Item Details Grid */}
                                <div className="grid grid-cols-2 gap-3 text-sm mb-4">
                                  {item.fabricType && <div><strong>סוג:</strong> {fabricName}</div>}
                                  {isOther
                                    ? item.color && <div><strong>צבע/פרטים:</strong> {item.color}</div>
                                    : <div><strong>צבע:</strong> {colorLabels[item.color] ?? item.color}</div>}
                                  {item.sizes && item.sizes.length > 0 && (
                                    <div><strong>מידה:</strong> {item.sizes.map(s => `${isOther ? sizeLabel(s.size) : s.size}(${s.quantity})`).join(', ')}</div>
                                  )}
                                  <div><strong>כמות:</strong> {item.totalQuantity}</div>
                                </div>

                                {/* Design Files */}
                                {item.designs && item.designs.length > 0 && (
                                  <div className="border-t pt-3">
                                    <div className="flex items-center gap-3 mb-2">
                                      <h5 className="font-medium text-gray-900">קבצי עיצוב:</h5>
                                      {order.designsDeleted && (
                                        order.designsDeletedReason === 'storage_limit' ? (
                                          <span className="text-xs text-red-600">⚠️ נמחקו בניקוי חירום של אחסון מלא — לשחזור: &apos;נסה שוב הגדלה&apos;</span>
                                        ) : (
                                          <span className="text-xs text-amber-600">⚠️ קבצים נמחקו — 30+ יום</span>
                                        )
                                      )}
                                      {!isManualOrder(order) && <button
                                        type="button"
                                        onClick={() => retryUpscale(order.id)}
                                        disabled={retryingUpscaleOrderId === order.id}
                                        className="text-xs text-blue-600 hover:text-blue-800 underline disabled:opacity-60"
                                      >
                                        {retryingUpscaleOrderId === order.id
                                          ? <span className="inline-flex items-center"><Loader2 className="w-3 h-3 ml-1 animate-spin" />מגדיל…</span>
                                          : '🔄 נסה שוב הגדלה'}
                                      </button>}
                                    </div>
                                    <div className="grid grid-cols-1 gap-2">
                                      {item.designs.map((d, di) => {
                                        const upscale = order.upscales?.[`${idx}_${d.area}`]
                                        return (
                                        <div key={di} className="flex items-center justify-between gap-2 flex-wrap bg-blue-50 p-3 rounded">
                                          <div className="flex items-center">
                                            <div className="w-12 h-12 bg-gray-200 rounded mr-3 overflow-hidden flex-shrink-0">
                                              {/* eslint-disable-next-line @next/next/no-img-element */}
                                              <img src={d.imageUrl} alt={d.areaName ?? d.area} className="w-full h-full object-cover" />
                                            </div>
                                            <div>
                                              <span className="text-sm font-medium">{d.areaName ?? d.area}</span>
                                              {/* How much bigger than default this print is — the owner
                                                  sets the physical size from it. */}
                                              {normalizeEnlarge(item.productType, d.area, d.enlarge) > 0 && (
                                                <span className="mr-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-bold text-green-700">
                                                  {enlargeLabel(normalizeEnlarge(item.productType, d.area, d.enlarge))}
                                                </span>
                                              )}
                                              {(() => {
                                                const info = isManualOrder(order) ? null : upscaleStatusInfo(upscale)
                                                if (!info) return null
                                                const toneClass = info.tone === 'error' ? 'text-red-600' : info.tone === 'warn' ? 'text-amber-600' : 'text-gray-500'
                                                return <div className={`text-xs mt-0.5 ${toneClass}`}>{info.text}</div>
                                              })()}
                                            </div>
                                          </div>
                                          {upscale?.status === 'done' && upscale.url ? (
                                            <div className="flex items-center gap-3">
                                              <button
                                                type="button"
                                                onClick={() => downloadDesign(order.id, idx, d.area, 'upscale', order)}
                                                disabled={downloadingKey === `${order.id}_${idx}_${d.area}_upscale`}
                                                className="inline-flex items-center justify-center gap-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium min-h-[44px] rounded-md px-3 transition-colors disabled:opacity-60"
                                              >
                                                {downloadingKey === `${order.id}_${idx}_${d.area}_upscale`
                                                  ? <Loader2 className="w-4 h-4 ml-1 animate-spin" />
                                                  : <Download className="w-4 h-4 ml-1" />}
                                                {upscale.alreadyHighRes ? 'הורדה לדפוס ✨ (איכות מקורית גבוהה)' : 'הורדה לדפוס ✨ (פי 4)'}
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => downloadDesign(order.id, idx, d.area, 'source', order)}
                                                disabled={downloadingKey === `${order.id}_${idx}_${d.area}_source`}
                                                className="text-xs text-blue-600 hover:text-blue-800 underline py-3 disabled:opacity-60"
                                              >
                                                מקור
                                              </button>
                                            </div>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() => downloadDesign(order.id, idx, d.area, 'source', order)}
                                              disabled={downloadingKey === `${order.id}_${idx}_${d.area}_source`}
                                              className="inline-flex items-center justify-center gap-1 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium h-8 rounded-md px-3 transition-colors disabled:opacity-60"
                                            >
                                              {downloadingKey === `${order.id}_${idx}_${d.area}_source`
                                                ? <Loader2 className="w-4 h-4 ml-1 animate-spin" />
                                                : <Download className="w-4 h-4 ml-1" />}
                                              הורד
                                            </button>
                                          )}
                                        </div>
                                        )
                                      })}
                                    </div>
                                  </div>
                                )}
                                {/* TICKET-006 — תצוגה תלת-ממדית חיה של הפריט מכל הזוויות (כל מוצר שיש לו
                                    מודל תלת-ממד, TICKET-039). נטענת רק בלחיצה, ולא מייצרת שום קובץ באחסון */}
                                <OrderItem3DButton className="mt-3" item={item} orderNumber={order.orderNumber} index={idx} />

                                {/* רק בהזמנות ידניות — לקוחות האתר עיצבו בעצמם. קבצי הזמנה ישנה נמחקו בניקוי — אין ממה לבנות סקיצה */}
                                {isManualOrder(order) && !(order as any).designsDeleted && (
                                  <SketchLinkButton
                                    className="mt-3"
                                    item={item}
                                    phone={order.customer.phone}
                                    label={`הזמנה #${order.orderNumber} · ${customerName}`}
                                  />
                                )}
                              </div>
                            )
                          })}

                          {/* Order Total */}
                          <div className="bg-gray-100 p-4 rounded-lg">
                            {(order.subtotal ?? 0) > 0 && (
                              <div className="flex justify-between items-center text-sm text-gray-600 mb-2">
                                <span>סכום ביניים</span>
                                <span>₪{Math.round((order.subtotal ?? 0) * 100) / 100}</span>
                              </div>
                            )}
                            {/* Coupon/discount line — shown also when only couponCode exists
                                (pre-fix orders may have a coupon without a discount amount) */}
                            {((order.discount ?? 0) > 0 || order.couponCode) && (
                              <div className="flex justify-between items-center text-sm mb-2">
                                <span className="flex items-center gap-2 text-gray-600">
                                  הנחה
                                  {order.couponCode && (
                                    <span className="inline-flex items-center gap-1 bg-green-100 text-green-800 font-bold px-2 py-0.5 rounded-full text-xs whitespace-nowrap">
                                      🎟️ קופון {order.couponCode}
                                    </span>
                                  )}
                                </span>
                                <span className="text-green-600 font-medium">
                                  {(order.discount ?? 0) > 0 ? `-₪${Math.round((order.discount ?? 0) * 100) / 100}` : '—'}
                                </span>
                              </div>
                            )}
                            {isManualOrder(order) ? (
                              <div className="flex justify-between items-center text-sm text-gray-600 mb-2">
                                <span>הזמנה ידנית · אמצעי תשלום</span>
                                <span className="font-semibold text-gray-900">{paymentMethodLabel((order as any).paymentMethod)}</span>
                              </div>
                            ) : (
                            <div className="flex justify-between items-center text-sm text-gray-600 mb-2">
                              <span>{order.shipping?.method === 'pickup' ? 'איסוף עצמי' : 'משלוח'}</span>
                              <span>{order.shipping?.method === 'pickup' ? 'חינם' : `₪${order.shipping?.cost ?? 35}`}</span>
                            </div>
                            )}
                            {order.shipping?.express && (
                              <div className="flex justify-between items-center text-sm font-bold text-orange-600 mb-2">
                                <span>אקספרס ⚡</span>
                                <span>{isManualOrder(order) ? 'כלול בסכום' : `₪${order.shipping.expressCost ?? 50}`}</span>
                              </div>
                            )}
                            {(order as any).paymentSum && (order as any).paymentSum !== order.total && (
                              <div className="flex justify-between items-center text-sm text-gray-400 line-through">
                                <span>מחיר לפני הנחה:</span>
                                <span>₪{order.total}</span>
                              </div>
                            )}
                            <div className="flex justify-between items-center text-lg font-bold border-t pt-2">
                              <span>סה&quot;כ ששולם:</span>
                              <span>₪{(order as any).paymentSum || order.total}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Mobile delete button */}
                    <div className="sm:hidden pt-4 border-t mt-4">
                      <button
                        className="w-full flex items-center justify-center gap-2 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg py-3 text-sm font-medium transition-colors"
                        onClick={() => handleDelete(order.id)}
                      >
                        <Trash2 className="w-4 h-4" />
                        מחק הזמנה
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
