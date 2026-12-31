import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import DealPicture from '@/components/deals/DealPicture'
import { dealPath } from '@/lib/deals'
import type { Deal } from '@/lib/types'

const MAX_DEALS = 3

/**
 * §5 «המבצעים שלנו עכשיו» — הבלוק הצהוב של הסקיצה (TICKET-069C).
 *
 * רכיב שרת: המבצעים נקראים ב-`app/page.tsx` (getLiveDeals) ומגיעים כ-prop, בדיוק
 * כמו ב-`NewDealsSection` היום. אין כאן קריאת Firestore ואין fetch.
 *
 * שלוש פריסות לפי מספר המבצעים, כמו ב-CSS של הסקיצה:
 *   1 — רוחב מלא; בדסקטופ שתי עמודות (טקסט | תמונה מוטה).
 *   2–3 — פס גלילה אופקי במובייל, עמודות מ-800px.
 * נקודת השבירה היא 800px ולא `md`(768) כי זו הנקודה בסקיצה.
 */

/** התמונה ממלאת את רוחב ה-wrap במובייל, ועמודה של 460px בדסקטופ. */
const SINGLE_SIZES = '(max-width: 799px) calc(100vw - 32px), 460px'
/** בפס: min(78vw,330px) במובייל; בדסקטופ שלוש עמודות ב-wrap של 1120 עם gap 28 → 355px. */
const MULTI_SIZES = '(max-width: 799px) min(78vw, 330px), 355px'

export default function HomeDealsSection({ deals: all }: { deals: Deal[] }) {
  const deals = all.slice(0, MAX_DEALS)
  // אין מבצע חי → אין אזור בכלל: לא כותרת ולא מסגרת ריקה.
  if (deals.length === 0) return null

  const single = deals.length === 1
  const pair = deals.length === 2

  return (
    <section
      id="deals"
      dir="rtl"
      data-testid="home-deals"
      data-count={deals.length}
      aria-labelledby="home-deals-title"
      className="bg-[#ffc32e] pb-12 pt-11 min-[800px]:py-[72px]"
    >
      <div
        className={`mx-auto grid w-[calc(100%-32px)] max-w-[1120px] grid-cols-[minmax(0,1fr)] gap-[22px] ${
          single
            ? 'min-[800px]:[grid-template-columns:minmax(0,1fr)_minmax(0,460px)] min-[800px]:gap-x-[7%] min-[800px]:gap-y-[26px]'
            : pair
              ? 'min-[800px]:[grid-template:auto_1fr/minmax(0,1fr)_minmax(0,2fr)] min-[800px]:gap-x-7 min-[800px]:gap-y-[14px]'
              : ''
        }`}
      >
        <h2
          id="home-deals-title"
          className={`text-center text-[clamp(32px,8.6vw,40px)] font-black leading-[1.12] tracking-[-0.02em] text-[#1e293b] min-[800px]:text-start min-[800px]:text-[clamp(42px,4.6vw,60px)] ${
            single ? 'min-[800px]:self-end' : ''
          }`}
        >
          המבצעים שלנו עכשיו
        </h2>

        {/* הפס גולל אופקית במובייל. `app/globals.css` מעצב ::-webkit-scrollbar גלובלית,
            ולכן ההסתרה כאן היא בכל רוחב — אחרת הפס מקבל סרגל (כמו GalleryGrid). */}
        <div
          data-testid="home-deals-list"
          className={`[scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
            single
              ? 'min-[800px]:contents'
              : `-mx-4 flex gap-[14px] overflow-x-auto px-4 pb-[26px] [scroll-padding-inline:16px] [scroll-snap-type:x_proximity] min-[800px]:mx-0 min-[800px]:mt-2 min-[800px]:grid min-[800px]:gap-7 min-[800px]:overflow-visible min-[800px]:p-0 ${
                  pair
                    ? 'min-[800px]:col-start-2 min-[800px]:grid-cols-2 min-[800px]:[grid-row:1/span_2]'
                    : 'min-[800px]:grid-cols-3'
                }`
          }`}
        >
          {deals.map((deal) => (
            <article
              key={deal.id}
              data-testid="home-deal"
              className={`grid grid-cols-[minmax(0,1fr)] content-start gap-5 ${
                single ? 'min-[800px]:contents' : 'flex-[0_0_min(78vw,330px)] grid-rows-[auto_1fr] [scroll-snap-align:start]'
              }`}
            >
              {/* התמונה היא כפילות של קישור הפרטים, ולכן מוסתרת מהקורא ומסדר הטאב (כמו בסקיצה). */}
              <Link
                href={dealPath(deal.slug)}
                aria-hidden="true"
                tabIndex={-1}
                className={`block overflow-hidden rounded-[20px] shadow-[0_22px_30px_-18px_#3b2600a6] ${
                  single ? 'min-[800px]:col-start-2 min-[800px]:[grid-row:1/span_2] min-[800px]:rotate-[-2deg]' : ''
                }`}
              >
                {/* ריבועית בכל רוחב כמו בסקיצה — אבל רק למבצע שיש לו תמונה ריבועית.
                    `imageSquare` אופציונלי (lib/types.ts:448), ובלעדיו הריבוע היה חותך את
                    הטקסט שבתמונה; לכן מבצע כזה מקבל את הצורה הטבעית שלו (הכרעת הליד). */}
                {deal.imageSquare ? (
                  <DealPicture deal={deal} variant="square" sizes={single ? SINGLE_SIZES : MULTI_SIZES} />
                ) : (
                  <DealPicture deal={deal} shapes={{ base: 'mobile', md: 'desktop' }} sizes={single ? SINGLE_SIZES : MULTI_SIZES} />
                )}
              </Link>

              <div
                className={
                  single ? 'text-center min-[800px]:col-start-1 min-[800px]:self-start min-[800px]:text-start' : 'flex flex-col'
                }
              >
                <h3
                  className={`font-black leading-[1.12] tracking-[-0.02em] text-[#1e293b] ${
                    single ? 'text-[26px] min-[800px]:text-[clamp(28px,2.9vw,38px)]' : 'text-[22px]'
                  }`}
                >
                  {deal.title}
                </h3>

                {deal.priceText && (
                  <span
                    data-testid="home-deal-price"
                    className="mt-2 inline-block self-center rounded-full bg-white px-3 py-0.5 text-sm font-extrabold text-[#3b2600] min-[800px]:self-start"
                  >
                    {deal.priceText}
                  </span>
                )}

                {/* `whitespace-pre-line` מחזיק את השורות שהמשתמש כתב באדמין. */}
                <p
                  data-testid="home-deal-text"
                  className={`mt-2 whitespace-pre-line leading-[1.45] text-[#1e293b] ${
                    single ? 'text-[18px] min-[800px]:mt-3 min-[800px]:text-[21px]' : 'mb-[18px] text-[17px]'
                  }`}
                >
                  {deal.shortText}
                </p>

                <Link
                  href={dealPath(deal.slug)}
                  className={`inline-flex w-full items-center justify-center gap-2.5 rounded-2xl bg-[#1e293b] px-8 py-2.5 font-extrabold text-white hover:bg-[#0f1828] ${
                    single
                      ? 'mt-[18px] min-h-[58px] text-xl min-[800px]:mt-7 min-[800px]:w-auto min-[800px]:min-w-[230px]'
                      : 'mt-auto min-h-[52px] text-[18px]'
                  }`}
                >
                  לפרטי המבצע
                  <ArrowLeft className="h-5 w-5" strokeWidth={2.4} aria-hidden="true" />
                </Link>
              </div>
            </article>
          ))}
        </div>

        {/* «לכל המבצעים» — רק משני מבצעים ומעלה. */}
        {deals.length > 1 && (
          <Link
            href="/deals"
            className={`inline-flex min-h-[44px] items-center justify-center font-bold text-[#1e293b] underline [text-underline-offset:5px] hover:text-[#3b2600] min-[800px]:justify-self-start ${
              pair ? 'min-[800px]:col-start-1 min-[800px]:row-start-2 min-[800px]:self-start' : ''
            }`}
          >
            לכל המבצעים
          </Link>
        )}
      </div>
    </section>
  )
}
