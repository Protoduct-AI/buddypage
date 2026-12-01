// 出来事 `sheet.changed`（シートが変わった。TS-3。SPEC v07 5.5 の L12「シートとページも、スライドと同じ形」）。スライドの
// `slides.changed`（slides/ops/events.ts）と同じ形: エージェントの書き込みで、シートが実際に変わったときだけ、部屋が送り口に
// 書き、D1 の出来事の表へ送る（room.ts の `#sendDocEvents`）。
//
// 中身は、数（書いたセル、形、行・列・シートの出し入れ、外した印）と、変わったシートの ID（最大 `SHEET_EVENT_MAX_IDS`。
// `isSheetId` の形だけ）。**人が書いた文字は入れない**（文字は sheet_read で読む）。主体は、頼んだエージェント。人の打鍵、
// 部屋の片づけ、計算できない式の印（サーバー）は、この出来事を作らない。
import { isSheetId } from '@app/sheet'
import { SUMMARY_KEYS, type SheetSummary } from './plan'

export const SHEET_CHANGED = 'sheet.changed'
export const SHEET_EVENT_MAX_IDS = 100

/** 送り口の記録から、出来事の payload の、シートの分を作る（形の違う値は落とす）。 */
const OPTIONAL_KEYS = new Set(['styles', 'column_widths'])

export function sheetEventPayload(parsed: { summary?: unknown; sheets?: unknown; more?: unknown }): {
  summary?: SheetSummary
  sheets?: string[]
  more?: number
} {
  const out: ReturnType<typeof sheetEventPayload> = {}
  const s = parsed.summary
  if (s !== null && typeof s === 'object' && !Array.isArray(s)) {
    const o = s as Record<string, unknown>
    // TS-5 で足した数（styles・column_widths）は、前の出来事には無い（無ければ 0）。
    const num = (k: string) => (o[k] === undefined && OPTIONAL_KEYS.has(k) ? 0 : o[k])
    if (SUMMARY_KEYS.every((k) => Number.isSafeInteger(num(k)) && (num(k) as number) >= 0)) {
      out.summary = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, num(k) as number])) as unknown as SheetSummary
    }
  }
  if (Array.isArray(parsed.sheets)) {
    out.sheets = parsed.sheets.filter((id): id is string => isSheetId(id)).slice(0, SHEET_EVENT_MAX_IDS)
  }
  if (Number.isSafeInteger(parsed.more) && (parsed.more as number) > 0) out.more = parsed.more as number
  return out
}
