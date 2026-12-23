/**
 * TICKET-051 — עריכת הזמנת אתר: מידות ואזורי הדפסה זזים, הכסף לא.
 *
 * קוד טהור (בלי Firestore ובלי רשת), כדי שהראוט יהיה דק: אימות אדמין, קריאת
 * המסמך בטרנזקציה, הפונקציה הזאת, כתיבה אחת.
 *
 * **חוזה ה-server-merge.** המטען נושא אך ורק `index`, `sizes` ופעולות אזור
 * מפורשות — **לעולם לא אובייקטי פריט שלמים.** הפריטים נבנים מהפריטים של המסמך
 * השמור, ומהמטען נלקחים רק שני השדות האלה. זה «מתעלם-מבנית» ולא «דוחה»: שדה
 * שאינו נקרא אינו יכול להידרס, וזה חזק מוולידציה שאפשר לשכוח להרחיב כששדה כסף
 * חדש נולד. שתי סיבות בלתי-תלויות הביאו לחוזה הזה:
 *   1. שדות הכסף גרים **בתוך** `items[i]` (`pricePerUnit`, `totalQuantity`,
 *      `totalPrice`), ולכן ראוט שמחליף `items` בשלמותו נותן ללקוח-HTTP לשכתב
 *      כסף גם בלי `subtotal`/`total` במטען.
 *   2. `persistDesignImageUrl` (upscale-order.ts:386, 496, 505) כותב
 *      `items[i].designs[].imageUrl` מאחורי גבו של הלקוח (data: → https), ולכן
 *      מטען ישן שחוזר היה **מחזיר url מת ומוחק רשומת upscale תקינה**.
 *
 * **`totalQuantity` קפוא כי הוא שדה כסף**, לא שדה ייצור: `totalPrice =
 * pricePerUnit × totalQuantity`, והכרטיס מדפיס את המכפלה (orders/page.tsx:1027).
 * הכמות הפיזית חיה ב-`sizes` — וכך קורא אותה הצרכן היחיד לייצור, הסיכום היומי
 * (daily-orders.ts:170-171), ולכן הוא עוקב אחרי העריכה מאליו.
 *
 * **התיישנות חתכים:** מאומת רק מה שהשתנה. מידה או אזור שההזמנה כבר נושאת
 * עוברים גם אם החתך של היום כבר אינו כולל אותם — ולידציה גורפת הייתה הופכת
 * הזמנות ישנות לבלתי-ניתנות-לעריכה, היפוכה המדויק של הבקשה.
 */
import type { DesignArea, OrderItem, SizeQuantity } from './types'
import { sizeLabel } from './daily-orders'
import { isCustomerOrderableSize } from './constants'
import {
  MAX_QUANTITY,
  areaOptions,
  isManualOrder,
  isOwnDesignUrl,
  sizeOptions,
} from './manual-order'

/** ההודעה הקיימת של האדמין לבקשה שהממשק אינו יכול לייצר (manual-order/route.ts:48, :100). */
const BAD_REQUEST = 'בקשה לא תקינה — רעננו את הדף ונסו שוב'

/** פעולה על אזור הדפסה אחד: החלפה/הוספה של קובץ, או הסרה. */
export interface AreaOp {
  area: string
  op: 'set' | 'remove'
  imageUrl?: unknown
  fileName?: unknown
}

export interface OrderEditOk {
  ok: true
  /** כל פריטי ההזמנה, בנויים מהמסמך השמור עם העריכה מוחלת. */
  items: OrderItem[]
  /** מפתחות `${itemIdx}_${areaId}` שרשומת ה-upscale שלהם חייבת להימחק. */
  upscaleKeysToDelete: string[]
  /** האם משהו באמת זז — התג «נערכה» קם רק על true. */
  changed: boolean
}

export type OrderEditResult = OrderEditOk | { ok: false; error: string }

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** מפתח השוואה למידות: סדר השורות אינו שינוי — אותה סחורה. */
const sizesKey = (sizes: SizeQuantity[]) =>
  sizes.map(s => `${s.size}:${s.quantity}`).sort().join('|')

/** מפתח השוואה לעיצובים: אזור, קובץ והגדלה. */
const designsKey = (designs: DesignArea[]) =>
  designs.map(d => `${d.area}:${d.imageUrl}:${d.fileName}:${d.enlarge ?? 0}`).sort().join('|')

export function buildOrderEdit(
  stored: unknown,
  raw: unknown,
  bucket: string | undefined,
): OrderEditResult {
  const fail = (error: string) => ({ ok: false as const, error })

  const order = asObject(stored)
  // ההזמנה הידנית מתמחרת את עצמה ומשכתבת כסף וכמות יחד (manual-order.ts:416);
  // שני המסלולים קוהרנטיים כל אחד בתוכו, וזה בדיוק למה אינם חולקים ראוט.
  if (isManualOrder(order)) return fail('אפשר לערוך רק הזמנות אתר')

  const storedItems = Array.isArray(order.items) ? (order.items as OrderItem[]) : []
  const rawItems = asObject(raw).items
  if (!Array.isArray(rawItems) || rawItems.length === 0) return fail(BAD_REQUEST)

  // אינדקס → העריכה שלו. בדיקת גבולות כאן, לפני כל נגיעה בפריט: `items[7]` על
  // הזמנה בת שני פריטים אינו 500 אלא בקשה לא תקינה.
  const edits = new Map<number, Record<string, unknown>>()
  for (const entry of rawItems) {
    const e = asObject(entry)
    const index = e.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= storedItems.length) {
      return fail(BAD_REQUEST)
    }
    if (edits.has(index)) return fail(BAD_REQUEST)
    edits.set(index, e)
  }

  const upscaleKeysToDelete: string[] = []
  const items: OrderItem[] = []
  let changed = false

  for (let idx = 0; idx < storedItems.length; idx++) {
    const item = storedItems[idx]
    const edit = edits.get(idx)
    if (!edit) {
      items.push(item)
      continue
    }

    const row = `שורה ${idx + 1}: `
    const productType = String(item?.productType ?? '')
    const fabricType = String(item?.fabricType ?? '')
    const storedSizes = Array.isArray(item?.sizes) ? item.sizes : []
    const storedDesigns = Array.isArray(item?.designs) ? item.designs : []

    // ── מידות ──────────────────────────────────────────────────────────────
    let sizes = storedSizes
    if (edit.sizes !== undefined) {
      // TICKET-062 — הקטלוג נשאר של הבעלים, והשער הוא הסינון. `sizeOptions` הוא
      // היחיד שיודע על מידות ילדים (כותנה לבן/שחור), תינוקות ו-ONE_SIZE, ולכן
      // החלפתו ב-`customerSizes` — שמחזירה STANDARD_SIZES בלבד — הייתה מוחקת את
      // חולצת הילדים, הבגד-גוף והבאף מהעורך. `isCustomerOrderableSize` פוסלת רק
      // מידה **סטנדרטית** שאינה נמכרת ומעבירה כל אוצר-מילים אחר, וזה בדיוק
      // ההפרש בין «4XL יורדת» לבין «מוצרים נעלמים».
      const validSizes = sizeOptions(productType, fabricType, String(item?.color ?? ''))
      const grandfathered = new Set(storedSizes.map(s => s.size))
      const seen = new Set<string>()
      const next: SizeQuantity[] = []
      for (const sq of Array.isArray(edit.sizes) ? edit.sizes : []) {
        const size = str(asObject(sq).size, 20)
        const quantity = asObject(sq).quantity
        if (quantity === 0) continue // «אין מהמידה הזאת», כמו בטופס הידני
        const sellable = validSizes.some(v => v.id === size)
          && isCustomerOrderableSize(size, productType, fabricType)
        // `grandfathered` נקרא מהמסמך השמור ולא מהמטען: מידה שההזמנה כבר נושאת
        // (4XL בכלל זה) נשארת ניתנת לעריכת כמות ולהסרה, ורק הוספה חדשה מ-0
        // נדחית — באותה שגיאה קיימת, בלי טקסט עברי חדש.
        if (!sellable && !grandfathered.has(size)) {
          return fail(`${row}מידה ${size || '?'} לא קיימת למוצר/סוג/צבע הזה`)
        }
        if (seen.has(size)) return fail(`${row}מידה ${size} מופיעה פעמיים`)
        if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
          return fail(`${row}כמות לא תקינה במידה ${sizeLabel(size)} (1 עד ${MAX_QUANTITY})`)
        }
        seen.add(size)
        next.push({ size, quantity })
      }
      if (next.length === 0) return fail(`${row}הזינו כמות לפחות במידה אחת`)
      sizes = next
    }

    // ── אזורי הדפסה ────────────────────────────────────────────────────────
    let designs = storedDesigns
    if (edit.areas !== undefined) {
      const validAreas = areaOptions(productType, fabricType)
      const seen = new Set<string>()
      let next = [...storedDesigns]
      for (const rawOp of Array.isArray(edit.areas) ? edit.areas : []) {
        const o = asObject(rawOp)
        const area = str(o.area, 30)
        const existing = next.find(d => d?.area === area)
        // שתי פעולות על אותו אזור נבדקות לפני כל דבר אחר, אחרת «החלפה ואז
        // הסרה» הייתה נראית כהסרה של אזור שכבר אינו קיים.
        if (seen.has(area)) return fail(`${row}שני עיצובים לאותו אזור`)

        if (o.op === 'remove') {
          if (!existing) return fail(BAD_REQUEST)
          next = next.filter(d => d?.area !== area)
        } else if (o.op === 'set') {
          const areaOpt = validAreas.find(a => a.id === area)
          if (!areaOpt && !existing) return fail(`${row}אזור הדפסה לא חוקי למוצר הזה`)
          const imageUrl = o.imageUrl
          if (!isOwnDesignUrl(imageUrl, bucket)) {
            return fail(`${row}קובץ העיצוב לא הועלה כראוי — העלו שוב`)
          }
          const design: DesignArea = {
            area: area as DesignArea['area'],
            areaName: areaOpt?.name ?? existing?.areaName ?? area,
            imageUrl: imageUrl as string,
            fileName: str(o.fileName, 200) || 'design',
            // `enlarge` היא ההגדלה שהלקוח שילם עליה. היא אינה במטען בכוונה
            // (העורך אינו נוגע בה) וחייבת לשרוד החלפת קובץ. המפתח נכתב רק
            // כשהוא קיים: «ABSENT MEANS 0», ו-undefined מפורש זורק ב-Firestore.
            ...(existing?.enlarge ? { enlarge: existing.enlarge } : {}),
          }
          next = existing ? next.map(d => (d?.area === area ? design : d)) : [...next, design]
        } else {
          return fail(BAD_REQUEST)
        }

        seen.add(area)
        // כל אזור שנגעו בו — החלפה, הסרה **והוספה** — מוסר את רשומת ה-upscale
        // שלו. ההוספה כלולה בכוונה: היא הדלת שבה אזור שנוסף מחדש יורש רשומה
        // יתומה, והזיפ לדפוס שולח את העיצוב הישן ב-4x בלי שאיש יראה.
        upscaleKeysToDelete.push(`${idx}_${area}`)
      }
      designs = next
    }

    // הפריט נבנה מהפריט השמור: `...item` משמר בדיוק את מפתחותיו, ורק `sizes`
    // ו-`designs` נדרסים. שום שדה מהמטען אינו יכול להיכנס לכאן.
    items.push({ ...item, sizes, designs })
    if (sizesKey(sizes) !== sizesKey(storedSizes) || designsKey(designs) !== designsKey(storedDesigns)) {
      changed = true
    }
  }

  return { ok: true, items, upscaleKeysToDelete, changed }
}
