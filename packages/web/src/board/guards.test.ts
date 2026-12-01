// 描く部品の守り（guards.ts）: 書体は同じ出どころからだけ、Excalidraw の書体は document.fonts に入れない、unload を付けない。
import { describe, expect, test } from 'bun:test'
import { EXCALIDRAW_FONT_NAMES, sameOriginFontSource } from './guards'

const ORIGIN = 'https://app.example'

describe('sameOriginFontSource', () => {
  test('keeps sources from this origin (absolute or relative) as they are', () => {
    const src = "url(/fonts/v1/inter/a.woff2) format('woff2')"
    expect(sameOriginFontSource(src, ORIGIN)).toBe(src)
    expect(sameOriginFontSource("url('https://app.example/x.woff2')", ORIGIN)).toBe(
      "url('https://app.example/x.woff2')",
    )
  })
  test('drops other origins (the CDN Excalidraw always adds as a fallback)', () => {
    const src =
      "url(https://app.example/excalidraw/Virgil.woff2) format('woff2'), url(https://esm.sh/@excalidraw/excalidraw@0.18.1/dist/prod/fonts/Virgil.woff2) format('woff2')"
    expect(sameOriginFontSource(src, ORIGIN)).toBe("url(https://app.example/excalidraw/Virgil.woff2) format('woff2')")
  })
  test('when nothing is left, a local name that does not exist (nothing is fetched)', () => {
    expect(sameOriginFontSource("url(https://esm.sh/x.woff2) format('woff2')", ORIGIN)).toBe(
      'local("board-font-not-served")',
    )
    expect(sameOriginFontSource('url(//evil.example/x.woff2)', ORIGIN)).toBe('local("board-font-not-served")')
    expect(sameOriginFontSource('url(data:font/woff2;base64,AAAA)', ORIGIN)).toBe('local("board-font-not-served")')
  })
  test('local() sources are kept', () => {
    expect(sameOriginFontSource('local("Helvetica")', ORIGIN)).toBe('local("Helvetica")')
  })
})

test('the Excalidraw fonts kept out of document.fonts do not include the look C binding (Helvetica)', () => {
  expect(EXCALIDRAW_FONT_NAMES.has('Helvetica')).toBe(false)
  expect([...EXCALIDRAW_FONT_NAMES]).toEqual(
    expect.arrayContaining([
      'Virgil',
      'Excalifont',
      'Xiaolai',
      'Nunito',
      'Lilita One',
      'Comic Shanns',
      'Liberation Sans',
      'Cascadia',
    ]),
  )
})
