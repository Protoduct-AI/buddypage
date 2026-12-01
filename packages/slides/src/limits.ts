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
