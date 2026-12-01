// 計算だけの Worker（TS-2b。SPEC v07 S3）。本体の Worker から、サービスの束ね（RPC）でだけ呼ぶ。
//
// - 外からの道を持たない: wrangler.jsonc に `workers_dev`・`preview_urls`・経路が無い（テストが見張る）。それでも、もし道が
//   付いたときのために、`fetch` は何も読まずに 404 を返す。口は RPC の `evaluate` と `check` だけ。
// - 束ね・秘密・保存場所を持たない（D1・R2・KV・Durable Object・vars が無い。テスト）。
// - **呼び出しごとに新しい Instance**（run.ts）: `createCore()`（gen/core.js。scripts/build-core.ts）が、IronCalc の糊ごと
//   作り直し、組み立て済みの Module（この Worker を読み込んだ時に1回だけ組み立てたもの）から Instance を作る。前の呼び出しで
//   IronCalc が止まっても、次の呼び出しには残らない。Instance とメモリーは、呼び出しが終われば捨てる（wasm のメモリーは縮まない）。
// - 大きさは、読む前に数えて断る（`CALC_MAX_REQUEST_BYTES`。部屋の上限と同じ）。
// - 失敗は、決まった理由の言葉だけを返す（wire.ts）。誤りの文・中身は返さず、記録にも出さない。

import { WorkerEntrypoint } from 'cloudflare:workers'
import { createCore } from '../gen/core.js'
import ironcalc from '../gen/ironcalc.wasm'
import { runOnce } from './run'

export default class CalcWorker extends WorkerEntrypoint {
  /** 外からの道は無い（付いても、何も読まずに 404）。 */
  override async fetch(): Promise<Response> {
    return new Response(null, { status: 404 })
  }

  /** 範囲の値を計算する（要求も答えも JSON の文字。wire.ts の `EvaluateRequest`・`EvaluateResponse`）。 */
  async evaluate(request: string): Promise<string> {
    return runOnce(createCore, ironcalc, 'evaluate', request)
  }

  /** 式を検査する（S9 の2つめと3つめ。wire.ts の `CheckRequest`・`CheckResponse`）。 */
  async check(request: string): Promise<string> {
    return runOnce(createCore, ironcalc, 'check', request)
  }
}
