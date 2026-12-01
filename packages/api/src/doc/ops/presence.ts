// そのブロックを、今、人が触っているか（`block_busy`。SPEC v04 8.2）。「消して入れ直す」操作の前に、部屋が確かめる。
//   - 人のカーソル（awareness）が、そのブロック（か、その中の単位）にあり、**そのカーソルが少し前（既定 3秒）に動いた**
//   - 人が、少し前（既定 3秒）に、そのブロックを変えた
// 置いたまま動いていないカーソルは、数えない（開いたまま放ってあるタブが1つあるだけで、入れ直しがずっと断られないように）。
// エージェントのカーソル（`user.kind === 'agent'`）は数えない。
//
// 元にしたもの: 試作B（doc-agent-edit/src/core/presence.ts）。
import { docModel } from '@app/editor'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import type { BlockTracker } from './tracker'

/** カーソルが最後に動いた時刻を、awareness の変化から覚える。 */
export class CursorWatch {
  /** awareness のクライアントの番号 → カーソルが最後に動いた時刻。 */
  readonly movedAt = new Map<number, number>()
  #last = new Map<number, string>()
  #handler: (c: { added: number[]; updated: number[]; removed: number[] }) => void

  constructor(
    private awareness: Awareness,
    private now: () => number = () => Date.now(),
  ) {
    this.#handler = ({ added, updated, removed }) => {
      for (const id of removed) {
        this.movedAt.delete(id)
        this.#last.delete(id)
      }
      for (const id of [...added, ...updated]) {
        const state = awareness.getStates().get(id) as Record<string, unknown> | undefined
        const at = state ? JSON.stringify(docModel.cursorPositions(state)) : ''
        // 同じ場所の知らせ直し（定期の更新、名前や色だけの変化）は、「動いた」に数えない。
        if (this.#last.get(id) === at) continue
        this.#last.set(id, at)
        this.movedAt.set(id, this.now())
      }
    }
    awareness.on('update', this.#handler)
  }

  destroy(): void {
    this.awareness.off('update', this.#handler)
  }
}

/** 少し前に動いた人のカーソルがあるブロック・単位の ID。 */
export function idsWithCursors(
  doc: Y.Doc,
  awareness: Awareness,
  watch: CursorWatch,
  windowMs: number,
  now: number,
): Set<string> {
  const ids = new Set<string>()
  awareness.getStates().forEach((raw, clientId) => {
    const state = raw as { user?: { kind?: unknown } } | null
    if (!state || state.user?.kind === 'agent') return
    const moved = watch.movedAt.get(clientId)
    if (moved === undefined || now - moved >= windowMs) return
    for (const json of docModel.cursorPositions(state as Record<string, unknown>)) {
      let abs: Y.AbsolutePosition | null = null
      try {
        abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc)
      } catch {
        // 読めない位置は数えない。
      }
      // biome-ignore lint/suspicious/noExplicitAny: Yjs の型の親子は、種類を問わずに辿る
      let cur: Y.AbstractType<any> | null = abs?.type ?? null
      while (cur?._item) {
        if (cur._item.deleted) break
        if (cur instanceof Y.XmlElement) {
          const id = docModel.blockId(cur)
          if (id) ids.add(id)
        }
        // biome-ignore lint/suspicious/noExplicitAny: 同上
        cur = cur._item.parent as Y.AbstractType<any>
      }
    }
  })
  return ids
}

export interface Busy {
  why: string
  retryAfterMs: number
  attempts?: number
}

export function busyReason(
  doc: Y.Doc,
  awareness: Awareness,
  tracker: BlockTracker,
  watch: CursorWatch,
  id: string,
  windowMs: number,
  now: number,
): Busy | null {
  if (windowMs <= 0) return null
  if (idsWithCursors(doc, awareness, watch, windowMs, now).has(id)) {
    return { why: 'A person has the cursor in this block and moved it a moment ago.', retryAfterMs: windowMs }
  }
  const at = tracker.humanChangedAt.get(id)
  if (at !== undefined && now - at < windowMs) {
    return { why: 'A person changed this block a moment ago.', retryAfterMs: windowMs - (now - at) }
  }
  return null
}
