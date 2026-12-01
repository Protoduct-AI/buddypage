import { storageKey } from '@app/shared'
import { useSyncExternalStore } from 'react'

// タイル／リストの切り替えは、利用者ごとに覚える。最初はタイル（SPEC 4.2 の決まり7）。
// 覚える場所はこのブラウザー（サーバーの設定の置き場は段1に無い）。

export type ViewMode = 'grid' | 'list'
const KEY = storageKey('list-view')
const EVENT = `${KEY}:change`

export function getViewMode(): ViewMode {
  try {
    return localStorage.getItem(KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

export function setViewMode(mode: ViewMode): void {
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    /* 保存が使えなくても、この画面の間は切り替える */
    memory = mode
  }
  window.dispatchEvent(new Event(EVENT))
}

let memory: ViewMode | null = null

function read(): ViewMode {
  return memory ?? getViewMode()
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange)
  return () => window.removeEventListener(EVENT, onChange)
}

export function useViewMode(): ViewMode {
  return useSyncExternalStore(subscribe, read, () => 'grid')
}
