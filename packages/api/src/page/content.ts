// ページの中身を、部屋の文書・版の写しから読む所と、部屋が作る更新（TP-2。SPEC v07 4.1・4.3、3章「改訂番号」「版・復元」）。
//
//   readPage              形とソース（`format` が無ければ `html`）。部屋の文書の根を作り替えない（`getText` を呼ばない）。
//   readPageState         部屋の読むだけの口（`GET /internal/read`）の中身: 形、ソース、ソースの UTF-8 のバイト数、改訂番号。
//   PageRevWatch          更新を当てる間に、ソースと形のどちらが変わったかを拾う（改訂番号を書くため）。
//   pageRestoreUpdate     版への復元の更新（文書と同じ `revertUpdate`。ソースも形も、版のとおりに戻る）。
//   pageFreshStartUpdate  複製したばかりの写しを、今のソースと形だけから始める更新（消した文字の跡を引き継がない）。
//
// 改訂番号（3章「単位ごとの最後の番号」。ページの単位はソース全体）: 部屋の保存の kv に、ソースか形が変わった最後の番号
// （`KV_PAGE_REV`）と、ソースだけ（`KV_PAGE_SOURCE_REV`）・形だけ（`KV_PAGE_FORMAT_REV`）を置く。道具（TP-3）の `rewrite`・
// `set_format` は `rev`（ページ全体）に結びつける。

import {
  isPageFormat,
  PAGE_DEFAULT_FORMAT,
  PAGE_FORMAT_FIELD,
  PAGE_META_KEY,
  PAGE_SOURCE_KEY,
  type PageFormat,
} from '@app/shared'
import * as Y from 'yjs'
import { revertUpdate } from '../room/snapshot'

export const KV_PAGE_REV = 'page.rev'
export const KV_PAGE_SOURCE_REV = 'page.rev.source'
export const KV_PAGE_FORMAT_REV = 'page.rev.format'

const REF_STRING = 4

export interface PageContent {
  format: PageFormat
  source: string
}

/** 根の型（作り替えない）。 */
const root = (doc: Y.Doc, name: string): Y.AbstractType<unknown> | null =>
  (doc.share.get(name) as Y.AbstractType<unknown> | undefined) ?? null

/** ソースの文字（消していない文字の項目だけを、並びの順に）。 */
export function readSource(doc: Y.Doc): string {
  const r = root(doc, PAGE_SOURCE_KEY)
  if (!r) return ''
  const parts: string[] = []
  for (let n = r._start; n !== null; n = n.right) {
    if (!n.deleted && n.content.getRef() === REF_STRING) parts.push((n.content as unknown as { str: string }).str)
  }
  return parts.join('')
}

/** 形。無い・読めない値なら `html`（部屋の検査が読めない値を入れさせないので、ふつうは4つのどれか）。 */
export function readFormat(doc: Y.Doc): PageFormat {
  const r = root(doc, PAGE_META_KEY)
  const item = r?._map.get(PAGE_FORMAT_FIELD)
  if (!item || item.deleted) return PAGE_DEFAULT_FORMAT
  const value = item.content.getContent().at(-1)
  return isPageFormat(value) ? value : PAGE_DEFAULT_FORMAT
}

export function readPage(doc: Y.Doc): PageContent {
  return { format: readFormat(doc), source: readSource(doc) }
}

export interface PageState extends PageContent {
  /** ソースの UTF-8 のバイト数（上限は `PAGE_LIMITS.sourceBytes`）。 */
  sourceBytes: number
  /** ソースか形が変わった、最後の改訂番号（まだなら 0）。 */
  pageRev: number
  sourceRev: number
  formatRev: number
}

export function readPageState(doc: Y.Doc, revOf: (key: string) => number | null): PageState {
  const content = readPage(doc)
  return {
    ...content,
    sourceBytes: new TextEncoder().encode(content.source).length,
    pageRev: revOf(KV_PAGE_REV) ?? 0,
    sourceRev: revOf(KV_PAGE_SOURCE_REV) ?? 0,
    formatRev: revOf(KV_PAGE_FORMAT_REV) ?? 0,
  }
}

/** 更新を当てる間に、ソースと形のどちらの根が変わったかを拾う。`stop` を必ず呼ぶ。 */
export class PageRevWatch {
  source = false
  format = false
  readonly #doc: Y.Doc
  readonly #onTx = (tr: Y.Transaction) => {
    for (const [type, keys] of tr.changed) {
      if (type._item !== null) continue
      const src = root(this.#doc, PAGE_SOURCE_KEY)
      const meta = root(this.#doc, PAGE_META_KEY)
      if (type === src) this.source = true
      else if (type === meta && keys.has(PAGE_FORMAT_FIELD)) this.format = true
    }
  }

  constructor(doc: Y.Doc) {
    this.#doc = doc
    doc.on('afterTransaction', this.#onTx)
  }

  get changed(): boolean {
    return this.source || this.format
  }

  stop(): void {
    this.#doc.off('afterTransaction', this.#onTx)
  }
}

/**
 * ページを、古い版（Yjs の状態）の中身に戻す更新を作る。戻すものが無ければ null。`current` は読むだけ。
 * 文書と同じ `revertUpdate`（版の後の変更を全部取り消す）。ソースの文字も、形の値も、版のとおりに戻る（版に形が無ければ、形の
 * 値は消え、`html` として読む）。
 */
export function pageRestoreUpdate(current: Y.Doc, old: Uint8Array): Uint8Array | null {
  return revertUpdate(current, old)
}

/**
 * 複製したばかりの写しを始める更新（ボード・スライドと同じ考え。R14）: 今のソースと形だけを書く（消した文字の跡を引き継がない）。
 * ソースが空で、形も書いていなければ null（空のまま始める）。
 */
export function pageFreshStartUpdate(bytes: Uint8Array): Uint8Array | null {
  const version = new Y.Doc()
  const fresh = new Y.Doc()
  try {
    Y.applyUpdate(version, bytes)
    const { source } = readPage(version)
    const meta = root(version, PAGE_META_KEY)
    const hasFormat = !!meta?._map.get(PAGE_FORMAT_FIELD) && !meta._map.get(PAGE_FORMAT_FIELD)?.deleted
    if (source === '' && !hasFormat) return null
    fresh.transact(() => {
      if (source !== '') fresh.getText(PAGE_SOURCE_KEY).insert(0, source)
      if (hasFormat) fresh.getMap(PAGE_META_KEY).set(PAGE_FORMAT_FIELD, readFormat(version))
    })
    return Y.encodeStateAsUpdate(fresh)
  } finally {
    version.destroy()
    fresh.destroy()
  }
}
