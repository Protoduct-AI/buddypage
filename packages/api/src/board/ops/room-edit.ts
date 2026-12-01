// 部屋のボードの書く口（`POST /internal/edit`、ボードの分）を、本体（Worker）から呼ぶ。T3a-4 の board_create・board_edit と、
// ボードの HTTP の経路と、承認の実行が使う（文書の doc/room-edit.ts と同じ形。互いを読み込まないため分けた）。
//
// 呼ぶ側は、券の範囲（`artifacts:write`）と、公開共有中の判定を先に確かめる。部屋は、頼んだ人（利用者）の今の役割を
// 自分で聞き直してから書く（編集・持ち主だけ）。「誰か」の列（`actor`）を添える: 部屋が「最後に直した人」と出来事
// （`board.changed`）の主体を記録する。
//
// 中身（どれも部屋が確かめる。room.ts の `#editBoard`）:
//   { base_version, ops }            直す（add_note・add_unit・set_text・move・delete・patch）
//   { create }                       空のボードに、意味の単位から全部を置く（board_create）
//   idem?: { mark, hash }            冪等の印（64桁の16進。文書と同じ）
//   preview?: true                   書かずに、下見（changes）と、承認に結びつける番号（element_revs）を返す
//   expect_meta_rev?: number         判定の時の共有の番号（違えば 409 sharing_changed）
//   expect_elements?: { id: rev }    承認に結びつけた要素ごとの番号（違えば 409 approval_stale）

import { actorOf } from '../../db/actor'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../../room/wire'
import type { Bindings, Person } from '../../types'

export interface RoomBoardEditAnswer {
  status: number
  body: Record<string, unknown> | null
}

export async function editBoardRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  person: Person,
  body: Record<string, unknown>,
): Promise<RoomBoardEditAnswer> {
  const sent = { ...body, actor: actorOf(person) }
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.edit, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [ROOM_HEADER.user]: person.userId,
          [ROOM_HEADER.kind]: 'board',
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
