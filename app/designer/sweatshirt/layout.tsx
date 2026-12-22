import { Metadata } from 'next'
import { DESIGNER_OG } from '@/lib/designer-og'

// One source of truth for what this page shares: lib/designer-og.ts holds the
// category card and the image derived from it, so og, twitter and JSON-LD
// cannot drift apart from each other or from the card.
const OG = DESIGNER_OG.sweatshirt
const OG_URL = `https://badfos.co.il${OG.og}`

export const metadata: Metadata = {
  alternates: { canonical: '/designer/sweatshirt' },
  title: 'עיצוב סווטשירט אישי | בדפוס',
  description: 'עצבו סווטשירט בעיצוב אישי. העלו תמונה, בחרו צבע וגודל והזמינו. הדפסה איכותית בישראל ומשלוח מהיר.',
  keywords: 'סווטשירט מודפס, סווטשירט אישי, הדפסה על סווטשירט, קפוצון מודפס, סווטשירט מותאם',
  openGraph: {
    title: 'עיצוב סווטשירט אישי | בדפוס',
    description: 'עצבו סווטשירט בעיצוב אישי — הדפסה איכותית בישראל',
    url: 'https://badfos.co.il/designer/sweatshirt',
    siteName: 'בדפוס',
    locale: 'he_IL',
    type: 'website',
    images: [{ url: OG_URL, width: OG.width, height: OG.height, alt: 'בדפוס - סווטשירט מודפס' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'עיצוב סווטשירט אישי | בדפוס',
    description: 'עצבו סווטשירט בעיצוב אישי — הדפסה איכותית בישראל',
    images: [OG_URL],
  },
}

export default function SweatshirtLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'סווטשירט בעיצוב אישי',
            description: 'סווטשירט מודפס בהתאמה אישית — העלו עיצוב, בחרו מידה והזמינו.',
            image: [
              'https://badfos.co.il' + encodeURI('/assets/סווטשרט חזית.webp'),
              'https://badfos.co.il' + encodeURI('/assets/סווטשירט גב.webp'),
              OG_URL,
            ],
            brand: { '@type': 'Brand', name: 'בדפוס' },
            offers: {
              '@type': 'Offer',
              price: '53',
              priceCurrency: 'ILS',
              availability: 'https://schema.org/InStock',
              url: 'https://badfos.co.il/designer/sweatshirt',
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
