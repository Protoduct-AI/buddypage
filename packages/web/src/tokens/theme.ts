// 見た目の切り替えは、このファイルだけで行う（SPEC 4.2 の決まり1、4.3）。
//
// 見た目（色・丸み・影・余白・書体）は tokens.css の `[data-theme="…"]` で決まる。部品は、色の値や
// px の丸みを直に書かず、トークン（CSS 変数）を引く（`bun run lint:tokens` が見張る）。だから、
// 下の DEFAULT_THEME を変えるだけで、画面全体の見た目が入れ替わる。
//
// 見た目は C に決まった（2026-11-24、本人。T1-12 で確定として反映）。A と B は設定の値として残す。

/** tokens.css にある見た目。`base` は案1（`:root` の値。data-theme を付けない）。 */
export const THEMES = ['base', 'u-a', 'u-b', 'u-c'] as const
export type ThemeName = (typeof THEMES)[number]

/** 既定の見た目。A は 'u-a'、B は 'u-b'、C は 'u-c'。 */
export const DEFAULT_THEME: ThemeName = 'u-c'

/** 暗い画面を持つ見た目と、その data-theme の値。いま持っているのは C だけ。 */
export const DARK_VARIANTS: Partial<Record<ThemeName, string>> = { 'u-c': 'u-c-dark' }

/** 明るい画面か、暗い画面か。暗い画面はトークンと切り替えの仕組みまで（利用者に見える切り替えは、本人が選ぶまで出さない）。既定は明るい画面。 */
export type ColorScheme = 'light' | 'dark'
export const DEFAULT_COLOR_SCHEME: ColorScheme = 'light'

/** `<html data-theme>` に入れる値。暗い画面を持たない見た目は、明るい画面のままにする。 */
export function themeAttribute(theme: ThemeName = DEFAULT_THEME, scheme: ColorScheme = DEFAULT_COLOR_SCHEME): string {
  if (scheme === 'dark') return DARK_VARIANTS[theme] ?? theme
  return theme
}
