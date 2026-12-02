'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  LayoutDashboard,
  ShoppingBag,
  Package,
  DollarSign,
  Star,
  Image,
  Tag,
  Percent,
  Gift,
  Megaphone,
  Users,
  FileText,
  BarChart3,
  Wallet,
  Paintbrush,
  CalendarDays,
  Lock,
  Menu,
  X,
  LogOut,
  Loader2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { User } from 'firebase/auth'

const menuItems = [
  { icon: LayoutDashboard, label: 'לוח בקרה', href: '/admin' },
  { icon: ShoppingBag, label: 'הזמנות', href: '/admin/orders' },
  { icon: CalendarDays, label: 'הזמנות יומיות', href: '/admin/daily' },
  { icon: Paintbrush, label: 'מייצר סקיצות', href: '/admin/sketches' },
  { icon: Users, label: 'לידים', href: '/admin/leads' },
  { icon: FileText, label: 'הצעות מחיר', href: '/admin/quotes' },
  { icon: Package, label: 'מלאי', href: '/admin/inventory' },
  { icon: Lock, label: 'לוקרים', href: '/admin/lockers' },
  { icon: DollarSign, label: 'תמחור', href: '/admin/pricing' },
  { icon: Star, label: 'ביקורות', href: '/admin/reviews' },
  { icon: Image, label: 'תמונות', href: '/admin/images' },
  { icon: Tag, label: 'קופונים', href: '/admin/coupons' },
  { icon: Megaphone, label: 'מבצעים', href: '/admin/deals' },
  { icon: Percent, label: 'הנחות', href: '/admin/discounts' },
  { icon: Gift, label: 'חבילות', href: '/admin/packages' },
  { icon: BarChart3, label: 'אנליטיקה', href: '/admin/analytics' },
  { icon: Wallet, label: 'עלויות מערכות', href: '/admin/costs' },
]

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const pathname = usePathname()
  const router = useRouter()

  useEffect(() => {
    let unsubscribe: (() => void) | undefined
    let hasReceivedUser = false

    import('@/lib/auth').then(({ onAuthChange }) => {
      unsubscribe = onAuthChange((currentUser) => {
        if (currentUser) {
          hasReceivedUser = true
          if (currentUser.email === 'badfos2002@gmail.com') {
            setUser(currentUser)
            setLoading(false)
          } else {
            setLoading(false)
            router.replace('/admin/login')
          }
        } else if (hasReceivedUser) {
          // User signed out
          setLoading(false)
          router.replace('/admin/login')
        } else {
          // First call with null — Firebase still loading, wait 2s
          setTimeout(() => {
            if (!hasReceivedUser) {
              setLoading(false)
              router.replace('/admin/login')
            }
          }, 2000)
        }
      })
    })
    return () => unsubscribe?.()
  }, [router])

  const handleSignOut = async () => {
    const { signOut } = await import('@/lib/auth')
    await signOut()
    router.replace('/admin/login')
  }

  // Allow login page without auth
  if (pathname === '/admin/login') {
    return <>{children}</>
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50" dir="rtl">
        <Loader2 className="w-8 h-8 animate-spin text-yellow-500" />
      </div>
    )
  }

  if (!user || user.email !== 'badfos2002@gmail.com') {
    return null
  }

  return (
    <div className="min-h-screen bg-gray-50" dir="rtl">
      {/* Top Bar */}
      <header className="bg-white border-b border-gray-200 sticky top-0 z-40">
        <div className="px-3 sm:px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden shrink-0"
              onClick={() => setSidebarOpen(!sidebarOpen)}
            >
              <Menu className="w-6 h-6" />
            </Button>
            <h1 className="text-sm sm:text-lg lg:text-xl font-bold text-gray-900 truncate">
              <span className="hidden sm:inline">🎨 פאנל ניהול - בדפוס</span>
              <span className="sm:hidden">🎨 פאנל ניהול</span>
            </h1>
          </div>
          <Button variant="ghost" size="sm" className="text-red-600 hover:text-red-700 hover:bg-red-50 shrink-0 px-2 sm:px-4" onClick={handleSignOut}>
            <LogOut className="w-5 h-5 sm:ml-2" />
            <span className="hidden sm:inline">התנתק</span>
          </Button>
        </div>
      </header>

      <div className="flex">
        {/* Sidebar */}
        <aside className={`
          fixed lg:sticky top-0 right-0 h-screen bg-white border-l border-gray-200 
          transition-transform duration-300 z-50 lg:translate-x-0
          ${sidebarOpen ? 'translate-x-0' : 'translate-x-full'}
          w-64
        `}>
          <div className="p-4 border-b border-gray-200 lg:hidden flex justify-between items-center">
            <h2 className="font-bold text-lg">תפריט ניהול</h2>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen(false)}
            >
              <X className="w-5 h-5" />
            </Button>
          </div>
          
          <nav className="p-4 space-y-2 overflow-y-auto h-[calc(100vh-80px)]">
            {menuItems.map((item) => {
              const Icon = item.icon
              const isActive = pathname === item.href
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setSidebarOpen(false)}
                  className={`
                    flex items-center gap-3 px-4 py-3 rounded-lg transition-colors
                    ${isActive 
                      ? 'bg-yellow-50 text-yellow-700 font-medium' 
                      : 'text-gray-700 hover:bg-gray-50'
                    }
                  `}
                >
                  <Icon className="w-5 h-5" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </nav>
        </aside>

        {/* Overlay for mobile */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 bg-black/50 z-40 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Main Content */}
        <div className="flex-1 p-3 sm:p-4 md:p-6 min-w-0 overflow-x-hidden">
          {children}
        </div>
      </div>
    </div>
  )
}
