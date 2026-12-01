// エディターの形の文書の、部屋の検査（room/validate.ts の `ContentRules`。T2a-2）。
//
//   check       当てる前。items.ts の `scanUpdate`。決まりに無いもの・危ない URL は断る。確かめられない項目があれば
//               保留（保存して当てる。確かめられない項目の番号の範囲を、保留の印の決まりの名前に入れて覚える）。
//   afterApply  当てた後。保留ごとに、その範囲の項目が文書に当たったかを見る。当たっていれば確かめ、決まりに合わない
//               項目があれば、消す更新（打ち消し）を返す。部屋は、それを人の更新と同じ道で入れてから、保留を済にする。
//               まだ当たっていなければ、保留のまま（次の更新の後に、もう1度見る）。
//
// 保留の印の決まりの名前の形: `doc.unresolved@<利用者>:<始まり>-<終わり>;…`（番号だけ。中身は入れない）。
// 正しい画面の更新で、確かめられない利用者が多いことは無い。`MAX_UNRESOLVED_CLIENTS` を越える更新は、断る（作り物）。

import type { AfterApplyInput, AfterApplyResult, CheckInput, ContentRules, RulesVerdict } from '../../room/validate'
import { type ClockRange, takeBackUpdate } from '../../room/held-rollback'
import { checkStoredRange, scanUpdate } from './items'

export const HOLD_RULE_PREFIX = 'doc.unresolved@'
/** 1つの更新の中で、確かめられない項目を持つ利用者の数の上限。 */
export const MAX_UNRESOLVED_CLIENTS = 1000

export function encodeHold(ranges: Map<number, { from: number; to: number }>): string {
  return HOLD_RULE_PREFIX + [...ranges].map(([client, r]) => `${client}:${r.from}-${r.to}`).join(';')
}

export function decodeHold(rule: string): Map<number, { from: number; to: number }> | null {
  if (!rule.startsWith(HOLD_RULE_PREFIX)) return null
  const out = new Map<number, { from: number; to: number }>()
  for (const part of rule.slice(HOLD_RULE_PREFIX.length).split(';')) {
    const m = /^(\d+):(\d+)-(\d+)$/.exec(part)
    if (!m) return null
    out.set(Number(m[1]), { from: Number(m[2]), to: Number(m[3]) })
  }
  return out
}

export const editorDocRules: ContentRules = {
  check({ decoded, doc, source }: CheckInput): RulesVerdict {
    const result = scanUpdate(decoded as never, doc, source)
    if (result.reject !== null) return { verdict: 'reject', rule: result.reject }
    if (result.unresolved.size === 0) return { verdict: 'accept' }
    if (result.unresolved.size > MAX_UNRESOLVED_CLIENTS) return { verdict: 'reject', rule: 'doc.unresolved-too-wide' }
    return { verdict: 'hold', rule: encodeHold(result.unresolved) }
  },

  afterApply({ doc, held }: AfterApplyInput): AfterApplyResult | undefined {
    if (held.length === 0) return undefined
    const resolved: number[] = []
    const bad: ClockRange[] = []
    for (const hold of held) {
      const ranges = decodeHold(hold.rule)
      if (!ranges) {
        // 読めない印（ほかの検査の保留など）は、確かめようが無いので済にする。
        resolved.push(hold.seq)
        continue
      }
      let pending = false
      const found: ClockRange[] = []
      for (const [client, range] of ranges) {
        // 保留の項目は、人の更新か部屋の更新かを覚えていない。人の決まり（狭いほう）で確かめる。
        const result = checkStoredRange(doc, client, range, 'person')
        if (result === null) {
          pending = true
          break
        }
        found.push(...result)
      }
      if (pending) continue
      bad.push(...found)
      resolved.push(hold.seq)
    }
    if (resolved.length === 0) return undefined
    // 範囲の中の番号だけを消す（まとめられた項目の、範囲の外の受けた分を消さない。TF-1）。
    const undo = takeBackUpdate(doc, bad)
    return { updates: undo ? [undo] : [], resolved }
  },
}
