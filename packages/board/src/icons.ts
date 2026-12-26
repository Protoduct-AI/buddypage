// ボードのアイコン（絵文字の代わり）。形は Lucide の線の絵（icons.generated.ts。決まりの文はそちらの頭）。
//
// ボードは画像の要素を入れない（rules.ts の ELEMENT_TYPES。人の画面も画像の道具を切ってある）。だからアイコンは、
// Excalidraw の「線」（line）の要素を、1本の線ごとに1つ作って描く。線は、ほかの線と同じ決まり（checkElement）を通り、
// Yjs の同期・公開リンクの絵・書き出しにも、そのまま乗る。画像を開けないので、守りは何も緩めない。
//
// 1つのアイコンの線は、どれも印 `{ kind: 'icon', unit, box, icon }` を持つ。box は、アイコンを付けた相手（付箋・流れの
// 箱・年表のカード・セクションのフレーム・ボードの題）の ID。相手と同じグループに入れて、人がドラッグすると一緒に動く。
import { type Box, type Ctx, newId, type SemDraft } from './elements'
import type { IconName } from './icon-names'
import { ICON_STROKES } from './icons.generated'
import type { BoardElement } from './types'

export { BOARD_ICON_NAMES, type IconName, isIconName } from './icon-names'
export { ICON_SOURCE_VERSION } from './icons.generated'

/** 1つのアイコンが作る要素（線）の数。 */
export function iconStrokeCount(name: IconName): number {
  return ICON_STROKES[name].length
}

/** 元の絵の大きさ（Lucide は 24×24、線の太さ 2）。 */
const SOURCE = 24
const SOURCE_STROKE = 2

/**
 * アイコンを、左上 (x, y)・一辺 size の正方形に描く線の要素を作る。線の太さは大きさに合わせる（24px で 2）。
 * 色は、相手の文字の色（付箋なら付箋の文字の色）を渡す。付箋の5色と白い地の上で、どれも差 3:1 以上
 * （test/icons.test.ts が見張る）。
 */
export function iconElements(
  ctx: Ctx,
  name: IconName,
  at: { x: number; y: number; size: number },
  o: { color: string; sem: Omit<SemDraft, 'kind' | 'icon'>; groupIds?: string[]; frameId?: string | null },
): BoardElement[] {
  const k = at.size / SOURCE
  const strokeWidth = Math.round(SOURCE_STROKE * k * 100) / 100
  const round = (v: number) => Math.round(v * 100) / 100
  return ICON_STROKES[name].map((flat) => {
    const pts: [number, number][] = []
    for (let i = 0; i + 1 < flat.length; i += 2) pts.push([round(at.x + flat[i]! * k), round(at.y + flat[i + 1]! * k)])
    const [x0, y0] = pts[0]!
    // Excalidraw の線は、最初の点が (0,0)。ほかの点は、そこからの相対の位置
    const points = pts.map(([x, y]): [number, number] => [round(x - x0), round(y - y0)])
    let minX = 0
    let minY = 0
    let maxX = 0
    let maxY = 0
    for (const [x, y] of points) {
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
    const box: Box = { x: x0, y: y0, w: round(maxX - minX), h: round(maxY - minY) }
    const id = newId(ctx)
    return {
      id,
      type: 'line',
      x: box.x,
      y: box.y,
      width: box.w,
      height: box.h,
      angle: 0,
      strokeColor: o.color,
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 100,
      groupIds: [...(o.groupIds ?? [])],
      frameId: o.frameId ?? null,
      index: null,
      roundness: null,
      seed: ctx.rng.int(),
      version: 1,
      versionNonce: ctx.rng.int(),
      isDeleted: false,
      boundElements: null,
      updated: ctx.now,
      link: null,
      locked: false,
      points,
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: null,
      endArrowhead: null,
      customData: { sem: { ...o.sem, kind: 'icon', icon: name, placed: [box.x, box.y, box.w, box.h] } },
    }
  })
}

/** アイコンの線を、まとめて (dx, dy) ずらす（置いた位置の記録も合わせる）。 */
export function shiftIcon(els: readonly BoardElement[], dx: number, dy: number): void {
  for (const el of els) {
    el.x += dx
    el.y += dy
    const s = el.customData?.sem
    if (s) s.placed = [el.x, el.y, el.width, el.height]
  }
}
