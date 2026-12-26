// デッキの見た目（テーマと共通の CSS）を、HTML のスライドの枠へ渡す形にする（TG-5）。
// 部屋の文書からも（直す画面・見せる画面）、公開リンクの答え（`theme` は変えた所だけ、`css` は HTML のスライドがあるときだけ）からも。
import { checkThemeValue, DEFAULT_THEME, readDeckCss, readTheme, type Theme, THEME_KEYS, themeVars } from '@app/slides'
import type * as Y from 'yjs'

export interface DeckLook {
  css: string
  vars: Record<string, string>
  /** 枠を使わない絵（並びの縮んだ絵・描けないときの代わり）の地の色と文字の色。 */
  bg: string
  text: string
  /** テーマの色（`<bp-chart>` を描く色。TJ-3 の `slideHtmlForFrame`）。 */
  colors: Theme['colors']
}

const lookOf = (theme: Theme, css: string): DeckLook => ({
  css,
  vars: themeVars(theme),
  bg: theme.colors.bg,
  text: theme.colors.text,
  colors: theme.colors,
})

export function deckLook(doc: Y.Doc): DeckLook {
  return lookOf(readTheme(doc), readDeckCss(doc))
}

/** 公開リンクの答えの `theme`・`css`（形の合わないものは既定のまま）。 */
export function publicLook(theme: unknown, css: unknown): DeckLook {
  const out = structuredClone(DEFAULT_THEME)
  if (typeof theme === 'object' && theme !== null) {
    for (const key of THEME_KEYS) {
      const val = (theme as Record<string, unknown>)[key]
      if (val === undefined || checkThemeValue(key, val) !== null) continue
      ;(out as unknown as Record<string, unknown>)[key] = structuredClone(val)
    }
  }
  return lookOf(out, typeof css === 'string' ? css : '')
}

/** 同じ見た目か（描き直すかを決める）。 */
export const sameLook = (a: DeckLook, b: DeckLook) =>
  a.css === b.css && JSON.stringify(a.vars) === JSON.stringify(b.vars)
