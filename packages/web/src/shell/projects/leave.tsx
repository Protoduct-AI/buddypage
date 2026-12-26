// 自分でプロジェクトから抜ける（SPEC_projects v14 の 4.3「自分で抜ける」、9.4。T4b-1）。
// - 設定の画面のいちばん下の1行。役割を持つ人の全員（ゲストも）に出す。止まっている間も出す（管理できるかに結び付けない）。
// - 管理の人が自分だけと一覧から分かるときは、初めから押せなくして、理由をつなげて出す。
// - 抜けたら（404 も抜けたのと同じ）、左のメニューを読み直して `/` へ。設定の画面は読み直さない（読めない画面に落ちるため）。
// - 409 `last_manager` は理由を出して残る。ほかの 409 は「ほかの人が先に変えました」と出して、設定を読み直す。
import { useId, useState } from 'react'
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
import { t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { useShell } from '@/shell/nav/shell-context'
import { projectsApi } from './api'
import { Problem, useReturnFocus } from './share'

export function LeaveRow({
  projectId,
  name,
  meId,
  soleManager,
  orgWide,
  refresh,
}: {
  projectId: string
  name: string
  meId: string | null
  /** メンバーの一覧から、管理の人が自分だけと分かる。 */
  soleManager: boolean
  /** 見える人が「組織の全員」で、自分がその組織のメンバー（抜けても、組織の役割で開ける）。 */
  orgWide: boolean
  refresh: () => void
}) {
  const ids = useId()
  const shell = useShell()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const restoreFocus = useReturnFocus(open)
  const blocked = soleManager || meId === null

  const gone = (text: string) => {
    shell.reload()
    navigate('/')
    toast.success(text)
  }

  const leave = () => {
    if (meId === null || busy) return
    setBusy(true)
    setProblem(null)
    projectsApi.removeMember(projectId, meId).then(
      () => {
        setBusy(false)
        setOpen(false)
        gone(t('projectShare.leave.done', { name }))
      },
      (error: unknown) => {
        setBusy(false)
        setOpen(false)
        if (error instanceof ApiError && error.status === 404) gone(t('projectShare.leave.gone'))
        else if (error instanceof ApiError && error.status === 409 && error.message === 'last_manager')
          setProblem(t('projectShare.leave.lastManager'))
        else if (error instanceof ApiError && error.status === 409) {
          setProblem(t('projectShare.leave.conflict'))
          refresh()
        } else setProblem(t('projectShare.leave.failed'))
      },
    )
  }

  return (
    <div
      data-testid="project-leave"
      className="grid gap-2 rounded-(--radius-box) border border-(--color-line) px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <p className="font-semibold">{t('projectShare.leave.title')}</p>
          <p className="text-(--color-text-sub)">{t('projectShare.leave.lead')}</p>
        </div>
        <Button
          variant="outline"
          disabled={blocked || busy}
          aria-describedby={soleManager ? `${ids}-why` : undefined}
          onClick={() => {
            setProblem(null)
            setOpen(true)
          }}
          aria-haspopup="dialog"
        >
          {t('projectShare.leave.action')}
        </Button>
      </div>
      {soleManager ? (
        <p id={`${ids}-why`} className="text-small text-(--color-text-sub)">
          {t('projectShare.leave.lastManager')}
        </p>
      ) : null}
      {problem && !soleManager ? <Problem>{problem}</Problem> : null}
      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogContent onCloseAutoFocus={restoreFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('projectShare.leave.confirmTitle', { name })}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-1">
                <p>{orgWide ? t('projectShare.leave.bodyOrgWide') : t('projectShare.leave.body1')}</p>
                <p>{t('projectShare.leave.body2')}</p>
                <p>{t('projectShare.leave.body3')}</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('ui.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                // 答えが来るまで閉じない。
                event.preventDefault()
                leave()
              }}
            >
              {t('projectShare.leave.action')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
