// 出来事 `board.changed`（ボードが変わった。T3a-3）。エージェントの書き込みで、ボードが実際に変わったときだけ、部屋が
// 送り口に書き、D1 の出来事の表へ送る（文書の出来事と同じ道。room.ts の `#sendDocEvents`）。
//
// 中身は、数（足した・直した・動かした・消した）と、変わった要素の ID（最大 `BOARD_EVENT_MAX_IDS`。英数字と `_` `-` だけ）。
// **人が書いた文字は入れない**（出来事は、ボードを編集できる人とそのエージェントが読むが、文字は board_read で読む）。
// 主体は、頼んだエージェント（「誰か」の列）。人の打鍵、部屋の片づけ・手当ては、この出来事を作らない。
import { isElementId } from '@app/board'

export const BOARD_CHANGED = 'board.changed'
export const BOARD_EVENT_MAX_IDS = 100

const SUMMARY_KEYS = ['added', 'edited', 'moved', 'deleted'] as const

/** 送り口の記録から、出来事の payload の、ボードの分を作る（形の違う値は落とす）。 */
export function boardEventPayload(parsed: { summary?: unknown; elements?: unknown; more?: unknown }): {
  summary?: Record<(typeof SUMMARY_KEYS)[number], number>
  elements?: string[]
  more?: number
} {
  const out: ReturnType<typeof boardEventPayload> = {}
  const s = parsed.summary
  if (s !== null && typeof s === 'object' && !Array.isArray(s)) {
    const o = s as Record<string, unknown>
    if (SUMMARY_KEYS.every((k) => Number.isSafeInteger(o[k]) && (o[k] as number) >= 0)) {
      out.summary = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, o[k] as number])) as NonNullable<typeof out.summary>
    }
  }
  if (Array.isArray(parsed.elements)) {
    out.elements = parsed.elements.filter((id): id is string => isElementId(id)).slice(0, BOARD_EVENT_MAX_IDS)
  }
  if (Number.isSafeInteger(parsed.more) && (parsed.more as number) > 0) out.more = parsed.more as number
  return out
}
