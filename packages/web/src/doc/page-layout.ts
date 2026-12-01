// 文書の紙の置き方（T2b-13。SPEC v08 3章の D10・D22）。文書の画面（index.tsx）が、画面の中の幅から決める。
//
// - ページの幅（D22。文書に付く。`@app/shared` の PageWidth）: ふつう 720px・広い 960px・いっぱい（画面の幅まで）。
//   値は tokens.css の `--size-doc`・`--size-doc-wide` と同じ。
// - コメントの出方（D10）: 本文の右に、カードの列（288px＋間 24px）を置けるだけの幅があればカード、無ければ
//   本文の右の余白にアイコン。カードを置くときは、本文を真ん中に置けるならそのまま、置けなければ本文とカードの組を
//   真ん中に寄せる（本文が左へずれる）。それでも入らなければ、本文を 640px まで狭めてカードを出す。左のタブの欄
//   （T2b-9。広い画面だけ）には重ねない。
// - 「いっぱい」の本文は、左のタブの欄とカードの列を除いた残りの全部（左右の余白 24px ずつは残す）。
// - アイコンの列（40px）は、コメントのある文書でだけ、本文の右の余白を広げて置く（無い文書の本文を狭めない）。
import type { PageWidth } from '@app/shared'

/** 本文の最大の幅（px）。「いっぱい」は上限なし。 */
export const PAGE_BODY_PX: Record<PageWidth, number> = { normal: 720, wide: 960, full: Number.POSITIVE_INFINITY }
/** 紙の左右の余白（px。`px-6`）。 */
export const PAGE_PAD_PX = 24
/** 横のカードの幅と、本文との間（px）。 */
export const CARD_PX = 288
export const CARD_GAP_PX = 24
/** 余白のアイコンの列の幅（px）。 */
export const ICON_COLUMN_PX = 40
/** 左のタブの欄の幅（px。`w-56`）と、出る画面の中の幅（`@6xl` = 72rem）。 */
export const TAB_RAIL_PX = 224
export const TAB_RAIL_MIN_CONTAINER_PX = 1152
/**
 * カードを置くとき、本文に残す最低の幅（px）。本文（ふつう・広い）がカードの列と入りきらないときは、ここまで本文を
 * 狭めてカードを出す（1280px の画面で、左のタブの欄があってもカードを出すため）。これより狭くなるならアイコンにする。
 */
export const CARDS_MIN_BODY_PX = 640

export type CommentPlacement = 'cards' | 'icons' | 'none'

export interface PageLayoutInput {
  /** 文書の画面の中の幅（px。右のコメントの欄を開いていれば、その分は除いた幅）。 */
  container: number
  width: PageWidth
  /** 左のタブの欄を出しているか（出すのは広い画面だけ。ここで幅を見て決める）。 */
  tabs: boolean
  /** コメントを読める人か（閲覧の人・公開リンクは false）。 */
  comments: boolean
  /** 本文に印のある、開いているスレッドがあるか（アイコンの列を空けるか）。 */
  hasMarks: boolean
}

export interface PageLayout {
  placement: CommentPlacement
  /** 紙（article）の外の幅（px。余白とカード・アイコンの列を含む）。null は上限なし。 */
  articleMax: number | null
  /** 紙の左の位置（px。null は真ん中に置く `mx-auto`）。 */
  articleLeft: number | null
  /** 紙の右の余白（px。カード・アイコンの列を含む）。 */
  padEnd: number
  /** 本文の幅（px。測りやすいように。上限なしなら、紙の中の残り）。 */
  body: number
}

export function pageLayout({ container, width, tabs, comments, hasMarks }: PageLayoutInput): PageLayout {
  const rail = tabs && container >= TAB_RAIL_MIN_CONTAINER_PX ? TAB_RAIL_PX : 0
  const side = CARD_PX + CARD_GAP_PX
  const want = PAGE_BODY_PX[width]
  const pads = PAGE_PAD_PX * 2
  // カードの列は、本文に印のあるコメントがあるときだけ空ける（無い文書の本文を狭めない）。
  if (comments && hasMarks) {
    // カードを置けるか: 本文の最低の幅＋余白＋カードの列が、タブの欄の右に入るか。本文は、入る分だけ（決めた幅まで）。
    const room = container - rail - pads - side
    if (room >= CARDS_MIN_BODY_PX) {
      const body = Math.min(want, room)
      const outer = body + pads + side
      // 本文を真ん中に置けるなら、そのまま（カードは右の余白に入る）。置けなければ、組を真ん中へ（タブの欄の右から）。
      const centred = (container - (body + pads)) / 2
      const left =
        centred >= rail && container - centred - (body + pads) >= side
          ? centred
          : Math.max(rail, (container - outer) / 2)
      return { placement: 'cards', articleMax: outer, articleLeft: Math.floor(left), padEnd: PAGE_PAD_PX + side, body }
    }
  }
  const icons = comments && hasMarks ? ICON_COLUMN_PX : 0
  const placement: CommentPlacement = comments ? 'icons' : 'none'
  if (!Number.isFinite(want)) {
    const body = Math.max(0, container - rail - pads - icons)
    return { placement, articleMax: null, articleLeft: rail || null, padEnd: PAGE_PAD_PX + icons, body }
  }
  const outer = want + pads + icons
  // 真ん中に置くと左のタブの欄に重なるなら、欄の右から置く（入りきらないときは右へはみ出さず、本文を狭める）。
  const centred = (container - outer) / 2
  const articleLeft = rail > 0 && centred < rail ? rail : null
  const body = Math.max(0, Math.min(want, container - (articleLeft ?? 0) - pads - icons))
  return { placement, articleMax: outer, articleLeft, padEnd: PAGE_PAD_PX + icons, body }
}
