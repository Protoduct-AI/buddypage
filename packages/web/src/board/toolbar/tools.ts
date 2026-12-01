// 下の浮く道具の帯（T3a-6。SPEC v06 1章 W2・W3・W18、2.4）の決まり。DOM も Excalidraw も読み込まない（単体テストで確かめる）。
//
// - 帯の道具は8つ: 選択、手のひら、文字、枠（セクション）、付箋、ペン、図形、矢印（W2 の段3a の分）。スタンプ・コメント・
//   AI に頼むは出さない（段3b・段4）。
// - 道具を選ぶのは Excalidraw の公開の口 `api.setActiveTool`（T3a-5 の申し送り）。付箋は Excalidraw に無い道具なので、
//   Excalidraw の「自前の道具」（`{ type: 'custom', customType: 'note' }`）にして、押した所に付箋を置く（canvas.tsx）。
// - 図形は、四角・楕円・ひし形の3つを1つのボタンにまとめる（最後に選んだ形を覚える。横の ▾ で選び直す）。
import { NOTE_COLORS, SIZES } from '@app/board'

export const BOARD_TOOLS = ['selection', 'hand', 'text', 'frame', 'note', 'freedraw', 'shape', 'arrow'] as const
export type BoardTool = (typeof BOARD_TOOLS)[number]

export const BOARD_SHAPES = ['rectangle', 'ellipse', 'diamond'] as const
export type BoardShape = (typeof BOARD_SHAPES)[number]

/** 付箋の道具の名前（Excalidraw の自前の道具の `customType`）。 */
export const NOTE_TOOL = 'note'

/** Excalidraw の `appState.activeTool` の、帯が読む所だけ。 */
export interface ActiveToolLike {
  type: string
  customType?: string | null
}

/** Excalidraw に渡す道具（`api.setActiveTool` の引数）。 */
export type ExcalidrawToolChoice =
  | { type: 'selection' | 'hand' | 'text' | 'frame' | 'freedraw' | 'arrow' | BoardShape }
  | { type: 'custom'; customType: typeof NOTE_TOOL }

/**
 * Excalidraw の今の道具から、帯で押されている道具を読む。帯に無い道具（消しゴム、線、レーザー、投げ縄など。Excalidraw の
 * キーで選べる）は null（帯のどれも押されていない）。
 */
export function toolOf(active: ActiveToolLike | null | undefined): BoardTool | null {
  if (!active) return null
  switch (active.type) {
    case 'selection':
    case 'hand':
    case 'text':
    case 'frame':
    case 'freedraw':
    case 'arrow':
      return active.type
    case 'rectangle':
    case 'ellipse':
    case 'diamond':
      return 'shape'
    case 'custom':
      return active.customType === NOTE_TOOL ? 'note' : null
    default:
      return null
  }
}

/** 今の道具が図形なら、その形（図形のボタンの絵と、次に図形を選んだときの形に使う）。 */
export function shapeOf(active: ActiveToolLike | null | undefined): BoardShape | null {
  return active && (BOARD_SHAPES as readonly string[]).includes(active.type) ? (active.type as BoardShape) : null
}

/** 帯の道具を選んだとき、Excalidraw に渡す道具。図形は `shape`（最後に選んだ形）。 */
export function excalidrawToolFor(tool: BoardTool, shape: BoardShape): ExcalidrawToolChoice {
  if (tool === 'shape') return { type: shape }
  if (tool === 'note') return { type: 'custom', customType: NOTE_TOOL }
  return { type: tool }
}

// ---------------------------------------------------------------------------------------------
// 付箋（人が帯から置く）
// ---------------------------------------------------------------------------------------------

/**
 * 人が置く付箋の大きさ。幅はエージェントが置く付箋（`@app/board` の SIZES.note）と同じ。高さは正方形（見本 C の付箋）。
 * 文字が増えると、Excalidraw が箱を伸ばす（中の文字のある四角の決まり）。
 */
export const NOTE_SIZE = { w: SIZES.note.w, h: SIZES.note.w } as const
/** 付箋の角の丸み（見た目 C の tokens の --radius-sticky。`@app/board` の付箋と同じ値。Excalidraw の丸みの種類 3）。 */
export const NOTE_RADIUS = 14
/** 人が置く付箋の色（黄。色は Excalidraw の左の板で替えられる）。線は地と同じ色（見た目 C は線を減らす）。 */
export const NOTE_FILL = NOTE_COLORS.yellow

/**
 * 付箋（色つきの四角）の骨組み。Excalidraw の `convertToExcalidrawElements` に渡す。中の文字は、置いた後に Enter で打ち始める
 * （Excalidraw が、選んだ四角の中に文字の要素を作る）。意味の単位の印（`customData.sem`）は付けない（人が置いた要素）。
 */
export function noteSkeleton(center: { x: number; y: number }) {
  return {
    type: 'rectangle' as const,
    x: Math.round(center.x - NOTE_SIZE.w / 2),
    y: Math.round(center.y - NOTE_SIZE.h / 2),
    width: NOTE_SIZE.w,
    height: NOTE_SIZE.h,
    backgroundColor: NOTE_FILL,
    strokeColor: NOTE_FILL,
    fillStyle: 'solid' as const,
    strokeWidth: 1,
    roughness: 0,
    roundness: { type: 3 as const, value: NOTE_RADIUS },
  }
}

/** Excalidraw の `appState` の、場面の座標を決める所。 */
export interface ViewportLike {
  width: number
  height: number
  scrollX: number
  scrollY: number
  zoom: { value: number }
}

/** 画面の真ん中の、場面の座標（キーボードで付箋を選んだとき、そこに置く）。 */
export function viewportCenter(app: ViewportLike): { x: number; y: number } {
  const zoom = app.zoom.value > 0 ? app.zoom.value : 1
  return { x: app.width / 2 / zoom - app.scrollX, y: app.height / 2 / zoom - app.scrollY }
}

// ---------------------------------------------------------------------------------------------
// エージェントの書き込み（「書いています」と「Done」。W18）
// ---------------------------------------------------------------------------------------------

/** 部屋の awareness で見えているエージェント（`user.kind === 'agent'`。部屋が入れたもの）。 */
export interface AgentSeen {
  clientId: number
  name: string
}

export interface AgentActivity {
  /** 今見えているエージェント（接続の番号ごと）。 */
  seen: ReadonlyMap<number, string>
  /** 書いている（見えている）エージェントの名前（重ねない）。 */
  writing: string[]
  /** 書き終えた（見えていたエージェントが全部消えた）。最後に消えたエージェントの名前。次に現れたら消す。 */
  done: string | null
}

export const IDLE: AgentActivity = { seen: new Map(), writing: [], done: null }

/**
 * エージェントの様子を1歩進める。部屋は、エージェントの書き込みの間（と、その後の少しの間）だけ、エージェントのカーソルを
 * 出す（room.ts の `#showBoardAgent`、文書の流す書き込みの `#streamOut`）。だから「見えていたのが全部消えた」が「書き終えた」。
 * 開いたときにもう居なかったエージェントには、Done を出さない（見ていないので）。
 */
export function stepActivity(prev: AgentActivity, agents: readonly AgentSeen[]): AgentActivity {
  const seen = new Map<number, string>()
  for (const a of agents) seen.set(a.clientId, a.name)
  if (seen.size > 0) {
    const writing = [...new Set(seen.values())]
    const same =
      prev.done === null && writing.length === prev.writing.length && writing.every((n, i) => prev.writing[i] === n)
    if (same && seen.size === prev.seen.size && [...seen].every(([k, v]) => prev.seen.get(k) === v)) return prev
    return { seen, writing, done: null }
  }
  if (prev.seen.size === 0) return prev
  const last = [...prev.seen.values()].at(-1) ?? null
  return { seen, writing: [], done: last }
}
