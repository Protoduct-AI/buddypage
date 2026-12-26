// できたボードへの追加と直し（board_edit の元）: 操作の並びを、書く要素に直す計算。DOM も Yjs も使わない。
// 照合（名指しした要素と仲間を、元にした改訂番号と照らす）と、部屋への書き込み・冪等・出来事は、部屋の持ち物
// （T3a-3）。ここは、照らす要素の一覧（touched）と、書く要素（puts）と、操作ごとの答え（report）を返す。
//
// 決まり（試作C の9章、SPEC v06 2.3）:
//   1. サーバーが置いたままの要素（置いた位置の記録と今の位置が同じ）は、場所を空けるために動かしてよい。
//      動かしたら、置いた位置の記録も書き直す（置いたまま、として扱い続ける）。
//   2. 人が置いた・動かした・大きさを変えた要素（記録が無い、または記録と違う）は、動かさない。
//   3. セクションに付箋を足すとき: 枠の中の空いている所（上から、左から。今ある付箋は並べ直さない）。無ければ枠を
//      下に広げ、広がった分に掛かるものを下へ押す。下に動かさない要素があれば右に広げる。それもだめなら、
//      枠の外の空きに置いて、答えで知らせる（placed: 'outside-section'）。
//   4. 新しい単位は、今ある要素のどれとも 48px より近づかない、いちばん上・左の空き。無ければ全部の下。
//   5. 文を直して箱が伸びるとき: 付箋は下に伸び、下のものを押す。動かさない要素があって伸ばせなければ、全体を断る
//      （no_room。重ねてまで伸ばさない）。流れの箱と年表の文字は、今の大きさに入るときだけ直せる。
//   6. 消す: セクションは中身ごと。流れ・年表は、単位の ID なら単位ごと、箱の ID ならその箱とつながる矢印。
//      人が引いた矢印は消さず、結びつけだけ外す。
//   7. 動かす: セクションは中身ごと、流れ・年表は単位ごと。ほかのものは動かさない。重なったら答えで知らせる。
//   8. 1つでも断られたら、何も書かない（BoardRequestError を投げる。puts は返さない）。
//   9. アイコンの線（印の kind が icon）は、付けた相手（sem.box）といっしょに動き、消える。付箋・流れの箱の文を直したら、
//      アイコンも文の上に付いていく（箱は、アイコンのぶんを上下に空けたまま伸びる）。
// 試作C（board-sync/src/board/edit.ts）の配置の作りを移し、入力の確かめと上限を配置の前に足した。
import { intersects, overlapsWith } from './check'
import {
  BOUND_TEXT_PADDING,
  type Box,
  bbox,
  byIndex,
  type Ctx,
  FRAME_LABEL_H,
  indicesBetween,
  isUntouched,
  LINE_HEIGHT,
  outerBox,
  replaced,
  topIndex,
} from './elements'
import { wrapText } from './measure'
import {
  buildBlock,
  buildNote,
  iconReserve,
  type LayoutOptions,
  makeCtx,
  noteHeight,
  noteWidthFor,
  placeBlock,
  SAFE_PX,
  SIZES,
} from './layout'
import { BoardRequestError, checkBoardRoom, checkUnit, existingState, iconCount, type NNote, Tally } from './request'
import { BOARD_LIMITS, isElementId, isSafeLink, semOf } from './rules'
import type { BoardElement, IconName, NoteColor, Unit } from './types'

export type EditOp =
  /** 付箋を足す。section があれば、そのセクションの中に */
  | { op: 'add_note'; section?: string; text: string; color?: NoteColor; icon?: IconName; id?: string }
  /** 新しい単位を足す（空いている所に置く） */
  | { op: 'add_unit'; unit: Unit }
  /** 付箋・箱・文字の文を差し替える */
  | { op: 'set_text'; id: string; text: string }
  /** 動かす（細かい直し）。x, y は左上 */
  | { op: 'move'; id: string; x: number; y: number }
  /** 消す */
  | { op: 'delete'; id: string }
  /** 見た目の項目を直す（色、線、名前、リンク） */
  | { op: 'patch'; id: string; props: Record<string, unknown> }

export const EDIT_OPS = ['add_note', 'add_unit', 'set_text', 'move', 'delete', 'patch'] as const

export type Placement = 'in-section' | 'section-grown-down' | 'section-grown-right' | 'outside-section' | 'free-spot'

export interface OpReport {
  op: EditOp['op']
  /** 足した・直した・消した要素の ID（足した単位は単位の ID） */
  ids: string[]
  /** 場所を空けるために動かした要素の数 */
  moved?: number
  /** 置き方 */
  placed?: Placement
  warnings?: string[]
}

export interface EditPlan {
  /** 書く要素（新しい・直した・消した印）。重なりの順に並ぶ */
  puts: BoardElement[]
  /**
   * 照らす要素（名指しした要素と、その仲間）。部屋は、このどれかが元にした改訂番号より後に変わっていたら、
   * 全体を断る（T3a-3）。足す操作と、場所を空けるために押した要素は入らない。
   */
  touched: string[]
  report: OpReport[]
}

const EPS = 0.01

function inflate(b: Box, m: number): Box {
  return { x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m }
}
function union(a: Box | null, b: Box): Box {
  if (!a) return { ...b }
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}
function notFound(id: string, path: string): BoardRequestError {
  return new BoardRequestError(
    'not_found',
    `Element ${isElementId(id) ? id : '(not a valid ID)'} does not exist`,
    'Check the current IDs with board_read.',
    path,
    isElementId(id) ? [id] : [],
  )
}

// ---- 作業中の状態 ----

class State {
  els = new Map<string, BoardElement>()
  dirty = new Set<string>()
  constructor(
    elements: readonly BoardElement[],
    public ctx: Ctx,
  ) {
    for (const e of elements) if (e && isElementId(e.id)) this.els.set(e.id, e)
  }
  get(id: string): BoardElement | undefined {
    const e = this.els.get(id)
    return e && !e.isDeleted ? e : undefined
  }
  live(): BoardElement[] {
    return [...this.els.values()].filter((e) => !e.isDeleted)
  }
  put(el: BoardElement): void {
    this.els.set(el.id, el)
    this.dirty.add(el.id)
  }
  /** 直した要素を書く（version を上げる）。置いたままの要素は、置いた位置の記録も今の値に合わせる。 */
  bump(el: BoardElement, patch: Partial<BoardElement>, keepPlaced = false): BoardElement {
    const next: BoardElement = {
      ...el,
      ...patch,
      version: (Number(el.version) || 0) + 1,
      versionNonce: this.ctx.rng.int(),
      updated: this.ctx.now,
    }
    const s = semOf(el)
    if (s && keepPlaced) next.customData = { ...el.customData, sem: replaced(s, next) }
    this.put(next)
    return next
  }
  /** サーバーが押して動かす（置いた位置の記録もいっしょに動かす）。 */
  shift(ids: Iterable<string>, dx: number, dy: number): number {
    let n = 0
    for (const id of ids) {
      const e = this.get(id)
      if (!e) continue
      this.bump(e, { x: e.x + dx, y: e.y + dy }, isUntouched(e))
      n++
    }
    return n
  }
  boundText(id: string): BoardElement | undefined {
    for (const e of this.els.values()) if (!e.isDeleted && e.type === 'text' && e.containerId === id) return e
    return undefined
  }
  /** 相手（box）に付けたアイコンの線。 */
  iconOf(id: string): BoardElement[] {
    const out: BoardElement[] = []
    for (const e of this.els.values()) {
      if (e.isDeleted) continue
      const s = semOf(e)
      if (s?.kind === 'icon' && s.box === id) out.push(e)
    }
    return out
  }
}

/** id が指すもの。要素の ID か、単位（流れ・年表）の ID。 */
function resolve(els: Map<string, BoardElement>, id: string): BoardElement[] {
  const e = els.get(id)
  if (e) return e.isDeleted ? [] : [e]
  const members: BoardElement[] = []
  for (const x of els.values()) if (!x.isDeleted && semOf(x)?.unit === id) members.push(x)
  return members
}

/** いっしょに動く・消える仲間: 中の文字、フレームの中身、矢印の言葉、カードに重ねた文字。流れ・年表の部品は単位ごと。 */
function familyIds(els: Map<string, BoardElement>, roots: BoardElement[], o: { wholeUnit: boolean }): Set<string> {
  // 先に1回だけ、指す先ごとの索引を作る（仲間1つごとに全部をたどると、要素 4,000 のボードで 100 個の move に
  // 10 秒かかった。T3a-3）。たどる順と答えは、前の作り（全部をたどる）と同じ。
  const byContainer = new Map<string, BoardElement[]>()
  const byFrame = new Map<string, BoardElement[]>()
  const byBox = new Map<string, BoardElement[]>()
  const byUnit = new Map<string, BoardElement[]>()
  const push = (m: Map<string, BoardElement[]>, k: unknown, e: BoardElement) => {
    if (typeof k !== 'string') return
    const list = m.get(k)
    if (list) list.push(e)
    else m.set(k, [e])
  }
  for (const x of els.values()) {
    if (x.isDeleted) continue
    push(byContainer, x.containerId, x)
    push(byFrame, x.frameId, x)
    const s = semOf(x)
    if (s) {
      push(byBox, s.box, x)
      push(byUnit, s.unit, x)
    }
  }
  const ids = new Set<string>()
  const add = (e: BoardElement) => {
    if (ids.has(e.id) || e.isDeleted) return
    ids.add(e.id)
    const next = [
      ...(byContainer.get(e.id) ?? []),
      ...(e.type === 'frame' ? (byFrame.get(e.id) ?? []) : []),
      ...(byBox.get(e.id) ?? []),
    ]
    for (const x of next) add(x)
    // アイコンの線を名指しされたら、同じアイコンの線もいっしょ（相手は動かさない・消さない）
    const own = semOf(e)
    if (own?.kind === 'icon' && own.box !== undefined)
      for (const x of byBox.get(own.box) ?? []) if (semOf(x)?.kind === 'icon') add(x)
    // 中の文字を名指しされたら、箱もいっしょ
    if (e.type === 'text' && typeof e.containerId === 'string') {
      const c = els.get(e.containerId)
      if (c) add(c)
    }
    if (o.wholeUnit) {
      const s = semOf(e)
      if (s && (s.kind.startsWith('flow-') || s.kind.startsWith('tl-') || s.kind === 'unit-title')) {
        for (const x of byUnit.get(s.unit) ?? []) add(x)
      }
    }
  }
  for (const r of roots) add(r)
  return ids
}

// ---- 場所を空ける ----

interface RigidUnit {
  key: string
  ids: string[]
  box: Box
  /** 動かさない（人が置いた・動かした） */
  pinned: boolean
}

/** ボードの上の「いっしょに動くかたまり」に分ける。 */
function topUnits(state: State): RigidUnit[] {
  const live = state.live()
  const byId = new Map(live.map((e) => [e.id, e]))
  const keyOf = (e: BoardElement, depth = 0): string => {
    if (e.type === 'frame') return `f:${e.id}`
    if (typeof e.frameId === 'string' && byId.get(e.frameId)?.type === 'frame') return `f:${e.frameId}`
    const s = semOf(e)
    if (s) return `u:${s.unit}`
    if (typeof e.containerId === 'string' && depth < 2) {
      const c = byId.get(e.containerId)
      if (c) return keyOf(c, depth + 1)
    }
    if (Array.isArray(e.groupIds) && e.groupIds.length > 0) return `g:${e.groupIds[e.groupIds.length - 1]}`
    return `e:${e.id}`
  }
  const units = new Map<string, RigidUnit>()
  for (const e of live) {
    const key = keyOf(e)
    let u = units.get(key)
    if (!u) {
      u = { key, ids: [], box: outerBox(e), pinned: false }
      units.set(key, u)
    }
    u.ids.push(e.id)
    u.box = union(u.box, outerBox(e))
    if (!isUntouched(e)) u.pinned = true
  }
  return [...units.values()]
}

/** フレームの中の「いっしょに動くかたまり」（付箋と中の文字、アイコンなど）。 */
function childUnits(state: State, frameId: string): RigidUnit[] {
  const units = new Map<string, RigidUnit>()
  for (const e of state.live()) {
    if (e.frameId !== frameId) continue
    const s = semOf(e)
    const key =
      typeof e.containerId === 'string' && state.get(e.containerId)
        ? e.containerId
        : s?.kind === 'icon' && s.box !== undefined && state.get(s.box)
          ? s.box
          : e.id
    let u = units.get(key)
    if (!u) {
      u = { key, ids: [], box: bbox(e), pinned: false }
      units.set(key, u)
    }
    u.ids.push(e.id)
    u.box = union(u.box, bbox(e))
    if (!isUntouched(e)) u.pinned = true
  }
  return [...units.values()]
}

/**
 * strip（箱が広がって新しく占める帯）に掛かるかたまりを、下か右へ押す。
 *   - 見るのは、広がった分だけ。もとから近くにあったもの（上や横のもの）は押さない。
 *   - 動かさないかたまりは壁: strip が壁に当たるなら null（空けられない）。押されたかたまりが壁に当たるなら、
 *     壁の向こうまで送る。
 * 返すのは、かたまりの key → 動かす量。
 */
function pushAway(
  units: RigidUnit[],
  strip: Box,
  dir: 'down' | 'right',
  margin: number,
  pinnedMargin: number,
): Map<string, number> | null {
  // 帯は、押す向きと、その両脇にだけ余白を足す（押す向きの手前には足さない）
  const reach = (m: number): Box =>
    dir === 'down'
      ? { x: strip.x - m, y: strip.y, w: strip.w + 2 * m, h: strip.h + m }
      : { x: strip.x, y: strip.y - m, w: strip.w + m, h: strip.h + 2 * m }
  type Placed = { box: Box; margin: number; region: Box }
  const placed: Placed[] = [{ box: strip, margin, region: reach(margin - EPS) }]
  for (const u of units) {
    if (!u.pinned) continue
    if (intersects(reach(pinnedMargin), u.box)) return null
    placed.push({ box: u.box, margin: pinnedMargin, region: inflate(u.box, pinnedMargin - EPS) })
  }
  const movable = units
    .filter((u) => !u.pinned)
    .sort((a, b) => (dir === 'down' ? a.box.y - b.box.y : a.box.x - b.box.x))
  const delta = new Map<string, number>()
  const settled = new Set<string>()
  let changed = true
  while (changed) {
    changed = false
    for (const u of movable) {
      if (settled.has(u.key)) continue
      let d = 0
      for (let guard = 0; guard < 10_000; guard++) {
        const cur: Box = dir === 'down' ? { ...u.box, y: u.box.y + d } : { ...u.box, x: u.box.x + d }
        const hit = placed.find((p) => intersects(p.region, cur))
        if (!hit) break
        d += dir === 'down' ? hit.box.y + hit.box.h + hit.margin - cur.y : hit.box.x + hit.box.w + hit.margin - cur.x
      }
      if (d > 0) {
        const box: Box = dir === 'down' ? { ...u.box, y: u.box.y + d } : { ...u.box, x: u.box.x + d }
        delta.set(u.key, d)
        settled.add(u.key)
        placed.push({ box, margin, region: inflate(box, margin - EPS) })
        changed = true
      }
    }
  }
  return delta
}

function applyPush(state: State, units: RigidUnit[], delta: Map<string, number>, dir: 'down' | 'right'): number {
  let moved = 0
  for (const u of units) {
    const d = delta.get(u.key)
    if (!d) continue
    moved += state.shift(u.ids, dir === 'right' ? d : 0, dir === 'down' ? d : 0)
  }
  return moved
}

/**
 * 外枠の索引（T3a-3）: 方眼に分けて、箱に掛かりそうな外枠だけを返す。答え（重なる外枠があるか）は、全部と比べるのと同じ。
 * 方眼の目を多くまたぐ大きな外枠（人が描いた大きな図形など）は、目に入れずに、いつも比べる（目の数でメモリーを使わない）。
 */
class BoxIndex {
  static readonly CELL = 512
  static readonly MAX_CELLS = 64
  #cells = new Map<string, Box[]>()
  #big: Box[] = []
  constructor(boxes: readonly Box[]) {
    for (const b of boxes) {
      const r = this.#range(b)
      if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > BoxIndex.MAX_CELLS) {
        this.#big.push(b)
        continue
      }
      for (let cx = r.x0; cx <= r.x1; cx++)
        for (let cy = r.y0; cy <= r.y1; cy++) {
          const key = `${cx}:${cy}`
          const list = this.#cells.get(key)
          if (list) list.push(b)
          else this.#cells.set(key, [b])
        }
    }
  }
  #range(b: Box) {
    const c = BoxIndex.CELL
    return {
      x0: Math.floor(b.x / c),
      x1: Math.floor((b.x + Math.max(0, b.w)) / c),
      y0: Math.floor(b.y / c),
      y1: Math.floor((b.y + Math.max(0, b.h)) / c),
    }
  }
  /** box と重なる外枠があるか。 */
  hits(box: Box): boolean {
    if (this.#big.some((o) => intersects(box, o))) return true
    const r = this.#range(box)
    if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > BoxIndex.MAX_CELLS * 4) {
      for (const list of this.#cells.values()) if (list.some((o) => intersects(box, o))) return true
      return false
    }
    for (let cx = r.x0; cx <= r.x1; cx++)
      for (let cy = r.y0; cy <= r.y1; cy++)
        if (this.#cells.get(`${cx}:${cy}`)?.some((o) => intersects(box, o))) return true
    return false
  }
}

/** 今ある要素のどれとも重ならない、いちばん上・左の空き。top は、上に要る空き（フレームの名前）。 */
export function findFreeSpot(
  live: readonly BoardElement[],
  w: number,
  h: number,
  top: number,
): { x: number; y: number } {
  if (live.length === 0) return { x: 0, y: top }
  const obstacles = live.map(outerBox)
  let b: Box | null = null
  for (const o of obstacles) b = union(b, o)
  const bounds = b!
  const limitRight = Math.max(bounds.x + bounds.w, bounds.x + SIZES.maxRowWidth)
  const candidates: { x: number; y: number }[] = []
  for (const o of obstacles) {
    candidates.push({ x: o.x + o.w + SIZES.gapX, y: o.y + top })
    candidates.push({ x: o.x, y: o.y + o.h + SIZES.gapY + top })
    candidates.push({ x: bounds.x, y: o.y + o.h + SIZES.gapY + top })
  }
  candidates.sort((p, q) => (Math.abs(p.y - q.y) > EPS ? p.y - q.y : p.x - q.x))
  // 候補ごとに全部の外枠と比べると、要素 4,000 で1回 0.1 秒、100 個の追加で部屋が十数秒止まった（T3a-3）。索引で近くだけ。
  const index = new BoxIndex(obstacles)
  for (const c of candidates) {
    if (c.x < bounds.x - EPS || c.x + w > limitRight + EPS) continue
    const box = inflate({ x: c.x, y: c.y - top, w, h: h + top }, SIZES.gapX - EPS)
    if (!index.hits(box)) return c
  }
  // 必ず空いている所: 全部の下
  return { x: bounds.x, y: bounds.y + bounds.h + SIZES.gapY + top }
}

// ---- 操作 ----

/**
 * フレームのすぐ下（後ろの層）に差し込む印。フレームの中身は、フレームより後ろに並べる（Excalidraw の決まり）。
 * 消した要素は見ない（見えないので順は要らない。レビュー3回目の軽: 枠のすぐ下に長い印の消した要素があると、そこから作る
 * 印がいつも長く、足すたびに振り直していた。`reindexSection` の端と同じ決め方）。ただし、消した要素と同じ印になるときは、
 * 消した要素も数えて作り直す（同じ印を作らない）。
 */
function indicesBelow(state: State, frame: BoardElement, n: number): string[] {
  if (typeof frame.index !== 'string') return indicesBetween(topIndex(state.els.values()), null, n)
  const f = frame.index
  let below: string | null = null
  for (const e of state.els.values()) {
    if (typeof e.index !== 'string' || e.isDeleted) continue
    if (e.index < f && (below === null || e.index > below)) below = e.index
  }
  return avoidTaken(indicesBetween(below, f, n), f, deletedIndices(state))
}

/** 消した要素の印。 */
function deletedIndices(state: State): Set<string> {
  const out = new Set<string>()
  for (const e of state.els.values()) if (e.isDeleted && typeof e.index === 'string') out.add(e.index)
  return out
}

/**
 * 並んだ印（小さい順）のうち、消した要素の印と同じものを、次の印（最後は upper）との間へずらす。順は変わらない。
 * 消した要素の印は見えないので順の端には数えないが、同じ印は作らない（Excalidraw は印の重なりを直しに行くため）。
 */
function avoidTaken(keys: string[], upper: string | null, taken: ReadonlySet<string>): string[] {
  const out = [...keys]
  for (let i = 0; i < out.length; i++) {
    const next = i + 1 < out.length ? out[i + 1]! : upper
    for (let guard = 0; guard < 64 && taken.has(out[i]!); guard++) out[i] = indicesBetween(out[i]!, next, 1)[0]!
  }
  return out
}

/**
 * 印がこの字数を越えたら、そのセクションの印を振り直す（T3a-3 レビュー1回目の中）。いつも「枠のすぐ下」の同じ隙間に
 * 足すと、隙間が半分ずつ狭まり、印が約6回に1字ずつ伸びる（1つのセクションに約 600 回で 122 字。部屋の決まりは 128 字まで
 * で、越えると `board.bad-index` で断られ、以後そのセクションに足せなかった）。
 */
export const INDEX_REBUILD_LEN = 24
/**
 * 外の印（振り直しの範囲の下と上の印）がもともと長いときは、それより、この字数以上長くなったら振り直す（レビュー2回目の中:
 * 外の印の隙間が狭いと、振り直しても 24 字より短くならず、足すたびにセクションを丸ごと書き直していた）。振り直しても
 * この半分より縮まないなら、振り直さない（書き直すだけ損なので）。
 */
export const INDEX_REBUILD_MARGIN = 12
/** 部屋の決まりの印の長さの上限（`@app/board` の rules.ts の INDEX_RE と同じ）。 */
const INDEX_MAX = 128

/**
 * セクションの印を振り直す（足した付箋の印が長くなったとき）。**振り直すのは、枠と、「枠より下でいちばん前の、中身でない
 * 要素の印（lo）」と枠の間にある中身だけ**（新しい付箋は、そこに入る）。lo より下の中身と、枠より上へ出された中身は触らない
 * （レビュー2回目の軽: 人が中身の間に挟んだ要素の上へ、中身を詰めていた）。上の端（hi）は、枠より上でいちばん下の印（何で
 * あっても）。だから、すべての要素の互いの重なりの順は、振り直しの前と同じ。
 * 位置と大きさ・置いた位置の記録は変えない（人が動かした付箋も、動かしたことにならない）。照らす要素（touched）には入れない。
 * 消した要素は端に数えない（見えないので順は要らない）。消した要素と同じ印は、ずらして作らない（`avoidTaken`）。
 * addedLen は、今足した付箋の印の長さ。振り直すのは、それが max(24, 端の長い方 + 12) を越え、振り直した印の最長が
 * （addedLen − 6）以下で 128 字以下になるときだけ。
 */
function reindexSection(state: State, frameId: string, addedLen: number): void {
  const frame = state.get(frameId)
  if (!frame || typeof frame.index !== 'string') return
  const f = frame.index
  const isChild = (e: BoardElement) => !e.isDeleted && e.frameId === frameId && e.id !== frameId
  let lo: string | null = null
  let hi: string | null = null
  for (const e of state.els.values()) {
    if (e.isDeleted || e.id === frameId || typeof e.index !== 'string') continue
    if (e.index > f && (hi === null || e.index < hi)) hi = e.index
    if (!isChild(e) && e.index < f && (lo === null || e.index > lo)) lo = e.index
  }
  const base = Math.max(lo?.length ?? 0, hi?.length ?? 0)
  if (addedLen <= Math.max(INDEX_REBUILD_LEN, base + INDEX_REBUILD_MARGIN)) return
  const moving = state
    .live()
    .filter((e) => isChild(e) && typeof e.index === 'string' && e.index < f && (lo === null || e.index > lo))
    .sort(byIndex)
  let keys: string[]
  try {
    keys = indicesBetween(lo, hi, moving.length + 1)
  } catch {
    return
  }
  const taken = deletedIndices(state)
  keys = avoidTaken(keys, hi, taken)
  const longest = Math.max(...keys.map((k) => k.length))
  if (longest > INDEX_MAX || longest > addedLen - INDEX_REBUILD_MARGIN / 2 || keys.some((k) => taken.has(k))) return
  ;[...moving, frame].forEach((e, i) => {
    const key = keys[i]!
    if (e.index !== key) state.bump(state.get(e.id)!, { index: key })
  })
}

interface AddNote {
  id?: string
  section?: string
  text: string
  color?: NoteColor
  icon?: IconName
}

function addStandalone(state: State, op: AddNote, color: NoteColor, placed: Placement, warnings?: string[]): OpReport {
  const w = noteWidthFor([op.text])
  const h = noteHeight(op.text, w, op.icon)
  const spot = findFreeSpot(state.live(), w, h, 0)
  const built = buildNote(state.ctx, { id: op.id, text: op.text, color, icon: op.icon, x: spot.x, y: spot.y, w })
  const els = [built.rect, built.text, ...built.icon]
  const idx = indicesBetween(topIndex(state.els.values()), null, els.length)
  els.forEach((e, i) => {
    e.index = idx[i]!
    state.put(e)
  })
  return { op: 'add_note', ids: [built.rect.id, built.text.id], placed, ...(warnings ? { warnings } : {}) }
}

function addNote(state: State, op: AddNote, path: string): OpReport {
  if (op.section === undefined) return addStandalone(state, op, op.color ?? 'yellow', 'free-spot')
  const frame = state.get(op.section)
  if (frame?.type !== 'frame') throw notFound(op.section, `${path}.section`)
  const fsem = semOf(frame)
  const s = SIZES.note
  const pad = SIZES.section.pad
  const noteW = fsem?.grid && fsem.grid.noteW >= 80 ? fsem.grid.noteW : noteWidthFor([op.text])
  const noteH = noteHeight(op.text, noteW, op.icon)
  const color = op.color ?? fsem?.color ?? 'yellow'
  const fb = bbox(frame)
  const children = childUnits(state, frame.id)
  const step = noteW + s.gap
  const cols = Math.max(1, Math.floor((fb.w - 2 * pad + s.gap + EPS) / step))
  const free = (box: Box) => !children.some((c) => intersects(inflate(c.box, s.gap - EPS), box))

  // 1. 枠の中の空いている所（上から、左から）
  const ys = [
    ...new Set([fb.y + pad, ...children.map((c) => c.box.y), ...children.map((c) => c.box.y + c.box.h + s.gap)]),
  ].sort((a, b) => a - b)
  let grow: { box: Box; growH: number } | null = null
  let spot: Box | null = null
  search: for (const y of ys) {
    if (y < fb.y + pad - EPS) continue
    for (let c = 0; c < cols; c++) {
      const box: Box = { x: fb.x + pad + c * step, y, w: noteW, h: noteH }
      if (box.x + box.w > fb.x + fb.w - pad + EPS || !free(box)) continue
      const growH = box.y + box.h + pad - (fb.y + fb.h)
      if (growH <= EPS) {
        spot = box
        break search
      }
      if (!grow || growH < grow.growH) grow = { box, growH }
    }
  }
  let placed: Placement = 'in-section'
  let moved = 0
  let nextFrame: Box = fb

  // 2. 無ければ、枠を下に広げる。下のものは下へ押す
  if (!spot && grow) {
    const units = topUnits(state).filter((u) => u.key !== `f:${frame.id}`)
    const delta = pushAway(units, { x: fb.x, y: fb.y + fb.h, w: fb.w, h: grow.growH }, 'down', SIZES.gapY, 8)
    if (delta) {
      moved = applyPush(state, units, delta, 'down')
      spot = grow.box
      nextFrame = { ...fb, h: fb.h + grow.growH }
      placed = 'section-grown-down'
    }
  }
  // 3. 下に広げられなければ、右に広げる
  if (!spot) {
    const box: Box = { x: fb.x + pad + cols * step, y: fb.y + pad, w: noteW, h: noteH }
    // 人が枠を狭くしていて、今の列にも入らないときは、いちばん左から
    if (fb.w - 2 * pad < noteW) box.x = fb.x + pad
    // 高さも増えるとき（枠より背の高い付箋）は、下にも当たるので、ここでは扱わない
    if (free(box) && box.y + box.h + pad <= fb.y + fb.h + EPS) {
      const target: Box = { ...fb, w: Math.max(fb.w, box.x + box.w + pad - fb.x) }
      const units = topUnits(state).filter((u) => u.key !== `f:${frame.id}`)
      const strip = { x: fb.x + fb.w, y: fb.y - FRAME_LABEL_H, w: target.w - fb.w, h: fb.h + FRAME_LABEL_H }
      const delta = pushAway(units, strip, 'right', SIZES.gapX, 8)
      if (delta) {
        moved = applyPush(state, units, delta, 'right')
        spot = box
        nextFrame = target
        placed = 'section-grown-right'
      }
    }
  }
  // 4. どちらにも広げられない: 枠の外の空いている所に置いて、知らせる
  if (!spot) {
    return addStandalone(state, op, color, 'outside-section', [
      `Section ${frame.id} cannot grow because of elements a person placed around it, so the note was put outside the section.`,
    ])
  }

  const built = buildNote(state.ctx, { id: op.id, text: op.text, color, icon: op.icon, x: spot.x, y: spot.y, w: noteW })
  const els = [built.rect, built.text, ...built.icon]
  const idx = indicesBelow(state, frame, els.length)
  els.forEach((e, i) => {
    e.frameId = frame.id
    e.index = idx[i]!
    state.put(e)
  })
  if (nextFrame !== fb) state.bump(frame, { width: nextFrame.w, height: nextFrame.h }, isUntouched(frame))
  reindexSection(state, frame.id, Math.max(...idx.map((k) => k.length)))
  return { op: 'add_note', ids: [built.rect.id, built.text.id], placed, ...(moved ? { moved } : {}) }
}

function addUnit(state: State, unit: ReturnType<typeof checkUnit>['unit']): OpReport {
  const block = buildBlock(state.ctx, unit)
  const spot = findFreeSpot(state.live(), block.w, block.h, block.top)
  const els = placeBlock(block, spot.x, spot.y)
  const idx = indicesBetween(topIndex(state.els.values()), null, els.length)
  els.forEach((e, i) => {
    e.index = idx[i]!
    state.put(e)
  })
  return { op: 'add_unit', ids: [block.unitId], placed: 'free-spot' }
}

function setText(state: State, op: { id: string; text: string }, path: string): OpReport {
  const target = state.get(op.id)
  if (!target) throw notFound(op.id, `${path}.id`)
  const container =
    target.type === 'text'
      ? typeof target.containerId === 'string'
        ? state.get(target.containerId)
        : undefined
      : target
  const text = target.type === 'text' ? target : state.boundText(target.id)
  if (!text)
    throw new BoardRequestError(
      'bad_request',
      `Element ${op.id} has no text`,
      'Name the ID of a text, or of a box that holds text.',
      `${path}.id`,
      [op.id],
    )
  const font = Number(text.fontSize) || 16
  const lh = Number(text.lineHeight) || LINE_HEIGHT
  let moved = 0
  const noRoom = (message: string, fix: string) =>
    new BoardRequestError('no_room', message, fix, `${path}.text`, [op.id])

  // 箱の中の文字
  if (container && container.type !== 'arrow' && container.type !== 'line') {
    const cb = bbox(container)
    const kind = semOf(container)?.kind
    const pad =
      kind === 'note'
        ? SIZES.note.pad
        : kind === 'flow-step'
          ? SIZES.step.pad
          : Math.max(BOUND_TEXT_PADDING, Math.round(Number(text.x) - cb.x))
    const innerW = cb.w - 2 * pad
    const wrapped = wrapText(op.text, innerW - SAFE_PX, font, lh)
    // 文の上のアイコン（付箋・流れの箱）。箱は、そのぶんを上下に空けたまま
    const icon = kind === 'note' || kind === 'flow-step' ? state.iconOf(container.id) : []
    const iconSize = icon.length ? (kind === 'note' ? SIZES.icon.note : SIZES.icon.step) : 0
    const needH = Math.ceil(wrapped.height + 2 * pad + 2 * iconReserve(iconSize))
    const newH = Math.max(cb.h, needH)
    if (newH > cb.h + EPS) {
      if (kind === 'flow-step')
        throw noRoom(
          'The text is too long for the flow box',
          'Shorten the text, or delete the flow and make it again with add_unit.',
        )
      const frame = typeof container.frameId === 'string' ? state.get(container.frameId) : undefined
      if (frame?.type === 'frame') {
        // セクションの中: 下の付箋を押し、枠が足りなければ広げ、枠の下のものも押す
        const sibs = childUnits(state, frame.id).filter((u) => !u.ids.includes(container.id))
        const d1 = pushAway(sibs, { x: cb.x, y: cb.y + cb.h, w: cb.w, h: newH - cb.h }, 'down', SIZES.note.gap, 4)
        if (!d1)
          throw noRoom(
            'The note cannot grow because of an element a person placed below it',
            'Shorten the text, or split it into another note.',
          )
        let bottom = cb.y + newH
        for (const u of sibs) bottom = Math.max(bottom, u.box.y + u.box.h + (d1.get(u.key) ?? 0))
        const fb = bbox(frame)
        const needFrameH = bottom + SIZES.section.pad - fb.y
        if (needFrameH > fb.h + EPS) {
          const units = topUnits(state).filter((u) => u.key !== `f:${frame.id}`)
          const d2 = pushAway(units, { x: fb.x, y: fb.y + fb.h, w: fb.w, h: needFrameH - fb.h }, 'down', SIZES.gapY, 8)
          if (!d2)
            throw noRoom(
              'The section cannot grow because of an element a person placed below it',
              'Shorten the text, or split it into another note.',
            )
          moved += applyPush(state, units, d2, 'down')
          state.bump(state.get(frame.id)!, { height: needFrameH }, isUntouched(frame))
        }
        moved += applyPush(state, sibs, d1, 'down')
      } else {
        const self = topUnits(state).find((u) => u.ids.includes(container.id))
        const units = topUnits(state).filter((u) => u.key !== self?.key)
        const d = pushAway(units, { x: cb.x, y: cb.y + cb.h, w: cb.w, h: newH - cb.h }, 'down', SIZES.gapY, 8)
        if (!d) throw noRoom('The box cannot grow because of an element a person placed below it', 'Shorten the text.')
        moved += applyPush(state, units, d, 'down')
      }
    }
    const c0 = state.get(container.id)!
    const c1 = newH > cb.h + EPS ? state.bump(c0, { height: newH }, isUntouched(c0)) : c0
    const t0 = state.get(text.id)!
    const textY = c1.y + (newH - wrapped.height) / 2
    const t1 = state.bump(
      t0,
      {
        text: wrapped.text,
        originalText: op.text,
        x: c1.x + pad,
        y: textY,
        width: innerW,
        height: wrapped.height,
      },
      !!semOf(t0),
    )
    // アイコンは、文の上端といっしょに動く（文と箱の間の空きは、上で確かめた）
    const dy = textY - Number(t0.y)
    if (icon.length && Math.abs(dy) > EPS) for (const e of icon) state.shift([e.id], 0, dy)
    return { op: 'set_text', ids: [c1.id, t1.id], ...(moved ? { moved } : {}) }
  }

  // ひとりの文字（か、矢印の言葉、カードの上の文字）
  const tb = bbox(text)
  const tsem = semOf(text)
  const fixedWidth = text.autoResize === false || !!tsem?.box
  const wrapped = wrapText(op.text, fixedWidth ? tb.w - SAFE_PX : Number.POSITIVE_INFINITY, font, lh)
  let w = fixedWidth ? tb.w : Math.ceil(wrapped.width) + SAFE_PX
  let h = wrapped.height
  if (tsem?.box || container) {
    // カードの上の文字、矢印の言葉: 今の大きさに入るときだけ
    if (wrapped.height > tb.h + EPS || w > tb.w + EPS)
      throw noRoom(
        'The text is too long for its current container',
        'Shorten the text, or delete the unit and make it again with add_unit.',
      )
    w = tb.w
    h = tb.h
  } else if (wrapped.height > tb.h + EPS) {
    const self = topUnits(state).find((u) => u.ids.includes(text.id))
    const units = topUnits(state).filter((u) => u.key !== self?.key)
    const d = pushAway(units, { x: tb.x, y: tb.y + tb.h, w, h: wrapped.height - tb.h }, 'down', SIZES.unitTitleGap, 8)
    if (!d) throw noRoom('The text cannot grow because of an element a person placed below it', 'Shorten the text.')
    moved += applyPush(state, units, d, 'down')
  }
  const t0 = state.get(text.id)!
  const t1 = state.bump(t0, { text: wrapped.text, originalText: op.text, width: w, height: h }, isUntouched(t0))
  return { op: 'set_text', ids: [t1.id], ...(moved ? { moved } : {}) }
}

function moveOp(state: State, op: { id: string; x: number; y: number }, path: string): OpReport {
  const roots = resolve(state.els, op.id)
  if (roots.length === 0) throw notFound(op.id, `${path}.id`)
  const ids = familyIds(state.els, roots, { wholeUnit: true })
  let box: Box | null = null
  for (const id of ids) {
    const e = state.get(id)
    if (e) box = union(box, bbox(e))
  }
  // サーバーが置いたままの要素は、置いた位置の記録もいっしょに動かす（置いたまま、として扱い続ける）。
  // 人が動かした要素は、記録を書き直さない（人が置いたもの、のまま。あとの追加で押されない）
  const dx = op.x - box!.x
  const dy = op.y - box!.y
  state.shift(ids, dx, dy)
  // 動かした要素と、ほかの要素の重なり（動かした要素どうしは見ない）。全部の検査（checkLayout）は回さない（重いため）。
  const problems = overlapsWith(state.live(), new Set(ids))
  return {
    op: 'move',
    ids: [...ids],
    ...(problems.length
      ? { warnings: [`After the move, it overlaps other elements (${problems.length} places)`] }
      : {}),
  }
}

function deleteOp(state: State, op: { id: string }, path: string): OpReport {
  const roots = resolve(state.els, op.id)
  if (roots.length === 0) throw notFound(op.id, `${path}.id`)
  // 流れ・年表の箱を1つ名指しされたら、その箱だけ（単位の ID なら、単位ごと）
  const ids = familyIds(state.els, roots, { wholeUnit: false })
  // サーバーが引いた矢印（流れ・年表）は、つなぐ先が消えたら、いっしょに消す。人が引いた矢印は、結びつけだけ外す
  for (const e of state.live()) {
    const kind = semOf(e)?.kind
    if (kind !== 'flow-arrow' && kind !== 'tl-arrow') continue
    const s = e.startBinding?.elementId
    const t = e.endBinding?.elementId
    if ((s && ids.has(s)) || (t && ids.has(t)))
      for (const id of familyIds(state.els, [e], { wholeUnit: false })) ids.add(id)
  }
  for (const id of ids) {
    const e = state.get(id)
    if (e) state.bump(e, { isDeleted: true })
  }
  // 消した箱につないでいた矢印の結びつけを外す。消した矢印を覚えている箱からも外す
  for (const e of state.live()) {
    const patch: Partial<BoardElement> = {}
    if (e.startBinding && ids.has(e.startBinding.elementId)) patch.startBinding = null
    if (e.endBinding && ids.has(e.endBinding.elementId)) patch.endBinding = null
    if (Array.isArray(e.boundElements) && e.boundElements.some((b) => ids.has(b?.id)))
      patch.boundElements = e.boundElements.filter((b) => !ids.has(b?.id))
    if (Object.keys(patch).length) state.bump(e, patch)
  }
  return { op: 'delete', ids: [...ids] }
}

// エージェントの見た目の直しは、部屋の決まり（COLOR_RE）より狭く、#16進と transparent だけ
const AGENT_COLOR_RE = /^(#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|transparent)$/
const PATCHABLE: Record<string, (v: unknown) => boolean> = {
  strokeColor: (v) => typeof v === 'string' && AGENT_COLOR_RE.test(v),
  backgroundColor: (v) => typeof v === 'string' && AGENT_COLOR_RE.test(v),
  strokeStyle: (v) => v === 'solid' || v === 'dashed' || v === 'dotted',
  strokeWidth: (v) => typeof v === 'number' && v >= 0.5 && v <= 8,
  opacity: (v) => typeof v === 'number' && v >= 0 && v <= 100,
  locked: (v) => typeof v === 'boolean',
  name: (v) => typeof v === 'string' && v.trim() !== '' && [...v].length <= BOARD_LIMITS.nameChars,
  // リンクは http(s) と mailto だけ（SPEC v06 2.2）
  link: (v) => v === null || isSafeLink(v),
}

function patchOp(state: State, op: { id: string; props: Record<string, unknown> }, path: string): OpReport {
  const e = state.get(op.id)
  if (!e) throw notFound(op.id, `${path}.id`)
  const patch: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(op.props)) {
    const ok = PATCHABLE[k]
    if (!ok?.(v))
      throw new BoardRequestError(
        'bad_request',
        `This property cannot be changed, or its value is not valid: ${k.slice(0, 40)}`,
        `You can change ${Object.keys(PATCHABLE).join(', ')}. Use move for the position and set_text for the text.`,
        `${path}.props`,
        [op.id],
      )
    if (k === 'name' && e.type !== 'frame')
      throw new BoardRequestError(
        'bad_request',
        'Only a section (frame) can have a name',
        'Name the ID of a section.',
        `${path}.props.name`,
        [op.id],
      )
    patch[k] = v
  }
  state.bump(e, patch as Partial<BoardElement>)
  return { op: 'patch', ids: [e.id] }
}

// ---- 入口 ----

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

type Checked =
  | { op: 'add_note'; note: AddNote }
  | { op: 'add_unit'; unit: ReturnType<typeof checkUnit>['unit'] }
  | { op: 'set_text'; id: string; text: string }
  | { op: 'move'; id: string; x: number; y: number }
  | { op: 'delete'; id: string }
  | { op: 'patch'; id: string; props: Record<string, unknown> }

function targetId(v: unknown, path: string): string {
  if (!isElementId(v))
    throw new BoardRequestError(
      'bad_id',
      `${path} is not a valid ID`,
      'Use an ID exactly as board_read returned it.',
      path,
    )
  return v
}

/** 操作の並びを確かめる（配置の前に、上限を全部掛ける）。 */
function checkOps(elements: readonly BoardElement[], ops: unknown): Checked[] {
  if (!Array.isArray(ops) || ops.length === 0)
    throw new BoardRequestError('bad_request', 'There are no operations', 'Put at least one operation in ops.', 'ops')
  if (ops.length > BOARD_LIMITS.opsPerRequest)
    throw new BoardRequestError(
      'too_many',
      `Too many operations (up to ${BOARD_LIMITS.opsPerRequest})`,
      'Split it into several requests.',
      'ops',
    )
  const bytes = (() => {
    try {
      return new TextEncoder().encode(JSON.stringify(ops)).length
    } catch {
      return Number.POSITIVE_INFINITY
    }
  })()
  if (bytes > BOARD_LIMITS.requestBytes)
    throw new BoardRequestError(
      'too_large',
      `The operations are too large (up to ${BOARD_LIMITS.requestBytes / 1024} KiB)`,
      'Split it into several requests.',
      'ops',
    )
  const { taken, live } = existingState(elements)
  const t = new Tally(taken)
  let adding = 0
  const out = ops.map((raw, i): Checked => {
    const path = `ops[${i}]`
    if (!isObj(raw))
      throw new BoardRequestError('bad_request', `${path} has the wrong shape`, 'An operation is { "op": ... }.', path)
    switch (raw.op) {
      case 'add_note': {
        t.count(1, path)
        const id = t.id(raw.id, `${path}.id`)
        const section =
          raw.section === undefined || raw.section === null ? undefined : targetId(raw.section, `${path}.section`)
        const color = t.color(raw.color, `${path}.color`)
        const icon = t.icon(raw.icon, `${path}.icon`)
        const text = t.str(raw.text, `${path}.text`, { required: true })!
        adding += 2 + iconCount(icon)
        const note: NNote & { section?: string } = {
          text,
          ...(id ? { id } : {}),
          ...(color ? { color } : {}),
          ...(icon ? { icon } : {}),
          ...(section ? { section } : {}),
        }
        return { op: 'add_note', note }
      }
      case 'add_unit': {
        const { unit, elements: n } = checkUnit(raw.unit, `${path}.unit`, t)
        adding += n
        return { op: 'add_unit', unit }
      }
      case 'set_text':
        return {
          op: 'set_text',
          id: targetId(raw.id, `${path}.id`),
          text: t.str(raw.text, `${path}.text`, { required: true })!,
        }
      case 'move': {
        const id = targetId(raw.id, `${path}.id`)
        const ok = (v: unknown) =>
          typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= BOARD_LIMITS.coordinate / 2
        if (!ok(raw.x) || !ok(raw.y))
          throw new BoardRequestError(
            'bad_request',
            `${path} needs numbers for x and y`,
            'Give the top-left position to move to, as numbers.',
            path,
          )
        return { op: 'move', id, x: raw.x as number, y: raw.y as number }
      }
      case 'delete':
        return { op: 'delete', id: targetId(raw.id, `${path}.id`) }
      case 'patch': {
        const id = targetId(raw.id, `${path}.id`)
        if (!isObj(raw.props) || Object.keys(raw.props).length === 0)
          throw new BoardRequestError(
            'bad_request',
            `${path}.props is missing`,
            'Put the properties to change as { "strokeColor": "#000000" }.',
            path,
          )
        for (const v of Object.values(raw.props))
          if (typeof v === 'string') t.str(v, `${path}.props`, { required: false })
        return { op: 'patch', id, props: raw.props }
      }
      default:
        throw new BoardRequestError(
          'bad_request',
          `${path}.op is not valid`,
          `op is one of ${EDIT_OPS.join(', ')}.`,
          path,
        )
    }
  })
  checkBoardRoom(live, adding)
  return out
}

/** 照らす要素（名指しした要素と仲間。move は単位ごと）。足す操作は入らない。 */
function touchedBy(elements: readonly BoardElement[], ops: Checked[]): string[] {
  const els = new Map<string, BoardElement>()
  for (const e of elements) if (e && isElementId(e.id)) els.set(e.id, e)
  const touched = new Set<string>()
  for (const op of ops) {
    if (op.op === 'add_note' || op.op === 'add_unit') continue
    const roots = resolve(els, op.id)
    for (const id of familyIds(els, roots, { wholeUnit: op.op === 'move' })) touched.add(id)
  }
  return [...touched]
}

/**
 * 操作の並びを、今の要素に当てたときに書く要素を求める（まだ書かない）。
 * elements は、今のボードの全部の要素（消した印を含めてよい）。だめなら BoardRequestError（何も書かない）。
 */
export function planEdit(elements: readonly BoardElement[], ops: unknown, opts: LayoutOptions = {}): EditPlan {
  const checked = checkOps(elements, ops)
  const touched = touchedBy(elements, checked)
  const state = new State(elements, makeCtx({ ...opts, existing: elements }))
  const report = checked.map((op, i): OpReport => {
    const path = `ops[${i}]`
    switch (op.op) {
      case 'add_note':
        return addNote(state, op.note, path)
      case 'add_unit':
        return addUnit(state, op.unit)
      case 'set_text':
        return setText(state, op, path)
      case 'move':
        return moveOp(state, op, path)
      case 'delete':
        return deleteOp(state, op, path)
      default:
        return patchOp(state, op, path)
    }
  })
  const puts = [...state.dirty].map((id) => state.els.get(id)!).sort(byIndex)
  return { puts, touched, report }
}
