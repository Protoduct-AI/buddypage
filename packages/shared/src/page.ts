// ページ（段P）の持ち方と決まり（TP-2。SPEC v07 4.1・4.3）。部屋（packages/api/src/page/）と、ページの画面（TP-4）と、
// 道具（TP-3）が、同じ値を使う。
//
// 部屋の Yjs 文書の中身は、根が2つだけ:
//   `source`  ソースの文字（Y.Text）。素の文字だけ（書式・埋め込み・入れ子の型を持たない）。
//   `page`    ページの決まり事（Y.Map）。キーは `format` だけで、値は `PAGE_FORMATS` の文字の1つ。
//             **`format` が無いときは `html` として読む**（作ったばかりの空のページ、`format` を書く前の版）。
// 形を部屋の中に持つのは、版と一緒に戻すため（4.1）。

/** ページの形。この4つだけ。 */
export const PAGE_FORMATS = ['html', 'react', 'svg', 'mermaid'] as const
export type PageFormat = (typeof PAGE_FORMATS)[number]
export const isPageFormat = (value: unknown): value is PageFormat =>
  typeof value === 'string' && (PAGE_FORMATS as readonly string[]).includes(value)

/** `format` が無いときの形。 */
export const PAGE_DEFAULT_FORMAT: PageFormat = 'html'

/** 根の名前。 */
export const PAGE_SOURCE_KEY = 'source'
export const PAGE_META_KEY = 'page'
/** `page` の中の、形のキー。 */
export const PAGE_FORMAT_FIELD = 'format'

export const PAGE_LIMITS = {
  /** ソースの大きさの上限（UTF-8 のバイト数。4.3。1通 1 MiB の決まりとは別に、部屋に入った後の合計に掛かる）。 */
  sourceBytes: 1024 * 1024,
} as const

/**
 * ページの決まりの版（TP-2）。文書・ボード・スライドとは別に数える。部屋は、ページの接続にこの版を名乗らせる（違えば、その画面は
 * 編集できず「読み直してください」）。版・復元の写しの形（`yjs-update-v1;rules=<版>`）にも入る。
 *   none    TP-2 の前。部屋はどの書き込みも断っていた（`ROOM_RULES_VERSION` を名乗っていた）。版 1。
 *   source  TP-2。根 `source`（素の文字）と `page`（`format` だけ）。版 2。
 * **ページの決まり（このファイルの持ち方・上限、`packages/api/src/page/` の部屋の検査）を変えたら、版を足して
 * `PAGE_RULES_TARGET` を進める。**
 */
export const PAGE_RULES = { none: 1, source: 2 } as const
export type PageRulesVersion = (typeof PAGE_RULES)[keyof typeof PAGE_RULES]
/** 部屋がページに使う版。ページの画面（TP-4）は、この版を名乗る。 */
export const PAGE_RULES_TARGET: PageRulesVersion = PAGE_RULES.source
