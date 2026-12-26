// 外に見せる形。Excalidraw の型は使わない（このパッケージは Excalidraw に頼らない）。要素は素の JSON。
// 項目の名前と意味は、@excalidraw/excalidraw 0.18.1 の要素（dist/types/excalidraw/element/types.d.ts）に合わせてある。
import type { IconName } from './icon-names'

export type { IconName } from './icon-names'

/** 矢印の端の結びつけ。 */
export interface BoardBinding {
  elementId: string
  focus: number
  gap: number
}

/** 箱が覚えている、結びつけた文字と矢印。 */
export interface BoundRef {
  id: string
  type: 'text' | 'arrow'
}

/**
 * ボードの要素1つ（Yjs の配列の項目 `{ key, val }` の val に、まるごと1つの値で入る JSON。`@app/ykv`）。
 * 部屋や人の画面から来たものは、形が崩れていることがある。読むときは `checkElement` で確かめるか、
 * 1つずつの項目の型を確かめてから使う。
 */
export interface BoardElement {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  angle?: number
  /** 重なりの順（並びの間に挟める文字列。fractional-indexing）。後ろの順ほど前面 */
  index: string | null
  isDeleted: boolean
  version: number
  versionNonce: number
  updated?: number
  seed?: number
  strokeColor?: string
  backgroundColor?: string
  fillStyle?: string
  strokeWidth?: number
  strokeStyle?: string
  roughness?: number
  opacity?: number
  roundness?: { type: number; value?: number } | null
  groupIds?: string[]
  frameId?: string | null
  boundElements?: BoundRef[] | null
  link?: string | null
  locked?: boolean
  // 文字
  text?: string
  originalText?: string
  fontSize?: number
  fontFamily?: number
  textAlign?: 'left' | 'center' | 'right'
  verticalAlign?: 'top' | 'middle' | 'bottom'
  containerId?: string | null
  autoResize?: boolean
  lineHeight?: number
  // フレーム
  name?: string | null
  // 線・矢印・手書き
  points?: [number, number][]
  lastCommittedPoint?: [number, number] | null
  startBinding?: BoardBinding | null
  endBinding?: BoardBinding | null
  startArrowhead?: string | null
  endArrowhead?: string | null
  elbowed?: boolean
  /** アプリの欄。このアプリは `sem`（意味の単位の印）だけを使う */
  customData?: { sem?: Sem }
  [key: string]: unknown
}

/** 付箋の色の名前（見た目 C の5色）。 */
export type NoteColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple'

/** 意味の単位の部品の種類。 */
export type SemKind =
  | 'title'
  | 'section'
  | 'note'
  | 'note-text'
  | 'flow-step'
  | 'flow-step-text'
  | 'flow-arrow'
  | 'flow-label'
  | 'tl-card'
  | 'tl-date'
  | 'tl-title'
  | 'tl-owner'
  | 'tl-arrow'
  | 'unit-title'
  | 'text'
  | 'icon'

/** 意味の単位の印。要素の `customData.sem` に入れる（SPEC v06 2.1）。 */
export interface Sem {
  kind: SemKind
  /** 属する単位（セクション、流れ、年表、付箋、文字）の ID */
  unit: string
  /** 重ねて置く相手の箱（年表のカードの中の文字。アイコンの線は、付けた相手） */
  box?: string
  /** 色の名前（付箋、セクション、流れの箱） */
  color?: NoteColor
  /** サーバーが置いたときの位置と大きさ [x, y, 幅, 高さ]。今の値と違えば「人が動かした」とみなす */
  placed: [number, number, number, number]
  /** セクションの中の付箋の並べ方（追加のときに使う） */
  grid?: { cols: number; noteW: number }
  /** アイコンの名前（kind が icon の線だけ） */
  icon?: IconName
}

// ---- 頼み方（board_create と、board_edit の「足す」の入力。位置と大きさは受けない） ----

export interface LayoutHint {
  /** auto = 幅に合わせて折り返す（既定）、row = 横並び、column = 縦並び、grid = 格子 */
  type?: 'auto' | 'grid' | 'row' | 'column'
  /** 格子の列の数（1〜12） */
  columns?: number
}

export interface NoteInput {
  id?: string
  text: string
  color?: NoteColor
  /** 文の上に出すアイコン（絵文字の代わり） */
  icon?: IconName
}

export interface SectionUnit {
  type: 'section'
  id?: string
  title: string
  /** 中の付箋の色（付箋ごとの color が先） */
  color?: NoteColor
  /** セクションの左上に出すアイコン */
  icon?: IconName
  layout?: LayoutHint
  notes?: (string | NoteInput)[]
}

export interface NoteUnit extends NoteInput {
  type: 'note'
}

export interface FlowStepInput {
  id?: string
  text: string
  color?: NoteColor
  /** この箱から次の箱への矢印に付ける言葉 */
  label?: string
  /** 文の上に出すアイコン */
  icon?: IconName
}

export interface FlowUnit {
  type: 'flow'
  id?: string
  title?: string
  /** row = 左から右、column = 上から下 */
  direction?: 'row' | 'column'
  /** 1行（1列）に並べる箱の数。超えたら折り返す */
  wrap?: number
  steps: (string | FlowStepInput)[]
}

export interface TimelineItemInput {
  id?: string
  date: string
  title: string
  owner?: string
  /** カードの左上に出すアイコン */
  icon?: IconName
}

export interface TimelineUnit {
  type: 'timeline'
  id?: string
  title?: string
  direction?: 'row' | 'column'
  wrap?: number
  items: TimelineItemInput[]
}

export interface TextUnit {
  type: 'text'
  id?: string
  text: string
  size?: 'title' | 'heading' | 'body' | 'small'
  /** 折り返す幅（px。80〜1600）。無ければ 560 */
  width?: number
}

export type Unit = SectionUnit | NoteUnit | FlowUnit | TimelineUnit | TextUnit

export interface BoardRequest {
  title?: string
  /** ボードの題の左に出すアイコン */
  titleIcon?: IconName
  layout?: LayoutHint
  units: Unit[]
}
