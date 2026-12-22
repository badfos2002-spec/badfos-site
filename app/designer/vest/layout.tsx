import { Metadata } from 'next'
import { DESIGNER_OG } from '@/lib/designer-og'

// One source of truth for what this page shares: lib/designer-og.ts holds the
// category card and the image derived from it, so og, twitter and JSON-LD
// cannot drift apart from each other or from the card.
const OG = DESIGNER_OG.vest
const OG_URL = `https://badfos.co.il${OG.og}`

export const metadata: Metadata = {
  alternates: { canonical: '/designer/vest' },
  title: 'עיצוב וסט זוהר בהדפסה אישית | בדפוס',
  description: 'עצבו וסט זוהר בהדפסה אישית — שם החברה על הגב וסמל על החזה, בצהוב או כתום זוהר. לצוותי שטח, הפקה ומתנדבים. מעצבים אונליין, גם ביחידה אחת.',
  keywords: 'וסט זוהר מודפס, וסטים זוהרים בהדפסה, אפוד זוהר ממותג, וסט בעיצוב אישי, וסט זוהר עם לוגו',
  openGraph: {
    title: 'עיצוב וסט זוהר בהדפסה אישית | בדפוס',
    description: 'עצבו וסט זוהר בהדפסה אישית — וואן סייז',
    url: 'https://badfos.co.il/designer/vest',
    siteName: 'בדפוס',
    locale: 'he_IL',
    type: 'website',
    images: [{ url: OG_URL, width: OG.width, height: OG.height, alt: 'בדפוס - וסט זוהר מודפס' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'עיצוב וסט זוהר בהדפסה אישית | בדפוס',
    description: 'עצבו וסט זוהר בהדפסה אישית',
    images: [OG_URL],
  },
}

export default function VestLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'וסט זוהר בעיצוב אישי',
            description: 'עצבו וסט זוהר בהדפסה אישית — שם החברה על הגב וסמל על החזה, בצהוב או כתום זוהר. לצוותי שטח, הפקה ומתנדבים. מעצבים אונליין, גם ביחידה אחת.',
            image: OG_URL,
            brand: { '@type': 'Brand', name: 'בדפוס' },
            offers: {
              '@type': 'Offer',
              price: '30',
              priceCurrency: 'ILS',
              availability: 'https://schema.org/InStock',
              url: 'https://badfos.co.il/designer/vest',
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
