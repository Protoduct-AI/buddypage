// プロジェクト・フォルダを作る窓と、プロジェクトを消す確かめ（SPEC_projects 4.3、5.4。T4a）。
// 作れない組織（上限 `topFolders` が 0、または上限に達した）では、押したときに、作れないことと、今の数と上限を見る所を出す
// （ボタンは隠さない）。上限が読めないときは止めず、断られたらサーバーの答えを出す（本当の判定はいつもサーバー）。
import type { OrgLimitUsage } from '@app/shared'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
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
import { currentOrgId } from '@/lib/current-org'
import { limitNote } from '@/lib/limit-text'
import { type Folder, failureReason, listApi } from './api'

/** 作れないときの文（作れるか分からないときは null）。`top` はプロジェクト（いちばん上）を作るとき。 */
export function cannotCreateText(limit: OrgLimitUsage | null, top: boolean): string | null {
  if (!limit || limit.max === null) return null
  // 上限 0: プロジェクトも、中のフォルダも作れない（5.4）。
  if (limit.max <= 0) return t(top ? 'project.cannotCreate' : 'folder.cannotCreate')
  // 数の上限に達した: 増やすのはプロジェクトだけ（中のフォルダは数えない）。
  if (top && limit.remaining !== null && limit.remaining <= 0)
    return t('limit.topFolders', { used: limit.used, max: limit.max })
  return null
}

/**
 * 作る窓。`parentId` が null ならプロジェクト（左のメニューの「プロジェクトを作る」）、あればその中のフォルダ。
 * `limit` が作れないことを示すときは、名前を聞く代わりに、作れないことと案内を出す。
 * `projects` が false（切り替えが `off`。10章「切り替えと画面」）なら、T4a の前の「フォルダを作る」のまま: いちばん上に作り、
 * 上限を見ず、文言はフォルダ、閉じた後の焦点も今のまま（Radix に任せる）。
 */
export function NewFolderDialog({
  open,
  onOpenChange,
  parentId,
  limit,
  reload,
  projects = true,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  parentId: string | null
  limit: OrgLimitUsage | null
  reload: () => void
  projects?: boolean
}) {
  const navigate = useNavigate()
  const inputId = useId()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // プロジェクトの言葉を使うのは、`on` で、いちばん上に作るときだけ。
  const top = projects && parentId === null
  const title = t(top ? 'project.dialogTitle' : 'folder.dialogTitle')
  // 開いた時の答えで決める（開いている間に読み直しで替わっても、窓の中身を替えない）。開くのは親の `open` なので
  // （onOpenChange(true) は来ない）、開いた描画で state に控える（描画中に ref を書かない。React の「前の値で調整」の形）。
  const blockedNow = projects ? cannotCreateText(limit, parentId === null) : null
  const [atOpen, setAtOpen] = useState<{ blocked: string | null } | null>(null)
  if (open && atOpen === null) setAtOpen({ blocked: blockedNow })
  if (!open && atOpen !== null) setAtOpen(null)
  // 上限 0 のときだけ、どうすれば作れるかの1文（配置が差し込む。OSS 版は持たない）。
  const note = limit?.max === 0 ? limitNote('topFolders') : null
  const blocked = open ? (atOpen ? atOpen.blocked : blockedNow) : null
  // trigger なしで開くので、Radix は閉じた後の戻り先を知らない。開いた時の焦点（押したボタン）を覚えて、閉じたら戻す。
  // 覚えるのは開いた直後の layout effect（Radix が窓の中へ焦点を移すのは、その後の effect）。
  const returnTo = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (open) returnTo.current = document.activeElement
  }, [open])
  const close = (next: boolean) => {
    if (!next) setName('')
    onOpenChange(next)
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (!projects) return
          event.preventDefault()
          const back = returnTo.current
          returnTo.current = null
          // 戻す先が消えた（作った後に描き直された）か、body（Safari はマウスで押したボタンに焦点を移さない）なら、中身の頭へ。
          if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus()
          else document.getElementById('main')?.focus({ preventScroll: true })
        }}
      >
        {blocked ? (
          <div className="grid gap-5" data-testid="cannot-create">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="text-ui text-(--color-text-sub)">
                {blocked}
                {t('limit.seeUsage')}
              </DialogDescription>
              {note ? <p className="text-(--color-text-sub)">{note}</p> : null}
            </DialogHeader>
            {/* 閉じるのは右上の × だけ（同じ名前のボタンを2つ並べない）。 */}
            <DialogFooter>
              <Button asChild>
                <Link to="/settings#usage" onClick={() => close(false)}>
                  {t('project.openUsage')}
                </Link>
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid gap-5"
            onSubmit={(event) => {
              event.preventDefault()
              const value = name.trim()
              if (!value || busy) return
              setBusy(true)
              listApi.createFolder(value, currentOrgId(), projects ? parentId : null).then(
                (folder) => {
                  setBusy(false)
                  close(false)
                  reload()
                  toast.success(t(top ? 'project.created' : 'folder.created', { name: folder.name }))
                  navigate(`/?folder=${encodeURIComponent(folder.id)}`)
                },
                (error) => {
                  setBusy(false)
                  toast.error(t(top ? 'project.failed' : 'folder.failed', { reason: failureReason(error) }))
                },
              )
            }}
          >
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="sr-only">
                {t(top ? 'project.nameLabel' : 'folder.nameLabel')}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <label htmlFor={inputId} className="text-small font-medium">
                {t(top ? 'project.nameLabel' : 'folder.nameLabel')}
              </label>
              <input
                id={inputId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
                className="h-(--size-hit-main) rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-4 text-foreground outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => close(false)}>
                {t('ui.cancel')}
              </Button>
              <Button type="submit" disabled={busy || name.trim() === ''}>
                {t('folder.create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** 消せなかった理由（中にフォルダがある 409 は、何をすればよいかを言う）。 */
function deleteFailure(error: unknown): string {
  if (error instanceof ApiError && error.status === 409 && error.message === 'folder_not_empty')
    return t('project.notEmpty')
  return failureReason(error)
}

/**
 * プロジェクトを消す確かめ（整理だけのプロジェクト。共有のプロジェクトを消すのは設定の画面。T4b）。
 * 作れない組織では、作り直せないことを1行足す（4.3）。開く前の焦点（メニューのボタン）を `returnTo` で受け、閉じたら戻す。
 * 戻す先が消えていたら（消した後）、中身の頭へ。
 */
export function DeleteProjectDialog({
  project,
  open,
  onOpenChange,
  limit,
  returnTo,
  reload,
}: {
  project: Folder
  open: boolean
  onOpenChange: (open: boolean) => void
  limit: OrgLimitUsage | null
  returnTo: HTMLElement | null
  reload: () => void
}) {
  const navigate = useNavigate()
  const noRecreate = limit !== null && limit.max !== null && limit.max <= 0
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returnTo?.isConnected && returnTo !== document.body) returnTo.focus()
          else document.getElementById('main')?.focus({ preventScroll: true })
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('project.deleteTitle', { name: project.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('project.deleteBody')}</AlertDialogDescription>
          {noRecreate ? (
            <p data-testid="no-recreate" className="text-small font-semibold text-foreground">
              {t('project.deleteNoRecreate')}
            </p>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('ui.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              listApi.deleteFolder(project.id).then(
                () => {
                  reload()
                  toast.success(t('project.deleted', { name: project.name }))
                  navigate('/')
                },
                (error) => toast.error(t('project.deleteFailed', { reason: deleteFailure(error) })),
              )
            }}
          >
            {t('project.deleteSubmit')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
