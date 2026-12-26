// 指で触る画面（スマホ・タブレット）では、ページの枠の高さを中身に合わせ、画面そのものを動かす（枠の中では動かさない）。
//
// わけ: iPhone の一部の窓（Safari の上のタブ、アプリの中の窓など）で、別のオリジンの枠の中を指で動かせないことがある
// （2026-12）。枠の中に動く所を作らず、外の文書を動かせば、どの窓でも動く。
//
// 測り方: 枠の中の文書の高さは、枠の高さより小さくならない。そこで新しい絵は、決まった高さ（画面の高さほど）の見えない枠で
// 測ってから見せる（page.css の page-frame-pending）。前の絵が高くても、短い絵に描き直せば縮む。
//
// 輪の止め: 中身が枠の高さで決まる（100vh の見出しなど）と、合わせるたびに伸びる。その伸びは、自分が枠を変えた直後に来て、
// 自分が変えた幅以上ある（H+c なら同じ幅、kH なら k 倍）。この形の伸びが続いたら、合わせるのをやめて元の動き（枠の中で動かす）
// に戻す。膨らんだ高さのまま止めない（下の中身に届かなくなるため）。画像や書体が読めて伸びるのは、幅がばらばらで、
// 枠を変えた直後とは限らないので、ふつうは数えない。上限も置く。
import { useSyncExternalStore } from 'react'

/** 合わせる高さの上限（CSS の px）。 */
export const FIT_MAX_HEIGHT = 20_000
/** 輪の形の伸びが、この回数続いたら、合わせるのをやめる。 */
export const FIT_LOOP_REPEATS = 5
/**
 * 枠を変えた「直後」と数える間（ミリ秒）。枠を変えてから runner の知らせが戻るまで（Chromium で 33ms ほど。遅い端末でも
 * 数フレーム）。広いと、同じ高さの画像が続けて読めるページ（スマホ幅のカード1列）を輪と見やすい。
 */
export const FIT_LOOP_WINDOW_MS = 150

export interface FitState {
  /** 今の高さ（null は、まだ合わせていない）。 */
  height: number | null
  /** 前に自分が伸ばした幅（null は、まだ伸ばしていない＝初めの高さだけ）。 */
  delta: number | null
  /** 輪の形の伸びが続いた回数。 */
  bumps: number
  /** 前に高さを変えた時刻。 */
  lastAt: number
  /** 輪と見て、合わせるのをやめた（この絵の間は、元の動き）。 */
  gaveUp: boolean
}

export const FIT_START: FitState = { height: null, delta: null, bumps: 0, lastAt: 0, gaveUp: false }

/** 枠が知らせた中身の高さから、次の高さを決める。 */
export function nextFit(state: FitState, reported: number, now: number): FitState {
  if (state.gaveUp) return state
  if (!Number.isFinite(reported) || reported <= 0) return state
  const raw = Math.ceil(reported)
  const want = Math.min(raw, FIT_MAX_HEIGHT)
  if (state.height === null) return { ...state, height: want, delta: null, bumps: 0, lastAt: now }
  // 上限で止めた後も、上限より高い知らせは「伸び」として見る（100vh の段が続く中身は、上限でも伸び続ける）。
  if (raw <= state.height) {
    if (want === state.height) return state
    return { ...state, height: want, delta: null, bumps: 0, lastAt: now }
  }
  const growth = raw - state.height
  const loopLike = state.delta !== null && now - state.lastAt <= FIT_LOOP_WINDOW_MS && growth >= state.delta - 1
  const bumps = loopLike ? state.bumps + 1 : 0
  // 上限に着いても輪の形の伸びが来るなら、もう伸ばせない（枠が変わらないので、次の知らせも来ない）。ここでやめる。
  if (bumps >= FIT_LOOP_REPEATS || (loopLike && want === state.height))
    return { height: null, delta: null, bumps, lastAt: now, gaveUp: true }
  if (want === state.height) return { ...state, bumps }
  return { height: want, delta: want - state.height, bumps, lastAt: now, gaveUp: false }
}

/** 指で触る画面か（主な指し方が粗い）。 */
export const FIT_MEDIA = '(pointer: coarse)'

const subscribeFit = (onChange: () => void) => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const query = window.matchMedia(FIT_MEDIA)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
const readFit = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(FIT_MEDIA).matches

/** 指で触る画面か（枠の高さを中身に合わせるか）。 */
export function usePageFit(): boolean {
  return useSyncExternalStore(subscribeFit, readFit, () => false)
}
