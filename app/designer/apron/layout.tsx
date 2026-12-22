import { Metadata } from 'next'
import { DESIGNER_OG } from '@/lib/designer-og'

// One source of truth for what this page shares: lib/designer-og.ts holds the
// category card and the image derived from it, so og, twitter and JSON-LD
// cannot drift apart from each other or from the card.
const OG = DESIGNER_OG.apron
const OG_URL = `https://badfos.co.il${OG.og}`

export const metadata: Metadata = {
  alternates: { canonical: '/designer/apron' },
  title: 'עיצוב סינר אישי | בדפוס',
  description: 'עצבו סינר בעיצוב אישי. העלו תמונה, בחרו צבע והזמינו. מושלם למטבח, ברביקיו או מתנה. הדפסה איכותית בישראל.',
  keywords: 'סינר מודפס, סינר אישי, הדפסה על סינר, סינר מתנה, עיצוב סינר',
  openGraph: {
    title: 'עיצוב סינר אישי | בדפוס',
    description: 'עצבו סינר בעיצוב אישי — הדפסה איכותית בישראל',
    url: 'https://badfos.co.il/designer/apron',
    siteName: 'בדפוס',
    locale: 'he_IL',
    type: 'website',
    images: [{ url: OG_URL, width: OG.width, height: OG.height, alt: 'בדפוס - סינר מודפס' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'עיצוב סינר אישי | בדפוס',
    description: 'עצבו סינר בעיצוב אישי — הדפסה איכותית בישראל',
    images: [OG_URL],
  },
}

export default function ApronLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'סינר בעיצוב אישי',
            description: 'סינר מודפס בהתאמה אישית — העלו עיצוב והדפיסו. מושלם למטבח או כמתנה.',
            image: [
              'https://badfos.co.il' + encodeURI('/assets/סינר שחור.webp'),
              'https://badfos.co.il' + encodeURI('/assets/סינר לבן.webp'),
              'https://badfos.co.il' + encodeURI('/assets/סינר נייבי.webp'),
              OG_URL,
            ],
            brand: { '@type': 'Brand', name: 'בדפוס' },
            offers: {
              '@type': 'Offer',
              price: '29',
              priceCurrency: 'ILS',
              availability: 'https://schema.org/InStock',
              url: 'https://badfos.co.il/designer/apron',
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
