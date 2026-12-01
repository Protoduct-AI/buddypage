// 承認の画面の、スライドの書き込みの中身（TL-3。SPEC v07 3章「承認」: 下見は「どのスライドのどの欄が、どう変わるか」）。
//
// 決まり:
// - スライド1枚ずつ: 何をするか（足す・直す・並べ替える・消す）、何枚目か、型（変わるときは前と後）、変わる欄ごとの前と後。
// - 欄の中身は人やエージェントが書いた Markdown。**文字として**出す（React の文字の節。HTML にしない、リンクにしない）。
//   Markdown の印（リンクの URL も）は、そのまま見せる。見えない字は `⟦U+202E⟧` の形で見せる（text.ts の `shownText`）。
// - 型が見せていない欄（隠れた欄）の変化も出し、「隠れた欄」と添える（承認する人が、見えない欄の変化を見落とさない）。
// - 型・欄・変わり方の名前は、決まった言葉だけ（知らない名前は、そのまま出さず「?」）。

import { type MessageKey, t } from '@/i18n'
import type { ApprovalView, SlideChangeRow } from './api'
import { shownText } from './text'

export type SlidesChangeView = Extract<NonNullable<ApprovalView['change']>, { kind: 'slides.edit' }>

const LAYOUTS = new Set(['title', 'section', 'content', 'two_column', 'image_left', 'image_right'])
const SLOTS = new Set(['title', 'subtitle', 'body', 'body2', 'image'])
const CHANGES = new Set(['add', 'edit', 'move', 'delete'])

const layoutLabel = (name: string | undefined) =>
  name && LAYOUTS.has(name) ? t(`approval.slides.layout.${name}` as MessageKey) : '?'
const slotLabel = (name: string) => (SLOTS.has(name) ? t(`approval.slides.slot.${name}` as MessageKey) : '?')
const changeLabel = (c: string) => (CHANGES.has(c) ? t(`approval.slides.change.${c}` as MessageKey) : '?')

function Side({ label, text, slot }: { label: string; text: string | null; slot: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1" data-slot={slot}>
      <span className="text-caption text-muted-foreground">{label}</span>
      <p className="whitespace-pre-wrap break-words rounded-(--radius-box) bg-background p-3 text-ui">
        {text === null || text === '' ? (
          <span className="text-muted-foreground">{t('approval.slides.empty')}</span>
        ) : (
          shownText(text).text
        )}
      </p>
    </div>
  )
}

function Row({ row, index }: { row: SlideChangeRow; index: number }) {
  return (
    <li
      className="flex flex-col gap-2 rounded-(--radius-row) bg-muted p-3"
      data-slot="slides-change"
      data-change={row.change}
      aria-label={t('approval.slides.row', { n: index + 1 })}
    >
      <span className="text-small text-muted-foreground">
        {changeLabel(row.change)} · {t('approval.slides.number', { n: row.number })} · {layoutLabel(row.layout)}
      </span>
      {row.layoutBefore !== undefined && (
        <span className="text-small" data-slot="layout-change">
          {t('approval.slides.layoutChange', { before: layoutLabel(row.layoutBefore), after: layoutLabel(row.layout) })}
        </span>
      )}
      {row.moved && row.change !== 'move' && (
        <span className="text-small text-muted-foreground" data-slot="moved">
          {t('approval.slides.moved')}
        </span>
      )}
      {row.slots.map((s) => (
        <div key={s.name} className="flex flex-col gap-1" data-slot="slot" data-name={s.name}>
          <span className="text-caption">
            {slotLabel(s.name)}
            {s.hidden && (
              <span className="ml-2 text-muted-foreground" data-slot="hidden-slot">
                {t('approval.slides.hiddenSlot')}
              </span>
            )}
          </span>
          <div className="flex flex-col gap-2 sm:flex-row">
            {row.change !== 'add' && <Side label={t('approval.content.before')} text={s.before} slot="before" />}
            {row.change !== 'delete' && <Side label={t('approval.content.after')} text={s.after} slot="after" />}
          </div>
        </div>
      ))}
    </li>
  )
}

export function SlidesDetails({ view, change }: { view: ApprovalView; change: SlidesChangeView }) {
  const hidden = change.changes.some((r) =>
    r.slots.some(
      (s) => (s.before !== null && shownText(s.before).changed) || (s.after !== null && shownText(s.after).changed),
    ),
  )
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-3" data-slot="slides-edit">
      <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot="target">
        <span className="text-caption text-muted-foreground">{t('approval.target')}</span>
        <span className="text-ui break-words">
          {view.artifact.title ? shownText(view.artifact.title).text : t('approval.untitled')}
          <span className="ml-2 text-small text-muted-foreground">{t('approval.kind.slides')}</span>
        </span>
      </div>
      {change.create && (
        <p className="text-body" data-slot="slides-create">
          {t('approval.slides.create')}
        </p>
      )}
      <p className="text-small text-muted-foreground" data-slot="slides-summary">
        {t('approval.slides.summary', {
          added: change.summary.added,
          edited: change.summary.edited,
          moved: change.summary.moved,
          deleted: change.summary.deleted,
        })}
      </p>
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.slides.details', { n: change.changes.length })}
      </h2>
      {change.changes.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('approval.slides.none')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {change.changes.map((row, i) => (
            <Row key={`${row.slide}:${row.change}`} row={row} index={i} />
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
