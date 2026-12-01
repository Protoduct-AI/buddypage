// 上限で断られたとき（TC-4。答えは 403 `limit_reached`、形は @app/shared の OrgLimitErrorBody）の、画面の文。
// どの上限か（数・添付の合計・公開リンク・メンバー・種類）と、今の数を出す。作る・上げる・公開する・招く画面が使う。

import type { ArtifactKind, OrgLimitErrorBody } from '@app/shared'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from './api'

const MIB = 1024 * 1024
const bytes = (n: number): string =>
  n >= MIB ? `${Math.floor((n / MIB) * 10) / 10} MiB` : `${Math.ceil(n / 1024)} KiB`

/** 本文が、上限で断った答えか。 */
export function isLimitBody(body: unknown): body is OrgLimitErrorBody {
  if (typeof body !== 'object' || body === null) return false
  const b = body as Record<string, unknown>
  return b.error === 'limit_reached' && typeof b.limit === 'string'
}

/** 上限で断った答えの、画面の文。上限の答えでなければ null。 */
export function limitTextOf(body: unknown): string | null {
  const text = limitSentence(body)
  // 上限に当たったときの案内（TK-2）: どこで今の数と上限を見られるか。
  return text === null ? null : `${text}${t('limit.seeUsage')}`
}

function limitSentence(body: unknown): string | null {
  if (!isLimitBody(body)) return null
  const kind = (body.kind ?? 'doc') as ArtifactKind
  const kindName = t(`limit.kindName.${kind}` as MessageKey)
  switch (body.limit) {
    case 'kind':
      return t('limit.kind', { kind: kindName })
    case 'publicLinkKind':
      return t('limit.publicLinkKind', { kind: kindName })
    case 'attachmentBytes':
      return t('limit.attachmentBytes', { used: bytes(body.used ?? 0), max: bytes(body.max ?? 0) })
    case 'artifacts':
    case 'publicLinks':
    case 'members':
      return t(`limit.${body.limit}` as MessageKey, { used: body.used ?? 0, max: body.max ?? 0 })
    default:
      return t('limit.other')
  }
}

/** 失敗（ApiError）が、上限で断られたものなら、その文。 */
export function limitText(error: unknown): string | null {
  return error instanceof ApiError ? limitTextOf(error.body) : null
}
