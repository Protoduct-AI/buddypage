// 部屋のシートの書く口（`POST /internal/edit`、シートの分）と、印の口（`POST /internal/sheet-marks`）を、本体（Worker）から
// 呼ぶ。TS-3 の sheet_create・sheet_edit・sheet_read と、シートの HTTP の経路と、承認の実行が使う（スライドの
// slides/ops/room-edit.ts と同じ形）。
//
// 書く口の中身（どれも部屋が確かめる。room.ts の `#editSheet`、計算は sheet/ops/plan.ts）:
//   { base_version, ops }            直す（set_cells・set_format・行・列の出し入れ・シートの足す・名前・消す・印を外す）
//   { create: { sheets, timezone? } }  空のシートのファイルに、シートを並べて作る（sheet_create）
//   idem?: { mark, hash }            冪等の印
//   preview?: true                   書かずに、下見（changes）と、承認に結びつける番号（sheet_revs）を返す
//   expect_meta_rev?: number         判定の時の共有の番号（違えば 409 sharing_changed）
//   expect_sheet?: { unit: rev }     承認に結びつけた単位ごとの番号（違えば 409 approval_stale）

import { actorOf } from '../../db/actor'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../../room/wire'
import type { Bindings, Person } from '../../types'
import type { MarkCandidate } from './plan'

export interface RoomSheetEditAnswer {
  status: number
  body: Record<string, unknown> | null
}

export async function editSheetRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  person: Person,
  body: Record<string, unknown>,
): Promise<RoomSheetEditAnswer> {
  const sent = { ...body, actor: actorOf(person) }
  let res: Response
  try {
    res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.edit, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [ROOM_HEADER.user]: person.userId,
          [ROOM_HEADER.kind]: 'sheet',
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

/** 計算できない式の印を書く（S22・S24）。失敗しても例外にしない（書けた数を返す。書けなければ 0）。 */
export async function writeSheetMarksRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  marks: readonly MarkCandidate[],
): Promise<number> {
  if (marks.length === 0) return 0
  try {
    const res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.sheetMarks, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [ROOM_HEADER.kind]: 'sheet' },
        body: JSON.stringify({ marks: marks.slice(0, 200) }),
      }),
    )
    const body = (await res.json().catch(() => null)) as { written?: unknown } | null
    return res.ok && typeof body?.written === 'number' ? body.written : 0
  } catch {
    return 0
  }
}

/**
 * 読むだけの読み取りが見つけた止まる式の控えを、部屋の記憶に置く（TS-8。SPEC v07 4.9 の P10 の (4)）。文書には書かない。
 * `rev` は読んだ中身の改訂番号（部屋は、今と違えば置かない）。失敗しても例外にしない（次の読み取りが探し直すだけ）。
 */
export async function writeSheetReadHintsRoom(
  env: Pick<Bindings, 'ROOM'>,
  artifactId: string,
  rev: number,
  marks: readonly MarkCandidate[],
): Promise<void> {
  if (marks.length === 0) return
  try {
    await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.sheetReadHints, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [ROOM_HEADER.kind]: 'sheet' },
        body: JSON.stringify({ rev, marks: marks.slice(0, 200) }),
      }),
    )
  } catch {
    // 控えなので、置けなくてよい。
  }
}
