// 場面の今（要素と、見ている所）を、コメントのピンにだけ渡す入れ物（T3b-1）。Excalidraw の onChange は描くたびに呼ばれる
// ので、ボードの画面全体を描き直さず、ピンの部品だけが useSyncExternalStore で受け取る。
import type { SceneElementLike, ViewLike } from './places'

export interface SceneSnapshot {
  elements: readonly SceneElementLike[]
  view: ViewLike
  width: number
  height: number
  /** 選んでいる要素の ID（1つだけのときに、その要素へコメントを付ける）。 */
  selected: readonly string[]
}

const EMPTY: SceneSnapshot = { elements: [], view: { scrollX: 0, scrollY: 0, zoom: { value: 1 } }, width: 0, height: 0, selected: [] }

export class SceneFeed {
  #snapshot: SceneSnapshot = EMPTY
  #listeners = new Set<() => void>()
  #frame: number | null = null
  #next: SceneSnapshot | null = null

  subscribe = (fn: () => void) => {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }

  getSnapshot = () => this.#snapshot

  /** 1こまに1回だけ知らせる（ドラッグの間に、毎回は描き直さない）。 */
  push(next: SceneSnapshot): void {
    this.#next = next
    if (this.#frame !== null) return
    this.#frame = requestAnimationFrame(() => {
      this.#frame = null
      if (this.#next) this.#snapshot = this.#next
      this.#next = null
      for (const fn of [...this.#listeners]) fn()
    })
  }

  destroy(): void {
    if (this.#frame !== null) cancelAnimationFrame(this.#frame)
    this.#frame = null
    this.#listeners.clear()
  }
}
