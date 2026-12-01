// ボードの部屋の検査（room/validate.ts の `ContentRules`。T3a-2。SPEC v06 2.2）。
//
//   check       当てる前。check.ts の `scanBoardUpdate`。決まりに合わない構造・値は断る。確かめられない項目があれば保留
//               （保存して当てる。番号の範囲を、保留の印の決まりの名前に入れて覚える。文書の doc/check/rules.ts と同じ形）。
//               今は生きていないキーに生きた値を書く更新は、当てた後の写しで要素の数を数える（`probeCheck`）。今の値を消す人の
//               更新は、当てた後もそのキーに値が残っているかを見る（1つの取引の set＋delete でキーを消す道を塞ぐ）。
//   afterApply  当てた後。(1) 保留ごとに、その範囲の項目が当たったかを見る。当たっていれば確かめ、決まりに合わない項目と、
//               要素の数の上限を越えた分を消す更新（打ち消し）を返す。(2) **重なりの片づけ**（T3a-2b。v07 6.2 の1）: 同じ
//               キーの生きた項目が2つ以上あれば、並びで後ろ（勝つ方）を残して古い方を消す更新を返す（消す印だけ。値は
//               変わらないので、要素ごとの番号も動かない）。片づけは部屋と次に書く人だけがする（画面はしない）。
//
// 保留の印の決まりの名前の形: `board.unresolved@<利用者>:<始まり>-<終わり>;…`（番号だけ。中身は入れない）。

import { ELEMENTS_KEY } from '@app/board'
import type * as Y from 'yjs'
import { type ClockRange, heldItems, takeBackUpdate } from '../room/held-rollback'
import type { AfterApplyInput, AfterApplyResult, CheckInput, ContentRules, RulesVerdict } from '../room/validate'
import {
  MAX_LIVE_ELEMENTS,
  checkStoredBoardRange,
  countLiveElements,
  existingBoardKv,
  keysStillHeld,
  scanBoardUpdate,
} from './check'

export const BOARD_HOLD_PREFIX = 'board.unresolved@'
/** 1つの更新の中で、確かめられない項目を持つ利用者の数の上限（文書と同じ）。 */
export const MAX_UNRESOLVED_CLIENTS = 1000

export function encodeBoardHold(ranges: Map<number, { from: number; to: number }>): string {
  return BOARD_HOLD_PREFIX + [...ranges].map(([client, r]) => `${client}:${r.from}-${r.to}`).join(';')
}

export function decodeBoardHold(rule: string): Map<number, { from: number; to: number }> | null {
  if (!rule.startsWith(BOARD_HOLD_PREFIX)) return null
  const out = new Map<number, { from: number; to: number }>()
  for (const part of rule.slice(BOARD_HOLD_PREFIX.length).split(';')) {
    const m = /^(\d+):(\d+)-(\d+)$/.exec(part)
    if (!m) return null
    out.set(Number(m[1]), { from: Number(m[2]), to: Number(m[3]) })
  }
  return out
}

/** 当てた後の写しで、要素の数を確かめる。 */
export function elementCountCheck(limit: number = MAX_LIVE_ELEMENTS): (probe: Y.Doc) => string | null {
  return (probe) => (countLiveElements(probe) > limit ? 'board.too-many-elements' : null)
}

export function boardRules(limit: number = MAX_LIVE_ELEMENTS): ContentRules {
  return {
    check({ decoded, doc, source }: CheckInput): RulesVerdict {
      const result = scanBoardUpdate(decoded as never, doc, source)
      if (result.reject !== null) return { verdict: 'reject', rule: result.reject }
      const count = result.addsLive ? elementCountCheck(limit) : null
      const keep = result.keysToKeep
      const probeCheck =
        count || keep.length > 0
          ? (probe: Y.Doc) => (keep.length > 0 ? keysStillHeld(probe, keep) : null) ?? count?.(probe) ?? null
          : undefined
      if (result.unresolved.size === 0) return probeCheck ? { verdict: 'accept', probeCheck } : { verdict: 'accept' }
      if (result.unresolved.size > MAX_UNRESOLVED_CLIENTS)
        return { verdict: 'reject', rule: 'board.unresolved-too-wide' }
      return { verdict: 'hold', rule: encodeBoardHold(result.unresolved), ...(probeCheck ? { probeCheck } : {}) }
    },

    afterApply({ doc, held }: AfterApplyInput): AfterApplyResult | undefined {
      const holds = held.length > 0 ? afterApplyHolds(doc, held, limit) : undefined
      // 重なりの片づけは、打ち消しがある回は作らない（T3a-2b レビュー3回目）。打ち消しと片づけを同じ当てる前の状態から作ると、
      // 勝つ方（悪い値）を打ち消しが消し、片づけが古い方（正しい値）も消して、キーごと無くなる。打ち消しを当てる入れ子の
      // `#commit` の afterApply が、当てた後の状態で片づける（そのときの打ち消しは空なので）。
      const kv = existingBoardKv(doc)
      const cleanup =
        !((holds?.updates?.length ?? 0) > 0) && kv && kv.duplicateKeys().length > 0 ? kv.cleanupUpdate() : null
      if (!holds && !cleanup) return undefined
      return {
        updates: [...(holds?.updates ?? []), ...(cleanup ? [cleanup] : [])],
        resolved: holds?.resolved ?? [],
        // 片づけだけの回（打ち消しがある回は片づけを作らない）。見える中身は変わらない（R16 の 3）。
        ...(cleanup ? { tidy: true } : {}),
      }
    },
  }
}

/** 保留の確かめ（T3a-2 のまま）。 */
function afterApplyHolds(doc: Y.Doc, held: AfterApplyInput['held'], limit: number): AfterApplyResult | undefined {
  const resolved: number[] = []
  const bad: ClockRange[] = []
  const landed: { client: number; range: { from: number; to: number } }[] = []
  for (const hold of held) {
    const ranges = decodeBoardHold(hold.rule)
    if (!ranges) {
      resolved.push(hold.seq)
      continue
    }
    let pending = false
    const found: ClockRange[] = []
    for (const [client, range] of ranges) {
      const result = checkStoredBoardRange(doc, client, range)
      if (result === null) {
        pending = true
        break
      }
      found.push(...result)
    }
    if (pending) continue
    bad.push(...found)
    for (const [client, range] of ranges) landed.push({ client, range })
    resolved.push(hold.seq)
  }
  if (resolved.length === 0) return undefined
  // 保留の項目が当たって、要素の数が上限を越えた: 当たった範囲の生きた値を消す（数えずに入った分だけ）。Yjs がまとめた項目は
  // 始まりが範囲の前にあるので、範囲に掛かる項目を探し、範囲の中の番号だけを消す（TF-1。前は始まりで選んだので、まとめられた
  // 保留の分が漏れ、選べた項目は丸ごと消していた）。
  if (landed.length > 0 && countLiveElements(doc) > limit) {
    const arr = doc.share.get(ELEMENTS_KEY)
    for (const { client, range } of landed) {
      for (const { item, part } of heldItems(doc, client, range)) if (item.parent === arr) bad.push(part)
    }
  }
  const undo = takeBackUpdate(doc, bad)
  return { updates: undo ? [undo] : [], resolved }
}

export const boardContentRules: ContentRules = boardRules()
