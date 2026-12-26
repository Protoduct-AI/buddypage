// 選んだ箱の、大きさを変える取っ手（8つ）。HTML のスライドの調整（TJ-4）と、シートのグラフ（TQ-35）で使う。
//
// - 置き場は、選んだ箱と同じ位置・大きさの `position: relative`（または absolute）の箱。取っ手は、その四隅と四辺の中央に出る。
// - 押す・引くの処理は、使う側が持つ（取っ手は `data-handle` に向きを持つだけ。押した要素から `closest('[data-handle]')` で読む）。
// - 当たる所は 24px 四方（WCAG 2.2 の 2.5.8）。見える印は小さな丸。キーボードでは使わない（Alt+矢印で同じことができる）ので、
//   読み上げからは隠す。
import { cn } from '@/lib/utils'

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
export const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

const PLACE: Record<ResizeHandle, string> = {
  nw: 'top-0 left-0 cursor-nwse-resize',
  n: 'top-0 left-1/2 cursor-ns-resize',
  ne: 'top-0 left-full cursor-nesw-resize',
  e: 'top-1/2 left-full cursor-ew-resize',
  se: 'top-full left-full cursor-nwse-resize',
  s: 'top-full left-1/2 cursor-ns-resize',
  sw: 'top-full left-0 cursor-nesw-resize',
  w: 'top-1/2 left-0 cursor-ew-resize',
}

/** 押した要素から、取っ手の向きを読む（取っ手でなければ null）。 */
export function handleOf(target: EventTarget | null): ResizeHandle | null {
  if (!(target instanceof Element)) return null
  const h = target.closest('[data-handle]')?.getAttribute('data-handle')
  return h && (RESIZE_HANDLES as readonly string[]).includes(h) ? (h as ResizeHandle) : null
}

export interface ResizeHandlesProps {
  /** 出す取っ手（省けば8つ）。 */
  handles?: readonly ResizeHandle[]
  className?: string
}

export function ResizeHandles({ handles = RESIZE_HANDLES, className }: ResizeHandlesProps) {
  return (
    <>
      {handles.map((h) => (
        <span
          key={h}
          aria-hidden="true"
          data-handle={h}
          data-testid={`resize-handle-${h}`}
          className={cn(
            'pointer-events-auto absolute grid size-6 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center',
            PLACE[h],
            className,
          )}
        >
          <span className="size-2.5 rounded-full border-2 border-(--color-focus) bg-(--color-bg-paper)" />
        </span>
      ))}
    </>
  )
}
