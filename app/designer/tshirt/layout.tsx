import { Metadata } from 'next'
import { DESIGNER_OG } from '@/lib/designer-og'

// One source of truth for what this page shares: lib/designer-og.ts holds the
// category card and the image derived from it, so og, twitter and JSON-LD
// cannot drift apart from each other or from the card.
const OG = DESIGNER_OG.tshirt
const OG_URL = `https://badfos.co.il${OG.og}`

export const metadata: Metadata = {
  alternates: { canonical: '/designer/tshirt' },
  title: 'עיצוב חולצה אישית | בדפוס',
  description: 'עצבו חולצה מותאמת אישית - בחרו סוג בד (כותנה, דרייפיט, פולו, אוברסייז), צבע, העלו עיצוב ובחרו מידות. הדפסה איכותית בישראל.',
  keywords: 'חולצה מודפסת, חולצה אישית, הדפסה על חולצה, עיצוב חולצה, חולצת כותנה מודפסת, הדפסת DTF',
  openGraph: {
    title: 'עיצוב חולצה אישית | בדפוס',
    description: 'עצבו חולצה מותאמת אישית — כותנה, דרייפיט, פולו או אוברסייז. הדפסה איכותית בישראל.',
    url: 'https://badfos.co.il/designer/tshirt',
    siteName: 'בדפוס',
    locale: 'he_IL',
    type: 'website',
    images: [{ url: OG_URL, width: OG.width, height: OG.height, alt: 'בדפוס - חולצה מודפסת' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'עיצוב חולצה אישית | בדפוס',
    description: 'עצבו חולצה מותאמת אישית — הדפסה איכותית בישראל',
    images: [OG_URL],
  },
}

export default function TshirtLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'חולצה בעיצוב אישי',
            description: 'חולצה מודפסת בהתאמה אישית — בחרו בד (כותנה, דרייפיט, פולו, אוברסייז), צבע ועיצוב.',
            image: [
              'https://badfos.co.il/assets/64ab08d41_IMG_3252.jpg',
              'https://badfos.co.il/assets/17c316b38_a3e2972a-35b1-4c08-a15d-c61ebe4f68712.jpg',
              'https://badfos.co.il/assets/a189e74e3_IMG_0490.jpg',
              OG_URL,
            ],
            brand: { '@type': 'Brand', name: 'בדפוס' },
            offers: {
              '@type': 'Offer',
              price: '37',
              priceCurrency: 'ILS',
              availability: 'https://schema.org/InStock',
              url: 'https://badfos.co.il/designer/tshirt',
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
