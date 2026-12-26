// 足元の言語の切り替え（SPEC_i18n_v01 4.2 の A4）。自分のメニューの無い画面（公開リンク、招待、同意、起動に失敗した画面、
// 規約などへの同意の画面）に置く。並べるのは、辞書のある言語（APP_LOCALES）だけ。名前は、その言語で（LOCALE_INFO）。
//
// - 各項目に `lang`（WCAG 3.1.2）。ベータの言語には「ベータ」の印（印の文字は、画面の言語なので、その `lang`）。
// - 押す所は 24px 以上（2.5.8）。ふつうのボタンなので、キーボードで届く（2.1.1）。
// - 選ぶと、この端末に残して画面を読み直す（自分のメニューの言語の切り替えと同じ。shell/nav）。
// - 素の DOM の画面（lib/startup.ts、lib/terms-gate.ts）は languageFooter、React の画面は components/language-footer.tsx。
//   どちらも、この見た目（下の CLASS）と並べ方（languageChoices）を使う。

import { LOCALE_INFO } from '@app/shared'
import { APP_LOCALES, getLocale, type Locale, setLocale, t } from '@/i18n'

export interface LanguageChoice {
  code: Locale
  /** その言語で書いた、その言語の名前。 */
  name: string
  beta: boolean
  /** いまの画面の言語。 */
  current: boolean
}

/** 並べる言語（辞書のあるものだけ。言語の一覧の順）。 */
export function languageChoices(current: Locale = getLocale()): LanguageChoice[] {
  return APP_LOCALES.map((code) => ({
    code,
    name: LOCALE_INFO[code].nativeName,
    beta: LOCALE_INFO[code].tier === 'beta',
    current: code === current,
  }))
}

/** 言語を選ぶ。いまの言語なら何もしない。ほかなら、この端末に残して画面を読み直す。 */
export function switchLanguage(code: Locale, reload: () => void = () => window.location.reload()): void {
  if (code === getLocale()) return
  setLocale(code)
  reload()
}

export const LANGUAGE_FOOTER_CLASS = {
  footer: 'flex w-full justify-center px-4 py-4',
  list: 'flex flex-wrap items-center justify-center gap-1',
  button:
    'inline-flex min-h-8 min-w-8 items-center justify-center gap-1.5 rounded-(--radius-btn) px-2.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground aria-[current=true]:font-semibold aria-[current=true]:text-foreground outline-none focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-(--color-focus)',
  badge: 'rounded-(--radius-chip) bg-(--color-bg-pressed) px-1.5 text-caption text-muted-foreground',
} as const

/** 言葉の表が読めないとき（起動に失敗した画面）の、決まった文。 */
const FALLBACK = { label: 'Language', beta: 'Beta' } as const

function word(key: 'nav.language' | 'nav.language.beta', fallback: string): string {
  try {
    return t(key)
  } catch {
    return fallback
  }
}

/** 素の DOM の画面に置く、足元の言語の切り替え（文字は textContent だけ）。 */
export function languageFooter(doc: Document = document, reload?: () => void): HTMLElement {
  const ui = getLocale()
  const footer = doc.createElement('footer')
  footer.className = LANGUAGE_FOOTER_CLASS.footer
  footer.dataset.slot = 'language-footer'
  const nav = doc.createElement('nav')
  nav.setAttribute('aria-label', word('nav.language', FALLBACK.label))
  const list = doc.createElement('ul')
  list.className = LANGUAGE_FOOTER_CLASS.list
  for (const choice of languageChoices(ui)) {
    const item = doc.createElement('li')
    const button = doc.createElement('button')
    button.type = 'button'
    button.lang = choice.code
    button.className = LANGUAGE_FOOTER_CLASS.button
    if (choice.current) button.setAttribute('aria-current', 'true')
    button.append(doc.createTextNode(choice.name))
    if (choice.beta) {
      const badge = doc.createElement('span')
      badge.lang = ui
      badge.className = LANGUAGE_FOOTER_CLASS.badge
      badge.textContent = word('nav.language.beta', FALLBACK.beta)
      button.append(badge)
    }
    button.addEventListener('click', () => switchLanguage(choice.code, reload))
    item.append(button)
    list.append(item)
  }
  nav.append(list)
  footer.append(nav)
  return footer
}
