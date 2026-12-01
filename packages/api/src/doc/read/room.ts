// 部屋の「読むだけの口」を、本体（Worker）から呼ぶ（T2a-2。SPEC v04 7.1）。T2a-4 の doc_read と HTTP の経路が使う。
//
// 呼ぶ側は、券の範囲（`artifacts:read` など）と、文書の有無を先に確かめる。部屋は、読む人（利用者）の今の権限を
// 自分で聞き直してから答える（権限の無い人には 404）。読む人は、本体が確かめた利用者の ID だけを渡す。

import type { ArtifactKind, ArtifactRole } from '@app/shared'
import type { Bindings } from '../../types'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../../room/wire'
import type { DocForm } from './form'
import type { TabContent } from './tabs'

export type RoomRead =
  | {
      ok: true
      kind: ArtifactKind
      /** 今の改訂番号。 */
      rev: number
      /** 部屋の決まりの版（文書は形ごと）。 */
      rulesVersion: number
      /** 部屋が編集を止めているか（壊れた記録、書き込み止め、変えられなかった段1の文書）。 */
      frozen: boolean
      /** 部屋が聞いた、読む人の今の役割。 */
      role: ArtifactRole
      /** 文書だけ。 */
      form?: DocForm
      tabs?: TabContent[]
      skipped?: number
    }
  /** 権限が無い・文書が無い（404）、確かめられない・部屋が開けない（503）、届かない。 */
  | { ok: false; status: number; error: string }

export async function readRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  who: { userId: string; kind: ArtifactKind },
): Promise<RoomRead> {
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.read, {
        method: 'GET',
        headers: { [ROOM_HEADER.user]: who.userId, [ROOM_HEADER.kind]: who.kind },
      }),
    )
  } catch {
    return { ok: false, status: 503, error: 'room_unreachable' }
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || body?.ok !== true) {
    return { ok: false, status: res.status === 200 ? 503 : res.status, error: String(body?.error ?? 'room_error') }
  }
  return body as unknown as RoomRead
}
