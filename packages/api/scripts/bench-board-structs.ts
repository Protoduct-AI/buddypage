// T3a-2（SPEC v06 R13）・T3a-2b（R15）: ボードの要素を動かし続けたとき・エージェントが書き直したときに、部屋の文書の構造の数
// （部屋の上限 `LIMITS.docStructs` と同じ数え方の `countStructs`）がどう増えるかを測る。場面は src/test/board-structs.ts
// （テスト board/structs.test.ts と同じ）。
//
// 使い方: bun packages/api/scripts/bench-board-structs.ts [--form kv|map|both]
//   kv   今の持ち方（配列の形。`@app/ykv`）。既定。
//   map  T3a-2 までの持ち方（要素のマップ）。比べのため。
// 一時ファイルは作らない。

import { LIMITS } from '@app/shared'
import { type BoardForm, SCENARIOS } from '../src/test/board-structs'

const arg = process.argv.indexOf('--form')
const which = arg >= 0 ? process.argv[arg + 1] : 'kv'
const forms: BoardForm[] = which === 'both' ? ['map', 'kv'] : which === 'map' ? ['map'] : ['kv']

for (const s of SCENARIOS) {
  for (const form of forms) {
    const t0 = performance.now()
    const row = s.run(form)
    console.log(
      JSON.stringify({ ...row, share: Math.round(row.share * 10000) / 100, ms: Math.round(performance.now() - t0) }),
    )
  }
}
console.log(JSON.stringify({ limit: LIMITS.docStructs }))
