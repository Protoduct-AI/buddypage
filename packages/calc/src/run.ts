// 1回の呼び出し（TS-2b）。index.ts（workerd）とテスト（bun）が同じものを使う。`cloudflare:workers` を読まない。
import type { CalcCore } from './core'
import { CALC_MAX_REQUEST_BYTES, type CalcFailure, withinBytes } from './wire'

const failure = (reason: CalcFailure['reason']) => JSON.stringify({ ok: false, reason } satisfies CalcFailure)

/**
 * 新しい中身（`createCore()`。糊ごと新しい）と、組み立て済みの Module から作る新しい Instance で、1回だけ答える。
 * 中身は返した後に捨てる（使い回さない）。大きさは読む前に数える。失敗は理由の言葉だけ。
 */
export function runOnce(
  createCore: () => CalcCore,
  module: WebAssembly.Module,
  op: 'evaluate' | 'check',
  request: unknown,
): string {
  if (typeof request !== 'string') return failure('bad_request')
  if (!withinBytes(request, CALC_MAX_REQUEST_BYTES)) return failure('too_large')
  try {
    const core = createCore()
    core.init(module)
    return core[op](request)
  } catch (e) {
    // core.ts の中で捕まえられなかったもの（Instance を作れなかった、など）。中身は出さない。
    return failure(e instanceof WebAssembly.RuntimeError ? 'engine_crash' : 'internal')
  }
}
