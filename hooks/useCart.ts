'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { CartItem, ProductConfig, SizeQuantity, PackageCartItem } from '@/lib/types'
import {
  calculateItemPrice,
  calculateTotalQuantity,
  calculateTotalPrice,
  generateCartItemId,
} from '@/lib/pricing'
import { isCustomerOrderableSize } from '@/lib/constants'

interface CartStore {
  items: CartItem[]
  packageItems: PackageCartItem[]
  editingItemId: string | null
  addItem: (config: ProductConfig) => void
  removeItem: (itemId: string) => void
  updateItemQuantity: (itemId: string, sizes: SizeQuantity[]) => void
  replaceItem: (itemId: string, config: ProductConfig) => void
  repriceItems: () => void
  setEditingItem: (itemId: string | null) => void
  addPackage: (pkg: Omit<PackageCartItem, 'id' | 'totalPrice'>) => void
  removePackage: (id: string) => void
  updatePackageQuantity: (id: string, quantity: number) => void
  clearCart: () => void
  getCartTotal: () => number
  getCartItemCount: () => number
  getCartSubtotal: () => number
}

/**
 * Drop sizes the customer may no longer order from a restored cart (TICKET-053).
 *
 * A cart saved in localStorage while 4XL was still sold would otherwise come
 * back holding a size nobody can buy. The user's instruction was «בלי נוסח של
 * יופיע בשום מקום» — no wording about it anywhere — so the units are removed
 * without a message, a toast or a banner, and a line left with nothing is
 * removed with them.
 *
 * NOT a new kind of behaviour: the stale-row effect in SizeQuantityStep already
 * drops rows the chosen cut does not offer, silently, on mount. This is the
 * same rule one layer earlier, where a restored cart enters.
 *
 * An UNTOUCHED line is returned BY REFERENCE, not rebuilt. Rebuilding every
 * line here would re-price the whole cart at today's prices on every page load,
 * which is repriceItems' job and is called deliberately at checkout — not a
 * side effect of hydration.
 */
export function stripUnorderableSizes(items: CartItem[]): CartItem[] {
  const out: CartItem[] = []
  for (const item of items || []) {
    const all = item?.sizes || []
    const kept = all.filter((s) =>
      isCustomerOrderableSize(s?.size, item.productType, item.fabricType)
    )
    if (kept.length === all.length) {
      out.push(item)
      continue
    }
    const totalQuantity = calculateTotalQuantity(kept)
    if (totalQuantity === 0) continue
    const pricePerUnit = calculateItemPrice({ ...item, sizes: kept })
    out.push({
      ...item,
      sizes: kept,
      totalQuantity,
      pricePerUnit,
      totalPrice: calculateTotalPrice(pricePerUnit, totalQuantity),
    })
  }
  return out
}

export const useCart = create<CartStore>()(
  persist(
    (set, get) => ({
      items: [],
      packageItems: [],
      editingItemId: null,

      /**
       * Add an item to the cart
       */
      addItem: (config: ProductConfig) => {
        const itemId = generateCartItemId(config)
        const items = get().items

        // Check if item already exists
        const existingItemIndex = items.findIndex((item) => item.id === itemId)

        if (existingItemIndex >= 0) {
          // Update existing item quantities
          const existingItem = items[existingItemIndex]
          const updatedSizes = [...existingItem.sizes]

          // Merge quantities (validate min 1, max 999)
          config.sizes.forEach((newSize) => {
            if (newSize.quantity < 1) return
            const existingSizeIndex = updatedSizes.findIndex(
              (s) => s.size === newSize.size
            )

            if (existingSizeIndex >= 0) {
              updatedSizes[existingSizeIndex].quantity = Math.min(999, updatedSizes[existingSizeIndex].quantity + newSize.quantity)
            } else {
              updatedSizes.push({ ...newSize, quantity: Math.min(999, newSize.quantity) })
            }
          })

          // Recalculate totals
          const totalQuantity = calculateTotalQuantity(updatedSizes)
          const pricePerUnit = calculateItemPrice({
            ...config,
            sizes: updatedSizes,
          })
          const totalPrice = calculateTotalPrice(pricePerUnit, totalQuantity)

          const updatedItems = [...items]
          updatedItems[existingItemIndex] = {
            ...existingItem,
            sizes: updatedSizes,
            totalQuantity,
            pricePerUnit,
            totalPrice,
          }

          set({ items: updatedItems })
        } else {
          // Add new item
          const totalQuantity = calculateTotalQuantity(config.sizes)
          const pricePerUnit = calculateItemPrice(config)
          const totalPrice = calculateTotalPrice(pricePerUnit, totalQuantity)

          const newItem: CartItem = {
            ...config,
            id: itemId,
            pricePerUnit,
            totalQuantity,
            totalPrice,
          }

          set({ items: [...items, newItem] })
        }
      },

      /**
       * Replace an existing item (used when editing from cart)
       */
      replaceItem: (itemId: string, config: ProductConfig) => {
        const items = get().items
        const itemIndex = items.findIndex((item) => item.id === itemId)
        if (itemIndex < 0) {
          get().addItem(config)
          return
        }
        const totalQuantity = calculateTotalQuantity(config.sizes)
        const pricePerUnit = calculateItemPrice(config)
        const totalPrice = calculateTotalPrice(pricePerUnit, totalQuantity)
        const updatedItems = [...items]
        updatedItems[itemIndex] = {
          ...config,
          id: itemId,
          pricePerUnit,
          totalQuantity,
          totalPrice,
        }
        set({ items: updatedItems, editingItemId: null })
      },

      /**
       * Re-price every item from the CURRENT live pricing (admin overrides
       * included). Items persist pricePerUnit/totalPrice from add-to-cart
       * time (localStorage), so a cart created before the overrides loaded —
       * or in an older session, at older prices — carries stale prices.
       * Idempotent: with unchanged pricing the recomputed values are equal.
       */
      repriceItems: () => {
        set((state) => ({
          items: state.items.map((item) => {
            const pricePerUnit = calculateItemPrice(item)
            return {
              ...item,
              pricePerUnit,
              totalPrice: calculateTotalPrice(pricePerUnit, item.totalQuantity),
            }
          }),
        }))
      },

      /**
       * Set the item currently being edited
       */
      setEditingItem: (itemId: string | null) => {
        set({ editingItemId: itemId })
      },

      /**
       * Remove an item from the cart
       */
      removeItem: (itemId: string) => {
        set((state) => ({
          items: state.items.filter((item) => item.id !== itemId),
        }))
      },

      /**
       * Update item quantities
       */
      updateItemQuantity: (itemId: string, sizes: SizeQuantity[]) => {
        const items = get().items
        const itemIndex = items.findIndex((item) => item.id === itemId)

        if (itemIndex >= 0) {
          const item = items[itemIndex]

          // Recalculate totals
          const totalQuantity = calculateTotalQuantity(sizes)

          if (totalQuantity === 0) {
            // Remove item if no quantity
            get().removeItem(itemId)
            return
          }

          const pricePerUnit = calculateItemPrice({
            ...item,
            sizes,
          })
          const totalPrice = calculateTotalPrice(pricePerUnit, totalQuantity)

          const updatedItems = [...items]
          updatedItems[itemIndex] = {
            ...item,
            sizes,
            totalQuantity,
            pricePerUnit,
            totalPrice,
          }

          set({ items: updatedItems })
        }
      },

      /**
       * Add a package to the cart
       */
      addPackage: (pkg) => {
        const id = `package-${pkg.packageId}`
        const totalPrice = pkg.quantity * pkg.pricePerUnit + pkg.graphicDesignerCost
        const packageItems = get().packageItems
        const existingIndex = packageItems.findIndex((p) => p.id === id)

        if (existingIndex >= 0) {
          const updated = [...packageItems]
          updated[existingIndex] = { ...pkg, id, totalPrice }
          set({ packageItems: updated })
        } else {
          set({ packageItems: [...packageItems, { ...pkg, id, totalPrice }] })
        }
      },

      /**
       * Remove a package from the cart
       */
      removePackage: (id: string) => {
        set((state) => ({
          packageItems: state.packageItems.filter((p) => p.id !== id),
        }))
      },

      /**
       * Update package quantity
       */
      updatePackageQuantity: (id: string, quantity: number) => {
        if (quantity <= 0) {
          get().removePackage(id)
          return
        }
        const packageItems = get().packageItems
        const index = packageItems.findIndex((p) => p.id === id)
        if (index >= 0) {
          const updated = [...packageItems]
          const pkg = updated[index]
          updated[index] = {
            ...pkg,
            quantity,
            totalPrice: quantity * pkg.pricePerUnit + pkg.graphicDesignerCost,
          }
          set({ packageItems: updated })
        }
      },

      /**
       * Clear all items from cart
       */
      clearCart: () => {
        set({ items: [], packageItems: [] })
      },

      /**
       * Get total price of all items
       */
      getCartTotal: () => {
        const itemsTotal = get().items.reduce((total, item) => total + item.totalPrice, 0)
        const packagesTotal = get().packageItems.reduce((total, pkg) => total + pkg.totalPrice, 0)
        return itemsTotal + packagesTotal
      },

      /**
       * Get total number of items (by unique products, not quantity)
       */
      getCartItemCount: () => {
        return get().items.length + get().packageItems.length
      },

      /**
       * Get subtotal (sum of all item prices)
       */
      getCartSubtotal: () => {
        const itemsTotal = get().items.reduce((total, item) => total + item.totalPrice, 0)
        const packagesTotal = get().packageItems.reduce((total, pkg) => total + pkg.totalPrice, 0)
        return itemsTotal + packagesTotal
      },
    }),
    {
      name: 'badfos-cart-storage',
      partialize: (state) => ({ items: state.items, packageItems: state.packageItems }),
      // Strip withdrawn sizes as the stored cart comes back in, before any
      // component reads the store, so a 4XL row is never rendered at all.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<CartStore>
        return {
          ...current,
          ...saved,
          items: stripUnorderableSizes(saved.items ?? []),
        }
      },
    }
  )
)
