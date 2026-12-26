// 意味の単位（セクション、付箋、流れ、年表、文字）から、Excalidraw の要素を作る。
// 大きさと位置は、ここで全部決める。DOM は使わない（workerd で動く）。
//
// 作り:
//   1. 頼み方を確かめて、そろえる（request.ts。上限は配置の前に掛ける）。
//   2. 単位ごとに「かたまり」（block）を作る。中の要素は、かたまりの左上を (0,0) とした位置で持つ。
//   3. かたまりを、格子・横並び・縦並びの決まりで並べる。
//   4. 最後に、位置をずらして、重なりの順の印を振る。
// 試作C（board-sync/src/board/layout.ts）の作りを、確かめた入力だけを受ける形に書き直した。
import {
  ARROW_GAP,
  arrowEl,
  assignIndices,
  type Box,
  type Ctx,
  cryptoRng,
  frameEl,
  FRAME_LABEL_H,
  INK,
  INK_SUB,
  LINE,
  LINE_HEIGHT,
  NOTE_COLORS,
  newId,
  PAPER,
  type Rng,
  rectEl,
  type SemDraft,
  STICKY_TEXT,
  textEl,
  topIndex,
} from './elements'
import { type IconName, iconElements } from './icons'
import { lineWidth, wrapText } from './measure'
import {
  checkBoardRequest,
  type NFlow,
  type NNoteUnit,
  type NSection,
  type NText,
  type NTimeline,
  type NUnit,
} from './request'
import type { BoardElement, LayoutHint, NoteColor, Sem } from './types'

// ---- 大きさの決まり ----

/** はみ出さない側に倒すための足し。見積もりに足す px */
export const SAFE_PX = 2

export const SIZES = {
  gapX: 48,
  gapY: 48,
  maxRowWidth: 1680,
  titleFont: 28,
  titleGap: 36,
  titleWidth: 1200,
  unitTitleFont: 18,
  unitTitleGap: 14,
  note: { w: 176, wWide: 272, minH: 96, pad: 12, font: 16, gap: 12, wideAfterLines: 6 },
  section: { pad: 16, labelFont: 14 },
  step: { w: 208, minH: 64, pad: 14, font: 16, gap: 56, labelFont: 13, labelMaxW: 168, labelMargin: 34 },
  card: { w: 224, pad: 14, dateFont: 13, titleFont: 16, ownerFont: 13, inner: 6, gap: 44 },
  text: { title: 28, heading: 20, body: 16, small: 13 },
  /**
   * アイコンの一辺（px）と、文との間。付箋・流れの箱は文の上のまん中、年表のカードとセクションは左上、ボードの題は左。
   * 箱は、アイコンのぶんを上下の両方に空ける（文は箱のまん中のまま。Excalidraw が中の文字を上下のまん中に置くため）。
   */
  icon: { note: 24, step: 20, card: 20, section: 22, title: 32, gap: 6 },
} as const

/** 文の上にアイコンを置くとき、箱の上下それぞれに足す高さ。 */
export function iconReserve(size: number | undefined): number {
  return size ? size + SIZES.icon.gap : 0
}

// ---- かたまり ----

export interface Block {
  unitId: string
  type: NUnit['type'] | 'title'
  w: number
  h: number
  /** 上に要る空き（フレームの名前が、枠の上の外に出るため） */
  top: number
  /** かたまりの左上を (0,0) とした要素。重なりの順に並ぶ（後ろが前） */
  els: BoardElement[]
}

function sem(kind: Sem['kind'], unit: string, more: Partial<SemDraft> = {}): SemDraft {
  return { kind, unit, ...more }
}

/** 箱（角丸の四角）と、中央に置く文字。文字は、箱の幅に収まるように折り返す。 */
function boxWithText(
  ctx: Ctx,
  o: {
    id: string
    x: number
    y: number
    w: number
    minH: number
    pad: number
    font: number
    text: string
    bg: string
    stroke: string
    textColor: string
    kind: Sem['kind']
    textKind: Sem['kind']
    unit: string
    color?: NoteColor
    /** 高さをそろえるとき（同じ行のいちばん高いものに合わせる） */
    forceH?: number
    /** 文の上のまん中に置くアイコン（size は一辺の px） */
    icon?: { name: IconName; size: number }
  },
): { rect: BoardElement; text: BoardElement; icon: BoardElement[]; h: number } {
  const innerW = o.w - 2 * o.pad
  const wrapped = wrapText(o.text, innerW - SAFE_PX, o.font, LINE_HEIGHT)
  const textH = wrapped.height
  const reserve = iconReserve(o.icon?.size)
  const h = Math.max(o.minH, Math.ceil(textH + 2 * o.pad + 2 * reserve), o.forceH ?? 0)
  const rect = rectEl(
    ctx,
    o.id,
    { x: o.x, y: o.y, w: o.w, h },
    { bg: o.bg, stroke: o.stroke },
    sem(o.kind, o.unit, o.color ? { color: o.color } : {}),
  )
  const textId = newId(ctx)
  const text = textEl(
    ctx,
    textId,
    { x: o.x + o.pad, y: o.y + (h - textH) / 2, w: innerW, h: textH },
    {
      text: wrapped.text,
      originalText: o.text,
      fontSize: o.font,
      color: o.textColor,
      align: 'center',
      valign: 'middle',
      containerId: o.id,
      autoResize: true,
    },
    sem(o.textKind, o.unit),
  )
  rect.boundElements = [{ type: 'text', id: textId }]
  let icon: BoardElement[] = []
  if (o.icon) {
    // 箱・文字・アイコンを1つのグループに（人がドラッグすると一緒に動く）
    const group = newId(ctx)
    rect.groupIds = [group]
    text.groupIds = [group]
    const size = o.icon.size
    icon = iconElements(
      ctx,
      o.icon.name,
      { x: o.x + (o.w - size) / 2, y: text.y - SIZES.icon.gap - size, size },
      { color: o.textColor, sem: { unit: o.unit, box: o.id }, groupIds: [group] },
    )
  }
  return { rect, text, icon, h }
}

/** 箱の高さだけを先に知る（同じ行で高さをそろえるため）。iconSize は、文の上に置くアイコンの一辺（無ければ 0）。 */
export function boxHeight(text: string, w: number, pad: number, font: number, minH: number, iconSize = 0): number {
  const wrapped = wrapText(text, w - 2 * pad - SAFE_PX, font, LINE_HEIGHT)
  return Math.max(minH, Math.ceil(wrapped.height + 2 * pad + 2 * iconReserve(iconSize)))
}

/** 付箋の幅。長い文があるときは広い付箋にする。 */
export function noteWidthFor(texts: string[]): number {
  const s = SIZES.note
  for (const t of texts) {
    const lines = wrapText(t, s.w - 2 * s.pad - SAFE_PX, s.font, LINE_HEIGHT).lines.length
    if (lines > s.wideAfterLines) return s.wWide
  }
  return s.w
}

export function noteHeight(text: string, w: number, icon?: IconName): number {
  const s = SIZES.note
  return boxHeight(text, w, s.pad, s.font, s.minH, icon ? SIZES.icon.note : 0)
}

/** 付箋（色つきの四角と、中の文字。アイコンがあれば、文の上に）を1枚作る。 */
export function buildNote(
  ctx: Ctx,
  o: {
    id?: string
    text: string
    color: NoteColor
    icon?: IconName
    unit?: string
    x: number
    y: number
    w: number
    forceH?: number
  },
): { rect: BoardElement; text: BoardElement; icon: BoardElement[]; h: number } {
  const s = SIZES.note
  const id = newId(ctx, o.id)
  const bg = NOTE_COLORS[o.color]
  return boxWithText(ctx, {
    id,
    x: o.x,
    y: o.y,
    w: o.w,
    minH: s.minH,
    pad: s.pad,
    font: s.font,
    text: o.text,
    bg,
    stroke: bg,
    textColor: STICKY_TEXT,
    kind: 'note',
    textKind: 'note-text',
    unit: o.unit ?? id,
    color: o.color,
    forceH: o.forceH,
    ...(o.icon ? { icon: { name: o.icon, size: SIZES.icon.note } } : {}),
  })
}

function gridColumns(n: number, hint: LayoutHint): number {
  if (n <= 0) return 1
  const t = hint.type ?? 'auto'
  if (t === 'row') return n
  if (t === 'column') return 1
  if (t === 'grid' && hint.columns) return Math.max(1, Math.min(n, hint.columns))
  return Math.min(8, n <= 3 ? n : Math.ceil(Math.sqrt(n)))
}

/** フレームの名前に要る幅（名前は 14px の文字で、枠の上に出る。枠より広いと切れる）。 */
export function sectionMinWidth(title: string): number {
  return Math.ceil(lineWidth(title, SIZES.section.labelFont)) + 24
}

function sectionBlock(ctx: Ctx, u: NSection): Block {
  const id = newId(ctx, u.id)
  const s = SIZES.note
  const pad = SIZES.section.pad
  const noteW = noteWidthFor(u.notes.map((n) => n.text))
  const cols = gridColumns(u.notes.length, u.layout)
  const rows = Math.max(1, Math.ceil(u.notes.length / cols))
  const rowH: number[] = []
  for (let r = 0; r < rows; r++) {
    let h: number = s.minH
    for (let c = 0; c < cols; c++) {
      const n = u.notes[r * cols + c]
      if (n) h = Math.max(h, noteHeight(n.text, noteW, n.icon))
    }
    rowH.push(h)
  }
  // セクションのアイコンは、枠の中の左上。付箋は、その下から並べる
  const head = u.icon ? SIZES.icon.section + SIZES.icon.gap : 0
  const gridW = cols * noteW + (cols - 1) * s.gap
  const w = Math.max(gridW + 2 * pad, sectionMinWidth(u.title))
  const h = rowH.reduce((a, b) => a + b, 0) + (rows - 1) * s.gap + 2 * pad + head
  const els: BoardElement[] = []
  if (u.icon)
    els.push(
      ...iconElements(
        ctx,
        u.icon,
        { x: pad, y: pad, size: SIZES.icon.section },
        { color: INK_SUB, sem: { unit: id, box: id }, frameId: id },
      ),
    )
  let y = pad + head
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const n = u.notes[r * cols + c]
      if (!n) continue
      const built = buildNote(ctx, {
        id: n.id,
        text: n.text,
        color: n.color ?? u.color,
        icon: n.icon,
        x: pad + c * (noteW + s.gap),
        y,
        w: noteW,
        forceH: rowH[r],
      })
      for (const e of [built.rect, built.text, ...built.icon]) e.frameId = id
      els.push(built.rect, built.text, ...built.icon)
    }
    y += rowH[r]! + s.gap
  }
  // フレームは、中の要素より後ろの順（前面）に並べる（Excalidraw の決まり）
  els.push(
    frameEl(ctx, id, { x: 0, y: 0, w, h }, u.title, sem('section', id, { color: u.color, grid: { cols, noteW } })),
  )
  return { unitId: id, type: 'section', w, h, top: FRAME_LABEL_H, els }
}

function noteBlock(ctx: Ctx, u: NNoteUnit): Block {
  const w = noteWidthFor([u.text])
  const built = buildNote(ctx, { id: u.id, text: u.text, color: u.color, icon: u.icon, x: 0, y: 0, w })
  return { unitId: built.rect.id, type: 'note', w, h: built.h, top: 0, els: [built.rect, built.text, ...built.icon] }
}

/** 単位の題（流れ・年表の上に置く文字）。 */
function unitTitle(
  ctx: Ctx,
  unit: string,
  title: string | undefined,
  maxW: number,
): { el: BoardElement | null; h: number } {
  if (!title) return { el: null, h: 0 }
  const font = SIZES.unitTitleFont
  const wrapped = wrapText(title, Math.max(maxW, 240) - SAFE_PX, font, LINE_HEIGHT)
  const el = textEl(
    ctx,
    newId(ctx),
    { x: 0, y: 0, w: Math.ceil(wrapped.width) + SAFE_PX, h: wrapped.height },
    { text: wrapped.text, originalText: title, fontSize: font, autoResize: false },
    sem('unit-title', unit),
  )
  return { el, h: wrapped.height + SIZES.unitTitleGap }
}

interface ChainNode {
  id: string
  w: number
  h: number
  /** 次の箱への矢印に付ける言葉 */
  label?: string
  /** 箱の中の要素を作る。x, y は箱の左上、h は行でそろえた高さ */
  build(x: number, y: number, h: number): BoardElement[]
}

/**
 * 箱を順に並べ、矢印でつなぐ（流れと年表の共通の作り）。
 *   - 横並び: 左から右。wrap 個で折り返して、下の行の左から続ける。
 *   - 縦並び: 上から下。wrap 個で折り返して、右の列の上から続ける。
 *   - 矢印の言葉は、矢印のまん中に置く。箱の間は、言葉が入るだけ空ける。
 */
function chain(
  ctx: Ctx,
  unit: string,
  nodes: ChainNode[],
  o: { direction: 'row' | 'column'; wrap: number; gap: number; arrowKind: Sem['kind']; top: number },
): { els: BoardElement[]; w: number; h: number } {
  const st = SIZES.step
  const els: BoardElement[] = []
  const horizontal = o.direction === 'row'
  const wrap = Math.max(1, Math.floor(o.wrap))
  const labels = nodes.map((n, i) => {
    if (!n.label || i === nodes.length - 1) return null
    const wrapped = wrapText(n.label, st.labelMaxW - SAFE_PX, st.labelFont, LINE_HEIGHT)
    return { wrapped, w: Math.ceil(wrapped.width) + SAFE_PX, h: wrapped.height }
  })
  const lines: ChainNode[][] = []
  for (let i = 0; i < nodes.length; i += wrap) lines.push(nodes.slice(i, i + wrap))

  // 線（行か列）ごとの太さ = いちばん大きい箱
  const thick = lines.map((line) => Math.max(...line.map((n) => (horizontal ? n.h : n.w))))
  // 線と線の間。折り返しの矢印の言葉が入るだけ空ける
  const between: number[] = []
  for (let li = 0; li < lines.length - 1; li++) {
    const lab = labels[(li + 1) * wrap - 1]
    const need = lab ? (horizontal ? lab.h : lab.w) + 2 * st.labelMargin : 0
    between.push(Math.max(64, need))
  }

  const pos = new Map<string, Box>()
  const byId = new Map<string, BoardElement>()
  // main = 線に沿った向きの位置、cross = 線に直角な向きの位置。題のぶんの空き（top）は、縦の側に足す
  let cross = horizontal ? o.top : 0
  let maxMain = 0
  lines.forEach((line, li) => {
    let main = horizontal ? 0 : o.top
    line.forEach((n, ni) => {
      const index = li * wrap + ni
      const x = horizontal ? main : cross
      const y = horizontal ? cross : main
      const w = horizontal ? n.w : thick[li]!
      const h = horizontal ? thick[li]! : n.h
      pos.set(n.id, { x, y, w, h })
      for (const e of n.build(x, y, h)) {
        els.push(e)
        byId.set(e.id, e)
      }
      const lab = labels[index]
      const gap = Math.max(o.gap, lab ? (horizontal ? lab.w : lab.h) + 2 * st.labelMargin : 0)
      main += (horizontal ? n.w : n.h) + (ni < line.length - 1 ? gap : 0)
    })
    maxMain = Math.max(maxMain, main)
    cross += thick[li]! + (li < lines.length - 1 ? between[li]! : 0)
  })
  const totalW = horizontal ? maxMain : cross
  const totalH = horizontal ? cross : maxMain

  for (let i = 0; i < nodes.length - 1; i++) {
    const a = pos.get(nodes[i]!.id)!
    const b = pos.get(nodes[i + 1]!.id)!
    const sameLine = Math.floor(i / wrap) === Math.floor((i + 1) / wrap)
    let p1: { x: number; y: number }
    let p2: { x: number; y: number }
    if (horizontal === sameLine) {
      // 右の辺 → 左の辺（横並びの同じ行。または縦並びの折り返し: 列の間の帯を斜めに渡る）
      p1 = { x: a.x + a.w + ARROW_GAP, y: a.y + a.h / 2 }
      p2 = { x: b.x - ARROW_GAP, y: b.y + b.h / 2 }
    } else {
      // 下の辺 → 上の辺（縦並びの同じ列。または横並びの折り返し: 行の間の帯を斜めに渡る）
      p1 = { x: a.x + a.w / 2, y: a.y + a.h + ARROW_GAP }
      p2 = { x: b.x + b.w / 2, y: b.y - ARROW_GAP }
    }
    const arrowId = newId(ctx)
    const arrow = arrowEl(ctx, arrowId, p1, p2, { from: nodes[i]!.id, to: nodes[i + 1]!.id }, sem(o.arrowKind, unit))
    els.push(arrow)
    for (const end of [nodes[i]!.id, nodes[i + 1]!.id]) {
      const box = byId.get(end)!
      box.boundElements = [...(box.boundElements ?? []), { type: 'arrow', id: arrowId }]
    }
    const lab = labels[i]
    if (lab) {
      const labelId = newId(ctx)
      const mx = (p1.x + p2.x) / 2
      const my = (p1.y + p2.y) / 2
      const label = textEl(
        ctx,
        labelId,
        { x: mx - lab.w / 2, y: my - lab.h / 2, w: lab.w, h: lab.h },
        {
          text: lab.wrapped.text,
          originalText: nodes[i]!.label!,
          fontSize: st.labelFont,
          color: INK_SUB,
          align: 'center',
          valign: 'middle',
          containerId: arrowId,
          autoResize: true,
        },
        sem('flow-label', unit),
      )
      arrow.boundElements = [{ type: 'text', id: labelId }]
      els.push(label)
    }
  }
  return { els, w: totalW, h: totalH }
}

function flowBlock(ctx: Ctx, u: NFlow): Block {
  const id = newId(ctx, u.id)
  const st = SIZES.step
  const title = unitTitle(ctx, id, u.title, st.w * 2)
  const nodes: ChainNode[] = u.steps.map((s) => {
    const stepId = newId(ctx, s.id)
    const bg = s.color ? NOTE_COLORS[s.color] : PAPER
    const stroke = s.color ? bg : LINE
    return {
      id: stepId,
      w: st.w,
      h: boxHeight(s.text, st.w, st.pad, st.font, st.minH, s.icon ? SIZES.icon.step : 0),
      label: s.label,
      build: (x, y, h) => {
        const b = boxWithText(ctx, {
          id: stepId,
          x,
          y,
          w: st.w,
          minH: st.minH,
          pad: st.pad,
          font: st.font,
          text: s.text,
          bg,
          stroke,
          textColor: s.color ? STICKY_TEXT : INK,
          kind: 'flow-step',
          textKind: 'flow-step-text',
          unit: id,
          color: s.color,
          forceH: u.direction === 'row' ? h : undefined,
          ...(s.icon ? { icon: { name: s.icon, size: SIZES.icon.step } } : {}),
        })
        return [b.rect, b.text, ...b.icon]
      },
    }
  })
  const body = chain(ctx, id, nodes, {
    direction: u.direction,
    wrap: u.wrap,
    gap: st.gap,
    arrowKind: 'flow-arrow',
    top: title.h,
  })
  const els = title.el ? [title.el, ...body.els] : body.els
  return { unitId: id, type: 'flow', w: Math.max(body.w, title.el?.width ?? 0), h: body.h, top: 0, els }
}

function timelineBlock(ctx: Ctx, u: NTimeline): Block {
  const id = newId(ctx, u.id)
  const cd = SIZES.card
  const title = unitTitle(ctx, id, u.title, cd.w * 2)
  const innerW = cd.w - 2 * cd.pad
  const nodes: ChainNode[] = u.items.map((it) => {
    const cardId = newId(ctx, it.id)
    const parts = [
      { kind: 'tl-date' as const, text: it.date, font: cd.dateFont, color: INK_SUB },
      { kind: 'tl-title' as const, text: it.title, font: cd.titleFont, color: INK },
      { kind: 'tl-owner' as const, text: it.owner, font: cd.ownerFont, color: INK_SUB },
    ]
      .filter((p) => p.text !== '')
      .map((p) => ({ ...p, wrapped: wrapText(p.text, innerW - SAFE_PX, p.font, LINE_HEIGHT) }))
    // アイコンは、カードの左上。文は、その下から
    const head = it.icon ? SIZES.icon.card + cd.inner : 0
    const textH = parts.reduce((a, p) => a + p.wrapped.height, 0) + Math.max(0, parts.length - 1) * cd.inner
    const h = Math.ceil(textH + 2 * cd.pad + head)
    return {
      id: cardId,
      w: cd.w,
      h,
      build: (x, y, rowH) => {
        const cardH = u.direction === 'row' ? rowH : h
        const group = newId(ctx)
        const rect = rectEl(ctx, cardId, { x, y, w: cd.w, h: cardH }, { bg: PAPER, stroke: LINE }, sem('tl-card', id))
        rect.groupIds = [group]
        const out = [rect]
        if (it.icon)
          out.push(
            ...iconElements(
              ctx,
              it.icon,
              { x: x + cd.pad, y: y + cd.pad, size: SIZES.icon.card },
              { color: INK, sem: { unit: id, box: cardId }, groupIds: [group] },
            ),
          )
        let ty = y + cd.pad + head
        for (const p of parts) {
          const t = textEl(
            ctx,
            newId(ctx),
            { x: x + cd.pad, y: ty, w: innerW, h: p.wrapped.height },
            { text: p.wrapped.text, originalText: p.text, fontSize: p.font, color: p.color, autoResize: false },
            sem(p.kind, id, { box: cardId }),
          )
          t.groupIds = [group]
          out.push(t)
          ty += p.wrapped.height + cd.inner
        }
        return out
      },
    }
  })
  const body = chain(ctx, id, nodes, {
    direction: u.direction,
    wrap: u.wrap,
    gap: cd.gap,
    arrowKind: 'tl-arrow',
    top: title.h,
  })
  const els = title.el ? [title.el, ...body.els] : body.els
  return { unitId: id, type: 'timeline', w: Math.max(body.w, title.el?.width ?? 0), h: body.h, top: 0, els }
}

function textBlock(ctx: Ctx, u: NText, kind: 'text' | 'title' = 'text'): Block {
  const id = newId(ctx, u.id)
  const font = SIZES.text[u.size]
  const wrapped = wrapText(u.text, u.width - SAFE_PX, font, LINE_HEIGHT)
  const w = Math.ceil(wrapped.width) + SAFE_PX
  const el = textEl(
    ctx,
    id,
    { x: 0, y: 0, w, h: wrapped.height },
    { text: wrapped.text, originalText: u.text, fontSize: font, autoResize: false },
    sem(kind, id),
  )
  return { unitId: id, type: kind, w, h: wrapped.height, top: 0, els: [el] }
}

/** ボードの題。アイコンがあれば、題の左に（1行目の高さのまん中にそろえる）。 */
function titleBlock(ctx: Ctx, title: string, icon: IconName | undefined): Block {
  const size = SIZES.icon.title
  const shift = icon ? size + SIZES.icon.gap * 2 : 0
  const block = textBlock(ctx, { type: 'text', text: title, size: 'title', width: SIZES.titleWidth - shift }, 'title')
  if (!icon) return block
  const text = block.els[0]!
  text.x += shift
  const lineH = SIZES.titleFont * LINE_HEIGHT
  const iconY = Math.max(0, (lineH - size) / 2)
  // 人が題を動かしても、アイコンがいっしょに動くように、同じ組にする
  const group = newId(ctx)
  text.groupIds = [group]
  const els = iconElements(
    ctx,
    icon,
    { x: 0, y: iconY, size },
    { color: INK, sem: { unit: block.unitId, box: text.id }, groupIds: [group] },
  )
  block.els.push(...els)
  block.w += shift
  block.h = Math.max(block.h, iconY + size)
  return block
}

/** そろえた単位から、かたまりを作る。 */
export function buildBlock(ctx: Ctx, unit: NUnit): Block {
  switch (unit.type) {
    case 'section':
      return sectionBlock(ctx, unit)
    case 'note':
      return noteBlock(ctx, unit)
    case 'flow':
      return flowBlock(ctx, unit)
    case 'timeline':
      return timelineBlock(ctx, unit)
    case 'text':
      return textBlock(ctx, unit)
  }
}

/** かたまりの中の要素を、ボードの上の位置へずらす（置いた位置の記録も合わせる）。 */
export function placeBlock(block: Block, x: number, y: number): BoardElement[] {
  for (const el of block.els) {
    el.x += x
    el.y += y
    const s = el.customData?.sem
    if (s) s.placed = [el.x, el.y, el.width, el.height]
  }
  return block.els
}

export interface PlacedUnit {
  unitId: string
  type: Block['type']
  x: number
  y: number
  w: number
  h: number
}

/** かたまりを並べる。返すのは、それぞれの左上の位置。 */
export function arrange(blocks: Block[], hint: LayoutHint, origin: { x: number; y: number }): PlacedUnit[] {
  const type = hint.type ?? 'auto'
  const rows: Block[][] = []
  if (type === 'row') {
    rows.push(blocks)
  } else if (type === 'column') {
    for (const b of blocks) rows.push([b])
  } else if (type === 'grid' && hint.columns) {
    for (let i = 0; i < blocks.length; i += hint.columns) rows.push(blocks.slice(i, i + hint.columns))
  } else {
    // auto: 幅に合わせて折り返す
    let row: Block[] = []
    let w = 0
    for (const b of blocks) {
      const next = w + (row.length ? SIZES.gapX : 0) + b.w
      if (row.length && next > SIZES.maxRowWidth) {
        rows.push(row)
        row = []
        w = 0
      }
      w += (row.length ? SIZES.gapX : 0) + b.w
      row.push(b)
    }
    if (row.length) rows.push(row)
  }
  // 格子のときは、列の幅をそろえる
  const colW: number[] = []
  if (type === 'grid')
    for (const row of rows)
      row.forEach((b, i) => {
        colW[i] = Math.max(colW[i] ?? 0, b.w)
      })
  const out: PlacedUnit[] = []
  let y = origin.y
  for (const row of rows) {
    const top = Math.max(0, ...row.map((b) => b.top))
    const h = Math.max(0, ...row.map((b) => b.h))
    let x = origin.x
    row.forEach((b, i) => {
      out.push({ unitId: b.unitId, type: b.type, x, y: y + top, w: b.w, h: b.h })
      x += (type === 'grid' ? colW[i]! : b.w) + SIZES.gapX
    })
    y += top + h + SIZES.gapY
  }
  return out
}

export interface LayoutResult {
  elements: BoardElement[]
  units: PlacedUnit[]
}

export interface LayoutOptions {
  /** 乱数（テストでは種つき）。無ければ Web Crypto */
  rng?: Rng
  now?: number
  origin?: { x: number; y: number }
  /** すでにボードにある要素（ID と重なりの順を、ぶつからないようにする。要素の数の上限も見る） */
  existing?: readonly BoardElement[]
}

export function makeCtx(opts: LayoutOptions = {}): Ctx {
  const used = new Set<string>()
  for (const e of opts.existing ?? []) if (e && typeof e.id === 'string') used.add(e.id)
  return { rng: opts.rng ?? cryptoRng(), now: opts.now ?? Date.now(), usedIds: used }
}

/**
 * 頼み方（意味の単位）から、新しいボードの要素を作る。頼み方は中で確かめる（だめなら BoardRequestError）。
 * 作った要素は、重なり0・はみ出し0（見積もりで。test/layout.test.ts）。
 */
export function layoutBoard(req: unknown, opts: LayoutOptions = {}): LayoutResult {
  const { request } = checkBoardRequest(req, { existing: opts.existing })
  const ctx = makeCtx(opts)
  const origin = opts.origin ?? { x: 0, y: 0 }
  const elements: BoardElement[] = []
  const units: PlacedUnit[] = []
  let y = origin.y
  if (request.title) {
    const block = titleBlock(ctx, request.title, request.titleIcon)
    elements.push(...placeBlock(block, origin.x, y))
    units.push({ unitId: block.unitId, type: 'title', x: origin.x, y, w: block.w, h: block.h })
    y += block.h + SIZES.titleGap
  }
  const blocks = request.units.map((u) => buildBlock(ctx, u))
  const placed = arrange(blocks, request.layout, { x: origin.x, y })
  blocks.forEach((b, i) => {
    elements.push(...placeBlock(b, placed[i]!.x, placed[i]!.y))
  })
  units.push(...placed)
  assignIndices(elements, topIndex(opts.existing ?? []))
  return { elements, units }
}
