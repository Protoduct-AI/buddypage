// サーバーの入口（@app/editor）が、部屋の実行環境の workerd の上で、DOM なしで動くこと。
// Miniflare（MIT。wrangler が使う手元の実行環境）を、システムが選んだ空きの番号（ポート）で動かす。
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

let mf: Miniflare | null = null
let result: Record<string, unknown> = {}

beforeAll(async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'helpers', 'workerd-entry.ts')],
    target: 'browser',
    format: 'esm',
    minify: false,
  })
  if (!built.success) throw new Error(built.logs.map(String).join('\n'))
  const script = await built.outputs[0]!.text()
  mf = new Miniflare(convertV4MiniflareOptions({ port: 0, modules: true, script, compatibilityDate: '2026-11-01' }))
  // Miniflare の dispatchFetch は Node の通信の部品に頼るので、bun では、開いた URL を聞いて fetch を使う。
  const url = await mf.ready
  const res = await fetch(url)
  result = { ...result, ...((await res.json()) as Record<string, unknown>) }
}, 60_000)

afterAll(async () => {
  await mf?.dispose()
})

describe('server entry in workerd', () => {
  test('no DOM there, and Markdown, Yjs, IDs and checks all work', () => {
    expect(result.error).toBeUndefined()
    expect(result.hasDocument).toBe(false)
    expect(result.hasWindow).toBe(false)
    expect(result.kinds).toEqual([
      'heading',
      'paragraph',
      'heading',
      'bullet_list',
      'ordered_list',
      'checklist',
      'table',
      'code',
      'paragraph',
      'quote',
      'paragraph',
      'divider',
      'paragraph',
    ])
    expect(result.roundTrip).toBe(true)
    expect(result.losses).toEqual([])
    expect(result.problems).toEqual([])
    expect(result.itemIdsKept).toBe(true)
    expect(result.markers).toEqual(result.ids)
    expect((result.ids as unknown[]).every((id) => typeof id === 'string')).toBe(true)
    expect(result.duplicates).toEqual([])
    expect(result.unsafe).toEqual(['unsafe_url'])
  })
})
