// サーバーの入口（@app/slides）が、部屋の実行環境の workerd の上で、DOM なしで動くこと。
// Miniflare（MIT。wrangler が使う手元の実行環境）を、システムが選んだ空きの番号（ポート）で動かす（@app/editor と同じ作り）。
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
  const url = await mf.ready
  const res = await fetch(url)
  result = (await res.json()) as Record<string, unknown>
}, 60_000)

afterAll(async () => {
  await mf?.dispose()
})

describe('server entry in workerd', () => {
  test('DOM なしで、Markdown の読み書き・欄の決まり・作る・動かす・複製・検査・はみ出しの見積もりが動く', () => {
    expect(result.error).toBeUndefined()
    expect(result.hasDocument).toBe(false)
    expect(result.hasWindow).toBe(false)
    expect(result.readProblems).toBe(0)
    expect(result.order).toEqual(['b', 'a', 'c'])
    expect(result.roundTrip).toBe(true)
    expect(result.deckProblems).toBe(0)
    expect(result.fit).toEqual([false, false])
    expect(result.refused).toBe(true)
  })
})
