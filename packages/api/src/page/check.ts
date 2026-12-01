// ページの部屋の検査（room/validate.ts の `ContentRules`。TP-2。SPEC v07 4.1・4.3）。
//
// 持ち方（`@app/shared` の page.ts）: 根 `source`（素の文字の Y.Text）と、根 `page`（Y.Map。キーは `format` だけ、値は4つの形の
// 文字の1つ）。それ以外は何も持たない。
//
// 検査は2段:
//   (1) 当てる前（`prechecks`）: 更新の中の項目を1つずつ見る。中身の種類は、文字・消した印・値（`ContentAny`）だけ。名指しした
//       親は、根の `source`（キーなし）か根の `page`（キー `format`）だけ。値は、要素1つで、4つの形のどれか。入れ子の型・書式・
//       埋め込み・バイナリー・JSON・下位の文書・ほかの根・ほかのキーは、断る。
//   (2) 当てた後の写し（`pageProbeCheck`）: 親を名指ししていない項目（隣の続き）は、当ててみないと親が分からないので、当てた
//       写しで、この更新の項目の全部が、決まった場所（`source` の文字か、`page` の `format` の値）に入ったかを見る。当たらずに
//       待ちに入った項目と消した印（部屋が知らない隣・番号の抜け）は、断る。最後に、ソースの大きさ（UTF-8 で 1 MiB）を見る。
//
// **保留（hold）は使わない。** ページの形は、当ててみれば全部決められる。部屋が知らない項目を隣にした更新は、正しい画面からは
// 来ない（画面が持つ他人の項目は、全部この部屋から配ったもの。自分の前の更新が断られたら、画面は手元を捨てる）ので、断る。
// **ソースの中身は無害にしない**（4.3。守りは枠）。ここで見るのは、形と大きさだけ。

import { isPageFormat, PAGE_FORMAT_FIELD, PAGE_LIMITS, PAGE_META_KEY, PAGE_SOURCE_KEY } from '@app/shared'
import * as Y from 'yjs'

export interface PageLimits {
  /** ソースの UTF-8 のバイト数の上限。 */
  sourceBytes: number
}

export const PAGE_CHECK_LIMITS: PageLimits = { sourceBytes: PAGE_LIMITS.sourceBytes }

// Yjs の中身の種類の番号（`content.getRef()`）。クラスの同一性に頼らない。
const REF_DELETED = 1
const REF_STRING = 4
const REF_ANY = 8

interface DecodedItem {
  id: { client: number; clock: number }
  length: number
  content: { getRef(): number; arr?: unknown[] }
  parent: unknown
  parentSub: unknown
  origin: unknown
  rightOrigin: unknown
}

const isItem = (struct: unknown): struct is DecodedItem =>
  typeof struct === 'object' &&
  struct !== null &&
  'content' in struct &&
  typeof (struct as DecodedItem).content?.getRef === 'function'

/** 値の中身が、正しい形1つか。 */
function isFormatValue(content: DecodedItem['content']): boolean {
  const arr = content.arr
  return Array.isArray(arr) && arr.length === 1 && isPageFormat(arr[0])
}

/** 当てる前の検査。合わなければ決まりの名前、合えば null。 */
export function prechecks(structs: readonly unknown[]): string | null {
  for (const struct of structs) {
    if (!isItem(struct)) continue
    const ref = struct.content.getRef()
    if (ref !== REF_STRING && ref !== REF_DELETED && ref !== REF_ANY) return 'page.content-type'
    const sub = struct.parentSub
    if (sub !== null && sub !== undefined && sub !== PAGE_FORMAT_FIELD) return 'page.unknown-key'
    const parent = struct.parent
    if (parent === null || parent === undefined) {
      // 隣の続き。親は当てた後に見る（`pageProbeCheck`）。隣も親も無いものは、どこにも入らない。
      if (struct.origin === null && struct.rightOrigin === null) return 'page.no-parent'
      continue
    }
    if (typeof parent !== 'string') return 'page.nested-parent'
    if (parent === PAGE_SOURCE_KEY) {
      if (sub !== null && sub !== undefined) return 'page.map-entry'
      if (ref === REF_ANY) return 'page.content-type'
    } else if (parent === PAGE_META_KEY) {
      if (sub !== PAGE_FORMAT_FIELD) return 'page.list-entry'
      if (ref === REF_STRING) return 'page.content-type'
    } else {
      return 'page.unknown-root'
    }
  }
  // 場所が合っていれば、値を見る（場所の誤りを先に名指しする）。
  for (const struct of structs) {
    if (isItem(struct) && struct.content.getRef() === REF_ANY && !isFormatValue(struct.content))
      return 'page.bad-format'
  }
  return null
}

/** 写しの中の、項目 `struct` の番号の範囲に重なる構造（当たっていない番号があれば null）。 */
function storedStructs(doc: Y.Doc, client: number, clock: number, length: number): unknown[] | null {
  if (clock + length > Y.getState(doc.store, client)) return null
  const list = doc.store.clients.get(client)
  if (!list) return null
  const out: unknown[] = []
  let i = Y.findIndexSS(list as never, clock)
  for (; i < list.length; i++) {
    const s = list[i]!
    if (s.id.clock >= clock + length) break
    out.push(s)
  }
  return out
}

/** 根の型（写しの `share` の値）。まだ無ければ null。 */
const rootOf = (doc: Y.Doc, name: string): unknown => doc.share.get(name) ?? null

/** ソースの UTF-8 のバイト数。上限を越えたと分かったところで止める。 */
export function sourceBytes(doc: Y.Doc, stopAt = Number.POSITIVE_INFINITY): number {
  const root = doc.share.get(PAGE_SOURCE_KEY) as Y.AbstractType<unknown> | undefined
  if (!root) return 0
  let bytes = 0
  const enc = new TextEncoder()
  for (let n = root._start; n !== null; n = n.right) {
    if (n.deleted || n.content.getRef() !== REF_STRING) continue
    bytes += enc.encode((n.content as unknown as { str: string }).str).length
    if (bytes > stopAt) return bytes
  }
  return bytes
}

/** 当てた後の写しで確かめる（`ProbeCheck`）。 */
export function pageProbeCheck(probe: Y.Doc, structs: readonly unknown[], limits: PageLimits): string | null {
  // 当たらずに待ちに入ったもの（部屋が知らない隣、番号の抜け、知らない項目を消す印）。
  if (probe.store.pendingStructs !== null || probe.store.pendingDs !== null) return 'page.unresolved'
  const source = rootOf(probe, PAGE_SOURCE_KEY)
  const meta = rootOf(probe, PAGE_META_KEY)
  for (const struct of structs) {
    if (!isItem(struct)) continue
    const stored = storedStructs(probe, struct.id.client, struct.id.clock, struct.length)
    if (stored === null) return 'page.unresolved'
    for (const s of stored) {
      // 親が消えた型の中に入った項目は、GC になる（ページには入れ子の型が無いので、ふつうは起きない。中身を持たない）。
      if (!(s instanceof Y.Item)) continue
      const ref = s.content.getRef()
      if (s.parent !== null && s.parent === source) {
        if (s.parentSub !== null) return 'page.map-entry'
        if (ref !== REF_STRING && ref !== REF_DELETED) return 'page.content-type'
      } else if (s.parent !== null && s.parent === meta) {
        if (s.parentSub !== PAGE_FORMAT_FIELD) return s.parentSub === null ? 'page.list-entry' : 'page.unknown-key'
        if (ref !== REF_ANY && ref !== REF_DELETED) return 'page.content-type'
      } else {
        return 'page.wrong-place'
      }
    }
  }
  const root = source as Y.AbstractType<unknown> | null
  // 文字の数（UTF-16）の3倍が上限の内なら、数えなくてよい。
  if (root && root._length * 3 > limits.sourceBytes && sourceBytes(probe, limits.sourceBytes) > limits.sourceBytes)
    return 'page.too-large'
  return null
}
