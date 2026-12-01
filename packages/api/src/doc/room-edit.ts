// 部屋の書く口（`POST /internal/edit`）を、本体（Worker）から呼ぶ（T2a-4 で doc-core.ts に書いたものを、T2a-13 でここへ
// 移した。doc_edit・doc_create と、承認の実行（routes/approvals.ts）の両方が使う。互いを読み込まないため）。
//
// 呼ぶ側は、券の範囲（`artifacts:write`）と、公開共有中の判定を先に確かめる。部屋は、頼んだ人（利用者）の今の役割を
// 自分で聞き直してから書く。「誰か」の列（`actor`）を添える: 部屋が「最後に直した人」を記録する（T2a-11）。

import { actorOf } from '../db/actor'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../room/wire'
import type { Bindings, Person } from '../types'

export interface RoomEditAnswer {
  status: number
  body: Record<string, unknown> | null
}

export async function editRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  person: Person,
  body: Record<string, unknown>,
): Promise<RoomEditAnswer> {
  const userId = person.userId
  const sent = { ...body, actor: actorOf(person) }
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.edit, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: 'doc' },
        body: JSON.stringify(sent),
      }),
    )
  } catch {
    return { status: 503, body: null }
  }
  const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null
  return { status: res.status, body: parsed }
}
