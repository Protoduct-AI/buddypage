import { storageKey } from '@app/shared'

// 左のメニューを畳んだかどうかを、このブラウザーに覚える（一覧の見せ方 view-mode.ts と同じ置き場）。最初は開いている。
const KEY = storageKey('nav-collapsed')

export function readNavCollapsed(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function saveNavCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch {
    /* 保存が使えなくても、この画面の間は畳める */
  }
}
