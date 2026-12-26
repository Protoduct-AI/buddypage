// 「メンバーと使う」の確かめ、「共有をやめる」の確かめ、「管理の人を決める」窓（SPEC_projects 4.3、5.1、5.5。T4b-1）。
// 本当の判定は、いつもサーバー。ここは、押す前に何が起きるかを短く伝えて、断られたら理由を出す。
import type { OrgLimitUsage } from '@app/shared'
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { limitNote } from '@/lib/limit-text'
import { type Folder, listApi } from '@/shell/list/api'
import { displayName } from '@/shell/settings/api'
import { type ProjectMember, othersCount, projectReason, projectsApi } from './api'

/**
 * 窓を閉じた後の焦点（trigger なしで開くので、開いた時の焦点を覚えて戻す。消えていれば中身の頭へ）。
 * 返す関数を `onCloseAutoFocus` に渡す。
 */
export function useReturnFocus(open: boolean) {
  const back = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (open) back.current = document.activeElement
  }, [open])
  return (event: Event) => {
    event.preventDefault()
    const to = back.current
    back.current = null
    if (to instanceof HTMLElement && to.isConnected && to !== document.body) to.focus()
    else document.getElementById('main')?.focus({ preventScroll: true })
  }
}

/** 共有を入れる前に読むもの（`rev` と、入れた後にメンバーが開ける自分の項目の数）。 */
type ShareFacts = { rev: number; items: number | null; more: boolean }

const ITEMS_PAGE = 100

/** 「メンバーと使う」の確かめ（3行まで。くわしい決まりは開いたときだけ）。 */
export function ShareDialog({
  project,
  open,
  onOpenChange,
  onShared,
  limit = null,
}: {
  project: Folder
  open: boolean
  onOpenChange: (open: boolean) => void
  onShared: () => void
  /** メンバーと使うプロジェクトの上限（`sharedProjects`）。0 なら、確かめの代わりに、使えないことと案内を出す（5.4）。 */
  limit?: OrgLimitUsage | null
}) {
  const agreeId = useId()
  const [facts, setFacts] = useState<ShareFacts | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  // ほかの人の項目の数（409 `others_items` で分かる）と、それに同意したか。
  const [others, setOthers] = useState<{ count: number; changed: boolean } | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const restoreFocus = useReturnFocus(open)

  const blocked = limit?.max === 0

  useEffect(() => {
    if (!open || blocked) return
    let alive = true
    setFacts(null)
    setLoadFailed(false)
    setOthers(null)
    setAgreed(false)
    setProblem(null)
    Promise.all([
      projectsApi.get(project.id),
      listApi.list({ filter: 'mine', projectId: project.id, limit: ITEMS_PAGE }).then(
        (page) => ({ items: page.items.length, more: page.nextCursor !== null }),
        // 数が読めなくても、止めない（数を言わない文にする）。
        () => ({ items: null, more: false }),
      ),
    ]).then(
      ([read, counted]) => {
        if (alive) setFacts({ rev: read.project.rev, items: counted.items, more: counted.more })
      },
      () => {
        if (alive) setLoadFailed(true)
      },
    )
    return () => {
      alive = false
    }
  }, [open, blocked, project.id])

  const submit = () => {
    if (!facts || busy) return
    if (others && !agreed) return
    setBusy(true)
    setProblem(null)
    projectsApi
      .setSharing(project.id, {
        rev: facts.rev,
        shared: true,
        ...(others ? { othersItems: 'return' as const, expect: others.count } : {}),
      })
      .then(
        (done) => {
          setBusy(false)
          onOpenChange(false)
          toast.success(t('projectShare.share.done', { name: project.name }))
          if (done.returned > 0) toast(t('projectShare.share.returned', { count: done.returned }))
          onShared()
        },
        (error) => {
          setBusy(false)
          const count = othersCount(error)
          if (count !== null) {
            const changed = error instanceof ApiError && error.message === 'others_items_changed'
            setOthers({ count, changed })
            setAgreed(false)
            return
          }
          setProblem(t('projectShare.share.failed', { reason: projectReason(error) }))
        },
      )
  }

  const itemsLine =
    facts === null || facts.items === null
      ? t('projectShare.share.itemsUnknown')
      : facts.more
        ? t('projectShare.share.itemsMore', { count: facts.items })
        : t('projectShare.share.items', { count: facts.items })

  if (blocked) {
    const note = limitNote('sharedProjects')
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent onCloseAutoFocus={restoreFocus} data-testid="cannot-share">
          <DialogHeader>
            <DialogTitle>{t('projectShare.action.share')}</DialogTitle>
            <DialogDescription className="text-ui text-(--color-text-sub)">
              {t('limit.sharedProjectsNone')}
              {t('limit.seeUsage')}
            </DialogDescription>
            {note ? <p className="text-(--color-text-sub)">{note}</p> : null}
          </DialogHeader>
          <DialogFooter>
            <Button asChild>
              <Link to="/settings#usage" onClick={() => onOpenChange(false)}>
                {t('project.openUsage')}
              </Link>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent onCloseAutoFocus={restoreFocus} data-testid="share-dialog">
        <DialogHeader>
          <DialogTitle>{t('projectShare.share.title', { name: project.name })}</DialogTitle>
          {/* 3行: 何が（開ける項目）、だれに（名前はメンバーだけ）、戻せる。 */}
          <DialogDescription asChild>
            <ul className="grid list-disc gap-1 pl-5 text-ui text-(--color-text-sub)">
              <li aria-busy={facts === null && !loadFailed}>{itemsLine}</li>
              <li>{t('projectShare.share.name')}</li>
              <li>{t('projectShare.share.undo')}</li>
            </ul>
          </DialogDescription>
        </DialogHeader>
        <details className="rounded-(--radius-box) bg-(--color-bg-sunken) px-4 py-2 text-small">
          <summary className="cursor-pointer font-medium">{t('projectShare.share.details')}</summary>
          <ul className="mt-2 grid list-disc gap-1 pl-5 text-(--color-text-sub)">
            <li>{t('projectShare.share.detailRoles')}</li>
            <li>{t('projectShare.share.detailAdmins')}</li>
            <li>{t('projectShare.share.detailNamed')}</li>
          </ul>
        </details>
        {others ? (
          <div
            data-testid="share-others"
            className="grid gap-2 rounded-(--radius-box) bg-(--color-warn-wash) px-4 py-3"
          >
            <p className="font-medium">{t('projectShare.share.others', { count: others.count })}</p>
            {others.changed ? (
              <p role="alert" className="text-small">
                {t('projectShare.share.othersChanged')}
              </p>
            ) : null}
            <label htmlFor={agreeId} className="flex items-start gap-2 text-small">
              <input
                id={agreeId}
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
                className="mt-0.5 size-4 flex-none accent-(--color-ai)"
              />
              <span>{t('projectShare.share.othersAgree')}</span>
            </label>
          </div>
        ) : null}
        {loadFailed ? <Problem>{t('projectShare.settings.loadFailed')}</Problem> : null}
        {problem ? <Problem>{problem}</Problem> : null}
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('ui.cancel')}
          </Button>
          <Button
            onClick={submit}
            disabled={facts === null || busy || (others !== null && !agreed)}
            aria-busy={busy || undefined}
          >
            {t('projectShare.share.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 「共有をやめる」の確かめ。やめたら `onStopped`（読み直しと、プロジェクトのホームへ）。 */
export function StopSharingDialog({
  project,
  rev,
  memberCount,
  paused = false,
  open,
  onOpenChange,
  onStopped,
}: {
  project: { id: string; name: string }
  rev: number
  memberCount: number
  /** 共有が止まっているか（やめると、プランを上げても戻らないことを1行足す。5.5）。 */
  paused?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onStopped: () => void
}) {
  const [busy, setBusy] = useState(false)
  const restoreFocus = useReturnFocus(open)
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent onCloseAutoFocus={restoreFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('projectShare.stop.title', { name: project.name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('projectShare.stop.body', { count: memberCount })}
            {paused ? <span className="mt-2 block">{t('projectShare.stop.paused')}</span> : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('ui.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              // 答えが来るまで閉じない（断られたら、理由を出して閉じる）。
              event.preventDefault()
              setBusy(true)
              projectsApi.setSharing(project.id, { rev, shared: false }).then(
                () => {
                  setBusy(false)
                  onOpenChange(false)
                  toast.success(t('projectShare.stop.done', { name: project.name }))
                  onStopped()
                },
                (error) => {
                  setBusy(false)
                  onOpenChange(false)
                  toast.error(t('projectShare.stop.failed', { reason: projectReason(error) }))
                },
              )
            }}
          >
            {t('projectShare.stop.submit')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * 「管理の人を決める」窓（管理の人が居ない共有のプロジェクト。組織の管理者に届く。メンバーでなければ候補だけが届く。5.5）。
 * 決めたら `onDone`（メンバーなら読み直し。メンバーでなければホームへ）。
 */
export function AppointDialog({
  project,
  open,
  onOpenChange,
  onDone,
}: {
  project: Folder
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const fieldId = useId()
  const [people, setPeople] = useState<ProjectMember[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const restoreFocus = useReturnFocus(open)

  useEffect(() => {
    if (!open) return
    let alive = true
    setPeople(null)
    setFailed(false)
    setChosen('')
    setProblem(null)
    projectsApi.members(project.id).then(
      (list) => {
        if (!alive) return
        // ゲストは管理の人になれない（サーバーも断る）。
        const eligible = list.items.filter((person) => !person.guest && person.active !== false)
        setPeople(eligible)
        setChosen(eligible[0]?.userId ?? '')
      },
      () => {
        if (alive) setFailed(true)
      },
    )
    return () => {
      alive = false
    }
  }, [open, project.id])

  const submit = () => {
    const person = people?.find((p) => p.userId === chosen)
    if (!person || busy) return
    setBusy(true)
    setProblem(null)
    projectsApi.setMember(project.id, person.userId, 'manager').then(
      () => {
        setBusy(false)
        onOpenChange(false)
        toast.success(t('projectShare.appoint.done', { name: displayName(person.name) }))
        onDone()
      },
      (error) => {
        setBusy(false)
        setProblem(t('projectShare.members.failed', { reason: projectReason(error) }))
      },
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent onCloseAutoFocus={restoreFocus} data-testid="appoint-dialog">
        <DialogHeader>
          <DialogTitle>{t('projectShare.appoint.title', { name: project.name })}</DialogTitle>
          <DialogDescription className="text-ui text-(--color-text-sub)">
            {t('projectShare.appoint.lead')}
          </DialogDescription>
        </DialogHeader>
        {failed ? (
          <Problem>{t('projectShare.appoint.loadFailed')}</Problem>
        ) : people === null ? (
          <p role="status" className="text-small text-muted-foreground">
            {t('app.loading')}
          </p>
        ) : people.length === 0 ? (
          <p className="text-(--color-text-sub)">{t('projectShare.appoint.none')}</p>
        ) : (
          <div className="grid gap-1">
            <label htmlFor={fieldId} className="text-caption text-muted-foreground">
              {t('projectShare.appoint.person')}
            </label>
            <select
              id={fieldId}
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
              className={selectClass}
            >
              {people.map((person) => (
                <option key={person.userId} value={person.userId}>
                  {person.email ? `${displayName(person.name)} (${person.email})` : displayName(person.name)}
                </option>
              ))}
            </select>
          </div>
        )}
        {problem ? <Problem>{problem}</Problem> : null}
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('ui.cancel')}
          </Button>
          <Button onClick={submit} disabled={!chosen || busy} aria-busy={busy || undefined}>
            {t('projectShare.appoint.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export const selectClass =
  'h-(--size-hit-main) min-w-0 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 text-ui outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)'

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-(--radius-box) bg-(--color-danger-wash) px-3 py-2 text-small text-destructive">
      {children}
    </p>
  )
}
