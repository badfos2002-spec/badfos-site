'use client'

/**
 * TICKET-051 — עריכת הזמנת אתר: מידות ואזורי הדפסה בלבד.
 *
 * מכוון לעורך קטן ולא ל-ManualOrderForm עם שדות נעולים: אין כאן מוצר, סוג בד,
 * צבע, פרטי לקוח, משלוח או תשלום — ולכן גם אין מסלול שבו אחד מהם נשלח בטעות.
 * **המחיר אינו משתנה**, ולכן אין בטופס הזה שדה כסף אחד.
 *
 * המטען נושא `index` + `sizes` + פעולות אזור מפורשות, ולא אובייקטי פריט שלמים:
 * `persistDesignImageUrl` (upscale-order.ts) כותב `imageUrl` מאחורי גבו של
 * הלקוח, ולכן החזרת פריט שלם מהמסך הייתה מחזירה url מת ומוחקת רשומת upscale
 * תקינה. אזור שלא נגעו בו אינו נשלח כלל.
 *
 * המחרוזות כולן מממשק העריכה הקיים באדמין (ManualOrderForm) — R35.
 */
import { useMemo, useState } from 'react'
import { Loader2, Trash2, X } from 'lucide-react'
import { areaOptions, sizeOptions, MAX_QUANTITY } from '@/lib/manual-order'
import { isCustomerOrderableSize } from '@/lib/constants'
import { uploadDesignFile, generateUniqueFileName } from '@/lib/storage'
import { preparePrintFile, printUploadErrorMessage } from '@/lib/print-image'
import { adminFetch } from '@/lib/admin-fetch'
import { sizeLabel } from '@/lib/daily-orders'
import type { Order } from '@/lib/types'

type AreaOp = { op: 'set'; imageUrl: string; fileName: string } | { op: 'remove' }

interface Props {
  order: Order
  onClose: () => void
  onSaved: () => void
}

export default function OrderEditForm({ order, onClose, onSaved }: Props) {
  const items = useMemo(() => (Array.isArray(order.items) ? order.items : []), [order.items])

  /** כמויות לפי מידה, per item — מאותחל ממה שההזמנה נושאת. */
  const [quantities, setQuantities] = useState<Record<number, Record<string, number>>>(() =>
    Object.fromEntries(items.map((item, idx) => [
      idx,
      Object.fromEntries((item.sizes ?? []).map(s => [s.size, Number(s.quantity) || 0])),
    ]))
  )
  const [areaOps, setAreaOps] = useState<Record<number, Record<string, AreaOp>>>({})
  const [uploading, setUploading] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  /**
   * המידות שמוצגות לשורה: הקטלוג של היום **ועוד** מידות שההזמנה כבר נושאת.
   * הזמנה ישנה שנושאת מידה שכבר אינה נמכרת נשארת ניתנת לעריכה — אותה הקלה
   * בדיוק שהשרת מיישם, ולכן המסך והשרת מסכימים מה חוקי.
   *
   * TICKET-062 — הקטלוג מסונן ב-`isCustomerOrderableSize`, בדיוק כמו בשרת
   * (lib/order-edit.ts). **סינון ולא החלפה:** `sizeOptions` הוא היחיד שמכיר
   * מידות ילדים/תינוקות/ONE_SIZE, ומעבר ל-`customerSizes` היה מוחק את השורות
   * האלה מהמסך. 4XL שההזמנה כבר נושאת חוזרת דרך `stored` שמתחתיו — היא נופלת
   * מהקטלוג ולכן נוספת כשורה מוקנית, ניתנת לעריכת כמות.
   */
  const sizesFor = (idx: number) => {
    const item = items[idx]
    const catalog = sizeOptions(item.productType, item.fabricType ?? '', item.color)
      .filter(s => isCustomerOrderableSize(s.id, item.productType, item.fabricType ?? ''))
    const stored = (item.sizes ?? []).map(s => s.size).filter(s => !catalog.some(c => c.id === s))
    return [...catalog, ...stored.map(id => ({ id, name: sizeLabel(id) }))]
  }

  /** אזורי ההדפסה שמוצגים: הקטלוג של היום ועוד אזורים שההזמנה כבר מדפיסה. */
  const areasFor = (idx: number) => {
    const item = items[idx]
    const catalog = areaOptions(item.productType, item.fabricType ?? '')
    const stored = (item.designs ?? [])
      .filter(d => !catalog.some(c => c.id === d.area))
      .map(d => ({ id: d.area as string, name: d.areaName }))
    return [...catalog, ...stored]
  }

  /** מצב האזור אחרי הפעלת הפעולה שבמסך על מה ששמור. */
  const designOf = (idx: number, areaId: string) => {
    const op = areaOps[idx]?.[areaId]
    if (op?.op === 'remove') return undefined
    if (op?.op === 'set') return { imageUrl: op.imageUrl, fileName: op.fileName }
    const stored = (items[idx].designs ?? []).find(d => d.area === areaId)
    return stored ? { imageUrl: stored.imageUrl, fileName: stored.fileName } : undefined
  }

  const setQty = (idx: number, size: string, n: number) =>
    setQuantities(prev => ({ ...prev, [idx]: { ...prev[idx], [size]: Math.max(0, Math.min(MAX_QUANTITY, n)) } }))

  const setOp = (idx: number, areaId: string, op: AreaOp | undefined) =>
    setAreaOps(prev => {
      const forItem = { ...(prev[idx] ?? {}) }
      if (op) forItem[areaId] = op
      else delete forItem[areaId]
      return { ...prev, [idx]: forItem }
    })

  const handleFile = async (idx: number, areaId: string, file: File | undefined) => {
    if (!file) return
    setUploading(`${idx}_${areaId}`)
    setError('')
    try {
      const ready = await preparePrintFile(file)
      const ext = ready.type === 'image/jpeg' ? 'jpg' : ready.type === 'image/webp' ? 'webp' : 'png'
      // נשמר תחת designs/<orderId>/ — אותה תיקייה של ההזמנה, ו-https מלא מ-Storage.
      // לעולם לא blob:/data: (invariant קיים: url חצוי במסמך עוצר את סריקת
      // ההפניות של ניקוי האחסון לכולם).
      const imageUrl = await uploadDesignFile(ready, order.id, generateUniqueFileName(`design.${ext}`))
      setOp(idx, areaId, { op: 'set', imageUrl, fileName: ready.name })
    } catch (err) {
      console.error('Order edit design upload failed:', err)
      setError(printUploadErrorMessage(err))
    } finally {
      setUploading(null)
    }
  }

  const removeArea = (idx: number, areaId: string) => {
    const stored = (items[idx].designs ?? []).some(d => d.area === areaId)
    // אזור שהועלה עכשיו ועוד לא נשמר — פשוט מבטלים את הפעולה; אין מה להסיר בשרת.
    setOp(idx, areaId, stored ? { op: 'remove' } : undefined)
  }

  const submit = async () => {
    setSaving(true)
    setError('')
    try {
      const res = await adminFetch('/api/admin/order-edit', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: order.id,
          items: items.map((_, idx) => ({
            index: idx,
            sizes: Object.entries(quantities[idx] ?? {})
              .filter(([, n]) => n > 0)
              .map(([size, quantity]) => ({ size, quantity })),
            ...(Object.keys(areaOps[idx] ?? {}).length
              ? { areas: Object.entries(areaOps[idx]).map(([area, op]) => ({ area, ...op })) }
              : {}),
          })),
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        // אותו נוסח ואותם ענפים כמו ב-ManualOrderForm:268 — אותו מצב, באותו
        // מסך. סשן שפג אינו «שמירה שנכשלה»: בלי המשפט הזה האדמין הולך לחפש
        // תקלה במקום להתחבר מחדש.
        setError(data?.message || (res.status === 401 || res.status === 403
          ? 'נדרשת התחברות מחדש'
          : 'השמירה נכשלה, נסו שוב'))
        return
      }
      onSaved()
    } catch (err) {
      console.error('Order edit save failed:', err)
      setError(err instanceof Error && err.message === 'not_signed_in'
        ? 'נדרשת התחברות מחדש'
        : 'השמירה נכשלה, נסו שוב')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-stretch justify-center bg-black/50 sm:items-center sm:p-4" dir="rtl">
      <div className="flex w-full max-w-2xl flex-col bg-gray-50 shadow-xl sm:max-h-[92vh] sm:rounded-2xl">
        <div className="flex items-center justify-between border-b bg-white px-4 py-3 sm:rounded-t-2xl">
          <h2 className="text-lg font-bold text-gray-900">{`עריכת הזמנה #${order.orderNumber}`}</h2>
          <button type="button" onClick={onClose} aria-label="סגירה" className="flex h-11 w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {items.map((item, idx) => (
            <section key={idx} className="space-y-3 rounded-xl bg-white p-4 shadow-sm">
              <h3 className="font-semibold text-gray-900">
                {item.specialProductName || item.productType}
                {item.fabricType ? ` · ${item.fabricType}` : ''}
                {item.color ? ` · ${item.color}` : ''}
              </h3>

              <div className="space-y-2">
                <span className="block text-sm font-medium text-gray-700">כמות לפי מידה *</span>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {sizesFor(idx).map(s => {
                    const n = quantities[idx]?.[s.id] ?? 0
                    return (
                      <div key={s.id} className="flex items-center justify-between gap-1 rounded-md border border-gray-200 px-2 py-1">
                        <span className="text-sm font-medium text-gray-800">{s.name}</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`הפחתה ${s.name}`}
                            disabled={n <= 0}
                            onClick={() => setQty(idx, s.id, n - 1)}
                            className="flex h-11 w-11 items-center justify-center rounded-md border border-gray-300 bg-white text-lg font-bold text-gray-700 active:bg-gray-100 disabled:opacity-30"
                          >
                            −
                          </button>
                          <span className="w-6 text-center text-sm font-bold tabular-nums">{n}</span>
                          <button
                            type="button"
                            aria-label={`הוספה ${s.name}`}
                            disabled={n >= MAX_QUANTITY}
                            onClick={() => setQty(idx, s.id, n + 1)}
                            className="flex h-11 w-11 items-center justify-center rounded-md border border-gray-300 bg-white text-lg font-bold text-gray-700 active:bg-gray-100 disabled:opacity-30"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <span className="block text-sm font-medium text-gray-700">הוספת עיצוב (לא חובה)</span>
                {areasFor(idx).map(a => {
                  const d = designOf(idx, a.id)
                  const busy = uploading === `${idx}_${a.id}`
                  return (
                    <div key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 px-3 py-1.5">
                      <span className="text-sm font-medium text-gray-800">{a.name}</span>
                      <div className="flex items-center gap-2">
                        {d && (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img src={d.imageUrl} alt={a.name} className="h-10 w-10 rounded object-cover ring-1 ring-gray-200" />
                        )}
                        <label
                          className={`inline-flex h-11 cursor-pointer items-center gap-1 rounded-lg border border-blue-600 bg-white px-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50 ${uploading ? 'pointer-events-none opacity-60' : ''}`}
                        >
                          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                          {busy ? 'מעלה…' : '+ עיצוב'}
                          <input
                            type="file"
                            accept="image/png, image/jpeg"
                            className="hidden"
                            disabled={!!uploading}
                            onChange={e => { handleFile(idx, a.id, e.target.files?.[0]); e.target.value = '' }}
                          />
                        </label>
                        {d && (
                          <button
                            type="button"
                            onClick={() => removeArea(idx, a.id)}
                            aria-label={`הסרת העיצוב ${a.name}`}
                            className="flex h-11 w-11 items-center justify-center rounded-lg text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}

          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{error}</p>}
        </div>

        <div className="flex gap-2 border-t bg-white px-4 py-3 sm:rounded-b-2xl">
          <button
            type="button"
            onClick={submit}
            disabled={saving || !!uploading}
            className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-yellow-500 text-base font-bold text-white hover:bg-yellow-600 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-5 w-5 animate-spin" />}
            שמירת שינויים
          </button>
          <button type="button" onClick={onClose} className="min-h-[48px] rounded-xl border border-gray-300 px-5 text-base font-medium text-gray-700">
            ביטול
          </button>
        </div>
      </div>
    </div>
  )
}
