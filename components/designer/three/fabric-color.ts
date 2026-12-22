import * as THREE from 'three'
import type { ShirtVariant } from './placements'

/** TICKET-034 — how a palette hex becomes the colour the 3D stage renders.
 *
 *  A pure module (no React, no R3F) so the rules are unit-testable: every 3D
 *  consumer (all designers, /share/[id], /share/cart/[id], the admin order
 *  viewer, the admin sketch tool) goes through `Tshirt3DModel`'s memo, which
 *  is now one call to `stageFabricColor`.
 *
 *  The rule this replaces flattened EVERY colour whose brightest linear
 *  channel was under 0.12 to one fixed charcoal, so «ירוק בקבוק» #1B4D3E
 *  (linear max 0.0742) rendered exactly like black on the putter. 0.12 linear
 *  is ≈ sRGB #61 — far too high for a cliff. It is now a FLOOR: a dark colour
 *  that has a hue is scaled up until its brightest channel sits on the floor,
 *  so hue and saturation survive; only true black keeps the charcoal.
 */

/** Linear; the brightness the stage gives the darkest fabric it will render. */
export const DARK_FLOOR = 0.12

/** True black's staged colour — a cool charcoal, so folds still shade. */
export const BLACK_STAGE_RGB: [number, number, number] = [0.09, 0.093, 0.1]

/** «שחור אמיתי» — הרמה שהמשתמש בחר מתוך ארבעה צילומי השוואה (TICKET-050,
 *  רמה 2 «רבע»; ‎#292a2c על המסך). לינארי, ובכוונה רחוק בסדר גודל מ-DARK_FLOOR:
 *  הרצפה קיימת כדי שצבע כהה *עם גוון* לא ייראה שחור, ולשחור אמיתי אין גוון. */
export const TRUE_BLACK_RGB: [number, number, number] = [0.0225, 0.02325, 0.025]

export function stageFabricColor(hex: string, variant: ShirtVariant, trueBlack = false): THREE.Color {
  // חוזר כאן, **לפני** שלב הרוויה של הכובע: לאפור קריר ניטרלי אין רוויה
  // להחיות, והכפל היה מזיז את הערך ביחס קבוע (נמדד: 0.993333 / 0.997419 /
  // 1.006) — כלומר הכובע היה מקבל שחור אחר מזה שהמשתמש בחר לפיו. שלישייה
  // אחת לכל 15 הווריאנטים.
  if (trueBlack) return new THREE.Color().setRGB(...TRUE_BLACK_RGB)

  // ColorManagement is on: the sRGB hex is parsed to LINEAR channels.
  const c = new THREE.Color(hex)
  const mx = Math.max(c.r, c.g, c.b)

  if (mx === 0) {
    c.setRGB(...BLACK_STAGE_RGB)
  } else if (mx < DARK_FLOOR) {
    // Brightest channel lands exactly on the floor; the ratios between the
    // channels — i.e. hue and saturation — are untouched.
    c.multiplyScalar(DARK_FLOOR / mx)
  } else if (c.r > 0.92 && c.g > 0.92 && c.b > 0.92) {
    // Pure white blows out flat — pull it to a slight off-white so lit areas
    // stay bright while folds get real shading (depth).
    c.setRGB(0.95, 0.95, 0.96)
  }

  // The cap's matte normal+roughness fabric mutes colours — lift saturation
  // so they read vivid. Applied after the lift, as before.
  if (variant === 'cap') {
    const hsl = { h: 0, s: 0, l: 0 }
    c.getHSL(hsl)
    c.setHSL(hsl.h, Math.min(1, hsl.s * 1.12), hsl.l)
  }

  return c
}
