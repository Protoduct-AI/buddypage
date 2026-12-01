// @app/slides のサーバーの入口を workerd の中で動かし、見たものを返す Worker（DOM なし）。
// test/workerd.test.ts が束ねる。パッケージの一部ではない。
import * as Y from 'yjs'
import {
  checkDeck,
  createDeck,
  duplicateSlide,
  fitSlide,
  moveSlide,
  readSlides,
  readSlotMarkdown,
  readSlotNodes,
  writeSlotMarkdown,
} from '../../src/index'

export default {
  async fetch(): Promise<Response> {
    const g = globalThis as Record<string, unknown>
    const out: Record<string, unknown> = {
      hasDocument: typeof g.document !== 'undefined',
      hasWindow: typeof g.window !== 'undefined',
    }
    try {
      const md = '- 売上は **24%** 増えた\n  - 国内\n- [資料](https://example.com)'
      const read = readSlotMarkdown('text', md)
      out.readProblems = read.problems.length
      const doc = new Y.Doc()
      const [a, b] = createDeck(doc, [
        { layout: 'content', slots: { title: readSlotMarkdown('line', '今期の要点').nodes, body: read.nodes } },
        { layout: 'section' },
      ])
      moveSlide(doc, a!, b!)
      const c = duplicateSlide(doc, a!)
      out.order = readSlides(doc).map((s) => (s.id === a ? 'a' : s.id === b ? 'b' : s.id === c ? 'c' : '?'))
      out.roundTrip = writeSlotMarkdown(readSlotNodes(doc, c, 'body')) === md
      out.deckProblems = checkDeck(doc).length
      out.fit = fitSlide(doc, readSlides(doc)[1]!).map((f) => f.overflow)
      out.refused = readSlotMarkdown('text', '# 見出し').problems.length > 0
    } catch (err) {
      out.error = String(err instanceof Error ? err.stack : err)
    }
    return Response.json(out)
  },
}
