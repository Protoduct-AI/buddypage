// 文字の幅と高さの見積もり、行の折り返し。DOM も canvas も使わない（workerd で動く）。SPEC v06 2.3。
//
// やり方:
//   - 書体のファイルから作った「文字ごとの送り幅」の表（font-metrics.generated.ts）を使う。表の値は、見た目 C の
//     書体（Inter、Noto Sans JP）と、結びつけが無いときの Helvetica の代わり（Arimo）の、いちばん広いもの。
//   - 表に無い文字（かな、漢字、全角の記号、ほかの言葉の文字）は 1em。結合文字・異体字セレクタ・ZWJ は 0。
//   - 絵文字は、見た目の1文字（書記素）ごとに 1.5em（Apple Color Emoji などは 1em を超えうる。レビューの軽い指摘6）。
//   - 2文字を並べると広がる組（Inter のカーニングと、文脈で替わる字形）は、その分を足す。
//   - 折り返しは自分で決めて、改行を入れた文を Excalidraw に渡す（Excalidraw に折り返させない）。
// 試作C（board-sync/src/board/measure.ts）の作りを、見た目 C の書体と、書記素ごとの絵文字に替えて書き直した。
import { ADVANCES, PAIR_PLUS } from './font-metrics.generated'

const WIDTHS = new Map<number, number>()
for (let i = 0; i < ADVANCES.length; i += 2) WIDTHS.set(ADVANCES[i]!, ADVANCES[i + 1]!)
const PAIRS = new Map<number, number>()
for (let i = 0; i < PAIR_PLUS.length; i += 3) PAIRS.set(PAIR_PLUS[i]! * 0x110000 + PAIR_PLUS[i + 1]!, PAIR_PLUS[i + 2]!)

/** 絵文字1つ（書記素）の幅（em）。 */
export const EMOJI_EM = 1.5

function isZeroWidth(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) || // 結合用のダイアクリティカルマーク
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) || // 結合用の記号（キーキャップの U+20E3 も）
    (cp >= 0x3099 && cp <= 0x309a) || // 結合用の濁点・半濁点
    (cp >= 0xfe00 && cp <= 0xfe0f) || // 異体字セレクタ
    (cp >= 0xe0000 && cp <= 0xe007f) || // タグ（地域の旗）
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    (cp >= 0x180b && cp <= 0x180f) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d || // ZWJ
    cp === 0x2060 ||
    cp === 0xfeff ||
    cp === 0x00ad // ソフトハイフン（折り返さないので出ない）
  )
}

/**
 * 絵文字として出うる書記素か。絵文字の性質を持つ文字、地域の旗の文字、キーキャップ（U+20E3）、
 * 絵文字の形を選ぶ異体字セレクタ（U+FE0F）のどれかを含む。©・™ など、文字の形でも出るものも含める（広い側に倒す）。
 */
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣|️|[\u{1F3FB}-\u{1F3FF}]/u

/** 1文字（コードポイント）の幅。単位は em。絵文字の扱いは書記素の側（`graphemeEm`）。 */
export function charEm(cp: number): number {
  if (cp === 0x09) return 4 * charEm(0x20) // タブは空白4つぶん
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0
  if (isZeroWidth(cp)) return 0
  const w = WIDTHS.get(cp)
  return w === undefined ? 1 : w / 1000
}

/** 見た目の1文字（書記素）の幅（em）。 */
export function graphemeEm(g: string): number {
  if (EMOJI_RE.test(g)) return EMOJI_EM
  let em = 0
  let prev = -1
  for (const ch of g) {
    const cp = ch.codePointAt(0)!
    em += charEm(cp)
    if (prev >= 0) em += pairEm(prev, cp)
    prev = cp
  }
  return em
}

/** 2文字を並べたときの広がり（em）。 */
function pairEm(a: number, b: number): number {
  const d = PAIRS.get(a * 0x110000 + b)
  return d === undefined ? 0 : d / 1000
}

function lastCp(s: string): number {
  const last = [...s].pop()
  return last === undefined ? -1 : last.codePointAt(0)!
}

/** 書記素の境目の広がり（絵文字の書記素は、組を作らない）。 */
function boundaryEm(left: string, right: string): number {
  if (left === '' || right === '' || EMOJI_RE.test(left) || EMOJI_RE.test(right)) return 0
  const a = lastCp(left)
  const b = right.codePointAt(0)!
  return a < 0 ? 0 : pairEm(a, b)
}

let segmenter: Intl.Segmenter | null | undefined

/** 見た目の1文字（書記素）に分ける。Intl.Segmenter が無ければコードポイントで分ける。 */
export function graphemes(text: string): string[] {
  if (segmenter === undefined) {
    try {
      segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    } catch {
      segmenter = null
    }
  }
  if (!segmenter) return [...text]
  const out: string[] = []
  for (const s of segmenter.segment(text)) out.push(s.segment)
  return out
}

/** 1行の幅（px）。改行を含まない文を渡す。 */
export function lineWidth(text: string, fontSize: number): number {
  return extendEm(0, '', graphemes(text)).em * fontSize
}

/**
 * 幅 em（単位 em）・最後の書記素 last の文の後ろに、書記素の並び gs を足したときの幅と、最後の書記素。足し方は
 * `lineWidth` と同じ順（1つずつ、前の書記素との境目を足す）なので、つないだ文を最初から測った値と、1ビットも違わない。
 * 折り返しは、行に かたまり を足すたびにこれで伸ばす（行全体を測り直すと、行の長さの2乗の手間になる。TF-2）。
 */
function extendEm(em: number, last: string, gs: readonly string[]): { em: number; last: string } {
  let prev = last
  for (const g of gs) {
    em += graphemeEm(g) + boundaryEm(prev, g)
    prev = g
  }
  return { em, last: prev }
}

/** 測る関数の形。ブラウザー（T3a-7）では canvas の実測に、テストでは書体のファイルの実測に差し替えて、同じ検査を回す。 */
export type MeasureLine = (line: string, fontSize: number, fontFamily: number) => number

/** 見積もり（表から）。 */
export const estimateLine: MeasureLine = (line, fontSize) => lineWidth(line, fontSize)

// ---- 折り返し ----

/** 行の頭に置かない文字（行頭禁則）。前の文字にくっつける。 */
const NO_LINE_START = new Set(
  [
    ...'、。，．,.・：；:;？！?!）〕］｝〉》」』】〙〗｠»)]}ー～〜…‥ゝゞヽヾ々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ％%‰℃°’”"',
  ].map((c) => c.codePointAt(0)!),
)
/** 行の終わりに置かない文字（行末禁則）。次の文字にくっつける。 */
const NO_LINE_END = new Set([...'（〔［｛〈《「『【〘〖｟«([{‘“￥＄$¥＃#'].map((c) => c.codePointAt(0)!))

/** 文字と文字の間で折り返してよい文字（かな、漢字、全角、絵文字）。 */
function isCjk(g: string): boolean {
  const cp = g.codePointAt(0)!
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) || // 部首、かな、漢字、CJK の記号
    (cp >= 0xac00 && cp <= 0xd7af) || // ハングル
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xffef) || // 全角・半角の形
    (cp >= 0x20000 && cp <= 0x3ffff) ||
    EMOJI_RE.test(g)
  )
}

function isSpace(cp: number): boolean {
  return cp === 0x20 || cp === 0x09 || cp === 0x3000 || cp === 0xa0
}

interface Piece {
  text: string
  /** 書記素の並び（折り返しで、分け直さない）。 */
  gs: string[]
  width: number
  space: boolean
}

/**
 * 1つの段落を「途中で折り返さない かたまり」に分ける。
 *   - 英数字の語は1つのかたまり。
 *   - かな・漢字は1文字ずつ。ただし行頭禁則の文字は前に、行末禁則の文字は次にくっつける。
 *   - 空白は別のかたまり（行の終わりに来たら捨てる）。
 */
function pieces(paragraph: string, fontSize: number): Piece[] {
  const out: Piece[] = []
  let glueNext = false
  /** 直前の、空白でない書記素（長い語で毎回分け直さない） */
  let prevG: string | undefined
  for (const g of graphemes(paragraph)) {
    const cp = g.codePointAt(0)!
    const last = out[out.length - 1]
    if (isSpace(cp)) {
      if (last?.space) {
        last.text += g
        last.gs.push(g)
      } else out.push({ text: g, gs: [g], width: 0, space: true })
      glueNext = false
      prevG = undefined
      continue
    }
    const cjk = isCjk(g)
    const lastG = last && !last.space ? prevG : undefined
    const attach =
      last !== undefined &&
      !last.space &&
      (glueNext || NO_LINE_START.has(cp) || (!cjk && lastG !== undefined && !isCjk(lastG)))
    if (attach) {
      last!.text += g
      last!.gs.push(g)
    } else out.push({ text: g, gs: [g], width: 0, space: false })
    glueNext = NO_LINE_END.has(cp)
    prevG = g
  }
  for (const p of out) p.width = extendEm(0, '', p.gs).em * fontSize
  return out
}

/** 幅に収まらない かたまり を、見た目の1文字ごとに切る。 */
function hardBreak(piece: Piece, maxWidth: number, fontSize: number): Piece[] {
  const out: Piece[] = []
  let cur: string[] = []
  let at = { em: 0, last: '' }
  for (const g of piece.gs) {
    const next = extendEm(at.em, at.last, [g])
    if (cur.length > 0 && next.em * fontSize > maxWidth) {
      out.push({ text: cur.join(''), gs: cur, width: at.em * fontSize, space: false })
      cur = [g]
      at = extendEm(0, '', [g])
      continue
    }
    cur.push(g)
    at = next
  }
  if (cur.length > 0) out.push({ text: cur.join(''), gs: cur, width: at.em * fontSize, space: false })
  return out
}

export interface Wrapped {
  /** 折り返した行 */
  lines: string[]
  /** いちばん長い行の幅（px。見積もり） */
  width: number
  /** 行数 × 文字の大きさ × 行の高さ（px） */
  height: number
  /** 改行でつないだ文（Excalidraw の text に入れる） */
  text: string
}

/**
 * 文を、幅 maxWidth に収まるように折り返す。maxWidth が無限なら、もとの改行だけで分ける。
 * 1文字も入らないほど狭いときは、1行に1文字を置く（幅は maxWidth を超える。呼ぶ側が最小の幅を守る）。
 */
export function wrapText(text: string, maxWidth: number, fontSize: number, lineHeight: number): Wrapped {
  const lines: string[] = []
  const normalized = text.replace(/\r\n?/g, '\n')
  for (const paragraph of normalized.split('\n')) {
    if (!Number.isFinite(maxWidth)) {
      lines.push(paragraph)
      continue
    }
    let line = ''
    /** 今の行の幅（em）と最後の書記素（足すたびに伸ばす。測り直さない）。 */
    let at = { em: 0, last: '' }
    // 行の終わりの空白は、幅に数えず、行にも入れない
    let pending: Piece | null = null
    const queue = pieces(paragraph, fontSize)
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i]!
      if (p.space) {
        if (line !== '') pending = p // 行の頭の空白は捨てる
        continue
      }
      if (p.width > maxWidth) {
        // 長い語（URL など）や、禁則でつながった長いかたまり。文字ごとに切って、続きとして並べ直す
        const parts = hardBreak(p, maxWidth, fontSize)
        if (parts.length > 1) {
          queue.splice(i, 1, ...parts)
          i--
          continue
        }
      }
      const fresh = extendEm(0, '', p.gs)
      const withSpace = pending ? extendEm(at.em, at.last, pending.gs) : at
      const candidate = line === '' ? fresh : extendEm(withSpace.em, withSpace.last, p.gs)
      if (line !== '' && candidate.em * fontSize > maxWidth) {
        lines.push(line)
        line = p.text
        at = fresh
      } else {
        line = line === '' ? p.text : line + (pending?.text ?? '') + p.text
        at = candidate
      }
      pending = null
    }
    lines.push(line)
  }
  let widest = 0
  for (const l of lines) widest = Math.max(widest, lineWidth(l, fontSize))
  return { lines, width: widest, height: lines.length * fontSize * lineHeight, text: lines.join('\n') }
}

/** 文字の数（コードポイント）。上限の数え方。 */
export function charCount(s: string): number {
  let n = 0
  for (const _ of s) n++
  return n
}
