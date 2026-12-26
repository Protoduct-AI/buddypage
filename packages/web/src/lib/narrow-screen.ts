// 狭い画面（スマホの幅。Tailwind の sm 未満 = 640px 未満）かどうか（2026-12-11。iPhone で上の帯の題が3字しか
// 見えなかった直し）。CSS だけで隠すと、隠したメニューの項目がキーボードの移動や先頭の字の検索に残るので、描くかどうかを
// ここで決める。matchMedia が無い所（単体テストなど）では広い画面として扱う。
import { useSyncExternalStore } from 'react'

export const NARROW_QUERY = '(max-width: 639.98px)'

function media(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_QUERY)
    : null
}

function subscribe(onChange: () => void): () => void {
  const list = media()
  if (!list) return () => {}
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}

export function isNarrowScreen(): boolean {
  return media()?.matches ?? false
}

export function useNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, isNarrowScreen, () => false)
}
