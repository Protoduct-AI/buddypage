// セルの書式（太字・斜体・文字色・背景色・そろえ）と列の幅（TS-5。SPEC v07 6.3 の set_format・set_column_width）。
//
// - **持ち方**: シートごとの3つめの配列 `styles`（`@app/ykv`。キーはセルと同じ `行ID:列ID`、値は書式の文字 `styleCode`）。
//   値（`cells`）・数の形（`formats`）と別の配列にする（S25 と同じ理由: 1人が太字にし、同時に別の人が値や数の形を変えても、
//   どちらも残る）。**同じセルの書式どうしは、後に書いた方が全部を持つ**（1人が太字、同時に別の人が赤にすると、片方だけが残る。
//   仮の決め。書式の項目ごとに配列を分けると、構造が4倍になる）。
// - **色は、名前の決まった7色だけ**（文字色と背景色で同じ名前）。値は名前で持ち、見た目はトークン（明るい・暗い画面で替わる）で
//   決める。どの文字色をどの背景色に重ねても 4.5:1 以上（WCAG 2.2 の 1.4.3。tokens.json の値で確かめた）。任意の色（#rrggbb）は
//   入れない（暗い画面で読めなくなる・CSS に値を入れる道を作らない）。
// - **列の幅**: シートのマップ `colWidths`（Y.Map。列の ID → 幅の px、整数）。無い列は既定の幅。
// - 書式の文字は短い決まった形（`b;i;fg=red;bg=yellow;h=center`。項目の順は決まっている）。部屋は `parseStyleCode` で確かめ、
//   読めない・決まった順でない文字は断る（同じ書式に2つの書き方を作らない）。

export const SHEET_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const
export type SheetColor = (typeof SHEET_COLORS)[number]

export const H_ALIGNS = ['left', 'center', 'right'] as const
export type HAlign = (typeof H_ALIGNS)[number]

export interface CellStyle {
  bold?: true
  italic?: true
  /** 文字色。 */
  color?: SheetColor
  /** 背景色。 */
  fill?: SheetColor
  /** 横のそろえ（無ければ、値の種類で決まる: 数は右、真偽は中、ほかは左）。 */
  align?: HAlign
}

const isColor = (v: unknown): v is SheetColor =>
  typeof v === 'string' && (SHEET_COLORS as readonly string[]).includes(v)
const isAlign = (v: unknown): v is HAlign => typeof v === 'string' && (H_ALIGNS as readonly string[]).includes(v)

/** 書式の文字の上限（決まった形の最長より長い）。 */
export const MAX_STYLE_CODE_CHARS = 64

/** 書式を文字にする（空の書式は ''。配列には入れない＝書式を外す）。 */
export function styleCode(s: CellStyle): string {
  const parts: string[] = []
  if (s.bold) parts.push('b')
  if (s.italic) parts.push('i')
  if (s.color) parts.push(`fg=${s.color}`)
  if (s.fill) parts.push(`bg=${s.fill}`)
  if (s.align) parts.push(`h=${s.align}`)
  return parts.join(';')
}

/** 書式の文字を読む。決まった形でなければ null（部屋は断る）。空の文字も null（書式を外すときは、項目を消す）。 */
export function parseStyleCode(code: unknown): CellStyle | null {
  if (typeof code !== 'string' || code.length === 0 || code.length > MAX_STYLE_CODE_CHARS) return null
  const s: CellStyle = {}
  for (const part of code.split(';')) {
    if (part === 'b' && !s.bold) s.bold = true
    else if (part === 'i' && !s.italic) s.italic = true
    else if (part.startsWith('fg=') && isColor(part.slice(3)) && !s.color) s.color = part.slice(3) as SheetColor
    else if (part.startsWith('bg=') && isColor(part.slice(3)) && !s.fill) s.fill = part.slice(3) as SheetColor
    else if (part.startsWith('h=') && isAlign(part.slice(2)) && !s.align) s.align = part.slice(2) as HAlign
    else return null
  }
  // 決まった順で書いたものだけ（同じ書式の書き方を1つにする）。
  return styleCode(s) === code ? s : null
}

/** 書式の一部の変更（null はその項目を外す、undefined は触らない）。 */
export interface StylePatch {
  bold?: boolean | null
  italic?: boolean | null
  color?: SheetColor | null
  fill?: SheetColor | null
  align?: HAlign | null
}

/** 今の書式に変更を当てる。 */
export function applyStylePatch(base: CellStyle | null | undefined, patch: StylePatch): CellStyle {
  const s: CellStyle = { ...(base ?? {}) }
  if (patch.bold !== undefined) {
    if (patch.bold) s.bold = true
    else delete s.bold
  }
  if (patch.italic !== undefined) {
    if (patch.italic) s.italic = true
    else delete s.italic
  }
  if (patch.color !== undefined) {
    if (patch.color) s.color = patch.color
    else delete s.color
  }
  if (patch.fill !== undefined) {
    if (patch.fill) s.fill = patch.fill
    else delete s.fill
  }
  if (patch.align !== undefined) {
    if (patch.align) s.align = patch.align
    else delete s.align
  }
  return s
}

/** 変更が、何かを変えようとしているか。 */
export function isEmptyStylePatch(p: StylePatch): boolean {
  return (
    p.bold === undefined &&
    p.italic === undefined &&
    p.color === undefined &&
    p.fill === undefined &&
    p.align === undefined
  )
}

// ---------------------------------------------------------------- 列の幅

/** 既定の列の幅（px。画面の格子の COL_W と同じ）。 */
export const DEFAULT_COL_WIDTH = 112
/** 列の幅の下限と上限（px）。 */
export const MIN_COL_WIDTH = 32
export const MAX_COL_WIDTH = 800

export function isColWidth(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= MIN_COL_WIDTH && v <= MAX_COL_WIDTH
}

export const clampColWidth = (w: number) => Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(w)))
