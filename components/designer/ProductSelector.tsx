'use client'

import Link from 'next/link'
import Image from 'next/image'
import { Card, CardContent } from '@/components/ui/card'
import { PRODUCT_CATEGORIES } from '@/lib/constants'
import { DESIGNER_OG } from '@/lib/designer-og'

// Warm the 3D model into the browser cache when a category is hovered/tapped,
// so the designer opens with the model ready (no loader needed).
const MODEL_BY_CATEGORY: Record<string, string> = {
  tshirt: '/models/tshirt-web.glb',
  cap: '/models/cap-web.glb',
  sweatshirt: '/models/hoodie-web.glb',
  tote: '/models/tote-volume-web.glb',
  buff: '/models/buff-web.glb',
  vest: '/models/vest-web.glb',
  baby: '/models/baby-web.glb',
  apron: '/models/apron-web.glb',
}
const warmed = new Set<string>()
function warmModel(id: string) {
  const url = MODEL_BY_CATEGORY[id]
  if (!url || warmed.has(url)) return
  warmed.add(url)
  fetch(url).catch(() => {})
}

// The card image is NOT repeated here: it lives in lib/designer-og.ts beside the
// share image derived from it, so one edit moves both and they cannot drift.
const categoryDetails: Record<string, { title: string; description: string }> = {
  tshirt: {
    title: 'חולצות בעיצוב אישי',
    description: 'הדפסה איכותית על מגוון חולצות כותנה ודרייפיט',
  },
  sweatshirt: {
    title: 'סווטשרטים',
    description: 'סווטשרטים חמים ואיכותיים עם הדפסה אישית',
  },
  cap: {
    title: 'כובעים',
    description: 'מגוון כובעים עם הדפסה בעיצוב אישי',
  },
  buff: {
    title: 'באפים',
    description: 'באפים ייחודיים עם העיצוב שלך',
  },
  tote: {
    title: 'תיקים',
    description: 'תיקי בד קנבס איכותיים עם הדפסה בעיצוב אישי',
  },
  vest: {
    title: 'וסטים זוהרים',
    description: 'וסטים זוהרים לעבודה ולאירועים עם הדפסה בעיצוב אישי',
  },
  apron: {
    title: 'סינרים',
    description: 'סינרים מעוצבים להדפסה אישית',
  },
  baby: {
    title: 'בגדי תינוקות',
    description: 'בגד גוף לתינוק בעיצוב אישי — מתנה מושלמת',
  },
}

export default function ProductSelector() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8 max-w-none mx-auto">
      {PRODUCT_CATEGORIES.map((category) => {
        const details = categoryDetails[category.id]
        const cardImage = DESIGNER_OG[category.id]?.source
        const isComingSoon = 'comingSoon' in category && Boolean((category as { comingSoon?: boolean }).comingSoon)
        // Extract the border-* class from category.color so the inner divider matches
        const borderClass = category.color.match(/border-[a-z]+-\d+/)?.[0] || 'border-gray-200'
        return (
          <Link
            key={category.id}
            href={isComingSoon ? '#' : `/designer/${category.id}`}
            className={isComingSoon ? 'pointer-events-none' : ''}
            onMouseEnter={() => warmModel(category.id)}
            onTouchStart={() => warmModel(category.id)}
            onClick={() => warmModel(category.id)}
          >
            <Card
              className={`${category.color} border-2 rounded-xl hover:shadow-xl transition-all hover:scale-105 relative overflow-hidden h-[382px] flex flex-col ${
                isComingSoon ? 'opacity-60' : ''
              }`}
            >
              {category.popular && (
                <div className="absolute top-4 left-4 bg-primary text-white px-3 py-1 rounded-full text-sm font-bold">
                  הכי פופולרי! ⭐
                </div>
              )}
              {isComingSoon && (
                <div className="absolute top-4 left-4 bg-blue-500 text-white px-3 py-1 rounded-full text-sm font-bold">
                  בקרוב! 🚀
                </div>
              )}
              <div className="relative w-full flex-1 overflow-hidden rounded-t-xl">
                {cardImage ? (
                  <Image
                    src={cardImage}
                    alt={details.title}
                    fill
                    className="object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-8xl bg-gray-100">
                    {category.icon}
                  </div>
                )}
              </div>
              <div className={`bg-white border-t ${borderClass} px-5 py-4 text-center shrink-0`}>
                <h4 className="font-bold text-xl text-[#1e293b] mb-1">
                  {details.title}
                </h4>
                <p className="text-sm text-[#64748b] mb-3">
                  {details.description}
                </p>
                <span className="inline-flex items-center justify-center gradient-yellow text-white font-medium px-4 py-2 rounded-md shadow text-sm h-9">
                  {isComingSoon ? 'בקרוב' : 'התחל לעצב'}
                </span>
              </div>
            </Card>
          </Link>
        )
      })}
    </div>
  )
}
