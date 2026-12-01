// @app/editor のサーバーの入口を workerd の中で動かし、見たものを返す Worker（DOM なし）。
// test/workerd.test.ts が束ねる。パッケージの一部ではない。
import * as Y from 'yjs'
import {
  assignIds,
  blockKind,
  docModel,
  addTab,
  markdownLosses,
  nodeId,
  parseMarkdown,
  scanIds,
  serializeMarkdown,
  splitMarked,
  tabBody,
  toMarkedMarkdown,
  validateBody,
  validateNodes,
} from '../../src/index'
import { SAMPLE } from './sample'

export default {
  async fetch(): Promise<Response> {
    const g = globalThis as Record<string, unknown>
    const out: Record<string, unknown> = {
      hasDocument: typeof g.document !== 'undefined',
      hasWindow: typeof g.window !== 'undefined',
    }
    try {
      const nodes = parseMarkdown(SAMPLE)
      out.kinds = nodes.map((n) => blockKind(n))
      const md = serializeMarkdown(nodes)
      out.roundTrip = JSON.stringify(parseMarkdown(md)) === JSON.stringify(nodes)
      out.losses = nodes.flatMap((n) => markdownLosses(n))
      const doc = new Y.Doc()
      const tab = addTab(doc, '本文')
      const root = tabBody(doc, tab)
      docModel.insert(root, 0, assignIds(nodes))
      out.problems = validateBody(root)
      const list = docModel.blocks(root).find((b) => b.nodeName === 'bulletList')!
      const before = docModel.units(list).map((u) => u.id)
      doc.transact(() =>
        docModel.patchDeep(doc, list, docModel.parseMarkdown('- りんご\n- 伊予柑\n  - 温州みかん')[0]!),
      )
      out.itemIdsKept = JSON.stringify(docModel.units(list).map((u) => u.id)) === JSON.stringify(before)
      const blocks = docModel.blocks(root).map((b) => ({ id: docModel.blockId(b), node: docModel.toNode(b) }))
      const marked = toMarkedMarkdown(blocks)
      out.markers = splitMarked(marked).map((p) => p.id)
      out.ids = blocks.map((b) => nodeId(b.node))
      out.duplicates = scanIds(doc).duplicates
      out.unsafe = validateNodes(parseMarkdown('[x](javascript:alert(1))')).map((p) => p.reason)
    } catch (err) {
      out.error = String(err instanceof Error ? (err.stack ?? err.message) : err)
    }
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } })
  },
}
