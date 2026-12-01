import { apiError } from '@app/shared'
import type { Context, Next } from 'hono'
import type { AppEnv, PersonResult } from '../types'
import type { LoginConfigProblem, LoginConfigReason } from './config'

declare module '../types' {
  interface Variables {
    'auth.configProblem'?: LoginConfigProblem
  }
}

export function loginConfigurationUnavailable(c: Context<AppEnv>, problem: LoginConfigProblem): PersonResult {
  c.set('auth.configProblem', problem)
  return { ok: false, reason: 'unavailable', detail: `config:${problem.setting}:${problem.reason}` }
}

const REASONS: Record<LoginConfigReason, string> = {
  missing: 'is missing or blank',
  placeholder: 'still uses a placeholder',
  malformed: 'has an invalid format',
  too_short: 'is too short',
  not_https: 'must be an HTTPS origin',
  not_an_email: 'must be a valid email address',
  // 本体の入口（OSS 版）に、知らない値やクラウド版の値のまま出したとき。
  unknown: 'is not a login provider this deployment supports',
}

/** Keep the gate's 503 and fill in the diagnosis before the outer middleware adds headers. */
export async function withLoginConfigurationResponse(c: Context<AppEnv>, next: Next): Promise<void> {
  await next()
  const problem = c.get('auth.configProblem')
  if (!problem || c.res.status !== 503 || !c.req.path.startsWith('/api/')) return

  // 差し込んだログインの設定は、その側が決めた文（値は入れない）。本体の設定は、決まった文。
  const text = problem.text ?? {
    message: `The login setting ${problem.setting} ${REASONS[problem.reason as LoginConfigReason] ?? 'is invalid'}.`,
    fix: `Ask the administrator to check ${problem.setting}.`,
  }
  c.res = c.json(apiError('login_unavailable', text.message, text.fix), 503, { 'Cache-Control': 'no-store' })
}
