// シートの部屋の検査（room/validate.ts の `ContentRules`。TS-2。SPEC v07 6章）。
//
//   check       当てる前。check.ts の `scanSheetUpdate`。決まりに合わない構造・値は断る。確かめられない項目があれば保留
//               （番号の範囲を、保留の印の決まりの名前に入れて覚える。ボードと同じ形）。当てた後の写しで、上限・消すだけにさせない
//               キー・式の参照の先を見る（`sheetProbeCheck`）。
//   afterApply  当てた後。(1) 保留ごとに、その範囲の項目が当たったかを見る。当たっていれば、場所と中身・参照の先を確かめ、合わない
//               項目と、上限を越えた分を消す更新（打ち消し）を返す。(2) 打ち消しが無ければ、片づけ（`sheetCleanupUpdate`）:
//               重なりの古い方と、消した行・列に残ったセルと数の形を消す。片づけだけの回は `tidy`（中身の変更として数えない。
//               最後に直した人も動かさない。v06 R16、v07 6.8）。
//
// 保留の印の決まりの名前の形: `sheet.unresolved@<利用者>:<始まり>-<終わり>;…`（番号だけ。中身は入れない）。

import * as Y from 'yjs'
import { type ClockRange, heldItems, landed, takeBackUpdate, valuesInRange } from '../room/held-rollback'
import type { AfterApplyInput, AfterApplyResult, CheckInput, ContentRules, RulesVerdict } from '../room/validate'
import {
  checkPlaced,
  docTypeRole,
  limitBreach,
  colExists,
  refsExist,
  type Role,
  SHEET_LIMITS,
  type SheetLimits,
  type SheetScan,
  scanSheetUpdate,
  sheetProbeCheck,
} from './check'
import { sheetCleanupUpdate, touchedOf } from './content'

export const SHEET_HOLD_PREFIX = 'sheet.unresolved@'
/** 1つの更新の中で、確かめられない項目を持つ利用者の数の上限（文書・ボードと同じ）。 */
export const MAX_UNRESOLVED_CLIENTS = 1000

export function encodeSheetHold(ranges: Map<number, { from: number; to: number }>): string {
  return SHEET_HOLD_PREFIX + [...ranges].map(([client, r]) => `${client}:${r.from}-${r.to}`).join(';')
}

export function decodeSheetHold(rule: string): Map<number, { from: number; to: number }> | null {
  if (!rule.startsWith(SHEET_HOLD_PREFIX)) return null
  const out = new Map<number, { from: number; to: number }>()
  for (const part of rule.slice(SHEET_HOLD_PREFIX.length).split(';')) {
    const m = /^(\d+):(\d+)-(\d+)$/.exec(part)
    if (!m) return null
    out.set(Number(m[1]), { from: Number(m[2]), to: Number(m[3]) })
  }
  return out
}

export function sheetRules(limits: SheetLimits = SHEET_LIMITS): ContentRules {
  return {
    check({ decoded, doc, source, actor }: CheckInput): RulesVerdict {
      const scan = scanSheetUpdate(decoded as never, doc, { source, actor })
      if (scan.reject !== null) return { verdict: 'reject', rule: scan.reject }
      const probeCheck = (probe: Y.Doc) => sheetProbeCheck(probe, scan, limits)
      if (scan.unresolved.size === 0) return { verdict: 'accept', probeCheck }
      if (scan.unresolved.size > MAX_UNRESOLVED_CLIENTS) return { verdict: 'reject', rule: 'sheet.unresolved-too-wide' }
      return { verdict: 'hold', rule: encodeSheetHold(scan.unresolved), probeCheck }
    },

    afterApply({ update, doc, held }: AfterApplyInput): AfterApplyResult | undefined {
      const holds = held.length > 0 ? afterApplyHolds(doc, held, limits) : null
      if (holds?.undo) return { updates: [holds.undo], resolved: holds.resolved }
      // 打ち消しがある回は片づけない（ボードの T3a-2b のレビュー3回目と同じ: 打ち消しを当てる入れ子の回が、当てた後の状態で片づける）。
      const touched = touchedOf(doc, update)
      for (const r of holds?.landed ?? []) touchedOf(doc, null, r, touched)
      const cleanup = sheetCleanupUpdate(doc, touched)
      if (!holds && !cleanup) return undefined
      return {
        updates: cleanup ? [cleanup] : [],
        resolved: holds?.resolved ?? [],
        ...(cleanup ? { tidy: true } : {}),
      }
    },
  }
}

interface HoldsOutcome {
  resolved: number[]
  undo: Uint8Array | null
  landed: ClockRange[]
}

/** 保留の確かめ（ボードの afterApplyHolds と同じ形。場所は、当たった後の文書の型からたどる）。 */
function afterApplyHolds(doc: Y.Doc, held: AfterApplyInput['held'], limits: SheetLimits): HoldsOutcome | null {
  const resolved: number[] = []
  const bad: ClockRange[] = []
  const landedRanges: ClockRange[] = []
  const grows: SheetScan['grows'] = {
    cells: false,
    formats: false,
    styles: false,
    marks: false,
    sheets: false,
    axes: new Set<string>(),
  }
  const cache = new Map<unknown, Role>()
  for (const hold of held) {
    const ranges = decodeSheetHold(hold.rule)
    if (!ranges) {
      resolved.push(hold.seq)
      continue
    }
    if (![...ranges].every(([client, range]) => landed(doc, client, range))) continue
    // 保留の項目は、送った人を覚えている（`by`）。印の `user` は、その人と照らす。部屋の更新の保留は 'room'。
    const ctx =
      hold.by === 'room' || hold.by === undefined
        ? { source: 'room' as const }
        : { source: 'person' as const, actor: hold.by }
    for (const [client, range] of ranges) {
      landedRanges.push({ client, ...range })
      for (const { item, part } of heldItems(doc, client, range)) {
        const parent = item.parent as unknown
        if (!(parent instanceof Y.AbstractType)) continue
        const place = { role: docTypeRole(doc, parent, cache), key: item.parentSub }
        const role = place.role
        if (role.t === 'kv') grows[role.which] = true
        if (role.t === 'marks') grows.marks = true
        if (role.t === 'sheets') grows.sheets = true
        if (role.t === 'axis') grows.axes.add(`${role.sheet}/${role.axis}`)
        if (item.content instanceof Y.ContentAny) {
          for (const { clock, value } of valuesInRange(item, range)) {
            let rule = checkPlaced(item.content, place, ctx, [value])
            if (rule === null && role.t === 'kv' && role.which === 'cells') {
              const rec = (value as { val?: { f?: unknown } }).val
              if (rec && typeof rec === 'object' && 'f' in rec && !refsExist(doc, role.sheet, rec as never))
                rule = 'sheet.ref-missing'
            }
            if (rule === null && role.t === 'widths' && place.key !== null && !colExists(doc, role.sheet, place.key))
              rule = 'sheet.width-col-missing'
            if (rule !== null) bad.push({ client, from: clock, to: clock })
          }
        } else if (checkPlaced(item.content, place, ctx) !== null) bad.push(part)
      }
    }
    resolved.push(hold.seq)
  }
  if (resolved.length === 0) return null
  // 保留の項目が当たって上限を越えた: 当たった範囲の、配列とマップの生きた値を消す（数えずに入った分だけ）。
  if (bad.length === 0 && landedRanges.length > 0 && limitBreach(doc, grows, limits) !== null) {
    for (const r of landedRanges)
      for (const { item, part } of heldItems(doc, r.client, r)) {
        if (item.content instanceof Y.ContentAny) bad.push(part)
      }
  }
  return { resolved, undo: takeBackUpdate(doc, bad), landed: landedRanges }
}

export const sheetContentRules: ContentRules = sheetRules()
