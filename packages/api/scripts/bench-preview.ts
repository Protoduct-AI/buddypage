// 下見の要約を作る重さを測る（SPEC_thumbs_v01 5.3 の目安「1回 2 ms 以内」。TH-1）。手元で `bun scripts/bench-preview.ts`。
// 大きい中身（文書 2,000 ブロック、ボード 5,000 要素、スライド 200 枚、シート 1万セル、ページ 64 KiB 超）で、
// `buildPreview` の1回の時間（中央値と最大）を出す。部屋（workerd）ではなく Bun で測るので、目安として読む。

import { putElements } from '@app/board'
import { type DocNode, addTab, docModel, tabBody } from '@app/editor'
import type { ArtifactKind } from '@app/shared'
import { PAGE_SOURCE_KEY } from '@app/shared'
import { addSheet, setCells } from '@app/sheet'
import { MAX_SLIDES, createDeck } from '@app/slides'
import * as Y from 'yjs'
import { buildPreview } from '../src/lib/preview'
import { el } from '../src/test/board'

const p = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })

function bigDoc(): Y.Doc {
  const doc = new Y.Doc()
  const id = addTab(doc, 'One')
  docModel.insert(
    tabBody(doc, id),
    0,
    Array.from({ length: 2000 }, (_, i) =>
      i % 10 === 0
        ? { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: `見出し ${i}` }] }
        : p(`段落 ${i} `.repeat(20)),
    ),
  )
  return doc
}

function bigBoard(): Y.Doc {
  const doc = new Y.Doc()
  putElements(
    doc,
    Array.from({ length: 5000 }, (_, i) => el(`e${i}`, { x: (i % 100) * 120, y: Math.floor(i / 100) * 80 })),
  )
  return doc
}

function bigSlides(): Y.Doc {
  const doc = new Y.Doc()
  createDeck(
    doc,
    Array.from({ length: MAX_SLIDES }, (_, i) => ({
      layout: 'content' as const,
      slots: { title: [p(`スライド ${i}`)], body: [p('本文 '.repeat(30))] },
    })),
  )
  return doc
}

function bigSheet(): Y.Doc {
  const doc = new Y.Doc()
  const s = addSheet(doc, 'Sheet1', 1000, 10)
  setCells(
    doc,
    s,
    Array.from({ length: 10_000 }, (_, i) => ({ row: Math.floor(i / 10), col: i % 10, cell: { v: i } })),
  )
  return doc
}

function bigPage(): Y.Doc {
  const doc = new Y.Doc()
  const body = Array.from({ length: 3000 }, (_, i) => `<p>段落 ${i} <b>強調</b> &amp; 文字</p><script>x()</script>`)
  doc.getText(PAGE_SOURCE_KEY).insert(0, `<html><head><title>題</title></head><body>${body.join('')}</body></html>`)
  return doc
}

const cases: [ArtifactKind, string, () => Y.Doc][] = [
  ['doc', '文書 2,000 ブロック', bigDoc],
  ['board', 'ボード 5,000 要素', bigBoard],
  ['slides', `スライド ${MAX_SLIDES} 枚`, bigSlides],
  ['sheet', 'シート 1万セル', bigSheet],
  ['page', `ページ ${0} KiB`, bigPage],
]

for (const [kind, label, make] of cases) {
  const doc = make()
  const shown = kind === 'page' ? `ページ ${Math.round(doc.getText(PAGE_SOURCE_KEY).length / 1024)} Ki 字` : label
  const times: number[] = []
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now()
    buildPreview(kind, doc)
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  const median = times[Math.floor(times.length / 2)] as number
  const max = times.at(-1) as number
  const bytes = JSON.stringify(buildPreview(kind, doc)).length
  console.log(`${shown}: 中央値 ${median.toFixed(2)} ms、最大 ${max.toFixed(2)} ms、要約 ${bytes} 字`)
}
