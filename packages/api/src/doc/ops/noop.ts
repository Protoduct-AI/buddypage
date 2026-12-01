// 当てても文書が変わらない更新かを、当てる前に見分ける（T2a-3。SPEC v05 T2a-3 の行「改訂番号を進めない」）。
//
// 部屋が休眠から起き直すと、開いたままの画面は、つなぎ直しの同期（sync step 2）で「今までに消した物の全部」を
// 送り直す。中身は部屋がもう持っている物だけなのに、前は保存して改訂番号を進め、5分後に同じ中身の自動の版ができて
// いた（T2a-2 の報告の 7章 11）。ここで「新しい項目も、新しく消す物も無い」更新を見分け、部屋はそれを保存も、
// 当てることも、配ることもしない（改訂番号もブロックごとの番号も進まない）。
//
// 見分け方:
//   - 項目（Item・GC）: 部屋の文書の状態ベクトルより先の番号を1つでも持っていれば、新しい（先の編集を待っている物も、
//     ここでは新しいと数える。保存して、Yjs に待たせる）。
//   - 消す物（delete set）: 範囲の全部が、部屋の文書でもう消えていれば、新しくない。部屋に無い番号を消す物は、新しい
//     （後で届く項目を消す印。保存する）。
import * as Y from 'yjs'

/** Yjs の delete set の形（型が公開されていないので、使う所だけを写す）。 */
type DsLike = { clients: Map<number, { clock: number; len: number }[]> }

interface DecodedStruct {
  id: Y.ID
  length: number
}

/** 部屋の文書の、消えた物の範囲（client ごとに、番号の順に並び、続いた範囲はつながっている）。 */
function deletedRanges(doc: Y.Doc): Map<number, { clock: number; len: number }[]> {
  const ds = Y.createDeleteSetFromStructStore(doc.store)
  return ds.clients as Map<number, { clock: number; len: number }[]>
}

function covered(ranges: { clock: number; len: number }[] | undefined, clock: number, len: number): boolean {
  if (!ranges || ranges.length === 0) return false
  let lo = 0
  let hi = ranges.length - 1
  let at = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if ((ranges[mid] as { clock: number }).clock <= clock) {
      at = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (at < 0) return false
  const r = ranges[at] as { clock: number; len: number }
  return clock + len <= r.clock + r.len
}

/**
 * 当てても、部屋の文書が何も変わらない更新か（`Y.decodeUpdate` の結果で見る）。
 * true なら、部屋は保存も配りもしない。迷ったら false（ふつうの道で保存する）。
 */
export function changesNothing(doc: Y.Doc, decoded: { structs: unknown[]; ds: DsLike }): boolean {
  for (const s of decoded.structs as DecodedStruct[]) {
    if (!(s instanceof Y.Item) && !(s instanceof Y.GC)) continue // Skip は、何も足さない。
    if (s.id.clock + s.length > Y.getState(doc.store, s.id.client)) return false
  }
  const clients = decoded.ds.clients as Map<number, { clock: number; len: number }[]>
  if (clients.size === 0) return true
  let mine: Map<number, { clock: number; len: number }[]> | null = null
  for (const [client, ranges] of clients) {
    const state = Y.getState(doc.store, client)
    for (const r of ranges) {
      if (r.len <= 0) continue
      if (r.clock + r.len > state) return false
      mine ??= deletedRanges(doc)
      if (!covered(mine.get(client), r.clock, r.len)) return false
    }
  }
  return true
}
