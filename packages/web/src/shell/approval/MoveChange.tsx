// 承認の画面の、共有のプロジェクトへ移す頼み（T6。SPEC_projects v12 の 7章、9.1）。エージェント・API キーが、置き場でない
// 共有のプロジェクトへ項目を入れようとした。持ち主が承認すると、項目をそのフォルダへ移す（項目の経路の同じ書き込み）。
//
// 決まり:
// - 行き先（プロジェクトとフォルダの名前）と、見える人の数。組織の外の人が居れば「組織の外の人にも見えます」と添える。
// - 行き先が今の自分に見えなければ、名前を出さない（無いフォルダと同じ。サーバーが null で返す）。
// - 名前は人が書いた文字。**文字として**出す（見えない字は text.ts の `shownText`）。

import { t } from '@/i18n'
import type { ApprovalView } from './api'
import { artifactKindKey } from './kinds'
import { shownText } from './text'

export type MoveChangeView = Extract<NonNullable<ApprovalView['change']>, { kind: 'artifact.move' }>

export const isMoveChange = (change: ApprovalView['change']): change is MoveChangeView =>
  change !== null && change.kind === 'artifact.move'

function Row({ label, children, slot }: { label: string; children: React.ReactNode; slot: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot={slot}>
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="text-ui break-words">{children}</dd>
    </div>
  )
}

export function MoveDetails({ view, change }: { view: ApprovalView; change: MoveChangeView }) {
  const project = change.project
  const folder = change.folder
  const place =
    project === null
      ? null
      : folder === null || folder.id === project.id
        ? shownText(project.name).text
        : `${shownText(project.name).text} / ${shownText(folder.name).text}`
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-2">
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.move.details')}
      </h2>
      <dl className="flex flex-col gap-2">
        <Row label={t('approval.target')} slot="target">
          {view.artifact.title}
          <span className="ml-2 text-small text-muted-foreground">{t(artifactKindKey(view.artifact.kind))}</span>
        </Row>
        <Row label={t('approval.move.destination')} slot="destination">
          {place === null ? (
            <span className="text-muted-foreground">{t('approval.move.hidden')}</span>
          ) : (
            <>
              {place}
              <span className="block text-small text-muted-foreground" data-slot="members">
                {t('approval.move.members', { count: project?.memberCount ?? 0 })}
              </span>
              {project?.hasGuests ? (
                <span className="block text-small" data-slot="guests" role="note">
                  {t('approval.move.guests')}
                </span>
              ) : null}
            </>
          )}
        </Row>
      </dl>
    </section>
  )
}
