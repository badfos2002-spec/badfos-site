import { Timestamp } from 'firebase/firestore'

// ============================================================================
// Product Types
// ============================================================================

export type ProductType = 'tshirt' | 'sweatshirt' | 'buff' | 'cap' | 'apron' | 'baby' | 'tote' | 'vest'

export type FabricType = 'cotton' | 'dri-fit' | 'polo' | 'oversized' | 'long-sleeve'

export type DesignAreaType = 'front_full' | 'back' | 'chest_logo' | 'chest_logo_right' | 'chest_logo_center' | 'shoulder_right' | 'shoulder_left' | 'center' | 'center_wide'

export interface DesignArea {
  area: DesignAreaType
  areaName: string // Hebrew name: קידמי מלא, גב, סמל כיס, מרכזי
  imageUrl: string
  fileName: string
  /** Print enlargement in 10% steps — front_full / back of t-shirts and
   *  sweatshirts only. ABSENT MEANS 0, and the key is never written as 0 or
   *  undefined: addDoc throws on undefined and an explicit 0 would split the
   *  cart-item id away from the identical plain design. See lib/enlarge.ts. */
  enlarge?: 1 | 2 | 3
}

export interface SizeQuantity {
  size: string // XS, S, M, L, XL, XXL, 3XL, 4XL
  quantity: number
}

export interface ProductConfig {
  productType: ProductType
  fabricType?: string
  color: string
  designs: DesignArea[]
  sizes: SizeQuantity[]
  noDiscount?: boolean
  specialProductName?: string
  fixedPrice?: number
}

// ============================================================================
// Cart
// ============================================================================

export interface CartItem extends ProductConfig {
  id: string // Unique cart item ID
  pricePerUnit: number
  totalQuantity: number
  totalPrice: number
  mockupImageUrl?: string
}

export interface PackageCartItem {
  id: string              // package-{packageId}
  packageId: string
  packageName: string
  quantity: number
  pricePerUnit: number
  graphicDesignerCost: number
  totalPrice: number      // (quantity * pricePerUnit) + graphicDesignerCost
  image?: string
}

// ============================================================================
// Orders
// ============================================================================

export type OrderStatus =
  | 'pending_payment'
  | 'cart_abandoned'
  | 'new'
  | 'paid'
  | 'file_emailed'
  | 'in_production'
  | 'shipped'
  | 'completed'
  | 'cancelled'

export type ShippingMethod = 'delivery' | 'pickup'

export interface Address {
  street: string
  number: string
  city: string
  apartment?: string
  floor?: string
  entrance?: string
}

export interface CustomerInfo {
  firstName: string
  lastName: string
  email: string
  phone: string
  phoneSecondary?: string
  notes?: string
}

export interface Shipping {
  method: ShippingMethod
  address?: Address
  additionalPhone?: string // optional extra contact for the courier (delivery only)
  cost: number // 35 or 0
  express?: boolean // pickup only: ready in 1-2 business days (max 20 units)
  expressCost?: number // flat express surcharge (₪50), NOT discounted
}

export interface OrderItem {
  productType: ProductType
  fabricType?: string
  /** מוצר שלא בקטלוג — הזמנה ידנית "אחר" (productType:'other', ראו lib/manual-order.ts) */
  specialProductName?: string
  color: string
  sizes: SizeQuantity[]
  designs: DesignArea[]
  pricePerUnit: number
  totalQuantity: number
  totalPrice: number
}

/**
 * Automatic 4x upscale state for a single design image (Replicate Real-ESRGAN).
 * Keyed on the order as upscales[`${itemIndex}_${areaId}`].
 */
export interface DesignUpscale {
  /** gave_up: retried 3 times without success — admin falls back to the original image */
  status: 'pending' | 'done' | 'failed' | 'gave_up'
  predictionId?: string
  /** Total Replicate predictions created for this design (capped at 3, then gave_up) */
  attempts?: number
  /** Original design image URL sent to Replicate */
  sourceUrl?: string
  /** Firebase Storage download URL of the upscaled image (status: done) */
  url?: string
  /** True when `url` is the ORIGINAL image (already high-res, above the model's
   *  input limit) rather than a 4x upscale — still fully print-ready */
  alreadyHighRes?: boolean
  error?: string
  createdAt?: Timestamp | Date
  completedAt?: Timestamp | Date
}

/** TICKET-047 — רגל אחת של השליחה ללקוח (וואטסאפ או מייל) */
export interface LockerNotifyLeg {
  sent: boolean
  /** למה לא נשלח; מוצג בכרטיס, ולכן נשמר גם כשהכל הצליח הוא פשוט חסר */
  reason?: string
  at: number
}

/** TICKET-047 — תוצאת השליחה ללקוח ברגע השיוך או ב«שלח שוב» */
export interface LockerNotify {
  whatsapp: LockerNotifyLeg
  email: LockerNotifyLeg
}

/**
 * TICKET-045 — השיוך הפעיל של הזמנה ללוקר. מספר הלוקר הוא שם המנעול ב-TTLock
 * בזמן השיוך. כל הזמנים כאן הם ms epoch (כמו ב-lib/ttlock.ts) ולא Timestamp.
 */
export interface OrderLocker {
  lockId: number
  number: number
  code: string
  passcodeId: number
  type: 'one_time' | 'period'
  start: number
  end: number
  assignedAt: number
  /**
   * TICKET-048 — חותמת החידוש האחרון («קוד חדש» לאותו מנעול). **אין מונה
   * חידושים במכוון**: שדה שאיש אינו קורא הוא שדה שאיש אינו מתחזק.
   * `assignedAt` **אינו** מתחדש איתו — הסנכרון קורא ממנו את תחילת החלון
   * (`since` ב-locker-sync) ומדלג על רשומות שקדמו לו, כך שחותמת שיוך חדשה
   * הייתה מסתירה כל איסוף שקרה לפני החידוש.
   */
  renewedAt?: number
  /** TICKET-047 — נכתב אך ורק בטרנזקציה ששומרת על passcodeId (ראו §6) */
  notify?: LockerNotify
}

/**
 * TICKET-046 — קוד ישן שהשחרור לא הצליח למחוק מהמנעול. קיומו חוסם שיוך חדש
 * ללוקר הזה עד שהוא נמחק או פוקע, כי עד אז הקוד של הלקוח הקודם עדיין פותח.
 */
export interface LockerPendingDelete {
  lockId: number
  number: number
  passcodeId: number
  code: string
  /** ms epoch; אחרי המועד הזה הקוד כבר לא פותח והחסימה מתבטלת מעצמה */
  end: number
  lastTriedAt: number
  /** errcode או טוקן של הכישלון האחרון — לתצוגה ולאבחון, לא לקוד */
  reason: string
}

export interface Order {
  id: string
  orderNumber: number // #1001, #1002...
  status: OrderStatus
  paymentId?: string // tempOrderId sent to Grow, used by webhook to match
  customer: CustomerInfo
  shipping: Shipping
  items: OrderItem[]
  subtotal: number
  discount: number
  couponCode?: string
  total: number
  paymentSum?: number // actual sum charged, written by the payment webhook
  /** Per-design 4x upscale map, keyed `${itemIndex}_${areaId}` */
  upscales?: Record<string, DesignUpscale>
  gclid?: string // Google Ads click ID — order attributed to an ads click
  /** Meta browser id (_fbp cookie) — only ever Meta's own value, never invented */
  fbp?: string
  /** Meta click id (_fbc cookie, or fb.1.<ms>.<fbclid> built from the URL) */
  fbc?: string
  /** The browser's navigator.userAgent — Meta requires it, unhashed, for website events */
  userAgent?: string
  /** Set by the nightly cleanup cron after the order's design files were deleted from Storage (30-day policy) */
  designsDeleted?: boolean
  designsDeletedAt?: Timestamp
  /** 'closed_order' = the closed-order cleanup (cron Layer 1/2 and the admin
   *  'old-orders' mode) removed at least one of the order's files — originals
   *  and upscales alike, except any file another live document still uses or
   *  that was uploaded too recently. 'storage_limit' =
   *  LEGACY, written by the old emergency sweep that removed only the upscale
   *  folder (recoverable via retry-upscale). Absent = the old 30-day cron. */
  designsDeletedReason?: string
  /** TICKET-045 — קיים = הלוקר תפוס על ידי ההזמנה הזאת; שחרור מוחק את השדה */
  locker?: OrderLocker
  /** TICKET-045 — ms epoch של השחרור האחרון; נשאר אחרי שהשדה locker נמחק */
  lockerReleasedAt?: number
  /** TICKET-046 — קודים שעדיין לא נמחקו מהמנעול; חסר או ריק = אין חוב */
  lockerPendingDeletes?: LockerPendingDelete[]
  /**
   * TICKET-046 — ה-lockId-ים של lockerPendingDeletes, במקביל אליהם.
   * קיים כי Firestore לא יודעת לשאול על תת-שדה של איבר במערך: את
   * «למי יש חוב על המנעול הזה» אפשר לשאול רק דרך array-contains על רשימת מספרים.
   * כל כתיבה ל-lockerPendingDeletes מעדכנת גם אותו, באותה טרנזקציה.
   */
  lockerPendingLockIds?: number[]
  /** TICKET-046 — ms epoch של האיסוף מהלוקר (recordType 4) כששוחרר אוטומטית */
  pickedUpAt?: number
  /** TICKET-046 — מי שחרר: ידנית מהאדמין, או זיהוי פתיחה במנעול */
  releasedBy?: 'admin' | 'pickup'
  /**
   * TICKET-051 — קיים = ההזמנה נערכה באדמין (מידות/אזורי הדפסה), וזה כל מה שהתג
   * «נערכה» על הכרטיס אומר. אותו שדה בדיוק בשני מסלולי העריכה — הזמנת אתר
   * (api/admin/order-edit) והזמנה ידנית (api/admin/manual-order) — כדי שהתג לא
   * יופיע במסלול אחד וישתוק בשני. אין רשימת שינויים ואין היסטוריה.
   */
  editedAt?: Timestamp
  createdAt: Timestamp
  updatedAt: Timestamp
}

// ============================================================================
// Leads
// ============================================================================

export type LeadSource = 'popup' | 'bottom_form' | 'contact_form' | 'landing'

export type LeadStatus =
  | 'new'
  | 'answered'
  | 'called_no_answer'
  | 'not_relevant'
  | 'closed_deal'

export interface Lead {
  id: string
  name: string
  phone: string
  email?: string
  subject?: string
  message?: string
  source: LeadSource
  status: LeadStatus
  gclid?: string
  createdAt: Timestamp
}

// ============================================================================
// Inventory
// ============================================================================

export interface InventoryItem {
  id: string
  productType: ProductType
  fabricType?: string
  color: string
  size: string
  quantity: number
  lowStockThreshold: number
  updatedAt: Timestamp
}

// ============================================================================
// Reviews
// ============================================================================

export type ReviewStatus = 'pending' | 'approved'

export interface Review {
  id: string
  name: string
  rating: number // 1-5
  product?: string
  text: string
  status: ReviewStatus
  featured: boolean
  createdAt: Timestamp
}

// ============================================================================
// Coupons
// ============================================================================

export interface Coupon {
  id: string
  code: string // SAVE10-XXXX-XXXXX
  discountPercent: number // 10
  isUsed: boolean
  isActive: boolean
  expiresAt: Timestamp // 3 months from creation
  orderId?: string // linked to which order generated it
  restrictedPhone?: string // personal coupon: Israeli phone (digits only) it's locked to
  createdAt: Timestamp
}

// ============================================================================
// Discounts
// ============================================================================

export type DiscountType = 'quantity'

export type DiscountCategory = 'tshirts' | 'sweatshirts' | 'all'

export interface Discount {
  id: string
  name: string
  type: DiscountType
  category: DiscountCategory
  minQuantity: number
  discountPercent: number
  isActive: boolean
}

// ============================================================================
// Site Images
// ============================================================================

export type ImageCategory =
  | 'tshirt_mockups'
  | 'sweatshirt_mockups'
  | 'buff_mockups'
  | 'cap_mockups'
  | 'apron_mockups'
  | 'designable_products'
  | 'homepage_carousel'
  | 'hero_carousel'
  | 'gallery'
  | 'logo'
  | 'about_main'
  | 'about_process'
  | 'video'

/** קטגוריות התצוגה בעמוד /gallery (רלוונטי רק לתמונות בקטגוריית 'gallery') */
export type GallerySection =
  | 'soldiers'
  | 'families'
  | 'bachelorette'
  | 'birthday'
  | 'business'
  | 'more'

export interface SiteImage {
  id: string
  category: ImageCategory
  name: string
  description?: string
  imageUrl: string
  isActive: boolean
  sortOrder: number
  createdAt: Timestamp
  /** באיזו קטגוריה בעמוד הגלריה התמונה תוצג (רק כשcategory === 'gallery') */
  gallerySection?: GallerySection
}

// ============================================================================
// Pricing
// ============================================================================

export interface DesignAreaPrice {
  area: DesignAreaType
  areaName: string // Hebrew name
  price: number
}

export interface SizeSurcharge {
  size: string
  surcharge: number
}

export interface FabricSurcharge {
  fabricType: string
  fabricName: string // Hebrew name
  surcharge: number
}

export interface PricingRule {
  id: string
  productType: ProductType
  basePrice: number
  fabricSurcharges: FabricSurcharge[]
  designAreas: DesignAreaPrice[]
  sizeSurcharges: SizeSurcharge[]
}

// ============================================================================
// Packages
// ============================================================================

export interface Package {
  id: string
  name: string
  tag: string // חדש, חסכוני, הכי משתלם
  minQuantity: number
  maxQuantity: number
  pricePerUnit: number
  graphicDesignerCost: number // 250 or 0 (free)
  isActive: boolean
  sortOrder: number
  image?: string
}

// ============================================================================
// Deals (TICKET-022) — admin-managed, written only via /api/admin/deals
// ============================================================================

export interface Deal {
  id: string                 // Firestore doc id
  slug: string               // URL segment, Hebrew allowed, unique; admin-editable, auto from title
  title: string
  shortText: string          // 1–3 lines on the card and under the title
  priceText?: string         // free text, e.g. «₪35 לחולצה» / «20% הנחה»
  imageSquare?: string       // https URL in site-images/deals/… (square 1:1)
  imageMobile?: string       // https URL in site-images/deals/… (portrait 4:5)
  imageDesktop?: string      // https URL in site-images/deals/… (wide 16:10); an empty slot falls back to the nearest shape
  endsAt?: string            // ISO date (end of that day, Asia/Jerusalem); missing = open-ended
  isActive: boolean
  sortOrder: number
  order?: { href: string; label?: string; couponCode?: string }  // optional «להזמנה» button
  // home hero. `position` is the 1-based slide it asks for (TICKET-066);
  // absent = the first one, which is what every deal did before the field
  // existed. Past the number of slides it shows last.
  hero?: { enabled: boolean; title?: string; text?: string; ctaLabel?: string; position?: number }
  createdAt: string; updatedAt: string
}

// ============================================================================
// Package Orders
// ============================================================================

export type PackageOrderStatus =
  | 'new'
  | 'in_design'
  | 'pending_approval'
  | 'approved'
  | 'in_production'
  | 'shipped'
  | 'completed'

export interface PackageOrder {
  id: string
  packageId: string
  customer: CustomerInfo
  fabricType?: string
  color: string
  sizes: SizeQuantity[]
  totalQuantity: number
  status: PackageOrderStatus
  createdAt: Timestamp
}

// ============================================================================
// Quotes (הצעות מחיר)
// ============================================================================

export type QuoteStatus = 'draft' | 'sent' | 'approved' | 'rejected'

export type QuoteDiscountType = 'none' | 'percent' | 'amount'

// TICKET-073 — re-exported from lib/quote-totals.ts, the one place quote money lives
export type QuoteVatMode = 'before' | 'incl'

export interface QuoteItem {
  description: string
  quantity: number
  unitPrice: number
}

export interface Quote {
  id: string
  quoteNumber: number // Q-1001, Q-1002...
  status: QuoteStatus
  customerName: string
  contactPerson?: string
  phone?: string
  email?: string
  items: QuoteItem[]
  discountType: QuoteDiscountType
  discountValue: number
  shippingPrice: number
  businessNumber?: string // @deprecated — מוצג רק בהצעות מתאריך שלפני 01.11.2026 (עוסק פטור); מאז ה-PDF מציג BUSINESS_LEGAL. אין שדה קלט בטופס
  // TICKET-073 — הח.פ / ע.מ של הלקוח. שדה משלו, ולעולם לא businessNumber שלמעלה
  customerTaxId?: string
  customerAddress?: string
  paymentTerms?: string
  showSignature?: boolean
  /** הבסיס שבו הוקלדו המחירים. שדה חסר = «כולל מע״מ» ולעולם לא «לפני»:
   *  כל הצעה מ-1.11.2026 נשמרה כשהמחירים כוללים מע״מ. ראו quoteVatMode. */
  vatMode?: QuoteVatMode
  /** שיעור המע״מ שאיתו נוצרה ההצעה. שדה חסר = 18 קפוא, ולא הקבוע החי. */
  vatRatePercent?: number
  quoteDate: Timestamp // תאריך ההצעה — נקבע ידנית ע"י בעל העסק
  validUntil: Timestamp
  notes?: string
  subtotal: number
  total: number
  createdAt: Timestamp
  updatedAt: Timestamp
}

// ============================================================================
// Email Types
// ============================================================================

export type EmailType =
  | 'order_confirmation'
  | 'order_in_production'
  | 'order_shipped'
  | 'new_lead'
  | 'new_order'
  | 'design_mockup'

export interface EmailData {
  type: EmailType
  to: string
  data: Order | Lead
  couponCode?: string
}

// ============================================================================
// Home Carousel Types
// ============================================================================

export interface CarouselItem {
  id: string
  imageUrl: string // transparent PNG of the product, roughly square
  tag: string // short label shown in the pill under the image
  order: number // sort ascending
  href?: string // designer page for this product (optional — fallback /designer)
}
