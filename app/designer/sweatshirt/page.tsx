'use client'

import { useState, useEffect, useRef, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import StepIndicator from '@/components/designer/StepIndicator'
import { Button } from '@/components/ui/button'
import { ArrowRight, ArrowLeft, RefreshCw, Shirt, Palette, ImagePlus, Package, Eye, Check, Minus, Plus, CheckCircle, X, Sparkles } from 'lucide-react'
import AreaIcon, { areaRows, isCompactArea, AREA_ROW_COLS } from '@/components/designer/AreaIcon'
import EnlargeRows, { DESKTOP_PREVIEW_WITH_ROWS } from '@/components/designer/EnlargeRows'
import { useDockedPreview } from '@/hooks/useDockedPreview'
import { SWEATSHIRT_DESIGN_AREAS, SWEATSHIRT_TYPES, SWEATSHIRT_COLORS, SWEATSHIRT_COLOR_FILTER, SWEATSHIRT_AREA_FILTER, STANDARD_SIZES, customerSizes, getBasePrice, getDesignAreasByProductType, getLiveQuantityDiscount, subscribePricing, getPricingVersion } from '@/lib/constants'
import { calculateItemPrice, applyQuantityDiscount, getPriceBreakdown, formatAmount } from '@/lib/pricing'
import { canEnlarge, enlargeOverlayStyle, normalizeEnlarge, to3DDesigns, withEnlarge } from '@/lib/enlarge'
import type { DesignArea, ProductConfig } from '@/lib/types'
import { DESIGN_AREA_OVERLAYS, SWEATSHIRT_AREA_OVERRIDES } from '@/lib/mockup-data'
import { uploadDesignFile, generateUniqueFileName } from '@/lib/storage'
import { preparePrintFile, printUploadErrorMessage } from '@/lib/print-image'
import { useCart } from '@/hooks/useCart'
import { confirmDesignReplace } from '@/lib/utils'
import NoDesignConfirmModal from '@/components/designer/NoDesignConfirmModal'
import Breadcrumbs from '@/components/common/Breadcrumbs'
import nextDynamic from 'next/dynamic'
import ThreeErrorBoundary from '@/components/designer/three/ThreeErrorBoundary'
import Preview3DLoading from '@/components/designer/three/Preview3DLoading'

const Preview3DStage = nextDynamic(() => import('@/components/designer/three/Preview3DStage'), {
  ssr: false,
  loading: () => <Preview3DLoading />,
})

const sweatshirtMockups: Record<string, string> = {
  white: '/assets/סווטשרט חזית לבן.webp',
  black: '/assets/סווטשרט חזית.webp',
  gray: '/assets/סווטשרט חזית אפור.webp',
  navy: '/assets/סווטשרט חזית כחול.webp',
  red: '/assets/סווטשרט חזית אדום.webp',
  burgundy: '/assets/סווטשרט חזית בורדו.webp',
}

const sweatshirtMockupsBack: Record<string, string> = {
  white: '/assets/סווטשירט גב לבן.webp',
  black: '/assets/סווטשירט גב.webp',
  gray: '/assets/סווטשירט גב אפור.webp',
  navy: '/assets/סווטשירט גב כחול.webp',
  red: '/assets/סווטשירט גב אדום.webp',
  burgundy: '/assets/סווטשירט גב בורדו.webp',
}


const stepConfig = [
  { title: 'בחר סוג', icon: Shirt },
  { title: 'בחר צבע', icon: Palette },
  { title: 'העלה עיצוב', icon: ImagePlus },
  { title: 'מידות וכמויות', icon: Package },
]

const STEP_NAMES = ['סוג', 'צבע', 'עיצוב', 'מידות']
const totalSteps = 4

// The sizes this designer may offer, read from the one customer list
// (customerSizes in lib/constants.ts). It already carries both the per-cut gaps
// and the 4XL withdrawal of TICKET-053, so this grid cannot drift away from
// SizeQuantityStep, the cart, the server check or the admin order-edit form.
// The owner's own list stays separate and wider (sizeOptions in
// lib/manual-order.ts) — he still sells 4XL by hand.
const sizesForType = (typeId: string) => customerSizes('sweatshirt', typeId)


export default function SweatshirtDesignerPage() {
  const router = useRouter()
  const { addItem } = useCart()
  // Re-render when admin price overrides load, so the panel reflects live prices.
  useSyncExternalStore(subscribePricing, getPricingVersion, getPricingVersion)
  const [currentStep, setCurrentStep] = useState(1)
  const [selectedType, setSelectedType] = useState<string>('')
  const BASE_PRICE = getBasePrice('sweatshirt', selectedType || undefined)
  const [selectedColor, setSelectedColor] = useState('')
  const availableColors = SWEATSHIRT_COLORS.filter(c => (SWEATSHIRT_COLOR_FILTER[selectedType] || []).includes(c.id))
  const availableAreas = SWEATSHIRT_DESIGN_AREAS.filter(a => !SWEATSHIRT_AREA_FILTER[selectedType] || SWEATSHIRT_AREA_FILTER[selectedType].includes(a.id))
  const availableSizes = sizesForType(selectedType)
  // Current type for async callbacks — an upload that lands after a type switch
  // must not re-add an area the new type doesn't offer (zip: no front/centre).
  const selectedTypeRef = useRef(selectedType)
  selectedTypeRef.current = selectedType
  const handleTypeSelect = (typeId: string) => {
    selectedTypeRef.current = typeId
    setSelectedType(typeId)
    const allowed = SWEATSHIRT_COLOR_FILTER[typeId] || []
    if (selectedColor && !allowed.includes(selectedColor)) setSelectedColor('')
    const allowedAreas = SWEATSHIRT_AREA_FILTER[typeId]
    if (allowedAreas && !allowedAreas.includes(selectedAreaId)) setSelectedAreaId(allowedAreas[0])
    if (allowedAreas) setDesigns(prev => prev.filter(d => allowedAreas.includes(d.area)))
    // A quantity picked on a cut that offers the size must not survive a switch
    // to one that doesn't (4XL on putter → kangaroo) — it would reach the cart.
    const offeredSizes = new Set<string>(sizesForType(typeId).map(s => s.id))
    setQuantities(prev => Object.fromEntries(Object.entries(prev).map(([size, q]) => [size, offeredSizes.has(size) ? q : 0])))
  }
  const [designs, setDesigns] = useState<DesignArea[]>([])
  // TICKET-011: the mobile preview placeholder the docked compact bar follows.
  const mobilePreviewRef = useRef<HTMLDivElement>(null)
  const previewBoxRef = useRef<HTMLDivElement>(null)

  const [selectedAreaId, setSelectedAreaId] = useState<string>(SWEATSHIRT_DESIGN_AREAS[0].id)
  const [uploadingArea, setUploadingArea] = useState<string | null>(null)
  const sessionId = useState(() => `sweatshirt-${Date.now()}`)[0]
  const [quantities, setQuantities] = useState<Record<string, number>>(
    () => Object.fromEntries(STANDARD_SIZES.map(s => [s.id, 0]))
  )

  // One-time preselect from ?type= (links from the home product river).
  useEffect(() => {
    const type = new URLSearchParams(window.location.search).get('type')
    if (type && SWEATSHIRT_TYPES.some(t => t.id === type)) handleTypeSelect(type)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const totalQuantity = Object.values(quantities).reduce((sum, q) => sum + q, 0)
  const liveDesignAreas = getDesignAreasByProductType('sweatshirt')
  const designCost = designs.reduce((sum, d) => {
    const area = liveDesignAreas.find(a => a.id === d.area)
    return sum + (area?.price || 0)
  }, 0)
  /**
   * The panel prices through lib/pricing.ts, exactly like the cart and the
   * server.
   *
   * It used to compute `BASE_PRICE + designCost` itself and ignore the size
   * surcharge entirely, while STANDARD_SIZES charges +₪12 for 3XL and 4XL — so
   * a sweatshirt order with a 3XL was QUOTED LESS here than the customer was
   * charged at checkout. Routing it through calculateItemPrice never raises
   * what anyone pays; it stops the designer under-quoting. XS–XXL is unchanged
   * to the shekel (their surcharge is 0).
   */
  const priceConfig: ProductConfig = {
    productType: 'sweatshirt',
    fabricType: selectedType || undefined,
    color: selectedColor,
    designs,
    sizes: Object.entries(quantities).filter(([, q]) => q > 0).map(([size, quantity]) => ({ size, quantity })),
  }
  const breakdown = getPriceBreakdown(priceConfig)
  const pricePerUnit = calculateItemPrice(priceConfig)
  const subtotal = totalQuantity * pricePerUnit
  const { discountPercent: DISCOUNT_PERCENT } = getLiveQuantityDiscount()
  const discount = applyQuantityDiscount(totalQuantity, subtotal)
  const total = subtotal - discount

  const canProceed = () => {
    switch (currentStep) {
      case 1: return !!selectedType
      case 2: return !!selectedColor
      case 3: return true
      case 4: return totalQuantity > 0
      default: return false
    }
  }

  const handleAddToCart = async () => {
    // Safety net: never let a blob: preview URL reach the order — it would break
    // admin download + upscale. handleFileSelect already stores only permanent
    // Storage URLs, but guard here in case an upload is still in flight/failed.
    if (designs.some(d => d.imageUrl.startsWith('blob:'))) {
      alert('העלאת קובץ העיצוב נכשלה. נסה/י שוב בעוד רגע.')
      return
    }
    const allowedAreas = SWEATSHIRT_AREA_FILTER[selectedType]
    addItem({
      productType: 'sweatshirt',
      fabricType: selectedType,
      color: selectedColor,
      sizes: Object.entries(quantities)
        .filter(([, q]) => q > 0)
        .map(([size, quantity]) => ({ size, quantity })),
      designs: allowedAreas ? designs.filter(d => allowedAreas.includes(d.area)) : designs,
    })
    router.push('/cart')
  }

  const [showNoDesignModal, setShowNoDesignModal] = useState(false)
  const goToNextStep = () => {
    if (currentStep >= totalSteps) return
    if (currentStep === 3 && designs.length === 0) { setShowNoDesignModal(true); return }
    setCurrentStep(s => s + 1)
  }
  const confirmNoDesign = () => { setShowNoDesignModal(false); setCurrentStep(s => s + 1) }
  const goToPreviousStep = () => { if (currentStep > 1) setCurrentStep(s => s - 1) }
  const resetDesign = () => {
    setCurrentStep(1)
    setSelectedType('')
    setSelectedColor('')
    setDesigns([])
    setSelectedAreaId(SWEATSHIRT_DESIGN_AREAS[0].id)
    setQuantities(Object.fromEntries(STANDARD_SIZES.map(s => [s.id, 0])))
  }

  const selectedArea = SWEATSHIRT_DESIGN_AREAS.find(a => a.id === selectedAreaId)!
  const getDesign = (areaId: string) => designs.find(d => d.area === areaId)
  const hasDesign = (areaId: string) => designs.some(d => d.area === areaId)

  const handleFileSelect = async (file: File) => {
    const areaId = selectedAreaId as DesignArea['area']

    // Never silently overwrite: if this area already holds a design in the current
    // session, require explicit confirmation. On cancel, keep the existing design.
    if (hasDesign(areaId) && !confirmDesignReplace(selectedArea.name, true)) return

    // Upload to Firebase Storage FIRST and only ever store the permanent https
    // URL in `designs` — never a blob: preview. A blob: url that reaches the
    // order would break admin download + upscale (the design would be lost).
    setUploadingArea(selectedAreaId)
    try {
      // Print-safe: byte-identical under the storage cap, reduced above it
      // (lib/print-image.ts, which also carries the 100MB refuse-to-decode
      // ceiling this designer used to check inline).
      const ready = await preparePrintFile(file)
      const permanentUrl = await uploadDesignFile(ready, sessionId, generateUniqueFileName(ready.name))
      const newDesign: DesignArea = {
        area: areaId,
        areaName: selectedArea.name,
        imageUrl: permanentUrl,
        fileName: ready.name,
      }
      setDesigns(prev => {
        const allowed = SWEATSHIRT_AREA_FILTER[selectedTypeRef.current]
        if (allowed && !allowed.includes(areaId)) return prev
        const idx = prev.findIndex(d => d.area === areaId)
        if (idx >= 0) { const u = [...prev]; u[idx] = newDesign; return u }
        return [...prev, newDesign]
      })
    } catch (err) {
      console.error('Design upload failed:', err)
      alert(printUploadErrorMessage(err))
    } finally {
      setUploadingArea(null)
    }
  }

  const removeDesign = (areaId: string) => setDesigns(designs.filter(d => d.area !== areaId))

  const currentDesign = getDesign(selectedAreaId)

  const updateQuantity = (size: string, delta: number) => {
    setQuantities(prev => ({ ...prev, [size]: Math.max(0, (prev[size] || 0) + delta) }))
  }

  const setQuantityDirect = (size: string, value: number) => {
    setQuantities(prev => ({ ...prev, [size]: Math.max(0, value) }))
  }

  const isBackView = selectedAreaId === 'back'
  const mockupSrc = isBackView
    ? (sweatshirtMockupsBack[selectedColor] || '/assets/סווטשירט גב.webp')
    : (sweatshirtMockups[selectedColor] || '/assets/סווטשרט חזית.webp')
  const StepIcon = stepConfig[currentStep - 1].icon
  const stepTitle = stepConfig[currentStep - 1].title

  const stepContent = (() => {
    switch (currentStep) {
      case 1:
        return (
          <div>
            <p className="text-sm text-gray-500 mb-4">
              {selectedType ? `נבחר: ${SWEATSHIRT_TYPES.find(t => t.id === selectedType)?.name}` : 'בחרו סוג סווטשירט'}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {SWEATSHIRT_TYPES.map(type => {
                const isSelected = selectedType === type.id
                return (
                  <button
                    key={type.id}
                    onClick={() => handleTypeSelect(type.id)}
                    className={`p-5 rounded-xl border-2 text-right transition-all ${
                      isSelected
                        ? 'border-[#fbbf24] bg-yellow-50'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <div className="font-bold text-lg text-[#1e293b]">{type.name}</div>
                      {isSelected && <Check className="w-5 h-5 text-[#f59e0b]" strokeWidth={3} />}
                    </div>
                  </button>
                )
              })}
            </div>
            {!selectedType && <p className="text-sm text-red-500 mt-4">יש לבחור סוג כדי להמשיך.</p>}
          </div>
        )

      case 2:
        return (
          <div>
            <p className="text-sm text-gray-500 mb-4">
              {selectedColor ? `נבחר: ${SWEATSHIRT_COLORS.find(c => c.id === selectedColor)?.name}` : 'בחרו את צבע הסווטשרט'}
            </p>
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-4">
              {availableColors.map(color => {
                const isSelected = selectedColor === color.id
                return (
                  <button
                    key={color.id}
                    onClick={() => setSelectedColor(color.id)}
                    className="flex flex-col items-center gap-2 group"
                    aria-label={color.name}
                  >
                    <div
                      className={`w-10 h-10 rounded-full transition-all duration-200 flex items-center justify-center ${'border' in color ? 'border-2 border-gray-300' : ''} ${
                        isSelected ? 'ring-4 ring-[#fbbf24] ring-offset-2 scale-110' : 'hover:scale-105 hover:shadow-md'
                      }`}
                      style={{ backgroundColor: color.hex }}
                    >
                      {isSelected && (
                        <Check className={`w-5 h-5 ${color.id === 'white' ? 'text-gray-700' : 'text-white'}`} strokeWidth={3} />
                      )}
                    </div>
                    <span className={`text-xs text-center leading-none ${isSelected ? 'font-bold text-[#f59e0b]' : 'text-gray-500'}`}>
                      {color.name}
                    </span>
                  </button>
                )
              })}
            </div>
            {!selectedColor && <p className="text-sm text-red-500 mt-4">יש לבחור צבע כדי להמשיך.</p>}
          </div>
        )

      case 3:
        return (
          <div>
            <p className="text-sm text-gray-500 mb-1">בחר אזור לעיצוב, ואז העלה את התמונה שלך.</p>
            <p className="text-xs text-gray-400 mb-4">רוצה כמה עיצובים שונים? העלו לאזור אחר, או סיימו והוסיפו לעגלה ואז התחילו פריט חדש.</p>

            {/* Area selector tabs */}
            <div className="space-y-2 mb-4">
              {areaRows(availableAreas).map(row => (
              <div key={row[0].id} className={`grid gap-2 ${AREA_ROW_COLS[row.length]}`}>
                {row.map((area) => {
                  const compact = isCompactArea(area.id)
                  const isActive = selectedAreaId === area.id
                  const uploaded = hasDesign(area.id)
                  return (
                    <button
                      key={area.id}
                      onClick={() => setSelectedAreaId(area.id)}
                      className={`relative text-xs ${compact ? 'h-20' : 'h-24'} px-2 py-2 rounded-md border font-medium transition-all flex items-center justify-center ${
                        isActive
                          ? 'gradient-yellow text-white border-transparent shadow'
                          : 'bg-background shadow-sm border-yellow-200 hover:bg-yellow-50 hover:text-accent-foreground'
                      }`}
                    >
                      {uploaded && !isActive && (
                        <span className="absolute top-1 right-1">
                          <CheckCircle className="w-3 h-3 text-green-500" />
                        </span>
                      )}
                      <div className="flex flex-col items-center">
                        <AreaIcon area={area.id} product={selectedType === 'putter' ? 'sweatshirt' : 'hoodie'} className={compact ? 'w-8 h-8 mb-0.5' : 'w-10 h-10 mb-0.5'} />
                        <span>{area.name}</span>
                        {uploadingArea === area.id
                          ? <span className={`text-[10px] opacity-80${compact ? ' leading-none' : ''}`}>מעלה...</span>
                          : <span className={`text-[10px] opacity-80${compact ? ' leading-none' : ''}`}>+₪{liveDesignAreas.find(a => a.id === area.id)?.price ?? area.price}</span>
                        }
                      </div>
                    </button>
                  )
                })}
              </div>
              ))}
            </div>

            {/* Upload area */}
            <div className="space-y-3">
              {currentDesign ? (
                <div className="border-2 border-green-300 rounded-lg p-4 bg-green-50">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <CheckCircle className="w-5 h-5 text-green-500 shrink-0" />
                      <span className="text-sm font-medium text-green-700 truncate max-w-[180px]">{currentDesign.fileName}</span>
                    </div>
                    <button onClick={() => removeDesign(selectedAreaId)} className="text-red-400 hover:text-red-600 shrink-0 mr-1">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="w-full aspect-video bg-white rounded-lg overflow-hidden border border-green-200 mb-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={currentDesign.imageUrl} alt="עיצוב" className="w-full h-full object-contain" />
                  </div>
                  <label
                    role="button"
                    tabIndex={0}
                    aria-label={`החלפת עיצוב לאזור ${selectedArea.name}`}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click() } }}
                    className="cursor-pointer block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-400 rounded-lg"
                  >
                    <div className="w-full text-center py-2 px-3 border border-dashed border-yellow-300 rounded-lg hover:border-yellow-400 hover:bg-yellow-50 transition-all text-xs text-gray-500 font-medium">
                      החלף קובץ
                    </div>
                    <input
                      type="file"
                      accept="image/png, image/jpeg, image/jpg"
                      className="hidden"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); if (e.target) e.target.value = '' }}
                    />
                  </label>
                </div>
              ) : (
                <label
                  role="button"
                  tabIndex={0}
                  aria-label={`העלאת עיצוב לאזור ${selectedArea.name}`}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click() } }}
                  className="cursor-pointer block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-400 rounded-lg"
                >
                  <div className="border-2 border-dashed border-yellow-300 rounded-lg p-4 sm:p-6 text-center hover:border-yellow-400 hover:bg-yellow-50 transition-all mx-auto w-full sm:max-w-xs">
                    <div className="w-12 h-12 gradient-yellow rounded-full flex items-center justify-center mx-auto mb-3">
                      <ImagePlus className="w-6 h-6 text-white" />
                    </div>
                    <p className="text-sm font-medium text-gray-900 mb-1">לחץ להעלאת תמונה</p>
                    <p className="text-xs text-gray-600 mb-2">JPG, PNG, JPEG עד 100MB</p>
                    <p className="text-xs text-blue-600 font-medium">יועלה לאזור: {selectedArea.name}</p>
                  </div>
                  <input
                    type="file"
                    accept="image/png, image/jpeg, image/jpg"
                    className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); if (e.target) e.target.value = '' }}
                  />
                </label>
              )}

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-white px-2 text-gray-400">או</span>
                </div>
              </div>

              <Button
                variant="outline"
                className="w-full border-purple-300 text-purple-700 hover:bg-purple-50"
                type="button"
                disabled
              >
                <Sparkles className="w-4 h-4 ml-2" />
                עוזר עיצוב AI
              </Button>
            </div>

            {designs.length === 0 && (
              <p className="text-sm text-gray-400 mt-4 text-center">ניתן להמשיך גם ללא העלאת עיצוב</p>
            )}

            {designs.length > 0 && (
              <div className="mt-4 space-y-1">
                {designs.map(d => (
                  <div key={d.area} className="flex items-center justify-between text-xs bg-green-50 border border-green-200 rounded-lg px-3 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <CheckCircle className="w-3.5 h-3.5 text-green-500" />
                      <span className="font-medium text-green-700">{d.areaName}</span>
                      <span className="text-gray-400 truncate max-w-[100px]">{d.fileName}</span>
                    </div>
                    <button onClick={() => removeDesign(d.area)} className="text-red-400 hover:text-red-600 mr-1">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )

      case 4:
        return (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4">
              {availableSizes.map((size) => {
                const qty = quantities[size.id] || 0
                return (
                  <div
                    key={size.id}
                    className="p-2 sm:p-4 border rounded-lg flex flex-col items-center justify-center space-y-2 sm:space-y-3"
                  >
                    <div className="text-center">
                      <span className="font-semibold text-lg">{size.name}</span>
                      {size.surcharge > 0 && (
                        <div className="text-xs text-orange-600 font-medium">+₪{size.surcharge}</div>
                      )}
                    </div>
                    <input
                      type="number"
                      min="0"
                      placeholder="0"
                      value={qty || ''}
                      onChange={(e) => setQuantityDirect(size.id, parseInt(e.target.value) || 0)}
                      className="w-16 sm:w-20 text-center font-bold h-9 rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:text-sm [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <div className="flex items-center gap-1 sm:gap-2">
                      <Button
                        variant="outline"
                        size="icon"
                        type="button"
                        disabled={qty === 0}
                        onClick={() => updateQuantity(size.id, -1)}
                        className="h-8 w-8"
                      >
                        <Minus className="w-4 h-4" />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon"
                        type="button"
                        onClick={() => updateQuantity(size.id, 1)}
                        className="h-8 w-8"
                      >
                        <Plus className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
            {totalQuantity === 0 && <p className="text-sm text-red-500 mt-4 text-center">* בחרו לפחות יחידה אחת להמשך</p>}
          </div>
        )

      default: return null
    }
  })()

  const PriceSummaryPanel = () => (
    <div className="bg-white rounded-2xl border-2 border-[#fbbf24]/30 shadow-sm overflow-hidden">
      <div className="px-4 py-3 bg-yellow-50 border-b border-[#fbbf24]/20">
        <h3 className="font-bold text-[#1e293b] text-sm">סיכום מחיר</h3>
      </div>
      <div className="p-4 space-y-2">
        {totalQuantity === 0 ? (
          <p className="text-xs text-gray-400 text-center py-4">המחיר יוצג לאחר בחירת מידות</p>
        ) : (
          <>
            <div className="space-y-1.5 pb-3 border-b border-gray-100 text-sm">
              <div className="flex justify-between text-gray-600">
                <span>מחיר בסיס</span>
                <span className="font-medium">{BASE_PRICE}₪</span>
              </div>
              {designCost > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>עיצובים ({designs.length})</span>
                  <span className="font-medium">+{designCost}₪</span>
                </div>
              )}
              {breakdown.enlargePrice > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>הגדלת הדפס</span>
                  <span className="font-medium">+{formatAmount(breakdown.enlargePrice)}₪</span>
                </div>
              )}
              {/* Shown so the rows add up to the per-unit price: 3XL and 4XL
                  carry a surcharge that this panel used to leave out entirely. */}
              {breakdown.sizeSurcharge > 0 && (
                <div className="flex justify-between text-gray-600">
                  <span>תוספת מידה</span>
                  <span className="font-medium">+{formatAmount(breakdown.sizeSurcharge)}₪</span>
                </div>
              )}
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-600">מחיר ליחידה</span>
              <span className="font-bold text-[#f59e0b]">{formatAmount(pricePerUnit)}₪</span>
            </div>
            <div className="flex justify-between items-center text-sm text-gray-600">
              <span>כמות</span>
              <span className="font-medium">×{totalQuantity}</span>
            </div>
            {discount > 0 && (
              <div className="flex justify-between items-center text-sm text-green-600">
                <span>הנחה ({DISCOUNT_PERCENT}%)</span>
                <span className="font-medium">-{formatAmount(discount)}₪</span>
              </div>
            )}
            {/* Not Math.round: an enlargement step is ₪1.5, so rounding here
                would show ₪970 where the cart and Grow charge 969.5. */}
            <div className="pt-3 border-t border-gray-100 flex justify-between items-center">
              <span className="font-bold text-[#1e293b]">סה&quot;כ</span>
              <span className="text-2xl font-bold text-[#f59e0b]">{formatAmount(total)}₪</span>
            </div>
            <p className="text-xs text-gray-400 text-center pt-1">* לא כולל משלוח</p>
          </>
        )}
      </div>
    </div>
  )

  const MockupImage = () => {
    const currentView = isBackView ? 'back' : 'front'
    const sweatshirtAreaIds: string[] = availableAreas.map(a => a.id)
    const visibleAreas = Object.entries(DESIGN_AREA_OVERLAYS).filter(([areaId, overlay]) => sweatshirtAreaIds.includes(areaId) && overlay.view === currentView)
    const showAreas = currentStep === 3
    return (
      <div className="relative w-full">
        <Image
          src={mockupSrc}
          alt="תצוגה מקדימה"
          fill
          priority
          sizes="(max-width: 640px) 100vw, 400px"
          className="!relative w-full h-auto block"
        />
        {visibleAreas.map(([areaId, overlay]) => {
          const areaStyle = SWEATSHIRT_AREA_OVERRIDES[areaId] ?? overlay.style
          const design = designs.find(d => d.area === areaId)
          if (design) {
            // The print grows past its default box, centred — same scale the
            // 3D decal gets, so both previews agree step for step. The helper
            // APPENDS the scale so `back`'s translateX(-50%) centring survives.
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={areaId}
                src={design.imageUrl}
                alt={overlay.label}
                className="absolute object-contain"
                style={enlargeOverlayStyle(areaStyle, normalizeEnlarge('sweatshirt', areaId, design.enlarge)) as React.CSSProperties}
              />
            )
          }
          if (!showAreas) return null
          const isActive = areaId === selectedAreaId
          return (
            <div
              key={areaId}
              className={`absolute border-2 border-dashed flex items-center justify-center overflow-hidden transition-colors duration-200 ${
                isActive ? 'border-green-400 bg-green-100/70' : 'border-gray-300 bg-gray-200/75'
              }`}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              style={areaStyle as any}
            >
              <span className={`text-xs font-medium text-center leading-tight px-1 ${isActive ? 'text-green-700' : 'text-gray-600'}`}>
                {overlay.label}
              </span>
            </div>
          )
        })}
      </div>
    )
  }

  // 3D preview: replaces the 2D mockup once a sweatshirt type is chosen.
  // Any 3D failure falls back to the 2D MockupImage.
  const sweatColorHex = SWEATSHIRT_COLORS.find(c => c.id === selectedColor)?.hex ?? '#000000'
  const sweatDesigns = to3DDesigns(
    'sweatshirt',
    designs.filter(d => d.imageUrl).map(d => ({ area: d.area, url: d.imageUrl, enlarge: d.enlarge }))
  )
  const sweatModel = ({
    kangaroo: { variant: 'hoodie', url: '/models/hoodie-web.glb' },
    putter: { variant: 'sweatshirt', url: '/models/sweatshirt-web.glb' },
    zip: { variant: 'ziphoodie', url: '/models/ziphoodie-web.glb' },
  } as Record<string, { variant: string; url: string }>)[selectedType] ?? { variant: 'hoodie', url: '/models/hoodie-web.glb' }
  // A JSX element (NOT a component) so React keeps the same Preview3DStage
  // instance across re-renders — otherwise the scene reloads on every change.
  const previewElement = (
    <ThreeErrorBoundary fallback={<MockupImage />}>
      <div className="relative w-full" style={{ aspectRatio: '3/4' }}>
        <Preview3DStage
          warmAll
          colorHex={sweatColorHex}
          designs={sweatDesigns}
          showGuides={currentStep === 3}
          activeArea={currentStep === 3 ? selectedAreaId : undefined}
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          variant={sweatModel.variant as any}
          modelUrl={sweatModel.url}
        />
      </div>
    </ThreeErrorBoundary>
  )

  // The size rows under the preview (design step only). A press also selects
  // that area, which is what turns this page's preview: the 2D view follows
  // `selectedAreaId === 'back'` and the 3D turntable its `activeArea`.
  const enlargeRows = currentStep === 3 ? (
    <EnlargeRows
      productType="sweatshirt"
      designs={designs}
      onChange={(area, steps) => setDesigns(prev => withEnlarge(prev, 'sweatshirt', area, steps))}
      onFocusArea={setSelectedAreaId}
    />
  ) : null
  const hasEnlargeRows = currentStep === 3 && designs.some(d => canEnlarge('sweatshirt', d.area))
  // No docking on the last step (sizes & quantities) — the preview just scrolls away.
  // measureKey: what changes the EXPANDED preview's height (rows, chip/tabs, step).
  const { docked, height: dockHeight } = useDockedPreview(mobilePreviewRef, {
    enabled: currentStep !== totalSteps,
    boxRef: previewBoxRef,
    measureKey: `${currentStep}|${currentStep === 3 ? designs.filter(d => canEnlarge('sweatshirt', d.area)).length : 0}|${designs.length > 0}`,
  })

  const NavButtons = ({ fullWidth = false }: { fullWidth?: boolean }) => (
    <>
      <Button
        variant="outline"
        onClick={goToPreviousStep}
        disabled={currentStep === 1}
        className={`flex items-center justify-center gap-2 ${fullWidth ? 'flex-1 h-10 rounded-md px-8' : ''}`}
      >
        <ArrowRight className="w-4 h-4" />
        הקודם
      </Button>
      {currentStep < totalSteps ? (
        <Button
          onClick={goToNextStep}
          disabled={!canProceed()}
          className={`gradient-yellow text-white flex items-center justify-center gap-2 ${fullWidth ? 'flex-1 h-10 rounded-md px-8' : ''}`}
        >
          הבא
          <ArrowLeft className="w-4 h-4" />
        </Button>
      ) : (
        <Button
          onClick={handleAddToCart}
          disabled={!canProceed()}
          className={`gradient-yellow text-white ${fullWidth ? 'flex-1 h-10 rounded-md px-8' : ''}`}
        >
          הוסף לעגלה 🛒
        </Button>
      )}
    </>
  )

  return (
    <div className="bg-gray-50 min-h-screen" dir="rtl">
      <NoDesignConfirmModal open={showNoDesignModal} onConfirm={confirmNoDesign} onCancel={() => setShowNoDesignModal(false)} />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <Breadcrumbs items={[
          { label: 'בית', href: '/home' },
          { label: 'עיצוב אישי', href: '/designer' },
          { label: 'סווטשירט' },
        ]} />

        {/* ── Header ── */}
        <div className="text-center mb-6">
          <StepIndicator currentStep={currentStep} totalSteps={totalSteps} stepNames={STEP_NAMES} />

          {/* Desktop nav row */}
          <div className="hidden lg:flex justify-between items-center max-w-md mx-auto mt-6">
            <Button
              variant="outline"
              onClick={goToPreviousStep}
              disabled={currentStep === 1}
              className="flex items-center gap-2"
            >
              <ArrowRight className="w-4 h-4" />
              הקודם
            </Button>
            <Button
              variant="outline"
              onClick={resetDesign}
              className="flex items-center gap-2 text-gray-600 hover:text-red-600 border-gray-300 hover:border-red-400 text-xs h-8 px-3"
            >
              <RefreshCw className="w-4 h-4" />
              התחל מחדש
            </Button>
            {currentStep < totalSteps ? (
              <Button
                onClick={goToNextStep}
                disabled={!canProceed()}
                className="gradient-yellow text-white flex items-center gap-2"
              >
                הבא
                <ArrowLeft className="w-4 h-4" />
              </Button>
            ) : (
              <Button
                onClick={handleAddToCart}
                disabled={!canProceed()}
                className="gradient-yellow text-white"
              >
                הוסף לעגלה 🛒
              </Button>
            )}
          </div>
        </div>

        {/* ── MOBILE LAYOUT ── */}
        <div className="lg:hidden space-y-6 pb-8 overflow-x-clip">
          {/* Preview on top — the focus. Docked-video pattern (TICKET-011): this
              block is an in-flow PLACEHOLDER; once it has scrolled out under the
              header (h-20) its content docks in a fixed compact bar with the size
              rows beside it, and returns when the placeholder is back. While
              docked the placeholder is pinned to its expanded height (re-measured
              when that layout changes), so nothing in flow ever jumps. The docked
              look is CSS keyed on data-docked (app/globals.css) — the element tree
              never changes, so the 3D canvas is never remounted. Never on the
              last step. */}
          <div
            ref={mobilePreviewRef}
            data-mobile-preview=""
            data-docked={docked ? 'true' : 'false'}
            className="bg-white/95 pt-2 pb-4 -mx-4 px-4"
            style={docked && dockHeight ? { height: dockHeight } : undefined}
          >
            <div data-dock-bar="">
              <div data-dock-row="" data-has-rows={hasEnlargeRows ? '' : undefined}>
                <div ref={previewBoxRef} data-preview-box="" className="relative w-full shrink-0 mx-auto max-w-sm">
                  {previewElement}
                  {designs.length > 0 && (
                    <span data-dock-hide="" className="absolute top-2 left-2 bg-green-500 text-white text-xs font-bold px-2 py-0.5 rounded-full">
                      ✓ {designs.length} אזורים
                    </span>
                  )}
                </div>
                {hasEnlargeRows && (
                  <div data-rows-wrap="" className="mx-auto mt-3 max-w-sm">{enlargeRows}</div>
                )}
              </div>
            </div>
          </div>

          {/* Step content card */}
          <div className="rounded-xl border bg-white border-yellow-200 shadow-sm">
            <div className="p-6">
              <div className="font-semibold leading-none tracking-tight flex items-center mb-6 text-[#1e293b]">
                <StepIcon className="w-5 h-5 ml-2 text-yellow-500" />
                {stepTitle}
              </div>
              {stepContent}
            </div>
          </div>

          {/* Mobile bottom nav */}
          <div className="bg-white border-t border-gray-200 p-4 shadow-sm flex justify-between items-center gap-3 rounded-lg border">
            <NavButtons fullWidth />
          </div>
        </div>

        {/* ── DESKTOP LAYOUT ── */}
        <div className="hidden lg:grid lg:grid-cols-2 gap-12">

          {/* Left: step content + price summary */}
          <div className="lg:order-first space-y-6">
            <div className="rounded-xl border bg-white border-yellow-200 shadow-lg">
              <div className="p-6">
                <div className="font-semibold leading-none tracking-tight flex items-center mb-6 text-[#1e293b]">
                  <StepIcon className="w-5 h-5 ml-2 text-yellow-500" />
                  {stepTitle}
                </div>
                {stepContent}
              </div>
            </div>
            <PriceSummaryPanel />
          </div>

          {/* Right: sticky preview */}
          <div className="lg:order-last sticky top-24 self-start">
            <div className="rounded-xl border bg-white shadow border-yellow-200 hover-lift">
              <div className="flex flex-col space-y-1.5 p-6">
                <div className="font-semibold leading-none tracking-tight flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Eye className="w-5 h-5 text-yellow-500" />
                    <span>תצוגה מקדימה</span>
                  </div>
                  {designs.length > 0 && (
                    <span className="bg-green-100 text-green-700 text-xs font-bold px-2 py-0.5 rounded-full">
                      ✓ {designs.length} אזורים
                    </span>
                  )}
                </div>
              </div>
              <div className="p-6 pt-0">
                {/* With the size rows under this card the column must still fit the
                    viewport (it is sticky), so the preview gives up height first. */}
                <div className="relative mx-auto max-w-md" style={hasEnlargeRows ? { maxWidth: DESKTOP_PREVIEW_WITH_ROWS } : undefined}>
                  {previewElement}
                </div>
                <p className="text-xs text-center text-gray-400 mt-3">* סקיצה להמחשה בלבד</p>
              </div>
            </div>
            {hasEnlargeRows && (
              <div className="mt-4 rounded-xl border border-yellow-200 bg-white p-3">
                {enlargeRows}
              </div>
            )}
          </div>

        </div>
      </div>
    </div>
  )
}
