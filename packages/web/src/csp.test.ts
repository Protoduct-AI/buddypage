import { describe, expect, test } from 'bun:test'
import { buildHeadersFile } from '@app/shared'

// Structural gate G-1 (carried over from Glance): the SPA's CSP must permit media playback. Local
// previews use blob: URLs. If media-src is missing, the browser silently blocks <audio>/<video>
// with no test able to catch it in a headless harness — so we pin the source of truth here.
//
// T1-1: Glance read a committed public/_headers file. The file is now generated at build time from
// @app/shared (vite.config.ts), so the same assertions read the generated text. The full value of
// every header is pinned in packages/shared/src/security-headers.test.ts.
const headers = buildHeadersFile()

describe('_headers CSP (G-1)', () => {
  const csp = headers.split('\n').find((l) => l.includes('Content-Security-Policy')) ?? ''
  const mediaSrc = /media-src ([^;]+);/.exec(csp)?.[1]?.trim() ?? ''

  test('declares a media-src directive', () => {
    expect(mediaSrc).not.toBe('')
  })
  test("media-src allows 'self' and blob: (local recording preview)", () => {
    expect(mediaSrc).toContain("'self'")
    expect(mediaSrc).toContain('blob:')
  })
  // 止めてあるテスト（消さない）。中身の Worker（別オリジン。段5）がまだ無いので、frame-src に外のオリジンが
  // 無く、いまは通せない。段5で、中身のオリジンを CSP に足すときに戻す（止め置きの台帳（stage5））。
  test.skip('media-src carries the content-origin sentinel (same host frame-src uses)', () => {
    const frameSrc = /frame-src ([^;]+);/.exec(csp)?.[1]?.trim() ?? ''
    const contentOrigin = frameSrc.split(/\s+/).find((t) => t.startsWith('https://'))
    expect(contentOrigin).toBeTruthy()
    expect(mediaSrc).toContain(contentOrigin as string)
  })
})
