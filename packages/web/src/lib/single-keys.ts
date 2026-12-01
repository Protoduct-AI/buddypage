// 1文字のキー（T2b-4。SPEC v04 の対応表 D21、v06 の T2b-4 の行）。
//
// - 一覧: `D` 文書を作る、`B` ボードを作る、`/` 題から探す。文書の読むだけの欄: `C` 選んだ文字にコメント。
// - 設定の画面の「表示」で切れる（WCAG 2.1.4 の満たし方の1つ。修飾キーつきにはしない）。既定はオン。
// - 文字を打つ欄（入力、文の欄、打てる本文）に焦点がある間は効かない。日本語の変換中も効かない。
// - 覚える場所はこのブラウザー（タイル／リストの切り替えと同じ。サーバーの設定の置き場に項目を足すのは
//   `packages/api` を触るので、この作業ではしない）。
import { storageKey } from '@app/shared'
import { useEffect, useRef, useSyncExternalStore } from 'react'

const KEY = storageKey('single-keys')
const EVENT = `${KEY}:change`

let memory: boolean | null = null

function read(): boolean {
  if (memory !== null) return memory
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}

/** 1文字のキーを使うか（変えると、開いている画面にもすぐ効く）。 */
export function setSingleKeys(on: boolean): void {
  memory = on
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off')
    memory = null
  } catch {
    /* 保存が使えなくても、この画面の間は切り替える */
  }
  window.dispatchEvent(new Event(EVENT))
}

export function singleKeysOn(): boolean {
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

export function useSingleKeysOn(): boolean {
  return useSyncExternalStore(subscribe, read, () => true)
}

const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
])

/**
 * 文字を打つ所か。入力の欄、文の欄、選ぶ欄、打てる本文（contenteditable）。読むだけの本文（`aria-readonly`）は
 * 文字を打てないので、ここに入れない（そこでは `C` が効く）。
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type)
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return false
}

/**
 * 1文字のキーとして受けてよい押し方か。修飾キー（Ctrl・⌘・Alt）なし、変換中でない、ほかが受けていない、打つ所でない、
 * 開いている窓やメニューの中でない、設定でオン。
 */
export function isSingleKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return false
  if (event.ctrlKey || event.metaKey || event.altKey) return false
  if (event.key.length !== 1) return false
  // 文字のキーは Shift なしだけ（`Shift+D` などは取っておく）。記号（`/`）は、配列によって Shift が要るので許す。
  if (event.shiftKey && event.key.toLowerCase() !== event.key.toUpperCase()) return false
  if (isTypingTarget(event.target)) return false
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return false
  return read()
}

/**
 * 画面の間、1文字のキーを受ける。`keys` は小文字の文字 → する事。受けたキーは、ブラウザーの既定の動きを止める
 * （Firefox の `/` でページ内の検索が開くのを止めるなど）。
 */
export function useSingleKeys(keys: Record<string, () => void>, enabled = true): void {
  const ref = useRef(keys)
  ref.current = keys
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      if (!isSingleKey(event)) return
      const run = ref.current[event.key.toLowerCase()]
      if (!run) return
      event.preventDefault()
      run()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [enabled])
}
