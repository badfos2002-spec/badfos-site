import { afterAll, beforeAll, expect } from 'vitest'
import { imageConfigDefault } from 'next/dist/shared/lib/image-config'
import nextConfig from '../../next.config.js'

/**
 * Hand the running code the project's real image config (TICKET-037).
 *
 * `getImageProps` reads the config webpack injects into
 * `process.env.__NEXT_IMAGE_OPTS` at build time, and THROWS for a remote host
 * that is not in `images.remotePatterns`. Assigning to `process.env` stringifies
 * the value, so the only way to pass an object is to replace `process.env`
 * wholesale. Read from next.config.js on purpose: if firebasestorage.googleapis.com
 * ever leaves `remotePatterns`, the deal-image tests go red instead of quietly
 * rendering the un-optimized fallback.
 *
 * Call it at the TOP LEVEL of a test file: it registers its own beforeAll/afterAll
 * so the replaced `process.env` never outlives the file (a leaked global inside a
 * vitest worker is how a later test ends up passing — or failing — for a reason
 * nobody can find), and so no caller has to remember to restore anything.
 */
export function useProjectImageConfig(): void {
  const images = (nextConfig as { images?: Record<string, unknown> }).images ?? {}
  let original: NodeJS.ProcessEnv
  beforeAll(() => {
    original = process.env
    process.env = {
      ...original,
      __NEXT_IMAGE_OPTS: { ...imageConfigDefault, ...images },
    } as unknown as NodeJS.ProcessEnv
  })
  afterAll(() => {
    process.env = original
  })
}

/** Assert an attribute routes `src` through the Next image optimizer. */
export function expectOptimized(el: Element | null | undefined, attr: 'src' | 'srcset', src: string): void {
  expect(el).toHaveAttribute(attr, expect.stringContaining(`/_next/image?url=${encodeURIComponent(src)}`))
}
