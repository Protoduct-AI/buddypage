// 承認の画面の、シートの書き込みの中身（TS-3。SPEC v07 6.3「下見は『どのセルが、何から何に』」）。
//
// 決まり:
// - 変化を1つずつ: 何をするか（セルの中身・数の形・行や列の出し入れ・シートの足す・名前・消す・印を外す）、どのシートの
//   どこか、前と後。行・列・シートを消すときは、一緒に消える中身のあるセルの数。
// - セルの中身と式、シートの名前は、人やエージェントが書いた文字。**文字として**出す（React の文字の節。HTML にしない、リンクに
//   しない。`=HYPERLINK(…)` も式の文字のまま）。見えない字は `⟦U+202E⟧` の形で見せる（text.ts の `shownText`）。
// - 位置（`B2`・`3:4`）は、決まった形の文字だけ（サーバーが形を確かめて保存している）。変化の名前は決まった言葉だけ
//   （知らない名前は、そのまま出さず「?」）。

import { parseStyleCode } from '@app/sheet'
import { type MessageKey, t } from '@/i18n'
import { styleWords } from '@/sheet/style-words'
import type { ApprovalView, SheetChangeRow } from './api'
import { shownText } from './text'

export type SheetChangeView = Extract<NonNullable<ApprovalView['change']>, { kind: 'sheet.edit' }>

const WHATS = new Set([
  'value',
  'format',
  'style',
  'column_width',
  'insert_rows',
  'delete_rows',
  'insert_columns',
  'delete_columns',
  'add_sheet',
  'rename_sheet',
  'delete_sheet',
  'clear_marks',
])
const PLACE = /^[A-Z0-9:]{1,24}$/

const whatLabel = (w: string) => (WHATS.has(w) ? t(`approval.sheet.what.${w}` as MessageKey) : '?')

function Side({
  label,
  text,
  slot,
  format,
  emptyLabel,
}: {
  label: string
  text: string | null | undefined
  slot: string
  format: boolean
  /** 空のときの言葉（無ければ、形なら「標準」、値なら「（空）」）。 */
  emptyLabel?: string
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1" data-slot={slot}>
      <span className="text-caption text-muted-foreground">{label}</span>
      <p className="whitespace-pre-wrap break-words rounded-(--radius-box) bg-background p-3 font-mono text-ui">
        {text === null || text === undefined || text === '' ? (
          <span className="font-sans text-muted-foreground">
            {emptyLabel ?? (format ? t('approval.sheet.general') : t('approval.sheet.empty'))}
          </span>
        ) : (
          shownText(text).text
        )}
      </p>
    </div>
  )
}

function Row({ row, index }: { row: SheetChangeRow; index: number }) {
  const sides = row.what === 'value' || row.what === 'format' || row.what === 'rename_sheet'
  // 書式は言葉に（決まった形の文字だけを読む。読めない文字は、そのまま文字として出す）、列の幅は px に（TS-5）。
  const lookText = (v: string | null | undefined) => {
    if (v === null || v === undefined || v === '') return v
    if (row.what === 'style') {
      const st = parseStyleCode(v)
      return st ? styleWords(st) : v
    }
    return /^\d{1,4}$/.test(v) ? t('approval.sheet.px', { n: Number(v) }) : v
  }
  const looks = row.what === 'style' || row.what === 'column_width'
  const place = row.cell !== undefined && PLACE.test(row.cell) ? row.cell : null
  return (
    <li
      className="flex flex-col gap-2 rounded-(--radius-row) bg-muted p-3"
      data-slot="sheet-change"
      data-what={row.what}
      aria-label={t('approval.sheet.row', { n: index + 1 })}
    >
      <span className="text-small text-muted-foreground">
        {whatLabel(row.what)} · <span className="break-words">{shownText(row.sheet).text}</span>
        {place !== null && (
          <>
            {' · '}
            <span className="font-mono" data-slot="place">
              {place}
            </span>
          </>
        )}
      </span>
      {row.what === 'add_sheet' && row.after != null && (
        <p className="text-ui break-words" data-slot="sheet-name">
          {shownText(row.after).text}
        </p>
      )}
      {looks && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Side
            label={t('approval.content.before')}
            text={lookText(row.before)}
            slot="before"
            format
            emptyLabel={row.what === 'style' ? t('approval.sheet.noStyle') : undefined}
          />
          <Side
            label={t('approval.content.after')}
            text={lookText(row.after)}
            slot="after"
            format
            emptyLabel={row.what === 'style' ? t('approval.sheet.noStyle') : undefined}
          />
        </div>
      )}
      {sides && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Side label={t('approval.content.before')} text={row.before} slot="before" format={row.what === 'format'} />
          <Side label={t('approval.content.after')} text={row.after} slot="after" format={row.what === 'format'} />
        </div>
      )}
      {(row.what === 'delete_rows' || row.what === 'delete_columns' || row.what === 'delete_sheet') &&
        (row.cells ?? 0) > 0 && (
          <span className="text-small" data-slot="lost">
            {t('approval.sheet.lost', { n: row.cells ?? 0 })}
          </span>
        )}
      {row.what === 'clear_marks' && (
        <span className="text-small text-muted-foreground" data-slot="marks">
          {t('approval.sheet.marks', { n: row.cells ?? 0 })}
        </span>
      )}
    </li>
  )
}

export function SheetDetails({ view, change }: { view: ApprovalView; change: SheetChangeView }) {
  const texts = change.changes.flatMap((r) => [r.sheet, r.before ?? '', r.after ?? ''])
  const hidden = texts.some((x) => x !== '' && shownText(x).changed)
  const s = change.summary
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-3" data-slot="sheet-edit">
      <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot="target">
        <span className="text-caption text-muted-foreground">{t('approval.target')}</span>
        <span className="text-ui break-words">
          {view.artifact.title ? shownText(view.artifact.title).text : t('approval.untitled')}
          <span className="ml-2 text-small text-muted-foreground">{t('approval.kind.sheet')}</span>
        </span>
      </div>
      {change.create && (
        <p className="text-body" data-slot="sheet-create">
          {t('approval.sheet.create')}
        </p>
      )}
      <p className="text-small text-muted-foreground" data-slot="sheet-summary">
        {t('approval.sheet.summary', {
          cells: s.cells,
          formats: s.formats,
          rowsIn: s.rows_inserted,
          rowsOut: s.rows_deleted,
          colsIn: s.columns_inserted,
          colsOut: s.columns_deleted,
          sheetsIn: s.sheets_added,
          sheetsRenamed: s.sheets_renamed,
          sheetsOut: s.sheets_deleted,
        })}
        {(s.styles ?? 0) + (s.column_widths ?? 0) > 0
          ? `${t('ui.separator')}${t('approval.sheet.summaryLooks', { styles: s.styles ?? 0, widths: s.column_widths ?? 0 })}`
          : null}
      </p>
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.sheet.details', { n: change.changes.length })}
      </h2>
      {change.changes.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('approval.sheet.none')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {change.changes.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 下見の行は並びが決まっていて、同じ形の行が並ぶことがある
            <Row key={i} row={row} index={i} />
          ))}
        </ol>
      )}
      {hidden && (
        <p className="text-small text-muted-foreground" role="note" data-slot="invisible">
          {t('approval.content.invisible')}
        </p>
      )}
    </section>
  )
}
