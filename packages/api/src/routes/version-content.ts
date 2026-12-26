// 前の版の中身を、読むだけの形にする（T2b-3。SPEC v06 の T2b-3、6章「前の版」、v08 の A8）。
//
// 版の経路（routes/versions.ts の `GET /api/artifacts/:id/versions/:n`）が、版の写し（Yjs の更新）を R2 から読み、
// **種類ごとの読み口**（下の `VERSION_READERS`）に渡す。読み口は、公開リンクと同じ無害な描き方の木を返す:
//   - 文書: 形（エディター・段1の素の文字）を中身で見分けて節の並びにし（doc/read/tabs.ts。段1の素の文字は、部屋が
//     形を変えるときと同じ変換で段落にする）、**タブごとに** `publicTree`（doc/read/public.ts）を通す。決まった節・書式・
//     属性だけ。危ない URL のリンクは href が付かない。ブロックの ID は出さない。
//   - Yjs の更新をそのまま渡さない（消した文字や内部の ID が残りうるため。公開リンクと同じ考え）。
//
//   - ボード・スライド・シート・ページ（TC-8。v08 の A8）: **公開リンクの読み口と同じ関数**（routes/public.ts）を通す。
//     ボードは生きた要素だけ（消した要素とサーバーの印は出さない）、スライドは生きたスライドの、型が見せている欄だけ
//     （隠れた欄の中身と、その画像は出さない）、シートは今の値だけ（セルの ID・消した値の記録・計算できない式の印の
//     指紋は出さない）、ページは形とソース（文字のまま。画面は、中身のオリジンの枠にだけ渡す）。
//
// 表に無い種類（これから作る種類）は `unsupported`（経路は 422 `version_view_unavailable`）。画面も、種類ごとの表
// （web の shell/history/views.tsx）で分ける。種類を足すときは、両方の表に1つずつ足す。

import type { PageFormat } from '@app/shared'
import type { PublicBoardElement } from '../board/content'
import { publicBoard } from '../board/content'
import type { PublicNode } from '../doc/read/public'
import { publicTree } from '../doc/read/public'
import { withVersionDoc } from '../doc/read/form'
import { readDocContent } from '../doc/read/tabs'
import { readPage } from '../page/content'
import { type PublicSheetBook, type PublicSlide, publicSheet, publicSlidesContent } from './public'
import type { Theme } from '@app/slides'

/** 版の写しの形（公開リンクの READABLE_FORMAT と同じ決め）。 */
export const VERSION_VIEW_FORMAT = /^yjs-update-v1(;|$)/

/** 文書の版の中身。 */
export interface DocVersionContent {
  type: 'doc'
  /** 写したときの形。`plain` は段1の素の文字（変換して段落にした）。 */
  form: 'plain' | 'editor'
  /** タブの並び（段1の文書は、題の無いタブ1つ）。タブの名前は人が書いた文字。 */
  tabs: { title: string; blocks: PublicNode[] }[]
  /** 読めずに飛ばしたブロックの数（画面が「出していない所がある」と知らせる）。 */
  skipped: number
}

/** ボードの版の中身（TC-8）。公開リンクと同じ形（生きた要素だけ、重なりの順）。 */
export interface BoardVersionContent {
  type: 'board'
  elements: PublicBoardElement[]
  skipped: 0
}

/** スライドの版の中身（TC-8）。公開リンクと同じ形（生きたスライドの、見えている欄だけ）。 */
export interface SlidesVersionContent {
  type: 'slides'
  slides: PublicSlide[]
  /** テーマ（既定と違うキー）と共通の CSS（TG-2）。 */
  theme: Partial<Theme>
  css: string
  skipped: 0
}

/** シートの版の中身（TC-8）。公開リンクと同じ形（今の値だけの A1 のブック）。 */
export interface SheetVersionContent {
  type: 'sheet'
  book: PublicSheetBook
  skipped: 0
}

/** ページの版の中身（TC-8）。ソースは文字のまま（画面は、中身のオリジンの枠の中でだけ動かす）。 */
export interface PageVersionContent {
  type: 'page'
  format: PageFormat
  source: string
  skipped: 0
}

/** 版の中身（種類で分ける）。 */
export type VersionContent =
  | DocVersionContent
  | BoardVersionContent
  | SlidesVersionContent
  | SheetVersionContent
  | PageVersionContent

/** 1つの種類の読み口。読めなければ例外（経路は 422 `version_unreadable`）。 */
export type VersionReader = (bytes: Uint8Array) => VersionContent

export const VERSION_READERS: Partial<Record<string, VersionReader>> = {
  doc: (bytes) =>
    withVersionDoc(bytes, (doc) => {
      const read = readDocContent(doc)
      return {
        type: 'doc',
        form: read.form,
        tabs: read.tabs.map((tab) => ({ title: tab.title, blocks: publicTree(tab.nodes, { keepPeople: true }) })),
        skipped: read.skipped,
      }
    }),
  board: (bytes) => ({ type: 'board', elements: publicBoard(bytes), skipped: 0 }),
  slides: (bytes) => ({
    type: 'slides',
    // TJ-10: 版 5 では、型のスライドの版も HTML へ移し替えて返す（公開リンクと同じ読み方）。
    ...withVersionDoc(bytes, publicSlidesContent),
    skipped: 0,
  }),
  sheet: (bytes) => ({ type: 'sheet', book: withVersionDoc(bytes, (doc) => publicSheet(doc)), skipped: 0 }),
  page: (bytes) => ({ type: 'page', ...withVersionDoc(bytes, (doc) => readPage(doc)), skipped: 0 }),
}

export type ReadVersionResult =
  | { ok: true; content: VersionContent }
  | { ok: false; reason: 'unsupported' | 'format' | 'unreadable' }

/** 版の写しを、その種類の読み口で読む。 */
export function readVersionContent(kind: string, format: string, bytes: Uint8Array): ReadVersionResult {
  const reader = Object.hasOwn(VERSION_READERS, kind) ? VERSION_READERS[kind] : undefined
  if (!reader) return { ok: false, reason: 'unsupported' }
  if (!VERSION_VIEW_FORMAT.test(format)) return { ok: false, reason: 'format' }
  try {
    return { ok: true, content: reader(bytes) }
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
}
