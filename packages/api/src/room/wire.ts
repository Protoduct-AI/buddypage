// 本体（Worker）と部屋（Durable Object）の間の約束。経路（routes/room.ts、routes/admin.ts）・知らせ（notify.ts）・
// 版の写し（snapshot.ts）・部屋（room.ts）が、同じ定義を使う。
//
// 部屋に届くのは、本体が作った要求だけ（部屋は、束ね `ROOM` からしか呼べない）。本体は、外から来た要求を
// そのまま渡さない: 道は下の4つに固定し、ヘッダーは下のものだけを自分で付ける（SPEC 6.2「部屋には『だれか』と
// 券の番号だけを渡す。URL のクエリと、外から来た内部用のヘッダーは渡さない」）。

import type { Bindings } from '../types'

/** 部屋の中の道。 */
export const ROOM_PATH = {
  /** WebSocket をつなぐ（routes/room.ts だけが呼ぶ）。 */
  connect: '/connect',
  /** 本体からの知らせ（notify.ts だけが呼ぶ）。 */
  notice: '/internal/notice',
  /** 版を写す頼み（snapshot.ts の `requestSnapshot` だけが呼ぶ）。 */
  snapshot: '/internal/snapshot',
  /** 点検と修復（routes/admin.ts だけが呼ぶ。T1-4b）。 */
  repair: '/internal/repair',
  /**
   * 読むだけの口（T2a-2。SPEC v04 7.1）: 今の改訂番号と中身。本体（doc/read/room.ts の `readRoom`）だけが呼ぶ。
   * ヘッダーは `user`（読む人）と `kind`。部屋が、その人の今の権限を聞いてから答える。
   */
  read: '/internal/read',
  /**
   * エージェントの書き込み（T2a-3。SPEC v04 6.1）: ブロック単位の操作を、部屋が Yjs の更新に直して入れる。本体
   * （T2a-4 の doc_edit と HTTP の経路）だけが呼ぶ。ヘッダーは `user`（頼んだ人）と `kind`。部屋が、その人の今の権限を
   * 聞いてから書く。
   */
  edit: '/internal/edit',
  /**
   * シートの「計算できない式」の印を書く（TS-3。SPEC v07 S22・S24）: 本体の sheet_read が計算の Worker で見つけた式に、
   * サーバーの印（`by: 'server'`）を付ける。本体（sheet/ops/room-edit.ts の `writeSheetMarksRoom`）だけが呼ぶ。部屋は、今の式と
   * 指紋が同じセルにだけ付ける。最後に直した人・出来事は動かさない。
   */
  sheetMarks: '/internal/sheet-marks',
  /**
   * 読むだけの読み取り（GET・閲覧・読むだけの鍵）が見つけた止まる式の控え（TS-8。SPEC v07 4.9 の P10 の (4)）。部屋の文書には
   * 書かず、部屋の記憶に改訂番号つきで置く。読む口（`read`）が、今の改訂番号のものだけ `readHints` で返す。本体
   * （sheet/ops/room-edit.ts の `writeSheetReadHintsRoom`）だけが呼ぶ。
   */
  sheetReadHints: '/internal/sheet-read-hints',
  /**
   * 「軽くする」（世代替え。TC-2。SPEC v07 6.5）: 今の中身だけを写した新しい文書に、部屋が入れ替える。本体（routes/room.ts の
   * `POST /api/artifacts/:id/compact`）だけが呼ぶ。ヘッダーは `user`（頼んだ人）と `kind`。部屋が、その人の今の権限を聞いてから
   * する。
   */
  compact: '/internal/compact',
} as const

/** 本体が部屋に渡すヘッダー。値は、本体が確かめたものだけ。 */
export const ROOM_HEADER = {
  /** セッションの人（＝ 券の人）の `users.id`。 */
  user: 'x-room-user',
  /** 接続券の番号（1回きりの印）。券そのものは渡さない。 */
  jti: 'x-room-jti',
  /** 接続券の期限（ミリ秒）。 */
  ticketExp: 'x-room-ticket-exp',
  /** 種類（doc／board）。本体が D1 から読んで、券に入れたもの。 */
  kind: 'x-room-kind',
  /** 画面が名乗った、決まりの版（券に入っていたもの）。名乗っていなければ空。 */
  rules: 'x-room-rules',
  /**
   * 読むだけの口で、何を返すか（T2b-5）。`images` なら、中身の代わりに「今の中身が指す添付（画像とファイル）の ID」だけを返す
   * （版の写しの `versionImageRefs` と同じ決め方。スライドは隠れた欄も入る）。添付の取り消し（routes/attachments.ts）だけが使う。
   */
  want: 'x-room-want',
  /**
   * 画面が名乗った部屋の世代（TC-2。券に入っていたもの）。`-1` は「手元が空で、どの世代でもよい」。名乗っていなければ空
   * （前の版の画面。世代 0 として扱う）。
   */
  generation: 'x-room-gen',
  /** 画面の文書のクライアント番号（TC-2。券に入っていたもの）。無ければ空。 */
  clientId: 'x-room-client',
  /** 画面が「まとめて送る」と名乗ったら `1`（TY-1 の S9。券に入っていたもの）。名乗っていなければ空。 */
  batches: 'x-room-batches',
  /** 画面が回数の上限の断り（`rate`）を知ると名乗ったら `1`（TY-2。券に入っていたもの）。名乗っていなければ空。 */
  knowsRate: 'x-room-rate',
  /** 部屋の名前（＝ 文書・ボードの ID）。partyserver が読む。 */
  name: 'x-partykit-room',
} as const

/** 部屋が、自分で付け直すヘッダー（つなぐ要求を partyserver に渡すとき）。外から来た値は、必ず上書きする。 */
export const ROOM_INTERNAL_HEADER = {
  role: 'x-room-role',
  expires: 'x-room-expires',
  rulesOk: 'x-room-rules-ok',
  /** カーソルに入れる表示名（encodeURIComponent した形。名前が無い人は空）。T1-9。 */
  name: 'x-room-name',
  /**
   * 世代の照らし合わせの結果（TC-2）。`ok`、`stale`（古い世代を名乗った新しい画面）、`legacy`（世代を名乗らない前の版の画面で、
   * 部屋の世代が 0 でない）。
   */
  generation: 'x-room-gen-verdict',
  /** 世代が古いとき、前の世代の部屋が受け取っていた、名乗ったクライアント番号の時刻（分からなければ空）。 */
  received: 'x-room-gen-received',
} as const

/** 文書・ボードの ID として受け取る形（部屋の名前になる）。 */
export const ARTIFACT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export function roomStub(env: Pick<Bindings, 'ROOM'>, artifactId: string): DurableObjectStub {
  return env.ROOM.get(env.ROOM.idFromName(artifactId))
}

/** 部屋への要求を作る。道は `ROOM_PATH` のどれか。 */
export function roomRequest(artifactId: string, path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers)
  headers.set(ROOM_HEADER.name, artifactId)
  return new Request(`http://room${path}`, { ...init, headers })
}
