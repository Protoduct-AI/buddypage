// テストの道具（シートの画面）: 計算の Worker の代わりに、同じ中身（CalcCore）をこのプロセスで動かす。
import { addSheet, setInput } from '@app/sheet'
import { initEngineFromNode } from '@app/sheet/engine-node'
import * as Y from 'yjs'
import type { WorkerLike } from './calc/client'
import { CalcCore } from './calc/core'
import type { CalcReply, CalcRequest } from './calc/protocol'

let inited = false

/** このプロセスで動く、作り物の Worker。`hold` で答えを止め、`crashOn` の式を含む組み立てで「止まった」と答える。 */
export class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent<CalcReply>) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  terminated = false
  readonly sent: CalcRequest[] = []
  #core = new CalcCore()
  #held: CalcRequest[] = []
  hold = false

  constructor(readonly opts: { crashOn?: (req: CalcRequest) => boolean; never?: boolean } = {}) {
    if (!inited) {
      initEngineFromNode()
      inited = true
    }
    queueMicrotask(() => this.#reply({ type: 'ready' }))
  }

  postMessage(msg: CalcRequest): void {
    this.sent.push(msg)
    if (this.hold || this.opts.never) {
      this.#held.push(msg)
      return
    }
    queueMicrotask(() => this.#handle(msg))
  }

  release(): void {
    this.hold = false
    for (const m of this.#held.splice(0)) this.#handle(m)
  }

  terminate(): void {
    this.terminated = true
  }

  #handle(msg: CalcRequest) {
    if (this.terminated) return
    if (this.opts.crashOn?.(msg)) return this.#reply({ type: 'failed', seq: msg.seq, reason: 'crashed' })
    this.#reply(this.#core.handle(msg))
  }

  #reply(data: CalcReply) {
    if (!this.terminated) this.onmessage?.({ data } as MessageEvent<CalcReply>)
  }
}

/** 1枚のシート（rows × cols）と、打った文字。 */
export function sheetDoc(rows = 20, cols = 6, inputs: Record<string, string> = {}): { doc: Y.Doc; sheetId: string } {
  const doc = new Y.Doc()
  const sheetId = addSheet(doc, 'Sheet1', rows, cols)
  for (const [a1, text] of Object.entries(inputs)) {
    const m = /^([A-Z]+)(\d+)$/.exec(a1)!
    let col = 0
    for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64)
    const r = setInput(doc, sheetId, Number(m[2]) - 1, col - 1, text)
    if (!r.ok) throw new Error(`setInput ${a1}: ${JSON.stringify(r.error)}`)
  }
  return { doc, sheetId }
}

/** マイクロタスクとタイマーを流す。 */
export const settle = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0))
}
