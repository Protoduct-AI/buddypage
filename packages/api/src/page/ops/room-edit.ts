// 部屋のページの書く口（`POST /internal/edit`、ページの分）を、本体（Worker）から呼ぶ。TP-3 の page_create・page_edit と、
// ページの HTTP の経路と、承認の実行が使う（スライドの slides/ops/room-edit.ts と同じ形）。
//
// 中身（どれも部屋が確かめる。room.ts の `#editPage`、計算は page/ops/plan.ts）:
//   { base_version, ops }            直す（replace・rewrite・set_format）
//   { create: { format, source } }   空のページに、形とソースを入れる（page_create）
//   idem?: { mark, hash }            冪等の印
//   preview?: true                   書かずに、下見（形の前と後、ソースの違う所）と、結びつける番号（page_rev）を返す
//   expect_meta_rev?: number         判定の時の共有の番号（違えば 409 sharing_changed）
//   expect_page_rev?: number         承認に結びつけたページの番号（違えば 409 approval_stale）

import { actorOf } from '../../db/actor'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../../room/wire'
import type { Bindings, Person } from '../../types'

export interface RoomPageEditAnswer {
  status: number
  body: Record<string, unknown> | null
}

export async function editPageRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  person: Person,
  body: Record<string, unknown>,
): Promise<RoomPageEditAnswer> {
  const sent = { ...body, actor: actorOf(person) }
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.edit, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [ROOM_HEADER.user]: person.userId,
          [ROOM_HEADER.kind]: 'page',
        },
        body: JSON.stringify(sent),
      }),
    )
  } catch {
    return { status: 503, body: null }
  }
  const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null
  return { status: res.status, body: parsed }
}
