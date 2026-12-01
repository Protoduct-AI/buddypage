// 出来事 `page.changed`（ページが変わった。TP-3。SPEC v07 5.5 の L12: スライドの `slides.changed` と同じ形）。エージェントの
// 書き込みで、ページが実際に変わったときだけ、部屋が送り口に書き、D1 の出来事の表へ送る（room.ts の `#sendDocEvents`）。
//
// 中身は、操作の数（置き換え・書き換え・形）と、形が変わったなら新しい形（4つの決まった名前のどれか）。**ソースの文字は
// 入れない**（文字は page_read で読む）。主体は、頼んだエージェント。人の打鍵は、この出来事を作らない。
import { isPageFormat, type PageFormat } from '@app/shared'

export const PAGE_CHANGED = 'page.changed'

const SUMMARY_KEYS = ['replaced', 'rewritten', 'format_set'] as const

/** 送り口の記録から、出来事の payload の、ページの分を作る（形の違う値は落とす）。 */
export function pageEventPayload(parsed: { summary?: unknown; format?: unknown }): {
  summary?: Record<(typeof SUMMARY_KEYS)[number], number>
  format?: PageFormat
} {
  const out: ReturnType<typeof pageEventPayload> = {}
  const s = parsed.summary
  if (s !== null && typeof s === 'object' && !Array.isArray(s)) {
    const o = s as Record<string, unknown>
    if (SUMMARY_KEYS.every((k) => Number.isSafeInteger(o[k]) && (o[k] as number) >= 0)) {
      out.summary = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, o[k] as number])) as NonNullable<typeof out.summary>
    }
  }
  if (isPageFormat(parsed.format)) out.format = parsed.format
  return out
}
