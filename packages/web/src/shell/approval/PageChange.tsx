// 承認の画面の、ページの書き込みの中身（TP-3。SPEC v07 3b 章の V7: 下見は、ソースの全部ではなく、違う所だけ。前後の数行つき）。
//
// 決まり:
// - 形が変わるなら、前と後（決まった4つの名前だけ。知らない名前は「?」）。
// - 違う所ごとに、何行目からか、前後の変わらない文字、消える文字、入る文字。
// - ソースは人やエージェントが書いたコード。**文字として**出す（React の文字の節。HTML にしない、動かさない、リンクにしない）。
//   見えない字は `⟦U+202E⟧` の形で見せる（text.ts の `shownText`）。
// - 長くて省いた添えの文字は、省いたと書く。

import { type MessageKey, t } from '@/i18n'
import type { ApprovalView, PageHunk } from './api'
import { shownText } from './text'

export type PageChangeView = Extract<NonNullable<ApprovalView['change']>, { kind: 'page.edit' }>

const FORMATS = new Set(['html', 'react', 'svg', 'mermaid'])
const formatLabel = (name: string) => (FORMATS.has(name) ? t(`approval.page.formats.${name}` as MessageKey) : '?')

/**
 * 消える・入る文字の空白を見えるようにする（TP-3 のレビュー1往復めの3: 行末の空白を消す・足すだけの違いが、画面でほぼ見えない）。
 * 空白だけの文字なら全部の空白を、そうでなければ行末の空白を、` `→`·`、タブ→`→`、改行→`↵` の印にする。
 */
export function markSpaces(text: string): { text: string; changed: boolean } {
  // 半角の空白は「·」、タブは「→」、ほかの空白（NBSP・全角の空白など \p{Zs}）は ⟦U+00A0⟧ の形（レビュー2往復めの3）。
  const mark = (ws: string) =>
    ws.replace(/[\t\p{Zs}]/gu, (c) =>
      c === ' ' ? '·' : c === '\t' ? '→' : `⟦U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}⟧`,
    )
  if (text !== '' && /^[\s\p{Zs}]+$/u.test(text)) {
    return { text: mark(text).replaceAll('\n', '↵\n'), changed: true }
  }
  let changed = false
  const out = text.replace(/[\t\p{Zs}]+(?=\r?\n|$)/gu, (ws) => {
    changed = true
    return mark(ws)
  })
  return { text: out, changed }
}

function Code({ text, slot, label }: { text: string; slot: string; label: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1" data-slot={slot}>
      <span className="text-caption text-muted-foreground">{label}</span>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-(--radius-box) bg-background p-3 font-mono text-small">
        {text === '' ? <span className="text-muted-foreground">{t('approval.page.empty')}</span> : shownText(text).text}
      </pre>
    </div>
  )
}

/** 違う所1つ（スライドの HTML のソース・共通の CSS の下見も使う。TG-3）。 */
export function Hunk({ hunk, index }: { hunk: PageHunk; index: number }) {
  const around =
    (hunk.clipped_before ? `${t('approval.page.clipped')}\n` : '') +
    hunk.context_before +
    '⟨…⟩' +
    hunk.context_after +
    (hunk.clipped_after ? `\n${t('approval.page.clipped')}` : '')
  return (
    <li
      className="flex flex-col gap-2 rounded-(--radius-row) bg-muted p-3"
      data-slot="page-hunk"
      aria-label={t('approval.page.hunk', { n: index + 1 })}
    >
      <span className="text-small text-muted-foreground">{t('approval.page.line', { line: hunk.line })}</span>
      {hunk.coarse && (
        <span className="text-small text-muted-foreground" data-slot="coarse">
          {t('approval.page.coarse')}
        </span>
      )}
      <Code text={markSpaces(hunk.removed).text} slot="removed" label={t('approval.page.removed')} />
      <Code text={markSpaces(hunk.added).text} slot="added" label={t('approval.page.added')} />
      {(hunk.context_before !== '' || hunk.context_after !== '') && (
        <Code text={around} slot="context" label={t('approval.page.context')} />
      )}
    </li>
  )
}

export const hasHidden = (hunks: readonly PageHunk[]) =>
  hunks.some((h) => [h.context_before, h.removed, h.added, h.context_after].some((s) => shownText(s).changed))

export function PageDetails({ view, change }: { view: ApprovalView; change: PageChangeView }) {
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-3" data-slot="page-edit">
      <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot="target">
        <span className="text-caption text-muted-foreground">{t('approval.target')}</span>
        <span className="text-ui break-words">
          {view.artifact.title ? shownText(view.artifact.title).text : t('approval.untitled')}
          <span className="ml-2 text-small text-muted-foreground">{t('approval.kind.page')}</span>
        </span>
      </div>
      {change.create && (
        <p className="text-body" data-slot="page-create">
          {t('approval.page.create')}
        </p>
      )}
      <p className="text-small text-muted-foreground" data-slot="page-summary">
        {t('approval.page.summary', {
          replaced: change.summary.replaced,
          rewritten: change.summary.rewritten,
          format: change.summary.format_set,
        })}
      </p>
      {change.format && (
        <p className="text-body" data-slot="page-format">
          {t('approval.page.format', {
            before: formatLabel(change.format.before),
            after: formatLabel(change.format.after),
          })}
        </p>
      )}
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.page.details', { n: change.hunks.length })}
      </h2>
      {change.hunks.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('approval.page.none')}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {change.hunks.map((hunk, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 並びは承認ごとに固定（保存した中身）
            <Hunk key={`${hunk.line}:${i}`} hunk={hunk} index={i} />
          ))}
        </ol>
      )}
      <p className="text-small text-muted-foreground" role="note" data-slot="page-code">
        {t('approval.page.code')}
      </p>
      {change.hunks.some((h) => markSpaces(h.removed).changed || markSpaces(h.added).changed) && (
        <p className="text-small text-muted-foreground" role="note" data-slot="spaces">
          {t('approval.page.spaces')}
        </p>
      )}
      {hasHidden(change.hunks) && (
        <p className="text-small text-muted-foreground" role="note" data-slot="invisible">
          {t('approval.content.invisible')}
        </p>
      )}
    </section>
  )
}
