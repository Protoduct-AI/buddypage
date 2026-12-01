// 手元で直している要素と、書き込みを間引く操作の見分け（Excalidraw の appState から）。Excalidraw を読み込まないので、
// テスト（scene-state.test.ts）で確かめられる。scene.ts が使う。
import type { SceneElement } from './binding'

/** Excalidraw の appState のうち、ここで読む所（0.18.1 の名前）。 */
export interface EditingState {
  editingTextElement?: unknown
  newElement?: unknown
  resizingElement?: unknown
  multiElement?: unknown
  selectedLinearElement?: unknown
  editingLinearElement?: unknown
  selectedElementsAreBeingDragged?: boolean
  isResizing?: boolean
  isRotating?: boolean
  selectedElementIds?: Readonly<Record<string, unknown>>
}

const idOf = (v: unknown): string | null =>
  v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : null

/**
 * 手元で今まさに直している要素（相手の値で上書きしない）。試作C の作りに、組（箱と中の文字）の相手を足した。
 * - 文字を打っている要素と、その箱。
 * - 描いている最中の要素、大きさを変えている要素、点を足している線。
 * - 線の点を動かしている・線を直している要素。
 * - ドラッグ・大きさ変え・回転の最中は、選んだ要素と、その中の文字・フレームの中身。
 */
export function busyIds(state: EditingState, elements: readonly SceneElement[]): Set<string> {
  const busy = new Set<string>()
  const editing = state.editingTextElement as { id: string; containerId?: string | null } | null
  if (editing) {
    busy.add(editing.id)
    if (editing.containerId) busy.add(editing.containerId)
  }
  for (const v of [state.newElement, state.resizingElement, state.multiElement]) {
    const id = idOf(v)
    if (id) busy.add(id)
  }
  const linear = state.selectedLinearElement as { isDragging?: boolean; elementId?: string } | null
  if (linear?.isDragging && linear.elementId) busy.add(linear.elementId)
  const editingLinear = state.editingLinearElement as { elementId?: string } | null
  if (editingLinear?.elementId) busy.add(editingLinear.elementId)
  if (state.selectedElementsAreBeingDragged || state.isResizing || state.isRotating) {
    const selected = new Set(Object.keys(state.selectedElementIds ?? {}))
    for (const el of elements) {
      if (
        selected.has(el.id) ||
        (typeof el.containerId === 'string' && selected.has(el.containerId)) ||
        (typeof el.frameId === 'string' && selected.has(el.frameId))
      )
        busy.add(el.id)
    }
  }
  // 箱が直している最中なら、中の文字も（Excalidraw は箱と一緒に動かす）。
  for (const el of elements) if (typeof el.containerId === 'string' && busy.has(el.containerId)) busy.add(el.id)
  return busy
}

/** 書き込みを間引く操作の最中か（R14 の A。ドラッグ・大きさ変え・回転・描く・文字を打つ）。 */
export function isInteracting(state: EditingState): boolean {
  const linear = state.selectedLinearElement as { isDragging?: boolean } | null
  return Boolean(
    state.selectedElementsAreBeingDragged ||
      state.isResizing ||
      state.isRotating ||
      state.newElement ||
      state.multiElement ||
      state.editingTextElement ||
      linear?.isDragging,
  )
}
