import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import type { Metadata } from 'next'
import * as notFoundModule from '@/app/not-found'

// next/image and next/link are stubbed so jsdom renders a plain <img>/<a>
// without the App Router context Next 14 expects.
vi.mock('next/image', () => ({
  default: ({
    fill: _fill,
    priority: _priority,
    loader: _loader,
    ...props
  }: Record<string, unknown>) => <img {...props} />,
}))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string
    children: React.ReactNode
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

// TICKET-024 item 3 — a 404 that answers 404 but carries the site-wide title is
// still indexed as a real page. app/not-found.tsx therefore owns its own title.
// The root layout sets `title` as a plain string and has no `title.template`
// (grep -n template app/layout.tsx -> no match), so the « | בדפוס » suffix is
// written out here instead of being appended by Next.
//
// Read through the namespace object on purpose. Tests land in their own commit
// before the implementation, so at that sha app/not-found.tsx has no `metadata`
// export at all — and `import { metadata } from '@/app/not-found'` fails at
// module LINK time, which would kill this whole file with a load error and stop
// the render assertions below from ever running. The cast keeps every sha
// type-clean (no @ts-expect-error, which would itself turn into an error the
// moment the export lands) and leaves one clean red: undefined vs the string.
const { metadata } = notFoundModule as unknown as { metadata?: Metadata }

// vitest.config.mts does not set `globals`, so Testing Library's automatic
// cleanup is not registered — unmount by hand between tests.
afterEach(cleanup)

describe('app/not-found.tsx carries its own title (TICKET-024)', () => {
  it('exports the 404 title with the suffix written out', () => {
    expect(metadata?.title).toBe('העמוד לא נמצא | בדפוס')
  })

  // The markup is untouched by this ticket; these pin it so the metadata export
  // cannot arrive at the cost of the page itself.
  it('still renders the h1 and both escape links', () => {
    const { default: NotFound } = notFoundModule
    render(<NotFound />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('העמוד לא נמצא')
    expect(screen.getByRole('link', { name: /חזרה לדף הבית/ })).toHaveAttribute('href', '/home')
    expect(screen.getByRole('link', { name: /התחל לעצב חולצה/ })).toHaveAttribute(
      'href',
      '/designer'
    )
  })
})
