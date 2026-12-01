// Excalidraw の API を、つなぎ（binding.ts）が頼む形（SceneApi）にする。Excalidraw の型に頼るのは、このファイルと canvas.tsx だけ。
import { CaptureUpdateAction, restoreElements } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { BoardNotice, SceneApi, SceneElement } from './binding'
import { busyIds, type EditingState, isInteracting } from './scene-state'

type ExElements = Parameters<ExcalidrawImperativeAPI['updateScene']>[0]['elements']

export function excalidrawScene(api: ExcalidrawImperativeAPI, notice: (kind: BoardNotice) => void): SceneApi {
  return {
    elements: () => api.getSceneElementsIncludingDeleted() as unknown as readonly SceneElement[],
    replace: (elements) =>
      api.updateScene({
        elements: elements as unknown as ExElements,
        // 相手の変更・部屋の中身は「元に戻す」の履歴に入れない（2.4）。
        captureUpdate: CaptureUpdateAction.NEVER,
      }),
    busy: () =>
      busyIds(
        api.getAppState() as unknown as EditingState,
        api.getSceneElementsIncludingDeleted() as unknown as SceneElement[],
      ),
    interacting: () => isInteracting(api.getAppState() as unknown as EditingState),
    // 足りない項目を補い、形のおかしい要素を直す（寸法は測り直さない。手元の値で版を上げない）。
    normalize: (el) => {
      const [restored] = restoreElements([el] as unknown as ExElements, null, {
        refreshDimensions: false,
        repairBindings: false,
      })
      return (restored as unknown as SceneElement | undefined) ?? null
    },
    clearHistory: () => api.history.clear(),
    notice,
  }
}
