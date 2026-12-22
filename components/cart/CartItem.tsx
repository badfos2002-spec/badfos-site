'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Trash2, Pencil, Share2, Loader2, Check } from 'lucide-react'
import { useCart } from '@/hooks/useCart'
import type { CartItem as CartItemType, DesignArea, ProductType } from '@/lib/types'
import { formatPrice } from '@/lib/pricing'
import { getColorLabel, getTypeLabel } from '@/lib/constants'
import { capMockups, DESIGN_AREA_OVERLAYS, overlayStyle, tshirtMockupSrc } from '@/lib/mockup-data'
import { createSharedDesign } from '@/lib/db'
import DesignAreaLines from './DesignAreaLines'
import { enlargeScale, normalizeEnlarge } from '@/lib/enlarge'
import { unorderableCartLines, unorderableSizeMessage } from '@/lib/payment-verify'

interface CartItemProps {
  item: CartItemType
}

function MockupView({ view, color, designs, productType, fabricType }: {
  view: 'front' | 'back'
  color: string
  designs: DesignArea[]
  productType: ProductType
  fabricType?: string
}) {
  const viewDesigns = designs.filter(d => {
    const overlay = DESIGN_AREA_OVERLAYS[d.area]
    return overlay && overlay.view === view
  })

  // Resolve the product photo for products that have a dedicated 2D mockup map.
  // tshirt → tshirt image maps; cap → capMockups keyed by [fabricType][color].
  let mockupSrc: string | undefined
  if (productType === 'tshirt') {
    // The long-sleeve fabric has its own renders (TICKET-018).
    mockupSrc = tshirtMockupSrc(color, view, fabricType)
  } else if (productType === 'cap' && fabricType) {
    mockupSrc = capMockups[fabricType]?.[color] || capMockups[fabricType]?.['black']
  }

  // Products without a dedicated mockup map (sweatshirt/buff/apron/baby):
  // render the raw uploaded design centered on a neutral card instead of a
  // t-shirt photo.
  if (!mockupSrc) {
    const fallbackDesign = viewDesigns[0]
    return (
      <div className="relative w-24 h-24 bg-gray-50 rounded-lg overflow-hidden border border-gray-200 flex-shrink-0 flex items-center justify-center p-2">
        {fallbackDesign && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={fallbackDesign.imageUrl}
            alt={fallbackDesign.areaName}
            className="max-w-full max-h-full object-contain"
          />
        )}
      </div>
    )
  }

  return (
    <div className="relative w-24 h-24 bg-gray-50 rounded-lg overflow-hidden border border-gray-200 flex-shrink-0">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={mockupSrc}
        alt={view === 'front' ? 'קדימה' : 'אחורה'}
        className="w-full h-full object-contain"
      />
      {viewDesigns.map((design) => {
        const overlay = DESIGN_AREA_OVERLAYS[design.area]
        if (!overlay) return null
        const scale = enlargeScale(normalizeEnlarge(productType, design.area, design.enlarge))
        return (
          <div
            key={design.area}
            className={scale === 1 ? 'absolute overflow-hidden' : 'absolute'}
            style={{ ...(overlayStyle(design.area, fabricType) ?? overlay.style), position: 'absolute' }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={design.imageUrl}
              alt={design.areaName}
              className="w-full h-full object-contain"
              style={scale === 1 ? undefined : { transform: `scale(${scale})` }}
            />
          </div>
        )
      })}
    </div>
  )
}

/** Convert blob URL to base64.
 *  PNG → FileReader (no canvas – guaranteed transparency preservation).
 *  JPEG/JPG → canvas resize + JPEG compression (background stays as uploaded). */
async function blobToBase64(blobUrl: string): Promise<string> {
  if (!blobUrl.startsWith('blob:')) return blobUrl

  // Fallback for legacy blob URLs: use XHR (Safari-compatible)
  const blob = await new Promise<Blob>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', blobUrl, true)
    xhr.responseType = 'blob'
    xhr.onload = () => resolve(xhr.response as Blob)
    xhr.onerror = () => reject(new Error('Failed to read blob URL'))
    xhr.send()
  })
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

export default function CartItem({ item }: CartItemProps) {
  const router = useRouter()
  const removeItem = useCart((state) => state.removeItem)
  const setEditingItem = useCart((state) => state.setEditingItem)
  const [sharing, setSharing] = useState(false)
  const [shared, setShared] = useState(false)
  const [showToast, setShowToast] = useState(false)

  const handleEdit = () => {
    setEditingItem(item.id)
    router.push(`/designer/${item.productType}`)
  }

  const handleShare = async () => {
    setSharing(true)
    try {
      // Convert blob URLs to base64
      const designs = await Promise.all(
        item.designs.map(async (d) => {
          // Carried so the share page shows the print at the ordered size.
          // Only above 0 step — addDoc throws on an explicit undefined.
          const steps = normalizeEnlarge(item.productType, d.area, d.enlarge)
          return {
            area: d.area,
            areaName: d.areaName,
            imageBase64: await blobToBase64(d.imageUrl),
            ...(steps > 0 ? { enlarge: steps } : {}),
          }
        })
      )

      // Save to Firestore
      const shareId = await createSharedDesign({
        productType: item.productType,
        color: item.color,
        ...(item.fabricType ? { fabricType: item.fabricType } : {}),
        // A customer share, never an admin sketch — see SharedDesignData.source
        source: 'checkout',
        designs,
      })

      const shareUrl = `${window.location.origin}/share/${shareId}`
      const shareText = `ראו את העיצוב שיצרתי ב-בדפוס! 👕\n${shareUrl}`

      const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)

      if (isMobile && navigator.share) {
        // Native share on mobile
        await navigator.share({ title: 'העיצוב שלי - בדפוס', text: shareText, url: shareUrl })
      } else {
        // Desktop: copy link to clipboard + open in new tab after 2s
        try {
          await navigator.clipboard.writeText(shareUrl)
        } catch {
          const ta = document.createElement('textarea')
          ta.value = shareUrl
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.focus()
          ta.select()
          document.execCommand('copy')
          document.body.removeChild(ta)
        }
        setShowToast(true)
        setTimeout(() => setShowToast(false), 2000)
        setTimeout(() => window.open(shareUrl, '_blank'), 2000)
      }

      setShared(true)
      setTimeout(() => setShared(false), 3000)
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return
      console.error('Share failed:', err)
      alert('שגיאה בשיתוף: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSharing(false)
    }
  }

  // Sizes on THIS line that customers can no longer order (TICKET-053).
  // Computed from the shared rule, so this row says exactly what
  // /api/payment/create would refuse — not a second opinion about it.
  const blockedSizes = unorderableCartLines([item])[0]?.sizes ?? []

  // Check which views have designs
  const hasFrontDesigns = item.designs.some(d => DESIGN_AREA_OVERLAYS[d.area]?.view === 'front')
  const hasBackDesigns = item.designs.some(d => DESIGN_AREA_OVERLAYS[d.area]?.view === 'back')

  return (
    <Card className="relative">
      {/* Copy toast */}
      {showToast && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-50 bg-gray-900/90 text-white text-sm px-4 py-2 rounded-full shadow-lg whitespace-nowrap animate-fade-in-out">
          הקישור לעיצוב הועתק ✓
        </div>
      )}
      <CardContent className="p-6">
        <div className="flex gap-4">
          {/* Mockup Previews */}
          <div className="flex flex-col gap-1.5 flex-shrink-0">
            {item.specialProductName && item.designs[0]?.imageUrl ? (
              <div className="relative w-24 h-24 bg-gray-50 rounded-lg overflow-hidden border border-gray-200 flex-shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.designs[0].imageUrl} alt={item.specialProductName} className="w-full h-full object-contain" />
              </div>
            ) : item.designs.length > 0 ? (
              <>
                {hasFrontDesigns && (
                  <MockupView view="front" color={item.color} designs={item.designs} productType={item.productType} fabricType={item.fabricType} />
                )}
                {hasBackDesigns && (
                  <MockupView view="back" color={item.color} designs={item.designs} productType={item.productType} fabricType={item.fabricType} />
                )}
                {!hasFrontDesigns && !hasBackDesigns && (
                  <MockupView view="front" color={item.color} designs={[]} productType={item.productType} fabricType={item.fabricType} />
                )}
              </>
            ) : (
              <MockupView view="front" color={item.color} designs={[]} productType={item.productType} fabricType={item.fabricType} />
            )}
          </div>

          {/* Details */}
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between mb-2">
              <div>
                <h3 className="font-bold text-lg">
                  {item.specialProductName || {
                    tshirt: 'חולצה בעיצוב אישי',
                    sweatshirt: 'סווטשירט בעיצוב אישי',
                    buff: 'באף בעיצוב אישי',
                    cap: 'כובע בעיצוב אישי',
                    apron: 'סינר בעיצוב אישי',
                    baby: 'בגד גוף תינוק בעיצוב אישי',
                    tote: 'תיק בעיצוב אישי',
                    vest: 'וסט זוהר בעיצוב אישי',
                  }[item.productType] || item.productType}
                </h3>
                <p className="text-sm text-text-gray">
                  {item.fabricType ? `${getTypeLabel(item.fabricType)} • ` : ''}{getColorLabel(item.color, item.productType)}
                </p>
              </div>
              <div className="flex gap-1">
                {!item.specialProductName && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleEdit}
                    className="text-gray-500 hover:text-yellow-600 hover:bg-yellow-50"
                    title="ערוך פריט"
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => removeItem(item.id)}
                  aria-label="הסרת פריט מהעגלה"
                  title="הסר פריט"
                  className="text-red-600 hover:text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-5 w-5" />
                </Button>
              </div>
            </div>

            {/* Design Areas */}
            <DesignAreaLines productType={item.productType} designs={item.designs} />

            {/* Sizes & Quantities + Share */}
            <div className="flex items-start justify-between mb-3">
              <div>
                <p className="text-sm font-medium mb-1">מידות וכמויות:</p>
                <div className="flex flex-wrap gap-2">
                  {item.sizes.map((size) => (
                    <span
                      key={size.size}
                      className={
                        blockedSizes.includes(size.size)
                          ? 'text-sm bg-red-50 text-red-800 ring-1 ring-red-200 px-2 py-1 rounded'
                          : 'text-sm bg-gray-100 px-2 py-1 rounded'
                      }
                    >
                      {size.size}: {size.quantity}
                    </span>
                  ))}
                </div>
                {/* TICKET-053 — a size this line still carries but customers can
                    no longer order (a cart saved in localStorage before 4XL came
                    off). The message belongs HERE, on the line, not in a page
                    banner: a customer with several designs has to know which one
                    to act on. The units are left exactly as they are — removing
                    or re-sizing them quietly is what the ticket forbids. */}
                {blockedSizes.map((size) => (
                  <p key={size} role="alert" className="text-sm text-red-700 mt-2 max-w-prose">
                    {unorderableSizeMessage(size)}
                  </p>
                ))}
              </div>
              {item.designs.length > 0 && (
                <Button
                  size="sm"
                  onClick={handleShare}
                  disabled={sharing}
                  className={`gap-1.5 text-sm font-medium text-white shrink-0 shadow-md ${shared ? 'bg-green-400 hover:bg-green-400' : 'hover:opacity-90'}`}
                  style={shared ? {} : { backgroundColor: 'rgb(255, 195, 46)' }}
                >
                  {sharing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : shared ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
                  {sharing ? 'מכין...' : shared ? 'נשלח!' : 'שתף'}
                </Button>
              )}
            </div>

            {/* Price */}
            <div className="flex items-center justify-between pt-3 border-t">
              <span className="text-sm text-text-gray">
                {formatPrice(item.pricePerUnit)} × {item.totalQuantity}
              </span>
              <span className="text-xl font-bold text-black">
                {formatPrice(item.totalPrice)}
              </span>
            </div>

          </div>
        </div>
      </CardContent>
    </Card>
  )
}
