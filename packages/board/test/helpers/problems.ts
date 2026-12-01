// 4つの物差し（見積もり、書体のファイルの実測3つ）で、ボードを検査する。
import { checkLayout, type LayoutProblem } from '../../src/check'
import type { BoardElement } from '../../src/types'
import { REFERENCES } from './reference'

export function allProblems(els: readonly BoardElement[]): (LayoutProblem & { by: string })[] {
  return [
    ...checkLayout(els).map((p) => ({ ...p, by: 'estimate' })),
    ...REFERENCES.flatMap(([name, m]) => checkLayout(els, m).map((p) => ({ ...p, by: name }))),
  ]
}

/** 人が Excalidraw で描いた要素（印なし）。形は、Excalidraw 0.18 が書き出す .excalidraw に合わせた。 */
export function human(
  id: string,
  type: string,
  x: number,
  y: number,
  more: Record<string, unknown> = {},
): BoardElement {
  return {
    id,
    type,
    x,
    y,
    width: 120,
    height: 60,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: `a${id.replace(/[^0-9A-Za-z]/g, '')}`,
    roundness: null,
    seed: 1,
    version: 2,
    versionNonce: 3,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    ...more,
  } as BoardElement
}

/** 人が描いた四角（印なし）。 */
export function humanRect(id: string, x: number, y: number, w = 120, h = 80): BoardElement {
  return human(id, 'rectangle', x, y, { width: w, height: h, strokeColor: '#000', strokeWidth: 1, index: `Zz${id}` })
}

/** 2つの箱の外枠が重なるか。 */
export function overlaps(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}
