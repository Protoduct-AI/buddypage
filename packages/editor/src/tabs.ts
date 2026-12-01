// 文書の中のタブと、Yjs の中の持ち方:
//   doc.getMap("meta")            題など
//   doc.getArray("tabs")          タブの一覧。要素は Y.Map { id, title }。並びの順がタブの順
//   doc.get("body:<タブの id>")   タブごとの本文（Y.XmlFragment。y-tiptap と同じ形）
// タブを消すときは一覧から外す（本文の根は Yjs の決まりで消せないので、中身を空にする）。
// 試作B（doc-agent-edit/src/core/tabs.ts）から移した。
import * as Y from 'yjs'

export interface TabInfo {
  id: string
  title: string
}

export const BODY_PREFIX = 'body:'

/**
 * 受け付けるタブの ID の形（部屋の根の名前 `body:<ID>` の検査と同じ形）。外から使う口（スライドの欄＝タブ。
 * SPEC v07 3b 章 V6）。文書の決まりは変えない。
 */
export const TAB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function isTabId(v: unknown): v is string {
  return typeof v === 'string' && TAB_ID_RE.test(v)
}

export function newTabId(): string {
  return `t${crypto.randomUUID().replace(/-/g, '').slice(0, 7)}`
}

export function tabsArray(doc: Y.Doc): Y.Array<Y.Map<unknown>> {
  return doc.getArray<Y.Map<unknown>>('tabs')
}

export function listTabs(doc: Y.Doc): TabInfo[] {
  return tabsArray(doc)
    .toArray()
    .map((m) => ({ id: String(m.get('id')), title: String(m.get('title') ?? '') }))
}

export function addTab(doc: Y.Doc, title: string, id = newTabId()): string {
  const tab = new Y.Map<unknown>()
  tab.set('id', id)
  tab.set('title', title)
  tabsArray(doc).push([tab])
  return id
}

export function getTitle(doc: Y.Doc): string {
  return String(doc.getMap('meta').get('title') ?? '')
}

export function setTitle(doc: Y.Doc, title: string): void {
  doc.getMap('meta').set('title', title)
}

/** タブ1つの本文。まだ無ければ、空の根を作る。 */
export function tabBody(doc: Y.Doc, tabId: string): Y.XmlFragment {
  return doc.getXmlFragment(`${BODY_PREFIX}${tabId}`)
}

// --- タブの画面と道具（T2b-9。SPEC v08 3章 T2b-9）。タブの一覧は、部屋だけが書く（人の画面と道具は、部屋の書く口
// `doc_edit` の操作 add_tab・rename_tab・move_tab・delete_tab で頼む）。部屋は1つずつ順に当てるので、一覧の並べ替えを
// 「消して入れ直す」で書いても、同時の操作で増えたり消えたりしない。

/** 1つの文書のタブの数の上限（仮）。 */
export const MAX_TABS = 50
/** タブの名前の長さの上限（文字）。 */
export const TAB_TITLE_MAX = 100

/**
 * 名前から落とす見えない字（T2b-9。コードレビュー1往復めの4）: 書式の字（Cf。幅の無い字 U+200B・200C・200E・200F、
 * 向きを変える字 U+202A〜202E・2066〜2069・061C、U+2060〜2064、U+FEFF など）と、ハングルの詰め物の字。
 * ZWJ（U+200D）は残す（つないだ絵文字が分かれないように）。異体字の印（Mn）は字の一部なので残す。
 * 落とさないと、名前を変える承認の下見で「同じ名前」に見えたり、字の並びが逆向きに見えたりする。
 */
const TITLE_INVISIBLE = /(?:(?!\u200d)\p{Cf}|[\u115f\u1160\u3164\uffa0])/gu

/**
 * タブの名前を整える: 見えない字を落とし、制御文字（改行・タブを含む）を空白にし、続く空白を1つにまとめ、前後の空白を
 * 除き、上限で切る。空になれば null（名前の無いタブは作らない）。
 */
export function cleanTabTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw
    .replace(TITLE_INVISIBLE, '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を除くための式
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  return Array.from(text).slice(0, TAB_TITLE_MAX).join('')
}

/** タブの並びの中の位置（無ければ -1）。 */
export function tabIndex(doc: Y.Doc, tabId: string): number {
  return listTabs(doc).findIndex((t) => t.id === tabId)
}

/** `after` の後ろ（null なら先頭、undefined なら最後）にタブを足す。 */
export function insertTab(doc: Y.Doc, title: string, after: string | null | undefined, id = newTabId()): string {
  const tab = new Y.Map<unknown>()
  tab.set('id', id)
  tab.set('title', title)
  const arr = tabsArray(doc)
  const at = after === undefined ? arr.length : after === null ? 0 : tabIndex(doc, after) + 1
  arr.insert(Math.max(0, Math.min(at, arr.length)), [tab])
  return id
}

/** タブの名前を変える。無ければ false。 */
export function renameTab(doc: Y.Doc, tabId: string, title: string): boolean {
  const at = tabIndex(doc, tabId)
  if (at < 0) return false
  tabsArray(doc).get(at).set('title', title)
  return true
}

/**
 * タブを `after` の後ろ（null なら先頭）へ動かす。一覧の項目を消して、同じ ID・名前で入れ直す（本文の根は同じ）。
 * 無ければ false。
 */
export function moveTab(doc: Y.Doc, tabId: string, after: string | null): boolean {
  const arr = tabsArray(doc)
  const at = tabIndex(doc, tabId)
  if (at < 0 || after === tabId) return false
  const title = String(arr.get(at).get('title') ?? '')
  arr.delete(at, 1)
  insertTab(doc, title, after, tabId)
  return true
}

/**
 * タブを消す: 一覧から外し、本文を空にする（根は Yjs の決まりで消せない）。中身は、文書の版から戻せる。無ければ false。
 */
export function removeTab(doc: Y.Doc, tabId: string): boolean {
  const at = tabIndex(doc, tabId)
  if (at < 0) return false
  tabsArray(doc).delete(at, 1)
  const body = tabBody(doc, tabId)
  if (body.length > 0) body.delete(0, body.length)
  return true
}
