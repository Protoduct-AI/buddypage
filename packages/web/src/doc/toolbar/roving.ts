// 道具の帯のキーボードの動き（WAI-ARIA の toolbar の型）。帯の中で Tab で止まるのは1つだけ（前に居た道具）。
// 左右の矢印・Home・End で道具を動く。Esc で本文へ戻る。
// 道具は `data-tool`（帯の中で重ならない名前）を持つ要素。tabindex はここだけが付ける（React の props では付けない）。
import { type FocusEvent, type KeyboardEvent, type RefObject, useCallback, useLayoutEffect, useRef } from 'react'

export interface Roving {
  onKeyDown(event: KeyboardEvent<HTMLElement>): void
  onFocus(event: FocusEvent<HTMLElement>): void
  /** 帯の中の、前に居た道具へ焦点を移す（Alt+F10）。移せたら true。 */
  focusCurrent(): boolean
}

const toolsIn = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>('[data-tool]') ?? [])]

export function useRoving(ref: RefObject<HTMLElement | null>, onEscape: () => void): Roving {
  const current = useRef<string | null>(null)
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape

  const apply = useCallback(() => {
    const tools = toolsIn(ref.current)
    let at = tools.findIndex((el) => el.dataset.tool === current.current)
    if (at < 0) at = 0
    tools.forEach((el, i) => {
      el.tabIndex = i === at ? 0 : -1
    })
    return tools[at] ?? null
  }, [ref])

  // 描くたびに付け直す（道具の数や順が変わっても、止まる所は1つ）。
  useLayoutEffect(() => {
    apply()
  })

  const move = (to: HTMLElement | undefined) => {
    if (!to) return
    current.current = to.dataset.tool ?? null
    apply()
    to.focus()
  }

  return {
    onKeyDown(event) {
      const root = ref.current
      // 帯から開いたメニュー（ポータルの中）のキーは、React のツリーを通ってここにも届く。帯の中のものだけを見る。
      if (!root || !(event.target instanceof Node) || !root.contains(event.target)) return
      if (event.nativeEvent.isComposing) return
      const tools = toolsIn(root)
      const at = tools.findIndex((el) => el === event.target || el.contains(event.target as Node))
      // 帯の中の入力の欄などは、矢印を自分で使う。
      if (at < 0) return
      switch (event.key) {
        case 'ArrowRight':
          event.preventDefault()
          move(tools[(at + 1) % tools.length])
          break
        case 'ArrowLeft':
          event.preventDefault()
          move(tools[(at - 1 + tools.length) % tools.length])
          break
        case 'Home':
          event.preventDefault()
          move(tools[0])
          break
        case 'End':
          event.preventDefault()
          move(tools[tools.length - 1])
          break
        case 'Escape':
          event.preventDefault()
          onEscapeRef.current()
          break
      }
    },
    onFocus(event) {
      const tool = (event.target as HTMLElement).closest<HTMLElement>('[data-tool]')
      if (!tool || !ref.current?.contains(tool)) return
      current.current = tool.dataset.tool ?? null
      apply()
    },
    focusCurrent() {
      const tool = apply()
      if (!tool) return false
      tool.focus()
      return true
    },
  }
}
