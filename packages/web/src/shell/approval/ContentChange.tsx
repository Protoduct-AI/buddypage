// 承認の画面の、本文の変更の中身（T2a-13。SPEC v05 3章 T2a-13）。文書の書き込みと、版の復元。ボードの書き込み（T3a-4）は
// BoardChange.tsx に渡す。
//
// 決まり:
// - 触るブロックの、前と後の文字を並べる（違いの色付けは段2b）。
// - 中身は人やエージェントが書いた文字。**文字として**出す（React の文字の節。HTML にしない、リンクにしない）。
//   Markdown の印（リンクの URL も）は、そのまま見せる（危ないリンクを入れる変更を、人が見分けられるように）。
// - 見えない字（向きを変える印、幅の無い字、制御文字、ふつうは表示しない字＝ハングルの詰め物・CGJ など、点字の空白）は、
//   `⟦U+202E⟧` のような見える形に置き換えて出す（文字の向きを入れ替えたり、URL や語の間に空白に見える字を入れたりして、
//   中身をごまかす変更を見分けられるように）。異体字を選ぶ印は、字の一部なので、そのまま。題も同じに通す。
// - 新しく入る・動くブロックは、どのブロックの後に入るか（`placedAfter`）も出す。
// - 見た目 C の札・行に合わせる（承認の画面の Row と同じ丸み・地の色）。

import { type MessageKey, t } from '@/i18n'
import type { ApprovalView, PreviewBlock } from './api'
import { ROOM_EDIT_UI, type RoomEditView, isRoomEdit } from './kinds'
import { shownText } from './text'

type ContentChangeView = Extract<
  NonNullable<ApprovalView['change']>,
  { kind: 'doc.edit' | 'version.restore' | 'board.edit' | 'slides.edit' | 'sheet.edit' | 'page.edit' }
>

export { shownText } from './text'

export const isContentChange = (change: ApprovalView['change']): change is ContentChangeView =>
  change?.kind === 'doc.edit' || change?.kind === 'version.restore' || isRoomEdit(change)

function Side({ label, text, slot }: { label: string; text: string; slot: string }) {
  return (
    <div className="flex flex-col gap-1" data-slot={slot}>
      <span className="text-caption text-muted-foreground">{label}</span>
      <p className="whitespace-pre-wrap break-words rounded-(--radius-box) bg-background p-3 text-ui">{text}</p>
    </div>
  )
}

function Block({ block, index }: { block: PreviewBlock; index: number }) {
  const before = block.before === null ? null : shownText(block.before).text
  const after = block.after === null ? null : shownText(block.after).text
  const note = block.tabTitle
    ? t(
        block.moved
          ? 'approval.content.tabMoved'
          : before === null
            ? 'approval.content.tabAdded'
            : after === null
              ? 'approval.content.tabRemoved'
              : 'approval.content.tabRenamed',
      )
    : block.moved
      ? t('approval.content.moved')
      : before === null
        ? t('approval.content.added')
        : after === null
          ? t('approval.content.removed')
          : null
  return (
    <li
      className="flex flex-col gap-2 rounded-(--radius-row) bg-muted p-3"
      data-slot="content-block"
      aria-label={t('approval.content.block', { n: index + 1 })}
    >
      {note && <span className="text-small text-muted-foreground">{note}</span>}
      {block.placedAfter !== undefined && (
        <span className="text-small text-muted-foreground break-words" data-slot="placed-after">
          {block.placedAfter === null
            ? t('approval.content.atStart')
            : t('approval.content.placedAfter', { text: shownText(block.placedAfter).text })}
        </span>
      )}
      {before !== null && !block.moved && (
        <Side
          label={t(block.tabTitle ? 'approval.content.tabNameBefore' : 'approval.content.before')}
          text={before}
          slot="before"
        />
      )}
      {after !== null && (
        <Side
          label={t(block.tabTitle ? 'approval.content.tabName' : 'approval.content.after')}
          text={after}
          slot="after"
        />
      )}
    </li>
  )
}

export function ContentDetails({ view, change }: { view: ApprovalView; change: ContentChangeView }) {
  // ボード（T3a-4）・スライド（TL-3）・シート（TS-3）・ページ（TP-3）の書き込みは、種類ごとの部品（kinds.tsx の表）。
  if (isRoomEdit(change)) {
    const { Details } = ROOM_EDIT_UI[change.kind]
    return <Details view={view} change={change as never} />
  }
  const hidden = change.blocks.some(
    (b) => (b.before !== null && shownText(b.before).changed) || (b.after !== null && shownText(b.after).changed),
  )
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-3" data-slot="content-change">
      <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot="target">
        <span className="text-caption text-muted-foreground">{t('approval.target')}</span>
        <span className="text-ui break-words">
          {view.artifact.title ? shownText(view.artifact.title).text : t('approval.untitled')}
        </span>
      </div>
      {change.kind === 'version.restore' && (
        <p className="text-body" data-slot="restore-from">
          {t('approval.content.restoreFrom', { n: change.restoredFrom })}
        </p>
      )}
      {change.kind === 'version.restore' && (
        <p className="text-small text-muted-foreground" data-slot="restore-before">
          {t('approval.content.restoreBefore')}
        </p>
      )}
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.content.details', { n: change.blocks.length })}
      </h2>
      {change.blocks.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('approval.content.none')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {change.blocks.map((block, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 並びは承認ごとに固定（保存した中身）。ID の無いブロックもある
            <Block key={`${block.tab}:${block.id ?? ''}:${i}`} block={block} index={i} />
          ))}
        </ol>
      )}
      {change.kind === 'version.restore' && change.truncated && (
        <p className="text-small text-muted-foreground" role="note" data-slot="truncated">
          {t('approval.content.truncated', { shown: change.blocks.length, omitted: change.omitted })}
        </p>
      )}
      {hidden && (
        <p className="text-small text-muted-foreground" role="note" data-slot="invisible">
          {t('approval.content.invisible')}
        </p>
      )}
    </section>
  )
}

/** 本文の変更の見出し・承認の結びつきの言葉（ボード・スライドは kinds.tsx の表）。 */
export const contentTitleKey = (change: ContentChangeView): MessageKey =>
  isRoomEdit(change)
    ? ROOM_EDIT_UI[change.kind].titleKey
    : change.kind === 'doc.edit'
      ? 'approval.title.docEdit'
      : 'approval.title.restore'

export const contentBindingKey = (change: ContentChangeView): MessageKey =>
  isRoomEdit(change)
    ? ((ROOM_EDIT_UI[change.kind].bindingKeyOf as ((c: RoomEditView) => MessageKey) | undefined)?.(change) ??
      ROOM_EDIT_UI[change.kind].bindingKey)
    : change.kind === 'doc.edit'
      ? 'approval.content.binding'
      : 'approval.content.bindingRestore'

/** 公開中であることの説明（種類で言葉が違う）。 */
export const contentLeadKey = (change: ContentChangeView): MessageKey =>
  isRoomEdit(change) ? ROOM_EDIT_UI[change.kind].leadKey : 'approval.content.lead'

/** 決めた後の言葉（承認して変えた・実行を確かめられなかった・頼みの後で中身が変わった）。 */
export const contentOutcomeKeys = (
  change: ContentChangeView,
): { approved: MessageKey; notCarriedOut: MessageKey; contentChanged: MessageKey } =>
  isRoomEdit(change)
    ? ROOM_EDIT_UI[change.kind].outcome
    : {
        approved: 'approval.state.approved.bodyContent',
        notCarriedOut: 'approval.state.notCarriedOut.bodyContent',
        contentChanged: 'approval.invalid.content_changed',
      }

export type { RoomEditView }
