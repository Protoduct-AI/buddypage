// 「軽くする」（世代替え。TC-2。SPEC v07 6.5、v06 R14、v08 5章の TC-2）の、種類ごとの所と、部屋に共通の小さな道具。
//
// 部屋（room.ts）がすること（共通）:
//   1. 入れ替えの前に版を1つ写す（まだ版になっていない変更があるときだけ）。
//   2. 今の文書から、種類ごとに「今の中身だけ」を写した新しい文書の更新を作る（ここの `compactedUpdate`）。写した後の中身が、
//      今の中身と同じことを確かめる（違えば、何も変えずにやめる）。
//   3. 1つの取引で、記録（y_log）を新しい文書1つに置き換え、世代の番号を 1 進め、前の世代の状態ベクトルを残す。
//      改訂番号・単位ごとの番号（block_ver・kv）・冪等の印は、そのまま残す（持ち越し）。
//   4. 部屋の「立て直し」の道（`#resetting` と、答えの後に落とす）で、つながっている画面を 4409 で閉じ、保存から開き直す。
//
// 種類ごとの「何を写すか」は、複製を始める時の関数と同じ（同じ ID・今の値だけ・サーバー用のクライアント番号で書き直す）:
//   ボード  生きた要素だけ（消した印・決まりに合わない値・上書きで消えた古い値を持ってこない）。
//   シート  今の値・数の形・書式・列の幅・並び（消した値の記録、消したシート・行・列を持ってこない。生きた式が指す消した行・列だけ
//           ID と消した印を残す）。計算できない式の印は、今の式と合うものだけ。
//   スライド 生きたスライドの、中身のある欄だけ（消したスライドの印と、空の欄の根を持ってこない＝空の根の掃除）。
// 文書は対象外（v08 の TC-2。構造の増え方が違う）。ページも対象外（ソースの文字1つ。複製の始まりで足りる）。

import type { ArtifactKind } from '@app/shared'
import * as Y from 'yjs'
import { boardFreshStartUpdate, readBoardState } from '../board/content'
import { readSheetState, sheetFreshStartUpdate } from '../sheet/content'
import { readSlidesState, slidesFreshStartUpdate } from '../slides/content'
import { b64urlDecode, b64urlEncode } from '../lib/hmac'
import { countStructs } from './structs'

/** 軽くできる種類。 */
export const COMPACT_KINDS = ['board', 'sheet', 'slides'] as const
export type CompactKind = (typeof COMPACT_KINDS)[number]
export const isCompactKind = (kind: ArtifactKind | null): kind is CompactKind =>
  kind !== null && (COMPACT_KINDS as readonly string[]).includes(kind)

/** 世代の番号の鍵（部屋の保存の kv）。無ければ 0。 */
export const KV_GENERATION = 'generation'
/** 前の世代の、入れ替えた時の状態ベクトル（`{ from, sv }`。sv は base64url）。どこまで受け取っていたかを、古い画面に答える。 */
export const KV_GENERATION_SV = 'generation:sv'
/** 最後に軽くした記録（`CompactRecord` の JSON）。 */
export const KV_COMPACT_LAST = 'compact:last'
/** 自動で軽くするアラームの時刻（ミリ秒）。 */
export const KV_COMPACT_WAKE = 'alarm:compact'
/** 自動で軽くしたいと決めた時刻（人が打ち続けていても、ここから長く待たない）。 */
export const KV_COMPACT_DUE = 'compact:due-since'
/** 写した中身が合わずに、やめた時刻（しばらく自動ではやり直さない）。 */
export const KV_COMPACT_FAILED = 'compact:failed-at'

export interface CompactRecord {
  generation: number
  at: number
  by: 'person' | 'auto'
  structsBefore: number
  structsAfter: number
  rev: number
  /** 入れ替えの前に写した版（写す変更が無かったときは、今の最新の版）。分からなければ null。 */
  versionNo: number | null
}

export type CompactBuild =
  | { ok: true; update: Uint8Array; structsAfter: number }
  /** `empty`: 中身が無い（写すものが無い）。`mismatch`: 写した中身が今と違う（何も変えない）。 */
  | { ok: false; reason: 'empty' | 'mismatch' }

/**
 * 今の文書から、今の中身だけを写した新しい文書の更新を作り、中身が同じことを確かめる（読む口と同じ読み方で比べる。番号は除く）。
 */
export function compactedUpdate(kind: CompactKind, doc: Y.Doc): CompactBuild {
  const state = Y.encodeStateAsUpdate(doc)
  const update =
    kind === 'board'
      ? boardFreshStartUpdate(state)
      : kind === 'sheet'
        ? sheetFreshStartUpdate(state)
        : slidesFreshStartUpdate(state)
  if (update === null) return { ok: false, reason: 'empty' }
  const fresh = new Y.Doc()
  try {
    Y.applyUpdate(fresh, update)
    if (fresh.store.pendingStructs !== null || fresh.store.pendingDs !== null) return { ok: false, reason: 'mismatch' }
    if (contentKey(kind, fresh) !== contentKey(kind, doc)) return { ok: false, reason: 'mismatch' }
    return { ok: true, update, structsAfter: countStructs(fresh) }
  } finally {
    fresh.destroy()
  }
}

/** 中身を比べるための形（読む口の答えから、番号と「消した数」を除いたもの）。 */
export function contentKey(kind: CompactKind, doc: Y.Doc): string {
  const none = () => null
  if (kind === 'board') return JSON.stringify(readBoardState(doc, none).elements)
  if (kind === 'sheet') {
    const s = readSheetState(doc, none)
    return JSON.stringify({
      timezone: s.timezone,
      sheets: s.sheets.map(({ rowsRev: _r, colsRev: _c, ...rest }) => rest),
      book: s.book,
      marks: s.marks.filter((m) => m.current).map(({ cell, mark, by }) => ({ cell, mark, by })),
      shownFormulas: s.shownFormulas,
      looks: s.looks,
    })
  }
  const s = readSlidesState(doc, none)
  // HTML のスライドのソース・テーマ・共通の CSS も照らす（TG-2）。発表者ノートも照らす（TQ-10）。
  return JSON.stringify({
    slides: s.slides.map(({ rev: _rev, slots, notes, ...rest }) => ({
      ...rest,
      slots: slots.map(({ rev: _slotRev, ...slot }) => slot),
      notes: notes.nodes,
    })),
    theme: s.theme,
    css: s.css,
  })
}

/** 状態ベクトルを kv に置ける文字にする。 */
export function encodeSv(doc: Y.Doc): string {
  const sv = Y.encodeStateVector(doc)
  return b64urlEncode(sv.buffer.slice(sv.byteOffset, sv.byteOffset + sv.byteLength) as ArrayBuffer)
}

/** 前の世代の状態ベクトルから、クライアント番号 `client` の時刻を読む（読めなければ null）。 */
export function receivedOf(raw: string | null, from: number, client: number): number | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as { from?: unknown; sv?: unknown }
    if (parsed.from !== from || typeof parsed.sv !== 'string') return null
    const sv = Y.decodeStateVector(b64urlDecode(parsed.sv))
    return sv.get(client) ?? 0
  } catch {
    return null
  }
}
