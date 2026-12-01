// サーバーの入口（@app/board）が、部屋の実行環境の workerd の上で、DOM なしで動くこと。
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
  test('DOM なしで、配置・検査・決まり・Yjs・読み取り・追加の計算が動く', () => {
    expect(result.error).toBeUndefined()
    expect(result.hasDocument).toBe(false)
    expect(result.hasWindow).toBe(false)
    const zero = { sections: 0, flow: 0, timeline: 0, mixed: 0, big50: 0, longText: 0, english: 0 }
    expect(result.problems).toEqual(zero)
    expect(result.invalid).toEqual(zero)
    expect(result.idsOk).toBe(true)
    expect(result.roundTrip).toBe(true)
    expect(result.hasSection).toBe(true)
    expect(result.afterEdit).toBe(0)
    expect(result.placed).toBe('section-grown-down')
    // Intl.Segmenter がある（絵文字を書記素で数える）
    expect(result.graphemes).toBe(2)
  })
})
