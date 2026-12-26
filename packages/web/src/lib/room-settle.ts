// 「今の中身が部屋にある」ことが要る操作の前に、開いている部屋へ送り切って、部屋が受け取ったと分かるまで待つ
// （TY-1 の S4。SPEC_room_writes_v02 6.1・6.2）。
//
// 画面は自分の更新を W の間まとめて送る（room-provider.ts）。版の保存・複製・コメントなど、サーバーが部屋の今の中身を
// 読む操作は、打ってすぐ押されると、直前の字がまだ部屋に無いことがある（W が無くても、通信の途中の隙間はあった）。
// その操作の API を呼ぶ前に `settleRoom(artifactId)` を await する。
//
// - その文書の部屋が開いていなければ（一覧からの複製など）、待たない。
// - 部屋につながっていない・書けないときは、待たない（今の動きで進む）。
// - 待つのは上限 `SETTLE_TIMEOUT_MS` まで。越えたら、今の動きで進む（失敗にはしない）。
// 部屋の入口（createRoomProvider）が、作るときに自分を登録し、閉じるときに外す。重いもの（Yjs）を読み込まない。

/** 待つ上限（ミリ秒。SPEC_room_writes_v02 の S4）。 */
export const SETTLE_TIMEOUT_MS = 3000

/** 送り切って待つ。部屋が受け取ったと分かれば true（待たなかった・上限を越えたときは false）。 */
export type RoomSettler = (timeoutMs: number) => Promise<boolean>

const rooms = new Map<string, Set<RoomSettler>>()

/** 部屋の入口が呼ぶ。返す関数で外す。 */
export function registerRoomSettler(artifactId: string, settler: RoomSettler): () => void {
  let set = rooms.get(artifactId)
  if (!set) {
    set = new Set()
    rooms.set(artifactId, set)
  }
  set.add(settler)
  return () => {
    const now = rooms.get(artifactId)
    if (!now) return
    now.delete(settler)
    if (now.size === 0) rooms.delete(artifactId)
  }
}

/** `artifactId` の部屋が、この画面で開いているか（開いていなければ、`settleRoom` は待たない）。 */
export function isRoomOpen(artifactId: string): boolean {
  return (rooms.get(artifactId)?.size ?? 0) > 0
}

/**
 * `artifactId` の部屋に、手元の更新を送り切って、部屋が受け取ったと分かるまで待つ（上限 `timeoutMs`）。失敗しない。
 * 部屋が開いていない・つながっていないときは、すぐ終わる。
 */
export async function settleRoom(artifactId: string, timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
  const set = rooms.get(artifactId)
  if (!set || set.size === 0) return
  await Promise.all([...set].map((settle) => settle(timeoutMs).catch(() => false)))
}
