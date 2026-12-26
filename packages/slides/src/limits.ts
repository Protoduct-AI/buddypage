// スライドの上限と、絵の大きさ（SPEC v07 5.2）。部屋（TL-2）、道具（TL-3）、画面（TL-4・TL-5）が同じ数を読む。
// 値は仮のもの（5.2 の「上限（仮の値）」）。

/** 絵の大きさ（px）。画面はこの大きさで描き、合わせて縮める。 */
export const SLIDE_WIDTH = 1280
export const SLIDE_HEIGHT = 720

/** 1つのデッキの、生きたスライドの数。 */
export const MAX_SLIDES = 200

/** 1つの欄の字数（コードポイントで数える。改行は1字）。 */
export const MAX_SLOT_CHARS = 5_000

/** 箇条書き・番号つきの入れ子の段（いちばん外が1段）。 */
export const MAX_LIST_LEVELS = 2

/** 順の印の長さ（部屋の検査）。何度も同じ所へ入れると印は伸びる。越えたら画面が並びを詰め直す（TL-4）。 */
export const MAX_ORDER_KEY_CHARS = 64

/** 発表者ノートの字数（TQ-10。SPEC_parity 4.1・5.1。仮）。ノートは型に属さない、スライドごとの欄（`notes`）。 */
export const MAX_NOTES_CHARS = 5_000

/** 本文の欄（`body`・`body2`）の表の大きさ（TQ-10。SPEC_parity 5.1。仮。v08 B2）。行は見出しの行も数える。 */
export const MAX_TABLE_COLS = 5
export const MAX_TABLE_ROWS = 8

/** 本文の欄1つに置けるグラフ（言語 `chart` のコードの塊）の数（TQ-10。仮）。 */
export const MAX_CHARTS_PER_SLOT = 1

/** 章の題の字数（TQ-10。SPEC_parity 5.1。仮。コードポイントで数える）。 */
export const MAX_CHAPTER_CHARS = 80

// HTML のスライド（SPEC_slides_ext_v01 5.2。TG-1）。仮の値。大きさは UTF-8 のバイト。

/** 1枚のソース。 */
export const MAX_HTML_BYTES = 256 * 1024

/** 共通の CSS。 */
export const MAX_DECK_CSS_BYTES = 64 * 1024

/** デッキのソースの合計（全部のスライドのソースと共通の CSS）。 */
export const MAX_DECK_HTML_BYTES = 4 * 1024 * 1024

/** 1枚が指す画像の数。 */
export const MAX_HTML_IMAGES = 12

/** 1枚の枠へ渡す画像の合計（越えた分は灰色の箱）。 */
export const MAX_HTML_IMAGE_BYTES = 20 * 1024 * 1024

/** 描いた結果の一覧（8.4）: 1枚の項目の数と、文字の合計。 */
export const MAX_MEASURE_ITEMS = 400
export const MAX_MEASURE_CHARS = 20_000
