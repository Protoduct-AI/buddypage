// ごみ箱（T1-5b）。道は /trash（router.tsx。触らない）。設計書 4.8 と、見本 C の表の形（U-C_02）。
// 自分が持ち主で、まだ戻せるもの（30日以内）を並べ、「戻す」で一覧へ戻す。
//
// 「完全に消す」（SPEC v04 10.2a の小さな直し。付録B の A10）: 持ち主が、30日を待たずに消す。押す前に確かめの窓を
// 出し、戻せないことと「消えるまで時間がかかることがあります」を書く（API は 202 で受け付け、部屋・R2・D1 を順に
// 消す。消し切れなければ定期実行が続ける。T1-5a）。前は、部屋の保存を消す直しが入るまで出さない決まりだった
// （その直しは入った）。30日を過ぎたものは、今までどおり定期実行が消す。
import { RotateCcw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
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
import { Skeleton } from '@/components/ui/skeleton'
import { t } from '@/i18n'
import { currentOrgId } from '@/lib/current-org'
import { cn } from '@/lib/utils'
import { artifactPath, failureReason, listApi, type TrashItem } from '@/shell/list/api'
import { formatDate, KindIcon, kindLabel } from '@/shell/list/parts'
import { useShell } from '@/shell/nav/shell-context'
import { limitText } from '@/lib/limit-text'

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; items: TrashItem[]; nextCursor: string | null; loadingMore: boolean }

const DAY = 86_400_000

/** 戻せる残りの日数（切り上げ。0 は今日まで）。 */
export function daysLeft(purgeAt: string, now: number = Date.now()): number {
  const at = new Date(purgeAt).getTime()
  if (Number.isNaN(at)) return 0
  return Math.max(0, Math.ceil((at - now) / DAY))
}

/** 行が消えた後、フォーカスを見失わないよう、表（無ければ題）へ置く。 */
function focusTable() {
  requestAnimationFrame(
    () => document.getElementById('trash-table')?.focus() ?? document.getElementById('trash-title')?.focus(),
  )
}

export function Component() {
  return <TrashPage />
}

export function TrashPage() {
  const navigate = useNavigate()
  const shell = useShell()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  /** 「完全に消す」の確かめの窓に出している行。 */
  const [asking, setAsking] = useState<TrashItem | null>(null)
  /** 窓を閉じた後に焦点を戻す所（押したボタン）。窓は trigger を使わないので、自分で覚える。 */
  const returnFocus = useRef<HTMLElement | null>(null)
  const seq = useRef(0)
  const stateRef = useRef(state)
  stateRef.current = state

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は読み直しの合図
  useEffect(() => {
    const mine = ++seq.current
    listApi.trashList(null, currentOrgId()).then(
      (page) =>
        mine === seq.current &&
        setState({ status: 'ready', items: page.items, nextCursor: page.nextCursor, loadingMore: false }),
      () => mine === seq.current && setState({ status: 'error' }),
    )
  }, [tick])

  const reload = useCallback(() => {
    setState({ status: 'loading' })
    setTick((value) => value + 1)
  }, [])

  const loadMore = () => {
    const now = stateRef.current
    if (now.status !== 'ready' || !now.nextCursor || now.loadingMore) return
    const mine = seq.current
    setState({ ...now, loadingMore: true })
    listApi.trashList(now.nextCursor, currentOrgId()).then(
      (page) =>
        mine === seq.current &&
        setState((prev) =>
          prev.status === 'ready'
            ? {
                status: 'ready',
                items: [...prev.items, ...page.items.filter((x) => !prev.items.some((y) => y.id === x.id))],
                nextCursor: page.nextCursor,
                loadingMore: false,
              }
            : prev,
        ),
      (error) => {
        if (mine !== seq.current) return
        setState((prev) => (prev.status === 'ready' ? { ...prev, loadingMore: false } : prev))
        toast.error(t('toast.failed', { reason: failureReason(error) }))
      },
    )
  }

  const restore = (item: TrashItem) => {
    if (busy) return
    setBusy(item.id)
    listApi.restore(item.id).then(
      (restored) => {
        setBusy(null)
        setState((prev) =>
          prev.status === 'ready' ? { ...prev, items: prev.items.filter((x) => x.id !== item.id) } : prev,
        )
        shell.reload()
        toast.success(t('toast.restored', { title: item.title }), {
          action: { label: t('toast.openCopy'), onClick: () => navigate(artifactPath(restored)) },
        })
        focusTable()
      },
      (error) => {
        setBusy(null)
        // 上限で戻せない（TC-4・TK-2）: 戻すのも作るのと同じに数えると書き、使用量へ案内する。
        const limit = limitText(error)
        if (limit) {
          toast.error(t('trash.restoreLimit', { reason: limit }), {
            action: { label: t('toast.seeUsage'), onClick: () => navigate('/settings#usage') },
          })
          return
        }
        toast.error(t('toast.failed', { reason: failureReason(error) }))
      },
    )
  }

  const askPurge = (item: TrashItem) => {
    if (busy) return
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setAsking(item)
  }

  // 実行は、確かめの窓の「完全に消す」からだけ（Esc・やめるでは呼ばない）。
  const purge = (item: TrashItem) => {
    if (busy) return
    setBusy(item.id)
    listApi.purge(item.id).then(
      () => {
        setBusy(null)
        setState((prev) =>
          prev.status === 'ready' ? { ...prev, items: prev.items.filter((x) => x.id !== item.id) } : prev,
        )
        toast.success(t('toast.purged', { title: item.title }))
        focusTable()
      },
      (error) => {
        setBusy(null)
        toast.error(t('toast.failed', { reason: failureReason(error) }))
      },
    )
  }

  const cell =
    'h-15 border-t border-(--color-line) px-1.5 py-1.5 text-left font-normal text-(--color-text-sub) group-hover:bg-accent min-[521px]:px-3'
  const head = 'px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap'

  return (
    <main className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12">
      <h1
        id="trash-title"
        tabIndex={-1}
        className="mb-2 font-display text-h1 tracking-tight outline-none max-[520px]:text-h2"
      >
        {t('trash.title')}
      </h1>
      <p className="mb-8 text-(--color-text-sub)">{t('trash.lead')}</p>

      <section aria-labelledby="trash-title" aria-busy={state.status === 'loading'}>
        {state.status === 'loading' ? (
          <div role="status">
            <span className="sr-only">{t('trash.loading')}</span>
            <div
              aria-hidden="true"
              className="grid gap-2 rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad)"
            >
              {[0, 1, 2, 3].map((row) => (
                <Skeleton key={row} className="h-12 rounded-(--radius-row)" />
              ))}
            </div>
          </div>
        ) : state.status === 'error' ? (
          <div
            role="alert"
            className="mx-auto max-w-160 rounded-(--radius-box) bg-(--color-bg-sunken) px-7 py-8 text-center"
          >
            <p className="mb-4 font-semibold">{t('trash.error')}</p>
            <Button variant="secondary" onClick={reload}>
              {t('list.retry')}
            </Button>
          </div>
        ) : state.items.length === 0 ? (
          <div className="mx-auto mt-2 max-w-160 text-center">
            <h2 className="mb-2 text-h2">{t('trash.empty.title')}</h2>
            <p className="text-(--color-text-sub)">{t('trash.empty.body')}</p>
          </div>
        ) : (
          <>
            <section
              id="trash-table"
              aria-label={t('trash.title')}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: 横に送れる表を、キーボードでも送れるようにする
              tabIndex={0}
              className="relative overflow-x-auto rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad) outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
            >
              <table className="w-full border-collapse">
                <thead>
                  <tr className="text-caption text-muted-foreground">
                    <th scope="col" className={head}>
                      {t('list.col.name')}
                    </th>
                    <th scope="col" className={cn(head, 'max-[899px]:hidden')}>
                      {t('list.col.kind')}
                    </th>
                    <th scope="col" className={cn(head, 'max-[520px]:hidden')}>
                      {t('trash.col.deleted')}
                    </th>
                    <th scope="col" className={head}>
                      {t('trash.col.left')}
                    </th>
                    <th scope="col" className={head}>
                      <span className="sr-only">{t('list.col.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {state.items.map((item) => {
                    const days = daysLeft(item.purgeAt)
                    const soon = days <= 3
                    return (
                      <tr key={item.id} className="group">
                        <th scope="row" className={cn(cell, 'rounded-l-(--radius-row) font-semibold text-foreground')}>
                          <span className="flex items-center gap-3">
                            <KindIcon kind={item.kind} />
                            <span>{item.title}</span>
                          </span>
                        </th>
                        <td className={cn(cell, 'whitespace-nowrap max-[899px]:hidden')}>{kindLabel(item.kind)}</td>
                        <td className={cn(cell, 'whitespace-nowrap max-[520px]:hidden')}>
                          <time dateTime={item.deletedAt}>{formatDate(item.deletedAt)}</time>
                        </td>
                        <td className={cn(cell, 'whitespace-nowrap')}>
                          <time dateTime={item.purgeAt} title={formatDate(item.purgeAt)}>
                            {days === 0 ? t('trash.lastDay') : t('trash.daysLeft', { days })}
                          </time>
                          {soon ? (
                            // 色だけで伝えない: 「まもなく」の札を添える。
                            <span className="ml-2 inline-flex items-center rounded-(--radius-chip) bg-(--color-warn-wash) px-2 py-0.5 text-caption font-semibold text-(--color-warn)">
                              {t('trash.soon')}
                            </span>
                          ) : null}
                        </td>
                        <td className={cn(cell, 'rounded-r-(--radius-row) text-right')}>
                          <span className="inline-flex items-center gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              aria-label={t('trash.restoreLabel', { title: item.title })}
                              disabled={busy !== null}
                              aria-busy={busy === item.id || undefined}
                              onClick={() => restore(item)}
                            >
                              <RotateCcw aria-hidden="true" />
                              {t('trash.restore')}
                            </Button>
                            <Button
                              variant="quiet"
                              size="sm"
                              aria-label={t('trash.purgeLabel', { title: item.title })}
                              disabled={busy !== null}
                              onClick={() => askPurge(item)}
                            >
                              <Trash2 aria-hidden="true" />
                              {/* 狭い幅では絵だけ（名前は aria-label が持つ）。 */}
                              <span className="max-[520px]:sr-only">{t('trash.purge')}</span>
                            </Button>
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </section>
            {state.nextCursor ? (
              <div className="mt-7 flex justify-center">
                <Button
                  variant="secondary"
                  onClick={loadMore}
                  disabled={state.loadingMore}
                  aria-busy={state.loadingMore}
                >
                  {state.loadingMore ? t('app.loading') : t('list.more')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // 押したボタンへ戻す。行が消えていたら（消した後）、表か題へ。Safari はマウスで押したボタンに
            // 焦点を移さない（body が覚えられる）ので、そのときも表か題へ。
            event.preventDefault()
            const target = returnFocus.current
            returnFocus.current = null
            if (target?.isConnected && target !== document.body) target.focus()
            else (document.getElementById('trash-table') ?? document.getElementById('trash-title'))?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('trash.purgeConfirm.title', { title: asking?.title ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{t('trash.purgeConfirm.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('ui.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = asking
                setAsking(null)
                if (target) purge(target)
              }}
            >
              {t('trash.purge')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
