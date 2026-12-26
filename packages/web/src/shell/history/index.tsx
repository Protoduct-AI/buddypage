// 版の履歴（芯）。T1-6b。SPEC 4.1 の「版の履歴（芯）」、見本 U-C_11、設計書 4.7。
//
// 右の横の欄に、日ごとの版の一覧（いつ、だれが、どう保存されたか）と「この版に戻す」を出す。戻すと、
// 前の版はそのまま残り、戻した中身が新しい版として足される（T1-7a）。だから確認は出さず、戻した直後に
// 「元に戻す」を出す（設計書 4.7）。
//
// T2b-3: 版の行の「見る」で、紙の場所に、その版の中身を読むだけで出す（viewer.tsx。外枠の shell/topbar が出す）。
// 見られる種類は views.tsx の表（文書だけ。ほかの種類は TC-8）。見られない種類の行には「見る」を出さない。
// 変わった所の色付けは、まだ無い（次の組）。
import { canRole } from '@app/shared'
import { Eye, Save, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { type MessageKey, t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { ArtifactInfo } from '@/shell/topbar/api'
import { FaceIcon } from '@/shell/topbar/parts'
import { historyApi, type VersionItem } from './api'
import { reasonOf, restoreVersion } from './restore'
import { dayKey, formatShortDate, formatTime } from './time'
import { canViewVersion } from './views'

type Filter = 'all' | 'person' | 'agent'

/** だれが残したか（表示名だけ。無ければ「利用者」。サーバーの自動は「自動」）。 */
function authorOf(item: VersionItem): string {
  if (item.createdBy.kind === 'system') return t('history.system')
  return item.createdBy.name?.trim() || t('history.someone')
}

/**
 * エージェントの版（T2a-11）: 頼んだ人の名前と「エージェント」の札。読み上げは「○○ が頼んだエージェント「名前」」の1文。
 */
function AgentAuthor({ name, agentName }: { name: string; agentName: string | null }) {
  return (
    <>
      <span className="sr-only">
        {agentName ? t('history.agentByNamed', { name, agent: agentName }) : t('history.agentBy', { name })}
      </span>
      <span aria-hidden="true" className="truncate">
        {name}
      </span>
      <span
        aria-hidden="true"
        title={agentName ?? undefined}
        className="rounded-(--radius-chip) bg-secondary px-2 py-0.5 text-caption"
      >
        {t('history.agentTag')}
      </span>
    </>
  )
}

function triggerText(item: VersionItem): string {
  if (item.trigger === 'restore') return t('history.trigger.restore', { no: item.restoredFrom ?? '?' })
  return t(`history.trigger.${item.trigger}` as MessageKey)
}

export interface HistoryPanelProps {
  artifact: Pick<ArtifactInfo, 'id' | 'role'> & Partial<Pick<ArtifactInfo, 'kind'>>
  onClose: () => void
  /** 戻した・保存した（中の画面と、開いているものを読み直す合図）。 */
  onChanged?: () => void
  /** 閉じたときに焦点を戻す先（メニューから開いたときは、メニューのボタン）。無ければ、開いたときの焦点。 */
  returnFocusTo?: HTMLElement | null
  /** 紙に出している版の番号（T2b-3。無ければ null）。 */
  viewing?: number | null
  /** 版を見る（T2b-3）。無ければ、行に「見る」を出さない。 */
  onView?: (versionNo: number) => void
  /** 変わるたびに一覧を読み直す（前の版の画面で戻したとき）。 */
  refreshKey?: number
}

export function HistoryPanel({
  artifact,
  onClose,
  onChanged,
  returnFocusTo,
  viewing = null,
  onView,
  refreshKey = 0,
}: HistoryPanelProps) {
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [items, setItems] = useState<VersionItem[]>([])
  const [current, setCurrent] = useState(0)
  const [nextBefore, setNextBefore] = useState<number | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [filter, setFilter] = useState<Filter>('all')
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  const canRestore = canRole(artifact.role, 'version.restore')
  const canSave = canRole(artifact.role, 'version.create')
  const canView = onView !== undefined && artifact.kind !== undefined && canViewVersion(artifact.kind)

  // 開いたら見出しへ焦点。閉じたら、開いたボタンへ戻す。
  const returnTo = useRef(returnFocusTo)
  returnTo.current = returnFocusTo
  useEffect(() => {
    const opener = document.activeElement
    heading.current?.focus()
    return () => {
      const target = returnTo.current ?? opener
      if (target instanceof HTMLElement && target.isConnected) target.focus()
    }
  }, [])

  const load = useCallback(async () => {
    const mine = ++seq.current
    try {
      const page = await historyApi.list(artifact.id)
      if (mine !== seq.current) return
      setItems(page.items)
      setCurrent(page.currentVersion)
      setNextBefore(page.nextBefore)
      setState('ready')
    } catch {
      if (mine === seq.current) setState('error')
    }
  }, [artifact.id])

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey は読み直しの合図
  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const more = async () => {
    if (nextBefore === null) return
    const mine = ++seq.current
    try {
      const page = await historyApi.list(artifact.id, nextBefore)
      if (mine !== seq.current) return
      setItems((prev) => [...prev, ...page.items.filter((item) => !prev.some((p) => p.versionNo === item.versionNo))])
      setNextBefore(page.nextBefore)
    } catch (error) {
      toast.error(t('history.failed', { reason: reasonOf(error) }))
    }
  }

  // 一覧の行から戻すときは、中身を見ずに押せるので、戻す前に確かめる（SPEC v03 の T1-6b の条件）。前の版の画面
  // （viewer.tsx）から戻すときは、見てから押すので確かめない。「元に戻す」は確かめない。
  const [asking, setAsking] = useState<{ versionNo: number } | null>(null)
  // 窓は押したボタン（トリガー）から開かないので、閉じた後の焦点の戻り先を自分で覚える。
  const returnFocus = useRef<HTMLElement | null>(null)

  const restore = async (versionNo: number) => {
    if (busy) return
    setBusy(true)
    // 断られた復元は、何も書いていない（サーバーは版も文書も変えない）。そのことも伝える（restore.ts）。
    await restoreVersion({
      artifactId: artifact.id,
      versionNo,
      onDone: onChanged,
      after: async () => {
        await load()
        setBusy(false)
      },
    })
  }

  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      const made = await historyApi.save(artifact.id)
      onChanged?.()
      toast.success(t('history.saved', { no: made.versionNo }))
    } catch (error) {
      toast.error(t('history.failed', { reason: reasonOf(error) }))
    } finally {
      await load()
      setBusy(false)
    }
  }

  const shown = items.filter((item) =>
    filter === 'all' ? true : filter === 'agent' ? item.createdBy.kind === 'agent' : item.createdBy.kind === 'person',
  )
  const groups: { key: string; label: string; items: VersionItem[] }[] = []
  const todayKey = dayKey(new Date().toISOString())
  for (const item of shown) {
    const key = dayKey(item.createdAt)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(item)
    else
      groups.push({
        key,
        label: key === todayKey ? t('history.today') : formatShortDate(item.createdAt),
        items: [item],
      })
  }

  return (
    <aside
      aria-labelledby={headingId}
      className="flex min-h-0 w-80 max-w-full shrink-0 flex-col gap-3 bg-background text-foreground"
      onKeyDown={(event) => {
        // 確かめの窓（ポータル）の中の Esc も、React ではここまで届く。窓を閉じるだけにして、欄は閉じない。
        if (event.key === 'Escape' && event.currentTarget.contains(event.target as Node)) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-2 px-2">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          data-panel-heading="history"
          className="rounded-(--radius-focus) text-ui font-semibold outline-none focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
        >
          {t('history.title')}
        </h2>
        <IconButton label={t('history.close')} className="ms-auto" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>

      <div className="flex flex-wrap items-center gap-2 px-2">
        <fieldset className="flex rounded-(--radius-btn) bg-secondary p-1">
          <legend className="sr-only">{t('history.filter')}</legend>
          {(['all', 'person', 'agent'] as const).map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={filter === value ? 'default' : 'ghost'}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {t(`history.filter.${value}` as MessageKey)}
            </Button>
          ))}
        </fieldset>
        {canSave ? (
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void save()}>
            <Save aria-hidden="true" />
            {t('history.save')}
          </Button>
        ) : null}
      </div>

      {state === 'loading' ? (
        <p role="status" className="px-2 text-small text-muted-foreground">
          {t('history.loading')}
        </p>
      ) : state === 'error' ? (
        <div className="grid gap-2 px-2">
          <p role="alert" className="text-ui">
            {t('history.loadFailed')}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="justify-self-start"
            onClick={() => void load()}
          >
            {t('history.retry')}
          </Button>
        </div>
      ) : (
        <div className="min-h-0 overflow-y-auto px-2 pb-4">
          {items.length <= 1 ? (
            <p className="mb-3 text-small text-muted-foreground">
              {t(items.length === 0 ? 'history.none' : 'history.one')}
            </p>
          ) : null}
          {items.length > 0 && shown.length === 0 ? (
            <p className="text-small text-muted-foreground">{t('history.emptyFilter')}</p>
          ) : null}
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label} className="mb-4">
              <h3 className="mb-1 text-caption text-muted-foreground">{group.label}</h3>
              <ul className="grid gap-1">
                {group.items.map((item) => (
                  <VersionRow
                    key={item.versionNo}
                    item={item}
                    isCurrent={item.versionNo === current}
                    canRestore={canRestore && item.versionNo !== current}
                    viewing={viewing === item.versionNo}
                    onView={canView && onView ? () => onView(item.versionNo) : undefined}
                    busy={busy}
                    onRestore={() => {
                      returnFocus.current =
                        document.activeElement instanceof HTMLElement ? document.activeElement : null
                      setAsking({ versionNo: item.versionNo })
                    }}
                  />
                ))}
              </ul>
            </section>
          ))}
          {nextBefore !== null ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void more()}>
              {t('history.more')}
            </Button>
          ) : null}
        </div>
      )}
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // 押したボタンへ戻す。戻した後に行が描き直されて消えていたら、欄の見出しへ。
            event.preventDefault()
            const target = returnFocus.current
            returnFocus.current = null
            // Safari はマウスで押したボタンに焦点を移さない（body が覚えられる）。そのときも見出しへ。
            if (target?.isConnected && target !== document.body) target.focus()
            else document.querySelector<HTMLElement>('[data-panel-heading="history"]')?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('history.confirm.title', { no: asking?.versionNo ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('history.confirm.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('history.confirm.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const target = asking
                setAsking(null)
                if (target) void restore(target.versionNo)
              }}
            >
              {t('history.restore')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}

function VersionRow({
  item,
  isCurrent,
  canRestore,
  viewing,
  onView,
  busy,
  onRestore,
}: {
  item: VersionItem
  isCurrent: boolean
  canRestore: boolean
  viewing: boolean
  onView?: () => void
  busy: boolean
  onRestore: () => void
}) {
  const time = formatTime(item.createdAt)
  return (
    <li
      className={cn(
        'grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-(--radius-card) px-2 py-2',
        isCurrent || viewing ? 'bg-secondary' : '',
      )}
      aria-current={viewing ? 'true' : undefined}
    >
      <FaceIcon
        id={item.createdBy.userId ?? 'system'}
        name={item.createdBy.name}
        kind={item.createdBy.kind}
        size="sm"
      />
      <div className="grid min-w-0 gap-0.5">
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-ui font-semibold">{time}</span>
          <span className="text-caption text-muted-foreground">{t('history.version', { no: item.versionNo })}</span>
          {isCurrent ? (
            <span className="rounded-(--radius-chip) bg-(--color-ai) px-2 py-0.5 text-caption font-semibold text-(--color-text-on-dark)">
              {t('history.current')}
            </span>
          ) : null}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-small text-(--color-text-sub)">
          {item.createdBy.kind === 'agent' ? (
            <AgentAuthor name={authorOf(item)} agentName={item.createdBy.agentName?.trim() || null} />
          ) : (
            <span className="truncate">{authorOf(item)}</span>
          )}
        </p>
        <p className="text-caption text-muted-foreground">{triggerText(item)}</p>
        {onView || canRestore ? (
          <div className="mt-1 flex flex-wrap gap-2">
            {onView ? (
              <Button
                type="button"
                variant={viewing ? 'default' : 'secondary'}
                size="sm"
                aria-pressed={viewing}
                aria-label={t('history.viewLabel', { no: item.versionNo, when: time })}
                title={t('history.viewLabel', { no: item.versionNo, when: time })}
                onClick={onView}
              >
                <Eye aria-hidden="true" />
                {t('history.view')}
              </Button>
            ) : null}
            {canRestore ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                aria-label={t('history.restoreLabel', { no: item.versionNo, when: time })}
                title={t('history.restoreLabel', { no: item.versionNo, when: time })}
                onClick={onRestore}
              >
                {t('history.restore')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}
