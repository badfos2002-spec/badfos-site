'use client'

import { LOGO_DATA_URL } from './logoData'
import { BUSINESS_LEGAL, BUSINESS_ADDRESS, CONTACT_INFO } from '@/lib/constants'
import { formatQuoteAmount, quoteShowsVat, OSEK_MURSHE_SINCE } from '@/lib/quote-totals'

export interface QuotePrintData {
  quoteNumber: number | null
  quoteDate: Date
  validUntil: Date
  customerName: string
  /** TICKET-073 — the CUSTOMER's ח.פ / ע.מ. Never `businessNumber`, which is
   *  this business's own old עוסק פטור number. Optional. */
  customerTaxId?: string
  customerAddress?: string
  contactPerson?: string
  phone?: string
  email?: string
  /** `lineTotal` is the row sum BEFORE VAT, handed in already computed. The
   *  sheet must never derive it as quantity × unitPrice: in VAT-inclusive mode
   *  the printed unit price is rounded for display, and 31.36 × 15 = 470.40
   *  where the real line is 470.34. */
  items: { description: string; quantity: number; unitPrice: number; lineTotal: number }[]
  subtotal: number
  discountLabel: string // '' when no discount
  discountAmount: number
  shippingPrice: number
  /** Total before VAT, the VAT itself, and the rate this quote was made with. */
  net: number
  vat: number
  vatRatePercent: number
  total: number
  paymentTerms?: string
  showSignature?: boolean
  businessNumber?: string
  notes?: string
}

// ₪450.90 and ₪555 — two decimals or none. Shared with the editor page so the
// screen and the document can never disagree about an amount.
const fmt = formatQuoteAmount

function businessIdLine(quote: QuotePrintData): string {
  if (!quoteShowsVat(quote.quoteDate)) {
    return quote.businessNumber?.trim()
      ? `עוסק פטור מס׳ ${quote.businessNumber.trim()}`
      : 'עוסק פטור'
  }
  return `${BUSINESS_LEGAL.tradeName} · ${BUSINESS_LEGAL.vatStatus} ${BUSINESS_LEGAL.vatNumber}`
}

function fmtDate(d: Date): string {
  return d.toLocaleDateString('he-IL')
}

/**
 * Print-friendly quote sheet (A4, Hebrew RTL).
 * Rendered on screen inside the preview overlay; isolated for printing
 * via the #quote-print-sheet @media print rules in the quotes page.
 */
export default function QuotePrintSheet({ quote }: { quote: QuotePrintData }) {
  // The עוסק פטור switch, and it is the DATE alone — the mode never reaches this
  // component, so the two switches cannot be conflated here. A quote dated
  // before OSEK_MURSHE_SINCE carries no VAT and prints the typed figures.
  const showVat = quoteShowsVat(quote.quoteDate)
  // Intermediate rows appear only when there is something to reconcile.
  const hasAdjustments = quote.discountAmount > 0 || quote.shippingPrice > 0
  return (
    <div
      id="quote-print-sheet"
      dir="rtl"
      className="bg-white text-gray-900 w-full max-w-[794px] min-h-[1123px] mx-auto shadow-2xl print:shadow-none flex flex-col"
      style={{ printColorAdjust: 'exact', WebkitPrintColorAdjust: 'exact' } as React.CSSProperties}
    >
      {/* Brand top bar */}
      <div className="h-3 bg-amber-500" />

      <div className="px-10 py-8 flex-1 flex flex-col">
        {/* Header: logo + business identity | quote title */}
        <div className="flex items-start justify-between gap-6 pb-6 border-b-2 border-amber-500">
          <div className="flex items-center gap-4">
            {/* Plain <img> with a build-time inlined data URL, fixed 72×72, no
                srcset/object-fit/wrapper clipping. The same bytes render on screen,
                in print and inside the html2canvas clone — zero network/decode at
                capture time, so iOS Safari can never drop or clip the logo. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={LOGO_DATA_URL} alt="בדפוס" width={72} height={72} className="w-[72px] h-[72px]" />
            <div>
              <div className="text-3xl font-extrabold text-gray-900 leading-tight">בדפוס</div>
              <div className="text-sm font-medium text-amber-600">הדפסת חולצות ומוצרי טקסטיל</div>
              <div className="text-xs text-gray-500 mt-1 leading-relaxed">
                {CONTACT_INFO.address} · 055-9885954
                <br />
                badfos2002@gmail.com · badfos.co.il
                <br />
                {businessIdLine(quote)}
              </div>
            </div>
          </div>
          <div className="text-left shrink-0">
            {/* block+w-fit (not inline-block): html2canvas drops inline-block text in RTL when rendering the PDF */}
            <div className="block w-fit bg-amber-50 border border-amber-200 rounded-xl px-5 py-3 text-right">
              <div className="text-xl font-extrabold text-gray-900">הצעת מחיר</div>
              <div className="text-lg font-bold text-amber-600" dir="ltr">
                {quote.quoteNumber ? `Q-${quote.quoteNumber}` : '—'}
              </div>
              <div className="text-xs text-gray-600 mt-1">תאריך: {fmtDate(quote.quoteDate)}</div>
              <div className="text-xs text-gray-600">בתוקף עד: {fmtDate(quote.validUntil)}</div>
            </div>
          </div>
        </div>

        {/* Customer block */}
        <div className="mt-6 mb-6">
          <div className="text-xs font-bold text-amber-600 mb-1">לכבוד</div>
          <div className="text-lg font-bold text-gray-900">{quote.customerName}</div>
          {quote.customerTaxId?.trim() ? (
            // flex, never inline-block: html2canvas drops inline-block text in
            // RTL, and a block+w-fit span pushed the number onto its own line
            <div className="text-sm text-gray-600 flex gap-1">
              <span>ח.פ / ע.מ:</span>
              <span dir="ltr">{quote.customerTaxId.trim()}</span>
            </div>
          ) : null}
          {quote.customerAddress?.trim() ? (
            <div className="text-sm text-gray-600">כתובת: {quote.customerAddress.trim()}</div>
          ) : null}
          <div className="text-sm text-gray-600 leading-relaxed">
            {quote.contactPerson ? <span>איש קשר: {quote.contactPerson}</span> : null}
            {quote.contactPerson && (quote.phone || quote.email) ? ' · ' : ''}
            {quote.phone ? <span dir="ltr">{quote.phone}</span> : null}
            {quote.phone && quote.email ? ' · ' : ''}
            {quote.email ? <span dir="ltr">{quote.email}</span> : null}
          </div>
        </div>

        {/* Items table */}
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-amber-500 text-white">
              <th className="py-2.5 px-3 text-right font-bold rounded-tr-lg w-10">#</th>
              <th className="py-2.5 px-3 text-right font-bold">תיאור</th>
              <th className="py-2.5 px-3 text-center font-bold w-20">כמות</th>
              <th className="py-2.5 px-3 text-center font-bold w-28">
                מחיר ליחידה
                {showVat ? (
                  <span className="block text-[10px] font-normal opacity-90">לפני מע&quot;מ</span>
                ) : null}
              </th>
              <th className="py-2.5 px-3 text-center font-bold rounded-tl-lg w-28">
                סה&quot;כ
                {showVat ? (
                  <span className="block text-[10px] font-normal opacity-90">לפני מע&quot;מ</span>
                ) : null}
              </th>
            </tr>
          </thead>
          <tbody>
            {quote.items.map((item, i) => (
              <tr key={i} className={i % 2 === 1 ? 'bg-amber-50/60' : 'bg-white'}>
                <td className="py-2.5 px-3 border-b border-gray-100 text-gray-500">{i + 1}</td>
                <td className="py-2.5 px-3 border-b border-gray-100 font-medium text-gray-900 whitespace-pre-wrap">
                  {item.description}
                </td>
                <td className="py-2.5 px-3 border-b border-gray-100 text-center">{item.quantity}</td>
                <td className="py-2.5 px-3 border-b border-gray-100 text-center">{fmt(item.unitPrice)}</td>
                {/* Handed in, NOT quantity × unitPrice: in VAT-inclusive mode the
                    printed unit price is rounded for display, and 31.36 × 15 =
                    470.40 where the real line is 470.34. */}
                <td className="py-2.5 px-3 border-b border-gray-100 text-center font-bold">
                  {fmt(item.lineTotal)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Totals */}
        <div className="flex justify-end mt-5">
          {/* w-96, not w-72: «סה״כ לתשלום, כולל מע״מ» wrapped to two lines
              inside the orange bar on every single quote (~24px of the 92px the
              sheet had to lose to stay on one A4 page).
              w-80 fixed the wrap but not the crowding: with whitespace-nowrap a
              large total butts against its own label — measured ₪12,263.15 at a
              3px gap and ₪122,631.50 at 0, spilling out of the padding. w-96
              leaves room for a six-figure total. Layout only, so no vitest
              assertion: jsdom has no layout engine and every box measures 0. */}
          <div className="w-96">
            {hasAdjustments ? (
              <div className="flex justify-between py-1.5 text-sm text-gray-700">
                <span>סכום ביניים</span>
                <span>{fmt(quote.subtotal)}</span>
              </div>
            ) : null}
            {quote.discountAmount > 0 ? (
              <div className="flex justify-between py-1.5 text-sm text-green-700">
                <span>{quote.discountLabel}</span>
                <span>-{fmt(quote.discountAmount)}</span>
              </div>
            ) : null}
            {quote.shippingPrice > 0 ? (
              <div className="flex justify-between py-1.5 text-sm text-gray-700">
                <span>משלוח</span>
                <span>{fmt(quote.shippingPrice)}</span>
              </div>
            ) : null}
            {showVat ? (
              <>
                <div className="flex justify-between py-1.5 text-sm text-gray-700 border-t border-gray-200 mt-1 pt-2">
                  <span>סה&quot;כ לפני מע&quot;מ</span>
                  <span>{fmt(quote.net)}</span>
                </div>
                <div className="flex justify-between py-1.5 text-sm text-gray-700">
                  <span>מע&quot;מ {quote.vatRatePercent}%</span>
                  <span>{fmt(quote.vat)}</span>
                </div>
              </>
            ) : null}
            <div className="flex justify-between items-center mt-2 bg-amber-500 text-white rounded-lg px-4 py-2.5">
              <span className="font-bold whitespace-nowrap">{showVat ? 'סה״כ לתשלום, כולל מע״מ' : 'סה״כ לתשלום'}</span>
              <span className="text-lg font-extrabold">{fmt(quote.total)}</span>
            </div>
          </div>
        </div>

        {/* Payment terms — printed only when filled */}
        {quote.paymentTerms?.trim() ? (
          <div className="mt-5 text-sm text-gray-700">
            <span className="font-bold">תנאי תשלום: </span>
            {quote.paymentTerms.trim()}
          </div>
        ) : null}

        {/* Notes */}
        {quote.notes?.trim() ? (
          <div className="mt-6 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">
            <div className="text-xs font-bold text-gray-700 mb-1">הערות</div>
            <div className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">{quote.notes}</div>
          </div>
        ) : null}

        {/* Customer approval — only when the owner ticked it */}
        {quote.showSignature ? (
          <div className="mt-6 border border-gray-300 rounded-xl px-4 py-3">
            <div className="text-xs font-bold text-gray-700 mb-3">אישור הלקוח</div>
            {/* One row of four, not two of two: ~55px of the 92px the sheet had
                to lose to fit on one A4 page. */}
            <div className="grid grid-cols-4 gap-x-4 text-xs text-gray-600">
              <div className="border-b border-gray-400 pb-5">שם</div>
              <div className="border-b border-gray-400 pb-5">תאריך</div>
              <div className="border-b border-gray-400 pb-5">חתימה</div>
              <div className="border-b border-gray-400 pb-5">חותמת</div>
            </div>
          </div>
        ) : null}

        {/* Footer — pinned to the bottom of the A4 page */}
        <div className="mt-auto pt-8">
          <div className="pt-4 border-t border-gray-200 text-center">
            <div className="text-sm font-medium text-gray-700">
              ההצעה בתוקף עד {fmtDate(quote.validUntil)} · תודה שבחרתם בבדפוס! 🙏
            </div>
            <div className="text-xs text-gray-400 mt-1">
              בדפוס · {BUSINESS_ADDRESS.street}, {BUSINESS_ADDRESS.city} · 055-9885954 · badfos.co.il
            </div>
          </div>
        </div>
      </div>

      {/* Brand bottom bar */}
      <div className="h-2 bg-amber-500" />
    </div>
  )
}
