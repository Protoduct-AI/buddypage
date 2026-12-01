// 運営の止めを読む所（TK-4。SPEC v08 の 7.4）。中身はクラウド版の差し込み口（slots.ts の `ModerationSlot`）が答える。
//
// 決まり:
// - 本体で止めを読むのは、このファイルだけ。呼ぶのは、公開リンク（routes/public.ts）、共有を広げる経路（routes/shares.ts の
//   足す・広げる変更、routes/invitations.ts の文書への招待）、共有の一覧（止まっているリンクの印）。**権限の判定（authz）は読まない**
//   （判定の形を変えない。凍らせても、持ち主と、もう共有されている人の読む・書き出す、は今のまま）。
// - 差し込み口が無い（OSS 版）ときは、何も読まない（`null`）。OSS 版の動きは変わらない。
// - 差し込み口が投げたら `'unavailable'`。呼ぶ側は閉じる側に倒す（公開リンクは見せない、広げる変更は断る。どちらも 503）。

import { API_STATUS, apiError } from '@app/shared'
import type { Context } from 'hono'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type HoldNotice, type ModerationSlot, moderationSlot } from '../slots'
import type { AppEnv } from '../types'

export type { HoldNotice } from '../slots'

/** 運営の確認の印の頭（`.` は公開リンクの印の字（base64url）に無いので、ふつうの印と重ならない）。 */
export const REVIEW_TOKEN_PREFIX = 'r.'

export type HoldRead = HoldNotice | null | 'unavailable'

/** その公開リンクを、運営が止めているか。 */
export async function linkHoldOf(
  env: object,
  db: DrizzleD1Database,
  shareId: string,
  slot: ModerationSlot | null = moderationSlot(),
): Promise<HoldRead> {
  if (!slot) return null
  try {
    return (await slot.linkHold({ env: env as Record<string, unknown>, db, shareId })) ?? null
  } catch {
    console.error('moderation: the link hold could not be read')
    return 'unavailable'
  }
}

/** そのアーティファクトで、共有と公開を広げる変更を、運営が止めているか。 */
export async function sharingHoldOf(
  env: object,
  db: DrizzleD1Database,
  artifactId: string,
  slot: ModerationSlot | null = moderationSlot(),
): Promise<HoldRead> {
  if (!slot) return null
  try {
    return (await slot.sharingHold({ env: env as Record<string, unknown>, db, artifactId })) ?? null
  } catch {
    console.error('moderation: the sharing hold could not be read')
    return 'unavailable'
  }
}

/** その組織を、運営が止めているか（組織に人を増やす変更を断る。レビュー TK-4 の 3）。 */
export async function orgHoldOf(
  env: object,
  db: DrizzleD1Database,
  orgId: string,
  slot: ModerationSlot | null = moderationSlot(),
): Promise<HoldRead> {
  if (!slot) return null
  try {
    return (await slot.orgHold({ env: env as Record<string, unknown>, db, orgId })) ?? null
  } catch {
    console.error('moderation: the organization hold could not be read')
    return 'unavailable'
  }
}

/**
 * 広げる変更を断る答え（止められた人＝持ち主に、理由と申し立ての宛先を出す。SPEC 7.4）。
 * `'unavailable'` は 503（確かめられないので通さない）。
 */
export function sharingHeldResponse(c: Context<AppEnv>, hold: HoldNotice | 'unavailable'): Response {
  if (hold === 'unavailable') {
    return c.json(
      apiError('moderation_unavailable', 'We could not check this right now.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  return c.json(
    {
      ...apiError(
        'sharing_held',
        'The service operator has stopped sharing and public links for this.',
        hold.appeal
          ? 'You can still open and export it. To appeal, contact the address in "hold.appeal".'
          : 'You can still open and export it. To appeal, contact support.',
      ),
      hold,
    },
    API_STATUS.forbidden,
  )
}
