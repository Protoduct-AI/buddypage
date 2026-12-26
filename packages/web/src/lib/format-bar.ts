// 文書の書式の道具の帯を開けるか閉じるか（本人の要望 2026-12-06）。
//
// - 既定は閉じる（PC もスマホも）。狭い画面で帯が折り返し、本文を隠していたため。
// - 開け閉めは、上の帯（外枠）の「書式」のボタン。覚える場所はこのブラウザー（端末ごと。サーバーには送らない）。
// - 閉じていても、本文で打つ・⌘B などの近道・`/` や Markdown の入力の決まりは今までどおり効く（帯を描かないだけ）。
// - 外枠のボタンは、中の画面が「書式の帯がある」と知らせている間だけ出す（`useFormatBarHost`）。
import { storageKey } from '@app/shared'
import { useLayoutEffect, useSyncExternalStore } from 'react'

const KEY = storageKey('format-bar')
const EVENT = `${KEY}:change`
/** 外枠のボタンが指す帯の場所の id（aria-controls）。 */
export const FORMAT_BAR_ID = 'doc-format-bar'

let memory: boolean | null = null
let hosts = 0

function read(): boolean {
  if (memory !== null) return memory
  try {
    return localStorage.getItem(KEY) === 'open'
  } catch {
    return false
  }
}

function notify() {
  window.dispatchEvent(new Event(EVENT))
}

/** 帯を開く・閉じる（開いている画面にもすぐ効く）。 */
export function setFormatBarOpen(open: boolean): void {
  memory = open
  try {
    localStorage.setItem(KEY, open ? 'open' : 'closed')
    memory = null
  } catch {
    /* 保存が使えなくても、この画面の間は切り替える */
  }
  notify()
}

export function formatBarOpen(): boolean {
  return read()
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(EVENT, onChange)
    window.removeEventListener('storage', onChange)
  }
}

export function useFormatBarOpen(): boolean {
  return useSyncExternalStore(subscribe, read, () => false)
}

/** 中の画面が、書式の帯を出せる間（打てる間）だけ呼ぶ。外枠は、これがある間だけ開け閉めのボタンを出す。 */
export function useFormatBarHost(active: boolean): void {
  // 描く前に知らせる（useEffect だと、ボタンが描いた後に現れ、題の幅が一瞬動く）。
  useLayoutEffect(() => {
    if (!active) return
    hosts += 1
    notify()
    return () => {
      hosts -= 1
      notify()
    }
  }, [active])
}

function hasHost(): boolean {
  return hosts > 0
}

export function useFormatBarAvailable(): boolean {
  return useSyncExternalStore(subscribe, hasHost, () => false)
}

/** テストだけ: 覚えた値を消す（知らせている画面の数は、各画面が閉じるときに自分で減らすので触らない）。 */
export function resetFormatBar(): void {
  memory = null
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* 無視 */
  }
  notify()
}
