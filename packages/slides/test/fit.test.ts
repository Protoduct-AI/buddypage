// はみ出しの見積もり（段階的に小さくし、下限でも入らなければはみ出し）。精度そのものは scripts/measure-browser.ts（報告の5章）。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { BLOCK_GAP_EM, CHART_MAX_SHARE, estimateHeight, fitSlide, fitSlot, LIST_INDENT_EM, WRAP_SAFETY_PX } from '../src/fit'
import { LAYOUTS } from '../src/layouts'
import { addSlide } from '../src/yjs'
import { ATTACH, B, br, bullets, image, item, para, t } from './helpers/nodes'

const lines = (n: number, s: string) => Array.from({ length: n }, () => para(t(s)))

describe('はみ出しの見積もり', () => {
  test('空の欄・短い本文は、既定の大きさ（段 0）で入る', () => {
    expect(fitSlot('content', 'body', [])).toMatchObject({ step: 0, fontSize: 28, overflow: false, height: 0 })
    expect(fitSlot('content', 'body', [para(t('短い本文'))])).toMatchObject({ step: 0, overflow: false })
    expect(fitSlot('content', 'title', [para(t('題'))])).toMatchObject({ step: 0, fontSize: 44, overflow: false })
  })

  test('本文が増えると、段を下げ、下限でも入らなければはみ出し', () => {
    const seen: number[] = []
    let overflowAt = -1
    for (let n = 1; n <= 30; n++) {
      const f = fitSlot('content', 'body', lines(n, '今期の売上は前年より大きく伸びた。'))!
      seen.push(f.step)
      if (f.overflow && overflowAt < 0) overflowAt = n
    }
    // 段は下がるだけ（増やして戻らない）
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeGreaterThanOrEqual(seen[i - 1]!)
    expect(seen).toContain(1)
    expect(seen).toContain(2)
    expect(overflowAt).toBeGreaterThan(8)
    expect(overflowAt).toBeLessThan(20)
    const f = fitSlot('content', 'body', lines(30, 'x'))!
    expect(f).toMatchObject({ overflow: true, fontSize: 20, step: 2 })
    expect(f.height).toBeGreaterThan(f.boxHeight)
  })

  test('2つの列の欄は幅が半分なので、同じ本文でも先にはみ出す', () => {
    const body = lines(7, 'The quarterly results show steady growth across all regions.')
    const wide = fitSlot('content', 'body', body)!
    const half = fitSlot('two_column', 'body', body)!
    expect(half.step >= wide.step).toBe(true)
    expect(half.height).toBeGreaterThan(wide.height * (wide.fontSize === half.fontSize ? 1.3 : 1))
  })

  test('高さの組み方: 段落 = 行の数 × 大きさ × 行の高さ、ブロックの間、リストの字下げ、改行', () => {
    const style = { width: 1000, fontSize: 20, lineHeight: 1.5, bold: false }
    expect(estimateHeight([para(t('a'))], style)).toBe(30)
    expect(estimateHeight([para(t('a')), para(t('b'))], style)).toBe(30 + BLOCK_GAP_EM * 20 + 30)
    expect(estimateHeight([para(t('a'), br, t('b'))], style)).toBe(60)
    expect(estimateHeight([para()], style)).toBe(30) // 空の段落も1行
    // 全角 10 字（200px）は、幅 201px なら1行。ちょうど 200px の欄では、ブラウザーと同じく次の行へ送る（WRAP_SAFETY_PX）。
    // 字下げの分だけ狭いリストの中では2行。
    const ten = 'あいうえおかきくけこ'
    expect(estimateHeight([para(t(ten))], { ...style, width: 200 + WRAP_SAFETY_PX })).toBe(30)
    expect(estimateHeight([para(t(ten))], { ...style, width: 200 })).toBe(60)
    expect(estimateHeight([bullets(item(para(t(ten))))], { ...style, width: 200 + WRAP_SAFETY_PX })).toBe(60)
    expect(LIST_INDENT_EM).toBeGreaterThan(0)
  })

  test('太字（題と、太字を含む段落）は広めに見積もる', () => {
    const s = 'Quarterly business review and next steps for the team'
    const style = { width: 500, fontSize: 28, lineHeight: 1.4, bold: false }
    expect(estimateHeight([para(t(s, B))], style)).toBeGreaterThanOrEqual(estimateHeight([para(t(s))], style))
    expect(estimateHeight([para(t(s))], { ...style, bold: true })).toBeGreaterThanOrEqual(
      estimateHeight([para(t(s))], style),
    )
  })

  test('長い題: 段を下げて入れ、入らなければはみ出し。型が見せない欄は null。画像の欄ははみ出さない', () => {
    expect(fitSlot('content', 'title', [para(t('とても長い題'.repeat(8)))])!.step).toBeGreaterThan(0)
    expect(fitSlot('content', 'title', [para(t('とても長い題'.repeat(40)))])!.overflow).toBe(true)
    expect(fitSlot('content', 'image', [image(ATTACH)])).toBeNull()
    expect(fitSlot('image_left', 'image', [image(ATTACH)])).toMatchObject({ overflow: false, fontSize: 0 })
  })

  test('スライドごと: 型が見せる欄を読む順に', () => {
    const doc = new Y.Doc()
    const id = addSlide(doc, { layout: 'two_column', slots: { body2: lines(40, '右の列') } })
    const fits = fitSlide(doc, { id, layout: 'two_column' })
    expect(fits.map((f) => f.slot)).toEqual(['title', 'body', 'body2'])
    expect(fits.map((f) => f.overflow)).toEqual([false, false, true])
    expect(fits[2]!.boxHeight).toBe(LAYOUTS.two_column.slots[2]!.box.h)
  })
})

describe('グラフの高さ（TQ-12）', () => {
  const chart = { type: 'codeBlock', attrs: { language: 'chart' }, content: [t('x,v\nA,1')] }
  test('幅の半分の高さで、欄の高さの CHART_MAX_SHARE を越えない。広い本文の欄にグラフ1つは、はみ出さない', () => {
    const body = LAYOUTS.content.slots.find((s) => s.slot === 'body')!
    const fit = fitSlot('content', 'body', [chart])!
    expect(fit.overflow).toBe(false)
    expect(fit.height).toBeCloseTo(Math.min(body.box.w / 2, body.box.h * CHART_MAX_SHARE))
    // 高さを渡さなければ、上限なし（幅の半分）。
    expect(estimateHeight([chart], { width: 400, fontSize: 28, lineHeight: 1.4, bold: false })).toBe(200)
  })
})
