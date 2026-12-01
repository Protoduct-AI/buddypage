// 計算の Web Worker（SPEC v07 S2・S13。TS-4）。自分の所から読む（`worker-src 'self'`）。IronCalc の wasm も自分の所の
// 静的ファイルから取り、組み立てる（`'wasm-unsafe-eval'`。JS の eval は使わない）。外へは何も取りに行かない。
//
// 画面は、この Worker を止める（terminate）ことで、重い式の計算を止める（wasm の中では止められない）。止めた後は、新しい
// Worker を作る（IronCalc の糊は実体を1つしか持たず、止まった実体の上では新しいモデルも作れないため。S16）。
import { initEngine } from '@app/sheet/engine'
import wasmUrl from '@app/sheet/engine-wasm-url'
import { CalcCore } from './core'
import type { CalcReply, CalcRequest } from './protocol'

const scope = self as unknown as {
  postMessage(msg: CalcReply): void
  onmessage: ((ev: MessageEvent<CalcRequest>) => void) | null
}

async function compile(): Promise<WebAssembly.Module> {
  const res = await fetch(wasmUrl, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`wasm ${res.status}`)
  // 型が application/wasm でない配り方でも動くように、バイト列から組み立てる。
  return WebAssembly.compile(await res.arrayBuffer())
}

const queue: CalcRequest[] = []
let core: CalcCore | null = null

scope.onmessage = (ev) => {
  queue.push(ev.data)
  if (core) drain()
}

function drain() {
  while (core && queue.length) {
    const req = queue.shift()!
    scope.postMessage(core.handle(req))
  }
}

compile().then(
  (module) => {
    initEngine(module)
    core = new CalcCore()
    scope.postMessage({ type: 'ready' })
    drain()
  },
  () => {
    // 読めない（配りの失敗、CSP）。頼みには全部「止まった」と答える（画面は、式を文字のまま見せる）。
    core = null
    for (const req of queue.splice(0)) scope.postMessage({ type: 'failed', seq: req.seq, reason: 'unavailable' })
    scope.onmessage = (ev) => scope.postMessage({ type: 'failed', seq: ev.data.seq, reason: 'unavailable' })
  },
)
