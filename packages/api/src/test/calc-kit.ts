// TS-3 のテストの土台: 本体の `env.CALC`（計算の Worker の束ね）の代わりに、本物の中身（packages/calc の `runOnce`。呼ぶたびに
// 新しい中身と新しい Instance）を同じプロセスで呼ぶ束ね（sheet/calc.test.ts と同じ形）。止まる式は、時間とメモリーを使わない
// ように、`crashIf` が真の要求だけ「止まった」と答える偽物で試す。**テストだけが読み込む。**
import { readFileSync } from 'node:fs'
import type { CalcService, EvaluateRequest } from '@app/calc/wire'
import { buildCore } from '../../../calc/scripts/build-core'
import { runOnce } from '../../../calc/src/run'

let built: { mod: WebAssembly.Module; createCore: () => import('../../../calc/src/core').CalcCore } | null = null

/** 中身を組む（1つのテストファイルで1回。`beforeAll` で呼ぶ）。 */
export async function loadCalcCore(): Promise<void> {
  if (built) return
  const b = await buildCore()
  built = {
    mod: new WebAssembly.Module(readFileSync(b.wasm)),
    createCore: (await import(b.js)).createCore,
  }
}

export interface CalcKitOptions {
  /** 真なら、計算せずに「止まった」と答える（本物の止まり方の代わり）。 */
  crashIf?: (req: EvaluateRequest) => boolean
  /** 呼ばれた要求（順に）。 */
  calls?: { op: 'evaluate' | 'check'; request: string }[]
  /** 真なら、検査の呼び出しで「止まった」と答える。 */
  checkFails?: boolean
}

export function calcService(o: CalcKitOptions = {}): CalcService {
  if (!built) throw new Error('call loadCalcCore() first')
  const { mod, createCore } = built
  return {
    async evaluate(s) {
      o.calls?.push({ op: 'evaluate', request: s })
      const req = JSON.parse(s) as EvaluateRequest
      if (o.crashIf?.(req)) return JSON.stringify({ ok: false, reason: 'engine_crash' })
      return runOnce(createCore, mod, 'evaluate', s)
    },
    async check(s) {
      o.calls?.push({ op: 'check', request: s })
      if (o.checkFails) return JSON.stringify({ ok: false, reason: 'engine_crash' })
      return runOnce(createCore, mod, 'check', s)
    },
  }
}

/** 要求のブックに、この式が式として入っているか。 */
export const hasFormula = (req: EvaluateRequest, f: string) =>
  req.book.sheets.some((s) => s.cells.some((c) => c[2] === f))
