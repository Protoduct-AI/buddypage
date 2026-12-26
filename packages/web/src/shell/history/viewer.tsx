// 前の版の中身を、紙の場所に読むだけで出す（T2b-3。SPEC v06 の T2b-3、6章「前の版」）。
//
// 版の履歴の欄で「見る」を押すと、外枠（shell/topbar）が、中の画面（編集の画面）を隠して、ここを出す。
// - 中身は `GET /api/artifacts/:id/versions/:n`。描き方は種類ごとの表（views.tsx）。公開リンクと同じ無害な描き方。
// - 書き換えはできない（入力の欄を置かない）。「この版に戻す」は、編集以上の人に、今の版でないときだけ。見てから押すので、
//   確かめの窓は出さない。戻した直後に「元に戻す」を出す（restore.ts。行き先は、戻す直前の中身。T2b-3a）。
// - 開いたら、題の見出しへ焦点。閉じたら（「閉じる」か Esc）、開いたときの焦点（行の「見る」）へ戻す。
// - 違いの色付けは、この作業ではしない（次の組。SPEC v08 の A8 では 1.0 の後）。
import '@/doc/editor.css'
import { canRole } from '@app/shared'
import { Eye, History, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from '@/lib/api'
import type { ArtifactInfo } from '@/shell/topbar/api'
import { historyApi, type VersionDetail } from './api'
import { restoreVersion } from './restore'
import { formatDateTime } from './time'
import { VERSION_VIEWS, versionViewWidth } from './views'

type State =
  | { status: 'loading' }
  | { status: 'ready'; detail: VersionDetail }
  | { status: 'gone' | 'unreadable' | 'error' }

export interface VersionViewerProps {
  artifact: Pick<ArtifactInfo, 'id' | 'kind' | 'role'>
  versionNo: number
  onClose: () => void
  /** 戻した（中の画面と、版の一覧を読み直す合図）。 */
  onRestored: () => void
}

function authorOf(detail: VersionDetail): string {
  const by = detail.version.createdBy
  if (by.kind === 'system') return t('history.system')
  const name = by.name?.trim() || t('history.someone')
  if (by.kind === 'agent') {
    const agent = by.agentName?.trim()
    return agent ? t('history.agentByNamed', { name, agent }) : t('history.agentBy', { name })
  }
  return name
}

/** 題が空のときの言葉の種類（`frame.untitled.*` がある種類だけ。ほかは文書の言葉）。 */
function untitledKind(kind: string): string {
  return kind === 'board' || kind === 'slides' || kind === 'sheet' || kind === 'page' ? kind : 'doc'
}

export function VersionViewer({ artifact, versionNo, onClose, onRestored }: VersionViewerProps) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [busy, setBusy] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const seq = useRef(0)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setState({ status: 'loading' })
    try {
      const detail = await historyApi.view(artifact.id, versionNo)
      if (mine === seq.current) setState({ status: 'ready', detail })
    } catch (error) {
      if (mine !== seq.current) return
      const status = error instanceof ApiError ? error.status : 0
      setState({ status: status === 404 || status === 403 ? 'gone' : status === 422 ? 'unreadable' : 'error' })
    }
  }, [artifact.id, versionNo])

  useEffect(() => {
    void load()
  }, [load])

  // 開いたときの焦点を覚え、閉じたら戻す（行が消えていたら戻さない。欄が焦点を引き取る）。
  useEffect(() => {
    const opener = document.activeElement
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus()
    }
  }, [])
  // 読み終えたら（版を替えたときも）、題の見出しへ焦点。
  useEffect(() => {
    if (state.status !== 'loading') heading.current?.focus()
  }, [state.status])

  const detail = state.status === 'ready' ? state.detail : null
  const isCurrent = detail !== null && detail.currentVersion === versionNo
  const canRestore = canRole(artifact.role, 'version.restore') && detail !== null && !isCurrent
  const View = VERSION_VIEWS[artifact.kind]

  const restore = async () => {
    if (busy || !detail) return
    setBusy(true)
    await restoreVersion({
      artifactId: artifact.id,
      versionNo,
      onDone: onRestored,
      after: () => setBusy(false),
    })
  }

  const title = detail
    ? detail.version.title === null || detail.version.title === undefined
      ? t('history.view.noTitle')
      : detail.version.title.trim() || t(`frame.untitled.${untitledKind(artifact.kind)}` as MessageKey)
    : t('history.version', { no: versionNo })

  return (
    <div
      data-slot="version-viewer"
      // 列は縮められる幅（minmax(0,1fr)）。スライドの紙（960px）やシートの表が、狭い画面で横にはみ出さないように（TC-8）。
      className={cn(
        'mx-auto grid w-full grid-cols-[minmax(0,1fr)] gap-6 px-6 pt-4 pb-16',
        versionViewWidth(artifact.kind),
      )}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div
        data-slot="version-viewer-bar"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-(--radius-box) bg-secondary px-4 py-3"
      >
        <Eye aria-hidden="true" className="size-4 flex-none" />
        <p className="min-w-0 flex-1 text-small">
          <span className="font-semibold">{t('history.view.reading', { no: versionNo })}</span>
          {detail ? (
            <span className="text-(--color-text-sub)">
              {' · '}
              {formatDateTime(detail.version.createdAt)}
              {' · '}
              {authorOf(detail)}
            </span>
          ) : null}
        </p>
        {isCurrent ? (
          <span className="rounded-(--radius-chip) bg-(--color-ai) px-2 py-0.5 text-caption font-semibold text-(--color-text-on-dark)">
            {t('history.current')}
          </span>
        ) : null}
        {canRestore ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void restore()}>
            <History aria-hidden="true" />
            {t('history.restore')}
          </Button>
        ) : null}
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
          {t('history.view.close')}
        </Button>
      </div>

      <header className="grid gap-2">
        <h1
          ref={heading}
          tabIndex={-1}
          data-version-heading=""
          // 焦点は読み上げの起点として置くだけ（tabIndex=-1。Tab では止まらない、操作できる部品でない）。設定・ごみ箱・
          // 招待・承認の見出しと同じく、輪は出さない。輪にボタンの丸み（見た目 C で 999px）をかけると、何行もの題が
          // 手描きの楕円で囲まれて見えていた（2026-12-07）。操作できる部品の輪は今までどおり。
          className="text-h1 break-words outline-none"
        >
          <span className="sr-only">{t('history.view.headingPrefix', { no: versionNo })}</span>
          {title}
        </h1>
        <p className="text-caption text-muted-foreground">{t('history.view.readOnly')}</p>
      </header>

      {state.status === 'loading' ? (
        <div className="grid gap-4" aria-busy="true">
          <p role="status" className="sr-only">
            {t('history.view.loading')}
          </p>
          <Skeleton className="h-4 w-full rounded-(--radius-chip)" />
          <Skeleton className="h-4 w-5/6 rounded-(--radius-chip)" />
        </div>
      ) : state.status === 'gone' ? (
        <p role="alert">{t('history.view.gone')}</p>
      ) : state.status === 'unreadable' ? (
        <p role="alert">{t('history.view.unreadable')}</p>
      ) : state.status === 'error' ? (
        <div className="grid justify-items-start gap-2">
          <p role="alert">{t('history.view.failed')}</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>
            {t('history.retry')}
          </Button>
        </div>
      ) : detail ? (
        <article data-slot="version-body" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          {typeof detail.content.skipped === 'number' && detail.content.skipped > 0 ? (
            <p role="note" className="text-small text-muted-foreground">
              {t('history.view.skipped', { count: detail.content.skipped })}
            </p>
          ) : null}
          {View ? (
            <View artifactId={artifact.id} content={detail.content} title={title} />
          ) : (
            <p>{t('history.view.unreadable')}</p>
          )}
        </article>
      ) : null}
    </div>
  )
}
