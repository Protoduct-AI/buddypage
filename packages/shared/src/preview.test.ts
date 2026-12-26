import { describe, expect, test } from 'bun:test'
import {
  PREVIEW_MAX_BYTES,
  type Preview,
  checkPreview,
  fitPreview,
  previewBytes,
  previewColor,
  previewText,
} from './preview'

describe('previewText', () => {
  test('改行は空白、制御文字と向きを変える字は除く', () => {
    expect(previewText('a\nb\tc\u0000d\u202Ee\u2066f\u0085g', 50)).toBe('a b cdefg')
  })
  test('コードポイントで数え、切ったら末尾に「…」', () => {
    expect(previewText('😀😀😀😀', 3)).toBe('😀😀…')
    expect(previewText('あいう', 3)).toBe('あいう')
  })
  test('文字でなければ空', () => {
    expect(previewText(42, 10)).toBe('')
    expect(previewText(null, 10)).toBe('')
  })
})

describe('previewColor', () => {
  test('#rrggbb だけ', () => {
    expect(previewColor('#AABBCC')).toBe('#aabbcc')
    expect(previewColor('transparent')).toBeUndefined()
    expect(previewColor('red')).toBeUndefined()
    expect(previewColor('#abc')).toBeUndefined()
    expect(previewColor('#aabbcc;background:url(x)')).toBeUndefined()
    expect(previewColor('url(https://x)')).toBeUndefined()
  })
})

describe('checkPreview（意地の悪い要約）', () => {
  test('知らない v・kind は null', () => {
    expect(checkPreview({ v: 2, kind: 'doc', blocks: [] })).toBeNull()
    expect(checkPreview({ v: 1, kind: 'video' })).toBeNull()
    expect(checkPreview(null)).toBeNull()
    expect(checkPreview('x')).toBeNull()
    expect(checkPreview([])).toBeNull()
  })

  test('文書: 知らない t と項目は捨て、文字を洗う', () => {
    const p = checkPreview({
      v: 1,
      kind: 'doc',
      blocks: [
        { t: 'h1', s: '<script>alert(1)</script>', href: 'javascript:alert(1)', style: 'color:red' },
        { t: 'iframe', s: 'x' },
        { t: 'todo', s: 'やる', done: 'yes' },
        { t: 'todo', s: 'やった', done: true },
        { t: 'p', s: 'x'.repeat(500) },
        'junk',
      ],
    })
    expect(p).toEqual({
      v: 1,
      kind: 'doc',
      blocks: [
        { t: 'h1', s: '<script>alert(1)</script>' },
        { t: 'todo', s: 'やる' },
        { t: 'todo', s: 'やった', done: true },
        { t: 'p', s: `${'x'.repeat(119)}…` },
      ],
    })
  })

  test('ボード: 巨大な数・数でない値・悪い色', () => {
    const p = checkPreview({
      v: 1,
      kind: 'board',
      more: 'yes',
      items: [
        { t: 'rect', x: 1e300, y: -5, w: 10.6, h: Number.NaN },
        { t: 'rect', x: 1e300, y: -5, w: 10.6, h: 20, c: 'javascript:x', f: '#FF0000', s: 'a\u202Eb' },
        { t: 'script', x: 0, y: 0, w: 1, h: 1 },
        { t: 'text', x: '1', y: 0, w: 1, h: 1 },
      ],
    })
    expect(p).toEqual({
      v: 1,
      kind: 'board',
      more: false,
      items: [{ t: 'rect', x: 1000, y: 0, w: 11, h: 20, f: '#ff0000', s: 'ab' }],
    })
  })

  test('ボード: 60 個まで', () => {
    const items = Array.from({ length: 100 }, () => ({ t: 'rect', x: 0, y: 0, w: 1, h: 1 }))
    const p = checkPreview({ v: 1, kind: 'board', items, more: false })
    expect(p?.kind === 'board' && p.items.length).toBe(60)
  })

  test('シート: 8 行 × 6 列まで、数式は値を持たない', () => {
    const row = Array.from({ length: 10 }, (_, i) => ({ s: String(i), n: true }))
    const rows = Array.from({ length: 12 }, () => row)
    const p = checkPreview({ v: 1, kind: 'sheet', rows: [[{ f: true, s: 'secret' }], ...rows] })
    if (p?.kind !== 'sheet') throw new Error('sheet')
    expect(p.rows.length).toBe(8)
    expect(p.rows[0]).toEqual([{ f: true }])
    expect(p.rows[1]?.length).toBe(6)
  })

  test('スライド: 型と欄の名前は形を見る', () => {
    expect(checkPreview({ v: 1, kind: 'slides', layout: 'Title Slide"><img', slots: [], count: 1 })).toBeNull()
    const p = checkPreview({
      v: 1,
      kind: 'slides',
      layout: 'title',
      count: 3.5,
      slots: [
        { slot: 'title', lines: [{ s: '題', level: 99 }] },
        { slot: 'bad name', lines: [{ s: 'x', level: 0 }] },
        { slot: 'image', image: true, src: 'https://x' },
      ],
    })
    expect(p).toEqual({
      v: 1,
      kind: 'slides',
      layout: 'title',
      count: 0,
      slots: [
        { slot: 'title', lines: [{ s: '題', level: 3 }] },
        { slot: 'image', image: true },
      ],
    })
  })

  test('ページ: 知らない形式は null。行は 8 まで', () => {
    expect(checkPreview({ v: 1, kind: 'page', format: 'php', lines: [] })).toBeNull()
    const lines = Array.from({ length: 20 }, (_, i) => ({ t: 'p', s: `行${i}` }))
    const p = checkPreview({ v: 1, kind: 'page', format: 'html', title: '', lines })
    expect(p).toEqual({ v: 1, kind: 'page', format: 'html', lines: lines.slice(0, 8) as never })
  })
})

describe('fitPreview', () => {
  test('4096 バイトに収める（文書は末尾から）', () => {
    const blocks = Array.from({ length: 14 }, () => ({ t: 'p' as const, s: 'あ'.repeat(119) }))
    const p = fitPreview({ v: 1, kind: 'doc', blocks })
    if (p?.kind !== 'doc') throw new Error('doc')
    expect(previewBytes(p)).toBeLessThanOrEqual(PREVIEW_MAX_BYTES)
    expect(p.blocks.length).toBeLessThan(14)
    expect(p.blocks.length).toBeGreaterThan(0)
    // 渡した値は変えない。
    expect(blocks.length).toBe(14)
  })

  test('ボードは小さい要素から削り、more を立てる', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({
      t: 'text' as const,
      x: i,
      y: i,
      w: 100 + i,
      h: 100,
      c: '#000000',
      f: '#ffffff',
      s: 'あ'.repeat(23),
    }))
    const p = fitPreview({ v: 1, kind: 'board', items, more: false })
    if (p?.kind !== 'board') throw new Error('board')
    expect(previewBytes(p)).toBeLessThanOrEqual(PREVIEW_MAX_BYTES)
    expect(p.more).toBe(true)
    // 残るのは大きいほう。
    expect(p.items[0]?.w).toBeGreaterThan(100)
  })

  test('収まるものはそのまま', () => {
    const p: Preview = { v: 1, kind: 'sheet', rows: [[{ s: 'a' }]] }
    expect(fitPreview(p)).toEqual(p)
  })
})
