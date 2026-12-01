import type { CspExtras } from '@app/shared'
import { loginSlotFor } from '../slots'
import type { LoginEnv } from './config'

/**
 * ログインの提供元のために CSP に足す先。本体（Access）は何も足さない。差し込んだログイン（slots.ts）があり、
 * `LOGIN_PROVIDER` がそれを選んだ配置だけ、その側が決めた先を足す（`buildCsp` が、https の出どころと決まった値
 * だけを受ける）。
 *
 * 実行時の CSP（middleware/security-headers.ts）と、画面のビルドへ渡す CSP_EXTRAS は、同じ関数から作る
 * （docs/SLOTS.md の 4。ビルドの側の道具は、差し込んだ側が持つ）。
 */
export function loginCspExtras(env: LoginEnv | undefined): CspExtras {
  if (!env || env.LOGIN_PROVIDER === 'access') return {}
  const slot = loginSlotFor(env.LOGIN_PROVIDER)
  if (!slot) return {}
  return slot.cspExtras(env as Readonly<Record<string, unknown>>)
}
