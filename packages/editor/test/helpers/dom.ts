// テストで画面のエディターに使う DOM（happy-dom）。試作B test/helpers/dom.ts から移した。
// 要るテストだけが入れる。サーバーの部分は DOM なしで動くこと（test/workerd.test.ts で確かめる）。
import { Window } from 'happy-dom'

let installed = false

export function installDom(): void {
  if (installed) return
  installed = true
  const window = new Window({ url: 'http://localhost/' })
  const g = globalThis as Record<string, unknown>
  const names = [
    'document',
    'navigator',
    'Node',
    'Element',
    'HTMLElement',
    'Text',
    'DocumentFragment',
    'MutationObserver',
    'getComputedStyle',
    'Range',
    'Selection',
    'DOMParser',
    'XMLSerializer',
    'KeyboardEvent',
    'MouseEvent',
    'CustomEvent',
    'InputEvent',
    'ClipboardEvent',
    'CompositionEvent',
    'DragEvent',
    'Event',
    'HTMLDivElement',
    'HTMLParagraphElement',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'getSelection',
  ]
  g.window = window
  for (const name of names) {
    const value = (window as unknown as Record<string, unknown>)[name]
    if (value === undefined) continue
    try {
      g[name] =
        typeof value === 'function' && !(value as { prototype?: unknown }).prototype
          ? (value as () => void).bind(window)
          : value
    } catch {
      Object.defineProperty(g, name, { value, configurable: true, writable: true })
    }
  }
}
