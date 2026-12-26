// エディターの形の文書への更新を、当てる前に、項目（Yjs の Item）1つずつ確かめる（T2a-2。SPEC v04 6.2「中身の検査」
// 「検査の結果は3通り」、v05 3章 T2a-2、6章「文書の中身」）。
//
// **何を見るか**: 更新の中の項目ごとに、(1) どこに入るか（親と、属性の名前）を、Yjs が当てるときと同じ決め方で求め、
// (2) その場所に、その中身を置いてよいかを、エディターと同じ決まり（`@app/editor` の check.ts）で答える。
//   - 親と名前: 運んでいればそれ。運んでいなければ、左の隣（origin）、無ければ右の隣（rightOrigin）と同じ（Yjs の
//     Item.getMissing と同じ。隣か親が片づけられた物＝GC なら、その項目も片づけられる）。隣は、同じ更新の中から先に
//     探し、無ければ部屋の文書から探す。試作B の safety.ts（レビュー2回目の指摘 4 のすり抜けを塞いだ形）を広げた。
//   - 中身の種類: 文字・書式・入れ子の型・ふつうの値・消した印だけ。古い形の値（JSON）・バイナリー・埋め込み・下位の
//     文書は、どこでも断る。
//   - 場所の決まり: 根はタブの本文（`body:<タブ>`）だけ（人は、今あるタブだけ。タブの一覧 `tabs` は部屋だけが書く）。
//     本文の直下と、各節の子は、その親に置ける種類だけ（並びと数は見ない）。文字は、文字を持てる節の中だけ。属性は、
//     その種類の節が持つ名前と値だけ。書式は、決まりにある書式と、安全なリンクだけ。入れ子の深さの上限。
//   - 消す: タブの一覧（`tabs` の項目）は、人には消させない。部屋は消せる（タブを消す・動かす・名前を変える。T2b-9）が、
//     全部は消させない（消すと、文書が段1の形に見えてしまう）。タブの数の上限（`MAX_TABS`）。
//   - 消されたタブ（項目を持つ根が残る）の本文への人の書き込みは、受ける（消すのと打つのが同時のとき。T2b-9）。
// **結果は3通り**:
//   reject  決まりに無い種類・形・危ない URL（安全でない中身）。画面は手元の文書を捨ててつなぎ直す。
//   hold    「確かめられない」: 隣・親が更新の中にも部屋にも無い（先の編集を待つ更新）。捨てさせない。保存して当て
//           （Yjs は待たせる）、当たった後に確かめる（rules.ts の afterApply）。確かめられない項目の番号の範囲を覚える。
//   accept  ほか。
// 2人の同時の編集で崩れうるもの（「項目の最初は段落」など、並びと数の決まり、一緒に使えない書式の重なり）は、
// 断る理由にしない（正しい人の文書を捨てさせない）。描くとき（公開リンク・画面）に決まりで読む。

import {
  MAX_DEPTH,
  MAX_TABS,
  allowedChildren,
  allowsText,
  checkAttribute,
  checkMark,
  isMarkType,
  isNodeType,
  markBase,
} from '@app/editor'
import { DOC_TEXT_FIELD } from '@app/shared'
import * as Y from 'yjs'
import { type ClockRange, type HeldRange, heldItems, landed, valuesInRange } from '../../room/held-rollback'
import { BODY_ROOT_PREFIX, TABS_ROOT } from '../read/form'

/** だれの更新か（room/validate.ts の UpdateSource と同じ）。 */
export type ItemSource = 'person' | 'room'

// Yjs の中身の種類の番号（`content.getRef()`）。
const REF = { deleted: 1, json: 2, binary: 3, string: 4, embed: 5, format: 6, type: 7, any: 8, doc: 9 } as const

const TAB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** 項目が入る親。 */
type Parent =
  | { kind: 'root'; name: string }
  | { kind: 'type'; type: Y.AbstractType<unknown>; depth: number | null; known: boolean }

type Place = { parent: Parent; key: string | null } | 'gc' | 'unknown'

export type ItemVerdict = { ok: true } | { ok: false; rule: string }

/**
 * ほかの種類が、文書の決まりを**変えずに**呼ぶための口（TL-2。SPEC v07 3b 章 V6「呼ぶための口が要るなら、口を足すだけ」）。
 * 渡さなければ、今までどおり（文書）。スライドは、欄＝文書のタブなので、この検査をそのまま欄に掛け、下の3つだけを差し替える。
 */
export interface DocScanPort {
  /**
   * そのタブの本文の根に書けるか。渡せば、タブの一覧（`tabs`）の代わりに、これで決める（人の更新にも、部屋の更新にも）。
   * スライドは、タブの一覧を持たず、タブの ID の形（`<スライドの ID>-<欄>`）で決める。
   */
  tabAllowed?: (tabId: string) => boolean
  /** タブの一覧 `tabs` を使わない種類: 一覧の根とその値を、部屋にも書かせない。 */
  noTabsList?: boolean
  /**
   * 文書の決まりの外の根を、呼ぶ側の検査に任せる（スライドのマップ `slides`、HTML のスライドの根 `html:<ID>`・`deck`・
   * `deck:css`。TG-2）。`owns` が真の根の直下に入る項目（場所が分かったもの）は、文書の決まりでは見ず、`check` を呼ぶ。
   * `item` は、当てる前は更新の中の項目、保留の確かめでは文書の中の項目。
   */
  foreign?: {
    owns: (root: string) => boolean
    /**
     * `content` は見る中身。当てる前は項目の中身そのもの。保留の確かめでは、まとめられた項目の、範囲の中の値1つずつ
     * （TF-1。範囲の外の受けた値で判定しない）。
     */
    check: (item: Y.Item, key: string | null, content: Y.Item['content'], root: string) => string | null
  }
}

export interface ScanResult {
  /** 断る決まりの名前（最初に当たったもの）。無ければ null。 */
  reject: string | null
  /** 確かめられない項目の番号の範囲（利用者ごと。始まりと終わり、両端を含む）。 */
  unresolved: Map<number, { from: number; to: number }>
}

const fail = (rule: string): ItemVerdict => ({ ok: false, rule })
const OK: ItemVerdict = { ok: true }

/** 型の分類（クラスの順に注意: XmlElement は XmlFragment を、XmlText は Text を、XmlHook は Map を継ぐ）。 */
function classOf(type: unknown): 'element' | 'xmltext' | 'fragment' | 'hook' | 'map' | 'array' | 'text' | 'other' {
  if (type instanceof Y.XmlElement) return 'element'
  if (type instanceof Y.XmlText) return 'xmltext'
  if (type instanceof Y.XmlHook) return 'hook'
  if (type instanceof Y.XmlFragment) return 'fragment'
  if (type instanceof Y.Map) return 'map'
  if (type instanceof Y.Array) return 'array'
  if (type instanceof Y.Text) return 'text'
  return 'other'
}

/** 部屋の文書の根の名前（型 → 名前）。 */
function rootNames(doc: Y.Doc): Map<unknown, string> {
  const out = new Map<unknown, string>()
  for (const [name, type] of doc.share) out.set(type, name)
  return out
}

/** 文書にある項目（無い・まだ届いていない番号なら null）。 */
function docStruct(doc: Y.Doc, id: Y.ID): Y.Item | Y.GC | null {
  if (id.clock >= Y.getState(doc.store, id.client)) return null
  try {
    return Y.getItem(doc.store, id) as unknown as Y.Item | Y.GC
  } catch {
    return null
  }
}

/** 部屋の文書の中の型を、親として表す。 */
function docParent(type: Y.AbstractType<unknown>, roots: Map<unknown, string>): Parent {
  if (type._item === null) {
    const name = roots.get(type)
    return name === undefined ? { kind: 'root', name: '\u0000unknown' } : { kind: 'root', name }
  }
  return { kind: 'type', type, depth: null, known: true }
}

/** タブの本文の根の名前か。 */
const isBodyRoot = (name: string) =>
  name.startsWith(BODY_ROOT_PREFIX) && TAB_ID_RE.test(name.slice(BODY_ROOT_PREFIX.length))

/** 今の文書のタブの ID（読むだけ。根を作らない）。 */
function currentTabIds(doc: Y.Doc): Set<string> {
  const out = new Set<string>()
  const tabs = doc.share.get(TABS_ROOT)
  if (!tabs) return out
  for (let n = tabs._start; n !== null; n = n.right) {
    if (n.deleted || !(n.content instanceof Y.ContentType)) continue
    const map = n.content.type as Y.Map<unknown>
    const id = map._map.get('id')
    if (!id || id.deleted || !(id.content instanceof Y.ContentAny)) continue
    const value = id.content.arr[id.content.arr.length - 1]
    if (typeof value === 'string') out.add(value)
  }
  return out
}

/**
 * 前にあった（消された）タブの本文の根か（T2b-9）: 今の一覧に無いが、部屋の文書に、項目を持つ根として残っている。
 * タブを消すのと同時に、そのタブに打っていた人の更新は、断らずに受ける（見えない本文に入るだけ。部屋を止めない）。
 * 項目の無い根（読むときに作られただけ）は、前のタブとみなさない。
 */
function isFormerTab(doc: Y.Doc, tabId: string): boolean {
  const root = doc.share.get(`${BODY_ROOT_PREFIX}${tabId}`)
  return root !== undefined && root._start !== null
}

/** 一覧のいちばん上の項目（タブ）のうち、更新の消す印が当たらないものの数。 */
function tabsLeft(doc: Y.Doc, ds: { clients: Map<number, { clock: number; len: number }[]> }): number {
  const tabs = doc.share.get(TABS_ROOT)
  if (!tabs) return 0
  let n = 0
  for (let it = tabs._start; it !== null; it = it.right) {
    if (it.deleted || !(it.content instanceof Y.ContentType)) continue
    const hit = (ds.clients.get(it.id.client) ?? []).some(
      (r) => r.clock <= it.id.clock && it.id.clock < r.clock + r.len,
    )
    if (!hit) n++
  }
  return n
}

/** タブの一覧の項目（一覧の要素と、各タブの値）の番号。消させないため。 */
function tabItemIds(doc: Y.Doc): Y.ID[] {
  const out: Y.ID[] = []
  const tabs = doc.share.get(TABS_ROOT)
  if (!tabs) return out
  for (let n = tabs._start; n !== null; n = n.right) {
    if (n.deleted) continue
    out.push(n.id)
    if (n.content instanceof Y.ContentType) {
      for (const entry of (n.content.type as Y.Map<unknown>)._map.values()) if (!entry.deleted) out.push(entry.id)
    }
  }
  return out
}

/** 消す印（更新の delete set）が、まだ消えていないタブの一覧の項目に当たるか。 */
function deletesTabs(doc: Y.Doc, ds: { clients: Map<number, { clock: number; len: number }[]> }): boolean {
  for (const id of tabItemIds(doc)) {
    for (const r of ds.clients.get(id.client) ?? []) {
      if (r.clock <= id.clock && id.clock < r.clock + r.len) return true
    }
  }
  return false
}

/**
 * 1つの項目の中身を、その場所で確かめる。`place` は求めた場所（gc・unknown は呼ぶ前に片づける）。
 * 当てる前（更新の中の項目）にも、当たった後（保留の項目。部屋の文書の項目）にも使う。
 */
export function checkPlacedItem(
  content: Y.Item['content'],
  place: { parent: Parent; key: string | null },
  ctx: {
    source: ItemSource
    tabIds: ReadonlySet<string>
    /** 消されたタブの本文の根か（T2b-9）。無ければ、前のタブを認めない。 */
    formerTab?: (tabId: string) => boolean
    depthOf: (p: Parent) => number
    port?: DocScanPort
    item?: Y.Item
  },
): ItemVerdict {
  const ref = content.getRef()
  if (ref === REF.json || ref === REF.binary || ref === REF.embed || ref === REF.doc) return fail('doc.content-type')
  const { parent, key } = place
  // タブの一覧（根 `tabs` と、タブのマップ）には、人は消した印の中身の項目も置けない（TC-9）。マップのキーに置く項目は、
  // 中身の種類によらず、Yjs が当てる時にそのキーの今の値（左）を消し、この消し方は更新の消す印に載らない（TS-2 のシートの
  // 決め 11 と同じ）。タブの `id` が消えると、本文の根を指せず、文書が全員に空に見える。
  if (
    ref === REF.deleted &&
    ctx.source !== 'room' &&
    ((parent.kind === 'root' && parent.name === TABS_ROOT) ||
      (parent.kind === 'type' && classOf(parent.type) === 'map'))
  )
    return fail('doc.tabs-room-only')
  // ほかの所の消した印は害が無い（文字・節の並びの項目は、左を消さない。節の属性は、人が消す印で消せるもの）。
  if (ref === REF.deleted) return OK

  if (parent.kind === 'root') {
    const name = parent.name
    if (ctx.port?.foreign?.owns(name)) {
      if (!ctx.item) return fail('doc.unknown-root')
      const rule = ctx.port.foreign.check(ctx.item, key, content, name)
      return rule === null ? OK : fail(rule)
    }
    if (name === TABS_ROOT) {
      if (ctx.port?.noTabsList) return fail('doc.tabs-room-only')
      if (ctx.source !== 'room') return fail('doc.tabs-room-only')
      if (key !== null || ref !== REF.type || classOf((content as Y.ContentType).type) !== 'map')
        return fail('doc.tabs-shape')
      return OK
    }
    if (name === DOC_TEXT_FIELD) return fail('doc.legacy-root')
    if (!isBodyRoot(name)) return fail('doc.unknown-root')
    if (ctx.port?.tabAllowed) {
      if (!ctx.port.tabAllowed(name.slice(BODY_ROOT_PREFIX.length))) return fail('doc.unknown-tab')
    } else if (ctx.source !== 'room') {
      const id = name.slice(BODY_ROOT_PREFIX.length)
      if (!ctx.tabIds.has(id) && !ctx.formerTab?.(id)) return fail('doc.unknown-tab')
    }
    if (key !== null) return fail('doc.bad-attribute')
    return childOf(null, content, ref, ctx.depthOf(parent) + 1)
  }

  const cls = classOf(parent.type)
  if (cls === 'map') {
    // タブの値（部屋だけが書く）。
    if (ctx.port?.noTabsList) return fail('doc.tabs-room-only')
    if (ctx.source !== 'room') return fail('doc.tabs-room-only')
    if (key !== 'id' && key !== 'title') return fail('doc.tabs-shape')
    if (ref !== REF.any) return fail('doc.tabs-shape')
    const values = (content as Y.ContentAny).arr
    const ok = values.every((v) => typeof v === 'string' && (key === 'id' ? TAB_ID_RE.test(v) : v.length <= 200))
    return ok ? OK : fail('doc.tabs-shape')
  }
  if (cls === 'element') {
    const nodeName = (parent.type as Y.XmlElement).nodeName
    if (!isNodeType(nodeName)) return fail('doc.unknown-node')
    if (key !== null) {
      if (ref !== REF.any) return fail('doc.bad-attribute')
      for (const value of (content as Y.ContentAny).arr) {
        const problem = checkAttribute(nodeName, key, value)
        if (problem) return fail(problem.reason === 'unsafe_url' ? 'doc.unsafe-url' : 'doc.bad-attribute')
      }
      return OK
    }
    return childOf(nodeName, content, ref, ctx.depthOf(parent) + 1)
  }
  if (cls === 'xmltext') {
    if (key !== null) return fail('doc.bad-attribute')
    if (ref === REF.string) return OK
    if (ref !== REF.format) return fail('doc.content-type')
    const format = content as Y.ContentFormat
    if (!isMarkType(format.key)) return fail('doc.unknown-mark')
    if (format.value === null || format.value === undefined) return OK // 書式の終わりの印
    if (typeof format.value !== 'object' || Array.isArray(format.value)) return fail('doc.bad-mark')
    const problem = checkMark(markBase(format.key), format.value as Record<string, unknown>)
    if (problem) return fail(problem.reason === 'unsafe_url' ? 'doc.unsafe-url' : 'doc.bad-mark')
    return OK
  }
  // 文字の欄（段1の形）、配列、下位の断片、フックの中には、何も置かせない。
  return fail('doc.unknown-parent')
}

/** 親（null は本文の直下）の子として置く中身。 */
function childOf(parentNode: string | null, content: Y.Item['content'], ref: number, depth: number): ItemVerdict {
  if (ref !== REF.type) return fail('doc.content-type')
  const type = (content as Y.ContentType).type
  const cls = classOf(type)
  if (cls === 'xmltext') return allowsText(parentNode) ? OK : fail('doc.misplaced-node')
  if (cls !== 'element') return fail('doc.content-type')
  const nodeName = (type as Y.XmlElement).nodeName
  if (!isNodeType(nodeName) || nodeName === 'text') return fail('doc.unknown-node')
  if (!allowedChildren(parentNode)?.has(nodeName)) return fail('doc.misplaced-node')
  if (depth > MAX_DEPTH) return fail('doc.too-deep')
  return OK
}

/**
 * 更新を、当てる前に確かめる（部屋の文書は読むだけ）。
 * 断るときは `reject` に決まりの名前。確かめられない項目があれば `unresolved` に番号の範囲。
 */
export function scanUpdate(
  decoded: { structs: unknown[]; ds: { clients: Map<number, { clock: number; len: number }[]> } },
  doc: Y.Doc,
  source: ItemSource,
  port?: DocScanPort,
): ScanResult {
  const unresolved = new Map<number, { from: number; to: number }>()
  const items: Y.Item[] = []
  for (const s of decoded.structs) if (s instanceof Y.Item) items.push(s)
  const roots = rootNames(doc)
  const tabIds = currentTabIds(doc)

  // 同じ更新の中の項目を、番号で引く（利用者ごとに、番号の順）。
  const byClient = new Map<number, Y.Item[]>()
  for (const it of items) {
    const list = byClient.get(it.id.client)
    if (list) list.push(it)
    else byClient.set(it.id.client, [it])
  }
  const inUpdate = (id: Y.ID): Y.Item | null => {
    for (const it of byClient.get(id.client) ?? []) {
      if (id.clock >= it.id.clock && id.clock < it.id.clock + it.length) return it
    }
    return null
  }

  const places = new Map<Y.Item, Place>()
  const resolving = new Set<Y.Item>()
  /** 隣が片づけられた物か。 */
  const isGcNeighbor = (id: Y.ID | null): boolean => {
    if (id === null || inUpdate(id)) return false
    return docStruct(doc, id) instanceof Y.GC
  }
  const placeOf = (it: Y.Item): Place => {
    const known = places.get(it)
    if (known) return known
    if (resolving.has(it)) return 'unknown' // 輪（正しい更新には無い）
    resolving.add(it)
    let out: Place
    const parent = it.parent as unknown
    if (isGcNeighbor(it.origin) || isGcNeighbor(it.rightOrigin)) {
      out = 'gc'
    } else if (typeof parent === 'string') {
      out = { parent: { kind: 'root', name: parent }, key: it.parentSub }
    } else if (parent instanceof Y.ID) {
      const local = inUpdate(parent)
      if (local) {
        out =
          local.content instanceof Y.ContentType
            ? { parent: { kind: 'type', type: local.content.type, depth: null, known: false }, key: it.parentSub }
            : 'gc'
      } else {
        const stored = docStruct(doc, parent)
        if (stored === null) out = 'unknown'
        else if (stored instanceof Y.GC || !(stored.content instanceof Y.ContentType)) out = 'gc'
        else out = { parent: docParent(stored.content.type, roots), key: it.parentSub }
      }
    } else {
      const neighbor = it.origin ?? it.rightOrigin
      if (neighbor === null)
        out = 'gc' // 親も隣も無い項目は、Yjs が片づける
      else {
        const local = inUpdate(neighbor)
        if (local) {
          const p = placeOf(local)
          out = p
        } else {
          const stored = docStruct(doc, neighbor)
          if (stored === null) out = 'unknown'
          else if (stored instanceof Y.GC) out = 'gc'
          else {
            const p = stored.parent as unknown
            out = p instanceof Y.AbstractType ? { parent: docParent(p, roots), key: stored.parentSub } : 'gc'
          }
        }
      }
    }
    resolving.delete(it)
    places.set(it, out)
    return out
  }

  // 親の深さ（本文の直下を 0 とした、節の入れ子の数）。
  const depthCache = new Map<unknown, number>()
  const typeOwner = new Map<unknown, Y.Item>()
  for (const it of items) if (it.content instanceof Y.ContentType) typeOwner.set(it.content.type, it)
  const depthOf = (p: Parent): number => {
    if (p.kind === 'root') return 0
    const cached = depthCache.get(p.type)
    if (cached !== undefined) return cached
    let d: number
    const owner = typeOwner.get(p.type)
    if (owner) {
      const place = placeOf(owner)
      d = typeof place === 'object' ? depthOf(place.parent) + 1 : 0
    } else {
      // 部屋の文書の型: 根までたどる。
      d = 0
      let t: Y.AbstractType<unknown> | null = p.type
      while (t && t._item !== null && d <= MAX_DEPTH + 1) {
        d++
        const up: unknown = t._item.parent
        t = up instanceof Y.AbstractType ? up : null
      }
    }
    depthCache.set(p.type, d)
    return d
  }

  const formerTab = (id: string) => isFormerTab(doc, id)
  const base = { source, tabIds, formerTab, depthOf, ...(port ? { port } : {}) }
  for (const it of items) {
    const ref = it.content.getRef()
    if (ref === REF.json || ref === REF.binary || ref === REF.embed || ref === REF.doc) {
      return { reject: 'doc.content-type', unresolved }
    }
    const place = placeOf(it)
    if (place === 'gc') continue
    if (place === 'unknown') {
      if (ref === REF.deleted) continue
      const range = unresolved.get(it.id.client)
      const end = it.id.clock + it.length - 1
      if (range) {
        range.from = Math.min(range.from, it.id.clock)
        range.to = Math.max(range.to, end)
      } else unresolved.set(it.id.client, { from: it.id.clock, to: end })
      continue
    }
    const verdict = checkPlacedItem(it.content, place, port ? { ...base, item: it } : base)
    if (!verdict.ok) return { reject: verdict.rule, unresolved }
  }
  // タブの一覧を消すのは、部屋だけ（タブを消す・動かす・名前を変える。T2b-9）。人の更新は、今までどおり断る。
  if ((source !== 'room' || port?.noTabsList) && deletesTabs(doc, decoded.ds))
    return { reject: 'doc.tabs-room-only', unresolved }
  // タブの数の上限（T2b-9）。部屋の書き込みでも、増やして上限を超えるものは断る（前から超えていた文書は、減らせる）。
  // 部屋でも、タブを全部は消させない（タブが無いと、文書が段1の形に見えてしまう）。
  if (source === 'room' && !port?.noTabsList) {
    let added = 0
    for (const it of items) {
      if (it.deleted || !(it.content instanceof Y.ContentType)) continue
      const place = placeOf(it)
      if (typeof place === 'object' && place.parent.kind === 'root' && place.parent.name === TABS_ROOT) added++
    }
    const before = tabIds.size
    const after = tabsLeft(doc, decoded.ds) + added
    if (added > 0 && after > MAX_TABS && after > before) return { reject: 'doc.too-many-tabs', unresolved }
    if (before > 0 && after === 0) return { reject: 'doc.tabs-room-only', unresolved }
  }
  return { reject: null, unresolved }
}

/**
 * 当たった後の文書で、項目（番号の範囲）を確かめる（保留の確かめ）。まだ当たっていない（文書の番号が届いていない）
 * なら null。当たっていれば、決まりに合わない項目の、**保留の範囲の中の番号**を返す（無ければ空）。Yjs がまとめた項目の、
 * 範囲の外の（もう受けた）分は返さない（TF-1。`room/held-rollback.ts`）。
 */
export function checkStoredRange(
  doc: Y.Doc,
  client: number,
  range: HeldRange,
  source: ItemSource,
  port?: DocScanPort,
): ClockRange[] | null {
  if (!landed(doc, client, range)) return null
  const roots = rootNames(doc)
  const tabIds = currentTabIds(doc)
  const depthOf = (p: Parent): number => {
    if (p.kind === 'root') return 0
    let d = 0
    let t: Y.AbstractType<unknown> | null = p.type
    while (t && t._item !== null && d <= MAX_DEPTH + 1) {
      d++
      const up: unknown = t._item.parent
      t = up instanceof Y.AbstractType ? up : null
    }
    return d
  }
  const bad: ClockRange[] = []
  for (const { item: s, part } of heldItems(doc, client, range)) {
    const parent = s.parent as unknown
    if (!(parent instanceof Y.AbstractType)) continue
    const place = { parent: docParent(parent, roots), key: s.parentSub }
    const ctx = { source, tabIds, depthOf, ...(port ? { port, item: s } : {}) }
    // ふつうの値がまとめられた項目は、範囲の中の値を1つずつ見る（悪い値だけを消す。範囲の外の受けた値で判定しない）。
    if (s.content instanceof Y.ContentAny && s.length > 1) {
      for (const { clock, value } of valuesInRange(s, range)) {
        if (!checkPlacedItem(new Y.ContentAny([value]), place, ctx).ok) bad.push({ client, from: clock, to: clock })
      }
    } else if (!checkPlacedItem(s.content, place, ctx).ok) bad.push(part)
  }
  return bad
}
