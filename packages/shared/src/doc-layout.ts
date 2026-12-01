// 文書のページの幅（T2b-13。SPEC v08 3章の D22）。幅は文書に付く（見る人ごとではない）。API（表 `artifacts` の
// `page_width`。移行 0012）と、文書の画面・公開リンクの画面が、同じ値を使う。

/** ページの幅。ふつう（720px）・広い（960px）・いっぱい（画面の幅まで）。 */
export const PAGE_WIDTHS = ['normal', 'wide', 'full'] as const
export type PageWidth = (typeof PAGE_WIDTHS)[number]

export const isPageWidth = (value: unknown): value is PageWidth =>
  typeof value === 'string' && (PAGE_WIDTHS as readonly string[]).includes(value)

/** 決めていない文書（列が空。移行の前に作った文書を含む）の幅。 */
export const PAGE_WIDTH_DEFAULT: PageWidth = 'normal'

/** 表から読んだ値を幅にする（空・知らない値は、ふつう）。 */
export const pageWidthOf = (value: unknown): PageWidth => (isPageWidth(value) ? value : PAGE_WIDTH_DEFAULT)
