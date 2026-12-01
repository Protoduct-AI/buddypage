// 部屋のスライドの書く口（`POST /internal/edit`、スライドの分）を、本体（Worker）から呼ぶ。TL-3 の slides_create・slides_edit
// と、スライドの HTTP の経路と、承認の実行が使う（ボードの board/ops/room-edit.ts と同じ形）。
//
// 中身（どれも部屋が確かめる。room.ts の `#editSlides`、計算は slides/ops/plan.ts）:
//   { base_version, ops }            直す（add_slide・set_slot・set_layout・move_slide・delete_slide・duplicate_slide）
//   { create: { slides } }           空のデッキに、スライドを並べて作る（slides_create）
//   idem?: { mark, hash }            冪等の印
//   preview?: true                   書かずに、下見（changes）と、承認に結びつける番号（slide_revs）を返す
//   expect_meta_rev?: number         判定の時の共有の番号（違えば 409 sharing_changed）
//   expect_slides?: { id: rev }      承認に結びつけたスライド・欄ごとの番号（違えば 409 approval_stale）

import { actorOf } from '../../db/actor'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../../room/wire'
import type { Bindings, Person } from '../../types'

export interface RoomSlidesEditAnswer {
  status: number
  body: Record<string, unknown> | null
}

export async function editSlidesRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  person: Person,
  body: Record<string, unknown>,
): Promise<RoomSlidesEditAnswer> {
  const sent = { ...body, actor: actorOf(person) }
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.edit, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [ROOM_HEADER.user]: person.userId,
          [ROOM_HEADER.kind]: 'slides',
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
