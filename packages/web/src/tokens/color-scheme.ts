import { storageKey } from '@app/shared'
import { useSyncExternalStore } from 'react'
import { type ColorScheme, DEFAULT_COLOR_SCHEME, DEFAULT_THEME, themeAttribute } from './theme'

// 明るい画面・暗い画面の切り替え（利用者ごとに覚える）。useEffect は使わず、useSyncExternalStore で読む。
// 見た目そのものの切り替えは theme.ts。

const KEY = storageKey('color-scheme')
const EVENT = `${KEY}:change`

export function getColorScheme(): ColorScheme {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    /* 保存が使えない（プライベートモードなど）→ 既定 */
  }
  return DEFAULT_COLOR_SCHEME
}

/** いまの設定を `<html data-theme>` に当てる。起動のとき（main.tsx）と、切り替えたときに呼ぶ。 */
export function applyTheme(doc: Document = document): void {
  const value = themeAttribute(DEFAULT_THEME, getColorScheme())
  if (value === 'base') doc.documentElement.removeAttribute('data-theme')
  else doc.documentElement.setAttribute('data-theme', value)
}

export function setColorScheme(scheme: ColorScheme): void {
  try {
    localStorage.setItem(KEY, scheme)
  } catch {
    /* 保存が使えなくても、この画面の間は切り替える */
  }
  applyTheme()
  window.dispatchEvent(new Event(EVENT))
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange)
  return () => window.removeEventListener(EVENT, onChange)
}

export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(subscribe, getColorScheme, () => DEFAULT_COLOR_SCHEME)
}
