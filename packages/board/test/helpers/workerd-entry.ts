// @app/board のサーバーの入口を workerd の中で動かし、見たものを返す Worker（DOM なし）。
// test/workerd.test.ts が束ねる。パッケージの一部ではない。
import * as Y from 'yjs'
import {
  checkElement,
  checkLayout,
  graphemes,
  isElementId,
  layoutBoard,
  outlineToText,
  planEdit,
  putElements,
  readBoard,
  readElements,
} from '../../src/index'
import { SAMPLES } from '../../src/samples'

export default {
  async fetch(): Promise<Response> {
    const g = globalThis as Record<string, unknown>
    const out: Record<string, unknown> = {
      hasDocument: typeof g.document !== 'undefined',
      hasWindow: typeof g.window !== 'undefined',
    }
    try {
      const problems: Record<string, number> = {}
      const invalid: Record<string, number> = {}
      for (const [name, req] of Object.entries(SAMPLES)) {
        const els = layoutBoard(req).elements
        problems[name] = checkLayout(els).length
        invalid[name] = els.filter((e) => checkElement(e, e.id).length > 0).length
      }
      out.problems = problems
      out.invalid = invalid
      const els = layoutBoard(SAMPLES.sections!).elements
      out.idsOk = els.every((e) => isElementId(e.id) && e.id.length >= 1)
      const doc = new Y.Doc()
      putElements(doc, els)
      const back = readElements(doc)
      out.roundTrip = JSON.stringify(back) === JSON.stringify(els)
      const text = outlineToText(readBoard(back))
      out.hasSection = text.includes('## Section: 困ったこと [komatta]')
      const plan = planEdit(back, [{ op: 'add_note', section: 'komatta', text: '足した 👍🏽' }])
      const map = new Map(back.map((e) => [e.id, e]))
      for (const p of plan.puts) map.set(p.id, p)
      out.afterEdit = checkLayout([...map.values()]).length
      out.placed = plan.report[0]?.placed
      out.graphemes = graphemes('👨‍👩‍👧1️⃣').length
    } catch (err) {
      out.error = String(err instanceof Error ? (err.stack ?? err.message) : err)
    }
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } })
  },
}
