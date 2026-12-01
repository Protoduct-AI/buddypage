// 子のプロセスで A1 のブックを組み立てて計算する（IronCalc が wasm の中で止まると、その実体は使えなくなるので、試すたびに
// 新しいプロセスにする。画面の Web Worker・計算の Worker の作り直しの代わり）。標準入力に A1 のブックの JSON。
// 終わりの番号: 0 計算できた、3 IronCalc が止まった（EngineBrokenError）、1 そのほかの誤り。
import type { A1Book } from '../../src/a1book'
import { EngineBrokenError, LiveSheetModel } from '../../src/engine'
import { initEngineFromNode } from '../../src/engine/node'

initEngineFromNode()
const book = JSON.parse(await Bun.stdin.text()) as A1Book
try {
  const m = LiveSheetModel.build(book, Number(process.env.NOW_MS ?? 0))
  m.free()
  process.exit(0)
} catch (e) {
  process.exit(e instanceof EngineBrokenError ? 3 : 1)
}
