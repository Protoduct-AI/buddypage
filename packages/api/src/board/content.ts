// ボードの中身を、部屋の文書・版の写しから読む所（T3a-2）。
//
//   readBoardState   部屋の読むだけの口（`GET /internal/read`）の中身: 生きた要素（重なりの順）と、要素ごとの最後の改訂番号。
//   boardRestoreUpdate  版への復元の更新（文書の `revertUpdate` の代わり。下の決まり）。
//   publicBoard      公開リンクが返す、決まった項目だけの無害な形。
//
// 読むときは、`checkElement` を通らない値（決まりを後から狭めたときの古い値など）を数えて飛ばす（読む側を落とさない）。

import { type BoardElement, boardKv, byIndex, checkElement, settleBoundTexts, tombstone } from '@app/board'
import { CAPACITY_NEAR_SHARE, type RoomCapacityLevel, capacityLevelOf } from '@app/shared'
import * as Y from 'yjs'
import { BOARD_SERVER_CLIENT, existingBoardKv } from './check'

/**
 * 部屋の文書の、要素の生の値（キー → 勝つ値。同じキーが2つ生きていたら並びで後ろ。`@app/ykv`）。**根を作らない。**
 */
function rawEntries(doc: Y.Doc): Map<string, unknown> {
  return new Map(existingBoardKv(doc)?.entries() ?? [])
}

/** 決まりに合う値だけを返す（キーと ID の一致も見る）。 */
function validEntries(doc: Y.Doc): { valid: Map<string, BoardElement>; skipped: number } {
  const valid = new Map<string, BoardElement>()
  let skipped = 0
  for (const [key, value] of rawEntries(doc)) {
    if (checkElement(value, key).length === 0) valid.set(key, value as BoardElement)
    else skipped++
  }
  return { valid, skipped }
}

export interface BoardState {
  /** 生きた要素（消した印を除く）。重なりの順。 */
  elements: BoardElement[]
  /** 要素ごとの最後の改訂番号（`elements` の要素だけ）。部屋の通し番号と同じ数。 */
  revs: Record<string, number>
  /** 消した印の数。 */
  deleted: number
  /** 決まりに合わず読まなかった値の数。 */
  skipped: number
}

export function readBoardState(doc: Y.Doc, revOf: (id: string) => number | null): BoardState {
  const { valid, skipped } = validEntries(doc)
  const live: BoardElement[] = []
  let deleted = 0
  for (const el of valid.values()) {
    if (el.isDeleted) deleted++
    else live.push(el)
  }
  // 重なりの順は @app/board の決め方（index、同じなら ID）。箱に結びついた文字の位置は、保存の値ではなく箱から求める
  // （T3b-7c。`board_read`・公開の画面・エージェントの直しの元が、同じ位置を見る）。
  const elements = settleBoundTexts(live).sort(byIndex)
  const revs: Record<string, number> = {}
  for (const el of elements) revs[el.id] = revOf(el.id) ?? 0
  return { elements, revs, deleted, skipped }
}

/** 値を、キーの順に並べた JSON にする（同じ中身かを比べる）。 */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

const randomNonce = () => (crypto.getRandomValues(new Uint32Array(1))[0] as number) >>> 1

/**
 * ボードを、古い版（Yjs の状態）の中身に戻す更新を作る。戻すものが無ければ null。`current` は読むだけ。
 *
 * 文書の `revertUpdate`（取り消しで戻す）は使わない: 取り消しは、版の後に足した要素のキーを**消す**（2.1 の「キーを消さず、
 * 消した印を書く」に合わない。部屋の検査は人のキーの消しを断る）。また、Excalidraw の画面は要素の `version` の大きいほうを
 * 残すので、古い値をそのまま書くと、開いている画面が戻らない。だから、キーごとに書く:
 *   - 版で生きている要素: 今と同じ中身なら書かない。違えば、版の値に、今より大きい `version` と新しい `versionNonce` を付けて書く。
 *   - 版に無い・版で消してある要素が、今生きている: 今の値の消した印（`tombstone`）を書く。
 *   - どちらでも生きていない: 書かない。
 * 版の中の、今の決まりに合わない値は戻さない（飛ばす。数は返さない。部屋の検査が断るため）。
 * 作る更新はサーバー用のクライアント番号（`BOARD_SERVER_CLIENT`）。部屋の文書と同じ中身の写しから作るので、番号が続く。
 * 作ってから当てるまで、待ちをはさまないこと（同じ番号の更新を2つ作らない）。
 */
export function boardRestoreUpdate(current: Y.Doc, old: Uint8Array, now: number): Uint8Array | null {
  const version = new Y.Doc()
  let target: Map<string, BoardElement>
  try {
    Y.applyUpdate(version, old)
    target = validEntries(version).valid
  } finally {
    version.destroy()
  }
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(current))
    // 当てた後に番号を決める（Yjs は、ほかから自分の番号の項目が届くと、番号を替えるため）。
    scratch.clientID = BOARD_SERVER_CLIENT
    const now0 = rawEntries(scratch)
    const before = Y.encodeStateVector(scratch)
    const writes: [string, unknown][] = []
    const keys = new Set<string>([...target.keys(), ...now0.keys()])
    for (const key of keys) {
      const want = target.get(key)
      const raw = now0.get(key)
      const cur = raw !== undefined && checkElement(raw, key).length === 0 ? (raw as BoardElement) : null
      const curLive = cur !== null && !cur.isDeleted
      if (want && !want.isDeleted) {
        if (cur && stable(cur) === stable(want)) continue
        const v = Math.max(Number(cur?.version) || 0, Number(want.version) || 0) + 1
        writes.push([key, { ...want, version: v, versionNonce: randomNonce(), updated: now }])
      } else if (curLive && cur) {
        writes.push([key, tombstone(cur, randomNonce(), now)])
      }
    }
    if (writes.length === 0) return null
    // 配列の形で書く（そのキーの生きた項目を全部消して、終わりに足す。1つの取引）。
    boardKv(scratch).setMany(writes)
    return Y.encodeStateAsUpdate(scratch, before)
  } finally {
    scratch.destroy()
  }
}

/**
 * 複製したばかりのボードの部屋を、版の**今の要素だけ**から始める更新（SPEC v06 R14「10割の後は複製して続ける」）。
 * 版の写し（Yjs の状態）をそのまま入れると、上書きで消えた古い値の項目も引き継ぐので、構造の数が元と同じになり、
 * 複製しても書けるようにならない（T3a-2 で確かめた: 元 10,100 → 複製 10,100）。だから、決まりに合う生きた要素だけを、
 * サーバー用のクライアント番号で新しく書く（消した印・決まりに合わない値・履歴は持ってこない）。要素が無ければ null。
 * 使う所は2つ（`room.ts` の `#startContent`）:
 *   1. **複製したばかりの部屋**（R14）。
 *   2. **前に開いた部屋の保存が消え、最新の版が今の決まりで入らない**（版 2 のマップの形。R16 の 2）とき。ふつう、前に開いた
 *      部屋は版の状態をそのまま入れる（開いていた画面が古い項目を持っているので、同じ項目で始める）。ここで使うと、
 *      サーバーの番号 1 の番号 0 から書き直すので、前の部屋を開いていた画面が番号 1 の同じ ID の別の項目を持っていれば、
 *      部屋と食い違う（推測）。版 2 は要素が0（マップの項目は読まない）で null になり、何も書かずに空で始めるので、
 *      番号 1 の項目を新しく作らない。版 2 の頃の画面は、決まりの版が合わずに読み直す。
 */
export function boardFreshStartUpdate(version: Uint8Array): Uint8Array | null {
  const source = new Y.Doc()
  let live: BoardElement[]
  try {
    Y.applyUpdate(source, version)
    live = [...validEntries(source).valid.values()].filter((el) => !el.isDeleted)
  } finally {
    source.destroy()
  }
  if (live.length === 0) return null
  const fresh = new Y.Doc()
  try {
    fresh.clientID = BOARD_SERVER_CLIENT
    boardKv(fresh).setMany(live.sort(byIndex).map((el) => [el.id, el] as const))
    return Y.encodeStateAsUpdate(fresh)
  } finally {
    fresh.destroy()
  }
}

/**
 * 構造の数を、上限に対して3段で言う（SPEC v06 R14: 8割で知らせ、10割で書き込みを断る）。段の決め方は `@app/shared` の
 * `capacityLevelOf`（部屋が画面へ送る知らせと同じ。T3a-6）。
 */
export type BoardCapacityLevel = RoomCapacityLevel
export { CAPACITY_NEAR_SHARE }

export function capacityOf(
  structs: number,
  limit: number,
): { structs: number; limit: number; level: BoardCapacityLevel } {
  return { structs, limit, level: capacityLevelOf(structs, limit) }
}

// ---------------------------------------------------------------------------------------------
// 公開リンク
// ---------------------------------------------------------------------------------------------

/**
 * 公開リンクで返す要素の項目（決まった名前だけ）。値は `checkElement` を通ったもの（色・数・列挙・リンク・ID の形）。
 * 消した要素、知らない項目（`customData` のサーバーの印、`updated`、`seed`、`versionNonce` など）は返さない。
 */
const PUBLIC_FIELDS = [
  'id',
  'type',
  'x',
  'y',
  'width',
  'height',
  'angle',
  'index',
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
  'roundness',
  'groupIds',
  'frameId',
  'boundElements',
  'link',
  'text',
  'originalText',
  'fontSize',
  'fontFamily',
  'textAlign',
  'verticalAlign',
  'containerId',
  'lineHeight',
  'autoResize',
  'name',
  'points',
  'startBinding',
  'endBinding',
  'startArrowhead',
  'endArrowhead',
  'elbowed',
] as const

export type PublicBoardElement = Partial<Pick<BoardElement, (typeof PUBLIC_FIELDS)[number]>> & {
  id: string
  type: string
}

/** 結びつけ（矢印の端）は、指す要素の ID と、数の項目だけ。 */
function publicBinding(v: unknown): unknown {
  if (v === null || v === undefined || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const out: Record<string, unknown> = { elementId: o.elementId }
  for (const f of ['focus', 'gap'] as const) if (typeof o[f] === 'number' && Number.isFinite(o[f])) out[f] = o[f]
  return out
}

function publicElement(el: BoardElement): PublicBoardElement {
  const out: Record<string, unknown> = {}
  for (const f of PUBLIC_FIELDS) {
    const v = el[f]
    if (v === undefined) continue
    if (f === 'startBinding' || f === 'endBinding') out[f] = publicBinding(v)
    else if (f === 'boundElements')
      out[f] = Array.isArray(v)
        ? v.map((r) => ({ id: (r as { id: string }).id, type: (r as { type: string }).type }))
        : null
    else if (f === 'roundness')
      out[f] =
        v === null
          ? null
          : {
              type: (v as { type: number }).type,
              ...('value' in (v as object) ? { value: (v as { value: number }).value } : {}),
            }
    else if (f === 'autoResize' || f === 'elbowed') out[f] = v === true
    else out[f] = typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v
  }
  return out as PublicBoardElement
}

/** 版の写しから、公開リンクの中身（生きた要素だけ、重なりの順）を作る。読めなければ例外。 */
export function publicBoard(bytes: Uint8Array): PublicBoardElement[] {
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, bytes)
    return readBoardState(doc, () => null).elements.map(publicElement)
  } finally {
    doc.destroy()
  }
}
