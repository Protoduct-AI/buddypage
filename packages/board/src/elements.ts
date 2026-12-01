// Excalidraw の要素（JSON）を、DOM なしで作る。外枠と重なりの順の計算。
// 項目の並びは @excalidraw/excalidraw 0.18.1 の要素の型に合わせた。色と丸みは見た目 C（tokens.json の u-c）。
// 試作C（board-sync/src/board/elements.ts）の作りを、本体の決まり（ID、印の形、見た目 C）に合わせて書き直した。
import { generateNKeysBetween } from 'fractional-indexing'
import { isElementId, newElementId, semOf } from './rules'
import type { BoardElement, NoteColor, Sem } from './types'

// ---- 見た目（見た目 C） ----

/** 文字（tokens の u-c の --color-text） */
export const INK = '#0D0D0D'
/** 補助の文字・矢印（--color-text-sub） */
export const INK_SUB = '#404040'
/** 箱の地（--color-bg-paper） */
export const PAPER = '#FFFFFF'
/** 箱の線（--color-line-strong。地との差 3:1 以上） */
export const LINE = '#888888'
/** 付箋の上の文字（--color-sticky-text） */
export const STICKY_TEXT = '#1B1D21'

/** 付箋の色（tokens の `[data-theme^="u-"]` の sticky-*）。線は地と同じ色（見た目 C は線を減らす）。 */
export const NOTE_COLORS: Readonly<Record<NoteColor, string>> = {
  yellow: '#F5E482',
  green: '#C6E6B9',
  blue: '#A5D8FB',
  pink: '#DDA1A6',
  purple: '#BBA3C0',
}

/** 角の丸み（tokens の u-c の --radius-sticky）。Excalidraw の丸みの種類 3（半径を決められる）で渡す。 */
export const RADIUS = 14

/**
 * Excalidraw の書体の番号。2 = Helvetica。画面（T3a-5）は、この名前を見た目 C の書体（Inter と Noto Sans JP）に
 * 結びつける。結びつけが無い場所では本物の Helvetica（幅は Arial と同じ）で出る。見積もりは両方に耐える。
 */
export const FONT_FAMILY_BODY = 2
/**
 * 段3a でサーバーが作る要素が使う書体の番号の全部（SPEC v06 3a 章 R8）。番号は要素と版の写しに残るので、後で替えると
 * 要素と版の移し替えが要る。替えるときは `@app/shared` の BOARD_RULES_TARGET を上げる。T3a-5 は、Excalidraw の版を上げるテストで、
 * この番号が同じ名前（Helvetica）を指すことを見る。
 */
export const BOARD_FONT_FAMILIES: readonly number[] = [FONT_FAMILY_BODY]
/** 行の高さ（文字の大きさに掛ける）。日本語が読みやすいよう、Excalidraw の Helvetica の既定（1.15）より広い */
export const LINE_HEIGHT = 1.4
/** Excalidraw が、箱と中の文字の間に取る余白（BOUND_TEXT_PADDING） */
export const BOUND_TEXT_PADDING = 5
/** フレームの名前は、枠の上の外に出る。その高さ（px。試作C で Excalidraw の表示から測った） */
export const FRAME_LABEL_H = 28
/** 矢印の先と箱の間の空き */
export const ARROW_GAP = 6

// ---- 乱数と ID ----

export interface Rng {
  /** 0 以上 2^31 未満の整数 */
  int(): number
  /** 要素の ID（20字） */
  id(): string
}

/** 本番用。Web Crypto を使う。 */
export function cryptoRng(): Rng {
  return {
    int: () => crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1,
    id: newElementId,
  }
}

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** テスト用。種から同じ並びを作る（mulberry32）。 */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    int: () => Math.floor(next() * 0x7fffffff),
    id() {
      let s = ''
      for (let i = 0; i < 20; i++) s += ID_CHARS[Math.floor(next() * ID_CHARS.length)]
      return s
    },
  }
}

/** 要素を作るときの状態。 */
export interface Ctx {
  rng: Rng
  now: number
  /** すでに使われている ID（重ならないようにする） */
  usedIds: Set<string>
}

/** 新しい ID。wanted（エージェントが付けた ID）は、呼ぶ側が形と重なりを確かめてから渡す。 */
export function newId(ctx: Ctx, wanted?: string): string {
  if (wanted !== undefined) {
    if (!isElementId(wanted) || ctx.usedIds.has(wanted)) throw new Error(`id not usable: ${wanted}`)
    ctx.usedIds.add(wanted)
    return wanted
  }
  for (;;) {
    const id = ctx.rng.id()
    if (!ctx.usedIds.has(id)) {
      ctx.usedIds.add(id)
      return id
    }
  }
}

// ---- 要素を作る ----

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export type SemDraft = Omit<Sem, 'placed'>

function base(ctx: Ctx, type: string, id: string, box: Box, sem: SemDraft): BoardElement {
  return {
    id,
    type,
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    angle: 0,
    strokeColor: INK,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0, // 手書き風を切る
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: null,
    seed: ctx.rng.int(),
    version: 1,
    versionNonce: ctx.rng.int(),
    isDeleted: false,
    boundElements: null,
    updated: ctx.now,
    link: null,
    locked: false,
    customData: { sem: { ...sem, placed: [box.x, box.y, box.w, box.h] } },
  }
}

export function rectEl(
  ctx: Ctx,
  id: string,
  box: Box,
  style: { bg: string; stroke: string },
  sem: SemDraft,
): BoardElement {
  return {
    ...base(ctx, 'rectangle', id, box, sem),
    backgroundColor: style.bg,
    strokeColor: style.stroke,
    roundness: { type: 3, value: RADIUS },
  }
}

export function textEl(
  ctx: Ctx,
  id: string,
  box: Box,
  t: {
    text: string
    originalText: string
    fontSize: number
    color?: string
    align?: 'left' | 'center' | 'right'
    valign?: 'top' | 'middle'
    containerId?: string | null
    /** false = 幅を決めて折り返した文字（Excalidraw が幅を勝手に変えない） */
    autoResize?: boolean
  },
  sem: SemDraft,
): BoardElement {
  return {
    ...base(ctx, 'text', id, box, sem),
    strokeColor: t.color ?? INK,
    text: t.text,
    originalText: t.originalText,
    fontSize: t.fontSize,
    fontFamily: FONT_FAMILY_BODY,
    textAlign: t.align ?? 'left',
    verticalAlign: t.valign ?? 'top',
    containerId: t.containerId ?? null,
    autoResize: t.autoResize ?? false,
    lineHeight: LINE_HEIGHT,
  }
}

export function frameEl(ctx: Ctx, id: string, box: Box, name: string, sem: SemDraft): BoardElement {
  return { ...base(ctx, 'frame', id, box, sem), strokeColor: '#bbb', name }
}

/** 2つの点を結ぶ矢印。from と to は、つなぐ箱の ID。 */
export function arrowEl(
  ctx: Ctx,
  id: string,
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  bind: { from?: string; to?: string },
  sem: SemDraft,
): BoardElement {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  return {
    ...base(ctx, 'arrow', id, { x: p1.x, y: p1.y, w: Math.abs(dx), h: Math.abs(dy) }, sem),
    strokeColor: INK_SUB,
    // 点は、矢印の x, y からの相対の位置
    points: [
      [0, 0],
      [dx, dy],
    ],
    lastCommittedPoint: null,
    startBinding: bind.from ? { elementId: bind.from, focus: 0, gap: ARROW_GAP } : null,
    endBinding: bind.to ? { elementId: bind.to, focus: 0, gap: ARROW_GAP } : null,
    startArrowhead: null,
    endArrowhead: 'arrow',
    elbowed: false,
  }
}

// ---- 外枠と順 ----

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** 要素の外枠。矢印と線は、点の並びから求める。壊れた値は 0 として扱う（落ちない）。 */
export function bbox(el: BoardElement): Box {
  const x0 = num(el.x)
  const y0 = num(el.y)
  if (Array.isArray(el.points) && el.points.length > 0) {
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const p of el.points as unknown[]) {
      if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue
      minX = Math.min(minX, p[0])
      minY = Math.min(minY, p[1])
      maxX = Math.max(maxX, p[0])
      maxY = Math.max(maxY, p[1])
    }
    if (minX !== Number.POSITIVE_INFINITY) return { x: x0 + minX, y: y0 + minY, w: maxX - minX, h: maxY - minY }
  }
  const w = num(el.width)
  const h = num(el.height)
  // 幅や高さが負の要素（右から左へ引いた図形）も、正の外枠に直す
  return { x: Math.min(x0, x0 + w), y: Math.min(y0, y0 + h), w: Math.abs(w), h: Math.abs(h) }
}

/** 重なりを見るときの外枠。フレームは、名前が出る上の帯も含める。 */
export function outerBox(el: BoardElement): Box {
  const b = bbox(el)
  return el.type === 'frame' ? { x: b.x, y: b.y - FRAME_LABEL_H, w: b.w, h: b.h + FRAME_LABEL_H } : b
}

/** 重なりの順の印を、並びの順に振る。after は、今いちばん前にある要素の印。 */
export function assignIndices(elements: BoardElement[], after: string | null): void {
  const keys = generateNKeysBetween(after, null, elements.length)
  elements.forEach((el, i) => {
    el.index = keys[i]!
  })
}

/** after と before の間に n 個の印を作る。 */
export function indicesBetween(after: string | null, before: string | null, n: number): string[] {
  return generateNKeysBetween(after, before, n)
}

/** いちばん前の要素の印（消した要素も数える。印は重ならないほうがよい）。 */
export function topIndex(elements: Iterable<BoardElement>): string | null {
  let top: string | null = null
  for (const e of elements) if (typeof e.index === 'string' && (top === null || e.index > top)) top = e.index
  return top
}

/** 並びの順: 重なりの印、同じなら ID（印の無いものは先頭）。 */
export function byIndex(a: BoardElement, b: BoardElement): number {
  const ai = typeof a.index === 'string' ? a.index : ''
  const bi = typeof b.index === 'string' ? b.index : ''
  if (ai !== bi) return ai < bi ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** 印の「置いた位置」を、今の位置と大きさに書き直した印。 */
export function replaced(sem: Sem, el: { x: number; y: number; width: number; height: number }): Sem {
  return { ...sem, placed: [el.x, el.y, el.width, el.height] }
}

/** サーバーが置いたままか（人が動かしたり大きさを変えたりしていないか）。印の無い要素は false。 */
export function isUntouched(el: BoardElement): boolean {
  const sem = semOf(el)
  if (!sem) return false
  const [x, y, w, h] = sem.placed
  const near = (a: unknown, b: number) => typeof a === 'number' && Math.abs(a - b) < 0.5
  return near(el.x, x) && near(el.y, y) && near(el.width, w) && near(el.height, h)
}
