// 承認の画面の、ボードの書き込みの中身（T3a-4。SPEC v06 2.5「下見は、足す・直す・消す要素の、種類と文字を並べる」）。
//
// 決まり:
// - 足す・直す・消す要素を、1行ずつ、種類（付箋・セクション・文字…）と文字で並べる。絵では見せない（段3b で考える）。
// - 位置だけが変わる要素（押された付箋、広げた枠）は、数だけを出す。**置き場と位置は承認の範囲の外**（実行の時のボードで
//   決め直す。T3a-3 の申し送り）と書く。
// - 文字は人やエージェントが書いたもの。**文字として**出す（React の文字の節。HTML にしない、リンクにしない）。見えない字は
//   `⟦U+202E⟧` の形で見せる（文書の承認と同じ `shownText`）。
// - 種類の名前は、決まった言葉だけ（知らない名前は「要素」）。部屋から来た名前を、そのまま画面の言葉にしない。

import { type MessageKey, t } from '@/i18n'
import type { ApprovalView, BoardChangeRow } from './api'
import { shownText } from './text'

export type BoardChangeView = Extract<NonNullable<ApprovalView['change']>, { kind: 'board.edit' }>

const KINDS = new Set([
  'title',
  'section',
  'note',
  'note-text',
  'flow-step',
  'flow-step-text',
  'flow-arrow',
  'flow-label',
  'tl-card',
  'tl-date',
  'tl-title',
  'tl-owner',
  'tl-arrow',
  'unit-title',
  'text',
])
const TYPES = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'freedraw', 'frame', 'image'])

/** 要素の種類の言葉（意味の単位の種類が先。無ければ形の種類）。 */
export function elementLabel(row: Pick<BoardChangeRow, 'type' | 'kind'>): string {
  if (row.kind && KINDS.has(row.kind)) return t(`approval.board.kind.${row.kind}` as MessageKey)
  if (TYPES.has(row.type)) return t(`approval.board.type.${row.type}` as MessageKey)
  return t('approval.board.type.other')
}

const CHANGE_KEY: Record<Exclude<BoardChangeRow['change'], 'move'>, MessageKey> = {
  add: 'approval.board.change.add',
  edit: 'approval.board.change.edit',
  delete: 'approval.board.change.delete',
}

function Row({ row, index }: { row: BoardChangeRow; index: number }) {
  const text = row.text === undefined ? null : shownText(row.text).text
  return (
    <li
      className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3"
      data-slot="board-change"
      data-change={row.change}
      aria-label={t('approval.board.row', { n: index + 1 })}
    >
      <span className="text-small text-muted-foreground">
        {t(CHANGE_KEY[row.change as keyof typeof CHANGE_KEY])} · {elementLabel(row)}
      </span>
      {text !== null && text !== '' && (
        <p
          className="whitespace-pre-wrap break-words rounded-(--radius-box) bg-background p-3 text-ui"
          data-slot="text"
        >
          {text}
        </p>
      )}
    </li>
  )
}

export function BoardDetails({ view, change }: { view: ApprovalView; change: BoardChangeView }) {
  const rows = change.changes.filter((r) => r.change !== 'move')
  const moved = change.changes.length - rows.length
  const hidden = change.changes.some((r) => r.text !== undefined && shownText(r.text).changed)
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-3" data-slot="board-edit">
      <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot="target">
        <span className="text-caption text-muted-foreground">{t('approval.target')}</span>
        <span className="text-ui break-words">
          {view.artifact.title ? shownText(view.artifact.title).text : t('approval.untitled')}
          <span className="ml-2 text-small text-muted-foreground">{t('approval.kind.board')}</span>
        </span>
      </div>
      {change.create && (
        <p className="text-body" data-slot="board-create">
          {t('approval.board.create')}
        </p>
      )}
      <p className="text-small text-muted-foreground" data-slot="board-summary">
        {t('approval.board.summary', {
          added: change.summary.added,
          edited: change.summary.edited,
          deleted: change.summary.deleted,
          moved: change.summary.moved,
        })}
      </p>
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.board.details', { n: rows.length })}
      </h2>
      {rows.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('approval.board.none')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rows.map((row, i) => (
            <Row key={`${row.id}:${row.change}`} row={row} index={i} />
          ))}
        </ol>
      )}
      <p className="text-small text-muted-foreground" role="note" data-slot="board-moved">
        {moved > 0 ? t('approval.board.moved', { n: moved }) : t('approval.board.placement')}
      </p>
      {hidden && (
        <p className="text-small text-muted-foreground" role="note" data-slot="invisible">
          {t('approval.content.invisible')}
        </p>
      )}
    </section>
  )
}
