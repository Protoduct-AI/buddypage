// 上限で断られたとき（TC-4。答えは 403 `limit_reached`、形は @app/shared の OrgLimitErrorBody）の、画面の文。
// どの上限か（数・添付の合計・公開リンク・メンバー・種類）と、今の数を出す。作る・上げる・公開する・招く画面が使う。

import type { ArtifactKind, OrgLimitErrorBody } from '@app/shared'
import { formatDate, getLocale, type MessageKey, t } from '@/i18n'
import { webSlots } from '@/slots'
import { ApiError } from './api'

const MIB = 1024 * 1024
const bytes = (n: number): string =>
  n >= MIB ? `${Math.floor((n / MIB) * 10) / 10} MiB` : `${Math.ceil(n / 1024)} KiB`

/** 上限 0 の案内に足す1文（配置が差し込む。本体＝OSS 版は持たない）。 */
export const limitNote = (limit: 'topFolders' | 'sharedProjects'): string | null =>
  webSlots().usage?.limitNote?.(limit, getLocale()) ?? null

/** 本文が、上限で断った答えか。 */
export function isLimitBody(body: unknown): body is OrgLimitErrorBody {
  if (typeof body !== 'object' || body === null) return false
  const b = body as Record<string, unknown>
  return b.error === 'limit_reached' && typeof b.limit === 'string'
}

/** 上限で断った答えの、画面の文。上限の答えでなければ null。 */
export function limitTextOf(body: unknown): string | null {
  // 1つのプロジェクトの人数（`projectMembers`）と、組織で共有できるプロジェクトの数の守り（`sharedProjects` で数が無い）は、
  // 使い方の画面に数が出ないので、見る所を案内しない（SPEC_projects 5.4。T4b-1）。
  const project = projectLimitSentence(body)
  if (project !== null) return project
  const text = limitSentence(body)
  if (text === null) return null
  // メンバーの上限が買った人数で決まるとき（クラウド版のチーム）は、人数を増やす所を案内する。
  if (isLimitBody(body) && body.limit === 'members' && body.seats === true) return `${text}${t('limit.addSeats')}`
  // 上限に当たったときの案内（TK-2）: どこで今の数と上限を見られるか。
  return `${text}${t('limit.seeUsage')}`
}

function projectLimitSentence(body: unknown): string | null {
  if (!isLimitBody(body)) return null
  const limit: string = body.limit
  if (limit === 'projectMembers') return t('projectShare.limit.members')
  if (limit === 'sharedProjects' && body.max === undefined) return t('projectShare.limit.shared')
  return null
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
    case 'topFolders':
    case 'sharedProjects':
      // 上限が 0（その組織では作れない）なら、数ではなく、作れないことを言う。
      return (body.max ?? 0) <= 0
        ? t(`limit.${body.limit}None` as MessageKey)
        : t(`limit.${body.limit}` as MessageKey, { used: body.used ?? 0, max: body.max ?? 0 })
    case 'publicLinks':
      // 登録したての人の少ない枠（クラウド版。TU-5）: いつから普通の数まで作れるかを言う。
      if (typeof body.until === 'number') {
        return t('limit.publicLinksNew', {
          used: body.used ?? 0,
          max: body.max ?? 0,
          date: formatDate(body.until, { dateStyle: 'medium', timeStyle: 'short' }),
        })
      }
      return t('limit.publicLinks', { used: body.used ?? 0, max: body.max ?? 0 })
    case 'artifacts':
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
