'use client'

import { useEffect } from 'react'
import Lenis from 'lenis'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger)
}

export default function SmoothScrollProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    // Respect reduced-motion: fall back to native scroll, no Lenis.
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (prefersReduced) return

    // Touch devices: native scroll too (TICKET-037). Lenis' rAF plus the
    // permanent gsap.ticker ran on every phone and cost 12.5 s of main thread
    // on the slowed mobile profile, for smoothing a finger never asked for.
    // ScrollTrigger listens to `scroll` itself, so the reveals keep working.
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches
    if (coarsePointer) return

    const lenis = new Lenis({
      duration: 1.1,
      smoothWheel: true,
    })

    lenis.on('scroll', ScrollTrigger.update)

    const raf = (time: number) => {
      lenis.raf(time * 1000)
    }
    gsap.ticker.add(raf)
    gsap.ticker.lagSmoothing(0)

    return () => {
      gsap.ticker.remove(raf)
      lenis.destroy()
    }
  }, [])

  return <>{children}</>
}
