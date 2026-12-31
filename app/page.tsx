import dynamic from 'next/dynamic'
import SmoothScrollProvider from '@/components/common/SmoothScrollProvider'
import IntroOverlay from '@/components/home/IntroOverlay'
import NewHeroSection from '@/components/home/NewHeroSection'
import OccasionPickerSection from '@/components/home/OccasionPickerSection'
import DesignGuideSection from '@/components/home/DesignGuideSection'
import HomeDealsSection from '@/components/home/HomeDealsSection'
import HomePrintsSection from '@/components/home/HomePrintsSection'
import { getLiveDeals } from '@/lib/deals-server'

// The hero carousel opens with every deal marked «בהירו» (TICKET-029) — read on the server, no client flash.
export const revalidate = 60

const SectionLoader = () => <div className="min-h-[200px]" />

const NewTestimonialsSection = dynamic(() => import('@/components/home/NewTestimonialsSection'), { loading: SectionLoader })
const NewContactFormSection = dynamic(() => import('@/components/home/NewContactFormSection'), { loading: SectionLoader })

export default async function RootPage() {
  // One server read feeds both the hero (every deal marked «בהירו», in sort
  // order) and the deals section.
  const deals = await getLiveDeals()
  const heroDeals = deals.filter((d) => d.hero?.enabled)
  return (
    <div>
      <IntroOverlay />
      <SmoothScrollProvider>
        <NewHeroSection heroDeals={heroDeals} />
        <OccasionPickerSection />
        <DesignGuideSection />
        {/* Every live deal, uncut: HomeDealsSection cuts to 3 itself, and with no live
            deal it returns null. Do NOT wrap it — the <section>, the yellow and the
            padding are all inside, so a wrapper here would leave an empty yellow box
            on a day with no deals (TICKET-069C contract). */}
        <HomeDealsSection deals={deals} />
        <HomePrintsSection />
        <NewTestimonialsSection />
        <NewContactFormSection />
      </SmoothScrollProvider>
    </div>
  )
}
