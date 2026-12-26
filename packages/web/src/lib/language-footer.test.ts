import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { LOCALE_INFO } from '@app/shared'
import { APP_LOCALES, getLocale, setLocale } from '@/i18n'
import { languageChoices, languageFooter } from './language-footer'
import { showStartupFailure } from './startup'

// 足元の言語の切り替え（SPEC_i18n_v01 4.2 の A4）。

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('足元の言語の切り替え', () => {
  test('辞書のある言語だけを、その言語の名前で並べ、各項目に lang。いまの言語に aria-current', () => {
    const footer = languageFooter(document)
    const buttons = [...footer.querySelectorAll('button')]
    expect(buttons.map((b) => b.lang)).toEqual([...APP_LOCALES])
    expect(buttons.map((b) => b.textContent?.startsWith(LOCALE_INFO[b.lang as 'ja'].nativeName))).toEqual(
      APP_LOCALES.map(() => true),
    )
    expect(buttons.filter((b) => b.getAttribute('aria-current') === 'true').map((b) => b.lang)).toEqual(['ja'])
    expect(footer.querySelector('nav')?.getAttribute('aria-label')).toBe('言葉')
    // ベータの印は、ベータの言語にだけ。
    for (const b of buttons) expect(b.querySelector('span') !== null).toBe(LOCALE_INFO[b.lang as 'ja'].tier === 'beta')
  })

  test('ほかの言語を選ぶと、この端末に残して読み直す。いまの言語を選んでも何もしない', () => {
    let reloads = 0
    const footer = languageFooter(document, () => reloads++)
    const button = (code: string) => footer.querySelector(`button[lang="${code}"]`) as HTMLButtonElement
    button('ja').click()
    expect(reloads).toBe(0)
    button('en').click()
    expect(reloads).toBe(1)
    expect(getLocale()).toBe('en')
    expect(document.documentElement.lang).toBe('en')
  })

  test('ベータの言語は印つき（並べ方の決まり）', () => {
    const choices = languageChoices('ja')
    for (const c of choices) expect(c.beta).toBe(LOCALE_INFO[c.code].tier === 'beta')
    expect(choices.find((c) => c.current)?.code).toBe('ja')
  })

  test('起動に失敗した画面にも置く（押せる。キーボードで届くふつうのボタン）', () => {
    let reloads = 0
    showStartupFailure(document, () => reloads++)
    const footer = document.querySelector('[data-slot="language-footer"]') as HTMLElement
    expect(footer).toBeTruthy()
    const en = footer.querySelector('button[lang="en"]') as HTMLButtonElement
    expect(en.type).toBe('button')
    expect(en.tabIndex).toBe(0)
    en.click()
    expect(reloads).toBe(1)
  })
})
