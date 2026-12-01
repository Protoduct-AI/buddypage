// 計算の Worker の作り方と、計算の時間（直す画面と公開リンクの画面で同じ。TS-4）。
import { storageKey } from '@app/shared'
import { createContext } from 'react'
import type { WorkerLike } from './client'

/** 計算の Worker を作る（テストは差し替える）。自分の所のファイルだけ（`worker-src 'self'`）。 */
export const CalcWorkerContext = createContext<() => WorkerLike>(
  () =>
    new Worker(new URL('./calc.worker.ts', import.meta.url), {
      type: 'module',
      name: 'sheet-calc',
    }) as unknown as WorkerLike,
)

/**
 * 計算の時間（6.2）。既定は 5 秒・30 秒。試し（e2e）が短くできるように、保存の値で**短くだけ**できる（長くはできない。
 * 開いた人のブラウザーの中だけの値で、ほかの人には効かない）。
 */
export function calcTimes(): { busyMs?: number; abortMs?: number } {
  const read = (name: string) => {
    try {
      const v = Number(localStorage.getItem(storageKey(name)))
      return Number.isFinite(v) && v > 0 ? v : undefined
    } catch {
      return undefined
    }
  }
  const busy = read('sheet.calcBusyMs')
  const abort = read('sheet.calcAbortMs')
  return {
    busyMs: busy !== undefined && busy < 5_000 ? busy : undefined,
    abortMs: abort !== undefined && abort < 30_000 ? abort : undefined,
  }
}
