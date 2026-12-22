import { Metadata } from 'next'
import { DESIGNER_OG } from '@/lib/designer-og'
import { CAP_COLOR_FILTER, CAP_MIN_QUANTITY } from '@/lib/constants'

const CAP_DESCRIPTION = `עצבו כובע טמבל או כובע רשת בהדפסה אישית: מעלים לוגו או עיצוב, בוחרים צבע ורואים תצוגה מקדימה חיה. וואן סייז, ${CAP_COLOR_FILTER.tembel.length} צבעים בטמבל ו־${CAP_COLOR_FILTER.mesh.length} ברשת, מינימום הזמנה ${CAP_MIN_QUANTITY} כובעים.`

// One source of truth for what this page shares: lib/designer-og.ts holds the
// category card and the image derived from it, so og, twitter and JSON-LD
// cannot drift apart from each other or from the card.
const OG = DESIGNER_OG.cap
const OG_URL = `https://badfos.co.il${OG.og}`

export const metadata: Metadata = {
  alternates: { canonical: '/designer/cap' },
  title: 'עיצוב כובע טמבל וכובע רשת בהדפסה אישית | בדפוס',
  description: CAP_DESCRIPTION,
  keywords: 'כובע טמבל, כובע רשת, כובעים בהדפסה, כובעים מודפסים, כובע בעיצוב אישי, כובעים ממותגים',
  openGraph: {
    title: 'עיצוב כובע טמבל וכובע רשת בהדפסה אישית | בדפוס',
    description: 'עצבו כובע טמבל או כובע רשת בהדפסה אישית — מגוון צבעים, מינ׳ הזמנה 10',
    url: 'https://badfos.co.il/designer/cap',
    siteName: 'בדפוס',
    locale: 'he_IL',
    type: 'website',
    images: [{ url: OG_URL, width: OG.width, height: OG.height, alt: 'בדפוס - כובע טמבל' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'עיצוב כובע טמבל וכובע רשת בהדפסה אישית | בדפוס',
    description: 'עצבו כובע טמבל או כובע רשת בהדפסה אישית',
    images: [OG_URL],
  },
}

export default function CapLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'כובע טמבל או כובע רשת בעיצוב אישי',
            description: CAP_DESCRIPTION,
            image: [
              'https://badfos.co.il' + encodeURI('/assets/כובע טמבל שחור.png'),
              OG_URL,
            ],
            brand: { '@type': 'Brand', name: 'בדפוס' },
            offers: {
              '@type': 'Offer',
              price: '30',
              priceCurrency: 'ILS',
              availability: 'https://schema.org/InStock',
              url: 'https://badfos.co.il/designer/cap',
              shippingDetails: {
                '@type': 'OfferShippingDetails',
                shippingRate: { '@type': 'MonetaryAmount', value: '35', currency: 'ILS' },
                shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'IL' },
                deliveryTime: { '@type': 'ShippingDeliveryTime', handlingTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' }, transitTime: { '@type': 'QuantitativeValue', minValue: 2, maxValue: 5, unitCode: 'DAY' } },
              },
              hasMerchantReturnPolicy: {
                '@type': 'MerchantReturnPolicy',
                applicableCountry: 'IL',
                returnPolicyCategory: 'https://schema.org/MerchantReturnNotPermitted',
                merchantReturnDays: 0,
              },
            },
          }),
        }}
      />
      {children}
    </>
  )
}
