// 出来事 `slides.changed`（スライドのデッキが変わった。TL-6a。SPEC v07 5.5 の L12）。ボードの `board.changed`
// （board/ops/events.ts）と同じ形: エージェントの書き込みで、デッキが実際に変わったときだけ、部屋が送り口に書き、D1 の
// 出来事の表へ送る（room.ts の `#sendDocEvents`）。
//
// 中身は、数（足した・直した・動かした・消した）と、変わったスライドの ID（最大 `SLIDES_EVENT_MAX_IDS`。`isSlideId` の
// 形だけ）。**人が書いた文字は入れない**（文字は slides_read で読む）。主体は、頼んだエージェント。人の打鍵、部屋の
// 片づけ（消したスライドの掃除など）は、この出来事を作らない。
import { isSlideId } from '@app/slides'

export const SLIDES_CHANGED = 'slides.changed'
export const SLIDES_EVENT_MAX_IDS = 100

const SUMMARY_KEYS = ['added', 'edited', 'moved', 'deleted'] as const

/** 送り口の記録から、出来事の payload の、スライドの分を作る（形の違う値は落とす）。 */
export function slidesEventPayload(parsed: { summary?: unknown; slides?: unknown; more?: unknown; deck?: unknown }): {
  summary?: Record<(typeof SUMMARY_KEYS)[number], number>
  slides?: string[]
  more?: number
  deck?: true
} {
  const out: ReturnType<typeof slidesEventPayload> = {}
  const s = parsed.summary
  if (s !== null && typeof s === 'object' && !Array.isArray(s)) {
    const o = s as Record<string, unknown>
    if (SUMMARY_KEYS.every((k) => Number.isSafeInteger(o[k]) && (o[k] as number) >= 0)) {
      out.summary = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, o[k] as number])) as NonNullable<typeof out.summary>
    }
  }
  if (Array.isArray(parsed.slides)) {
    out.slides = parsed.slides.filter((id): id is string => isSlideId(id)).slice(0, SLIDES_EVENT_MAX_IDS)
  }
  if (Number.isSafeInteger(parsed.more) && (parsed.more as number) > 0) out.more = parsed.more as number
  if (parsed.deck === true) out.deck = true
  return out
}
