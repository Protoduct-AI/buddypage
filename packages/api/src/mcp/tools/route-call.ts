// 経路を道具の中から通したときの、断りの返し方（T6。`move_artifact`・`list_projects`・`project_create` が使う）。
// 本文 `{ error, message, fix }` をそのまま返す。404 は、無いのと同じ答え（`notFound`）。形が違えば 503。

import { API_STATUS, apiError } from '@app/shared'
import type { ShareCallResult } from '../../routes/approvals'
import { type ToolOutcome, fail, notFound } from '../tool'

export function passOnRoute(result: ShareCallResult): ToolOutcome {
  const body = result.body as { error?: unknown; message?: unknown; fix?: unknown; current?: unknown }
  if (typeof body.error !== 'string' || typeof body.message !== 'string') {
    return fail(
      API_STATUS.unavailable,
      apiError('unavailable', 'The request could not be completed.', 'Try again in a moment.'),
    )
  }
  if (result.status === API_STATUS.notFound) return notFound()
  return fail(result.status, {
    ...apiError(body.error, body.message, typeof body.fix === 'string' ? body.fix : undefined),
    ...(body.current !== undefined ? { current: body.current } : {}),
  } as never)
}
