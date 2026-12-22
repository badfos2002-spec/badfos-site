import { describe, it, expect } from 'vitest'
import {
  stageFabricColor,
  TRUE_BLACK_RGB,
  BLACK_STAGE_RGB,
  DARK_FLOOR,
} from '@/components/designer/three/fabric-color'
import {
  TRUE_BLACK_ID,
  TRUE_BLACK_LABEL,
  getColorLabel,
  getColorHex,
  getModel3D,
  isHexColor,
} from '@/lib/constants'
import { SKETCH_PRODUCTS, orderItemToSketch } from '@/lib/sketch-products'
import type { ShirtVariant } from '@/components/designer/three/placements'

/**
 * TICKET-050 — «שחור אמיתי» (בקשת המשתמש: «רק לתת אופציה במייצר סקיצות לשחור
 * אמיתי בעיגול הצבעים שיהיה שחור אמיתי»).
 *
 * הרמה נבחרה ע"י המשתמש מתוך ארבעה צילומי השוואה (שלב א'): רמה 2, «רבע».
 * השלישייה כתובה כאן כמספרים ולא מחושבת מחדש — בדיוק מה שמונע מבדיקה לאשר
 * את עצמה: נוסחה שמחשבת את מה שהקוד מחשב עוברת גם כשהקוד שגוי.
 */
const LEVEL: [number, number, number] = [0.0225, 0.02325, 0.025]

/** כל הווריאנטים ש-getModel3D יכול להחזיר, דרך כל צמד מוצר+סוג שקיים. */
const SOURCES: [string, string | undefined][] = [
  ['tshirt', undefined], ['tshirt', 'polo'], ['tshirt', 'oversized'], ['tshirt', 'long-sleeve'],
  ['sweatshirt', undefined], ['sweatshirt', 'kangaroo'], ['sweatshirt', 'zip'],
  ['cap', undefined], ['cap', 'mesh'],
  ['tote', undefined], ['tote', 'drawstring'],
  ['buff', undefined], ['vest', undefined], ['baby', undefined], ['apron', undefined],
]
const VARIANTS = [...new Set(SOURCES.map(([p, t]) => getModel3D(p, t)!.variant))]

describe('TICKET-050 — הדגל מחזיר את הרמה שנבחרה, בדיוק', () => {
  // גלאי-מלאי, ירוק מטבעו: נועל את המספר שהבדיקות שמתחתיו מצהירות עליו. אם
  // יתווסף ווריאנט 16, הטענה «כל הווריאנטים» נשברת בקול ולא בשקט.
  it('הרשימה מכסה את כל 15 הווריאנטים של getModel3D', () => {
    expect(VARIANTS).toHaveLength(15)
  })

  it('TRUE_BLACK_RGB הוא רמה 2 כפי שהמשתמש בחר', () => {
    expect(TRUE_BLACK_RGB).toEqual(LEVEL)
  })

  // הכובע הוא המקרה שבגללו הענף מחזיר מיד: שלב הרוויה שלו (fabric-color.ts)
  // מכפיל רוויה ב-1.12, ועל אפור קריר ניטרלי הוא מזיז את הערך ביחס קבוע
  // [0.993333, 0.997419, 1.006] (נמדד בשלב א'). חזרה מוקדמת = אותה סמנטיקה
  // לכל ווריאנט, ולכן גם הצילום שהמשתמש בחר לפיו הוא מה שנשלח.
  for (const v of VARIANTS) {
    it(`${v}: הדגל מחזיר את השלישייה הכתובה`, () => {
      const c = stageFabricColor('#000000', v as ShirtVariant, true)
      expect([c.r, c.g, c.b]).toEqual(LEVEL)
    })
  }

  it('ה-hex אינו משנה כשהדגל דלוק — הענף מקדים גם את כלל הלבן', () => {
    const white = stageFabricColor('#FFFFFF', 'tshirt', true)
    expect([white.r, white.g, white.b]).toEqual(LEVEL)
  })

  // התכונה שמגנה גם אם מישהו «יעדכן» את השלישייה למספר אחר: הרמה חייבת
  // להישאר רחוקה בסדר גודל מרצפת TICKET-034, אחרת שחור אמיתי אינו שחור.
  it('הערוץ הבהיר ביותר רחוק בסדר גודל מ-DARK_FLOOR', () => {
    expect(Math.max(...TRUE_BLACK_RGB)).toBeLessThan(DARK_FLOOR / 4)
  })
})

describe('TICKET-050 — בלי הדגל שום דבר לא זז (טבלה נעולה)', () => {
  // מספרים כתובים, לא נגזרים מ-DARK_FLOOR ולא מחושבים מחדש.
  const CASES: [string, ShirtVariant, [number, number, number]][] = [
    ['#000000', 'tshirt', [0.09, 0.093, 0.1]],
    ['#FFFFFF', 'tshirt', [0.95, 0.95, 0.96]],
    ['#1B4D3E', 'sweatshirt', [0.01772197873278477, 0.12, 0.07789167174161699]],
  ]
  for (const [hex, variant, expected] of CASES) {
    it(`${hex} על ${variant} נשאר כפי שהוא היום`, () => {
      const c = stageFabricColor(hex, variant)
      expect([c.r, c.g, c.b]).toEqual(expected)
    })
  }

  it('ברירת המחדל של הפרמטר היא כבוי — קריאה בת שני ארגומנטים אינה שחור אמיתי', () => {
    const c = stageFabricColor('#000000', 'tshirt')
    expect([c.r, c.g, c.b]).toEqual(BLACK_STAGE_RGB)
    expect([c.r, c.g, c.b]).not.toEqual(LEVEL)
  })
})

describe('TICKET-050 — המזהה והתווית', () => {
  // ריקה היום: TRUE_BLACK_ID הוא undefined, ולכן isHexColor מחזיר false ואין
  // פלטה שמכילה id undefined. מקבלת תוכן ברגע שהקבוע נולד, והמוטציה שתאדים
  // אותה אז היא TRUE_BLACK_ID = '#000000'.
  it('המזהה אינו hex ואינו מתנגש באף פלטה של מוצרי הסקיצה', () => {
    expect(isHexColor(TRUE_BLACK_ID)).toBe(false)
    for (const p of SKETCH_PRODUCTS) {
      expect(p.colors.some(c => c.id === TRUE_BLACK_ID)).toBe(false)
    }
  })

  it('getColorLabel מחזיר את מילות המשתמש', () => {
    expect(TRUE_BLACK_LABEL).toBe('שחור אמיתי')
    expect(getColorLabel(TRUE_BLACK_ID)).toBe(TRUE_BLACK_LABEL)
  })

  // ריקה היום: getColorLabel(undefined) מחזיר undefined, שאינו אף אחד משני
  // הערכים שנשללים כאן. היא צמודה לאחותה האדומה שמעליה, ומקבלת תוכן עם
  // הקבועים; המוטציה שתאדים אותה אז היא TRUE_BLACK_LABEL = 'שחור'.
  it('והתווית אינה «צבע מותאם» ואינה התווית של הפריסט black', () => {
    expect(getColorLabel(TRUE_BLACK_ID)).not.toBe('צבע מותאם')
    expect(getColorLabel(TRUE_BLACK_ID)).not.toBe(getColorLabel('black'))
  })

  // גם זו ירוקה מלידה, מאותה סיבה בדיוק (ה-fallback). היא נועלת את הערך
  // שהעמוד שולח לבמה, לא את קיום הענף.
  it('getColorHex מחזיר #000000', () => {
    expect(getColorHex(TRUE_BLACK_ID)).toBe('#000000')
  })

  // GREEN BY DESIGN — מתעדת תאונה, לא מגינה עליה. ה-fallback של getColorHex
  // כבר מחזיר '#000000' לכל מזהה לא מוכר, ולכן מחיקת הענף המפורש **לא**
  // תאדים את הבדיקה שמעל. הענף קיים כדי ששינוי עתידי ב-fallback לא יזיז את
  // שחור אמיתי בשקט. המוטציה «מחק את הענף» נרשמת בדוח כ-green-by-design.
  it('מזהה לא מוכר מחזיר את אותו #000000 — זו הסיבה שהענף מפורש', () => {
    expect(getColorHex('לא-קיים-בשום-פלטה')).toBe('#000000')
  })
})

describe('TICKET-050 — נעילת היקף: שחור אמיתי לא נכנס לנתיב הלקוח', () => {
  const BUCKET = 'badfos-test.firebasestorage.app'
  const url = `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent('designs/sess1/art.png')}?alt=media`
  const item = (color: string) => ({
    productType: 'tshirt',
    fabricType: 'cotton',
    color,
    designs: [{ area: 'front_full', imageUrl: url }],
  })

  // הבקרה היא מה שהופך את ה-null לטענה: בלי זה, null היה יכול לנבוע מכל סיבה
  // אחרת (url פסול, אזור לא מוכר) והבדיקה הייתה ירוקה מסיבה שאינה הצבע.
  it('בקרה: אותה שורה עם הפריסט black כן מתורגמת', () => {
    expect(orderItemToSketch(item('black'), BUCKET)).not.toBeNull()
  })

  // SURVIVAL GUARD — ירוקה מלידה. orderItemToSketch כבר פוסל מזהה שאינו בפלטה
  // ואינו hex; הבדיקה נועלת את ההיקף כדי שאיש לא «יתקן» את שחור אמיתי לתוך
  // שורת הזמנה בעתיד. אין מוטציה שמאדימה אותה בקוד של היום.
  it('שחור אמיתי בשורת הזמנה מוחזר כ-null', () => {
    expect(orderItemToSketch(item(TRUE_BLACK_ID), BUCKET)).toBeNull()
  })
})
