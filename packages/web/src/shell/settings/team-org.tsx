// チームの組織の名前を変える・空の組織を消す（TK-1b。経路は TK-1a の `PATCH`・`DELETE /api/orgs/:orgId`）。
//
// - 出すのは、今の組織がチームの組織で、自分が管理者（admin・owner）のときだけ（members.tsx が決める）。
// - 消すボタンは owner にだけ出す。消せるのは中身の無い組織だけ（サーバーが決める。画面では先回りしない）。断られたら理由を出す。
// - 消したら、切り替えの置き場から外し、残りの先頭（既定の組織）に替えて、一覧の頭に戻る。
// - 組織の名前は人が書いたものなので、React の文字としてだけ出す。
import { Pencil, Trash2 } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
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
import { currentOrgId, forgetOrg, renameOrg, switchOrg } from '@/lib/current-org'
import { ORG_NAME_MAX } from '@/shell/nav/org-switcher'
import { failureText, type OrgInfo, settingsApi } from './api'
import { Confirm, Section } from './parts'

function orgFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.message === 'org_not_empty') return t('org.error.notEmpty')
    if (error.message === 'owner_required') return t('org.error.owner')
    if (error.message === 'invalid_name') return t('org.error.name')
  }
  return failureText(error)
}

export function TeamOrgSection({ info, onRenamed }: { info: OrgInfo; onRenamed: (name: string) => void }) {
  const navigate = useNavigate()
  const [renaming, setRenaming] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const remove = () => {
    setAsking(false)
    if (busy) return
    setBusy(true)
    settingsApi.deleteOrg(info.org.id).then(
      () => {
        setBusy(false)
        toast.success(t('org.deleted'))
        forgetOrg(info.org.id)
        // 覚えた組織も、残りの先頭に替えておく（失敗しても、サーバーは消した組織を選ばず既定に戻す）。
        const next = currentOrgId()
        if (next) switchOrg(next).catch(() => {})
        navigate('/')
      },
      (error: unknown) => {
        setBusy(false)
        toast.error(t('org.deleteFailed', { reason: orgFailure(error) }))
      },
    )
  }
  return (
    <Section id="settings-team-org" title={info.org.name}>
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => setRenaming(true)} aria-haspopup="dialog">
          <Pencil className="size-4" aria-hidden="true" />
          {t('org.rename')}
        </Button>
        {info.role === 'owner' ? (
          <Button variant="secondary" onClick={() => setAsking(true)} disabled={busy} aria-haspopup="dialog">
            <Trash2 className="size-4" aria-hidden="true" />
            {t('org.delete')}
          </Button>
        ) : null}
      </div>
      <RenameDialog
        open={renaming}
        current={info.org.name}
        orgId={info.org.id}
        onOpenChange={setRenaming}
        onRenamed={onRenamed}
      />
      <Confirm
        open={asking}
        title={t('org.deleteTitle', { name: info.org.name })}
        body={t('org.deleteLead')}
        action={t('org.deleteConfirm')}
        onCancel={() => setAsking(false)}
        onConfirm={remove}
      />
    </Section>
  )
}

function RenameDialog({
  open,
  current,
  orgId,
  onOpenChange,
  onRenamed,
}: {
  open: boolean
  current: string
  orgId: string
  onOpenChange: (open: boolean) => void
  onRenamed: (name: string) => void
}) {
  const inputId = useId()
  const errorId = useId()
  const [name, setName] = useState(current)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // 開くたびに、今の名前から始める。
  useEffect(() => {
    if (open) {
      setName(current)
      setProblem(null)
    }
  }, [open, current])
  const close = (next: boolean) => onOpenChange(next)
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            const value = name.trim()
            if (!value || busy) return
            setBusy(true)
            setProblem(null)
            settingsApi.renameOrg(orgId, value).then(
              (res) => {
                setBusy(false)
                renameOrg(orgId, res.org.name)
                onRenamed(res.org.name)
                close(false)
                toast.success(t('org.renamed'))
              },
              (error: unknown) => {
                setBusy(false)
                setProblem(t('org.renameFailed', { reason: orgFailure(error) }))
              },
            )
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('org.renameTitle')}</DialogTitle>
            <DialogDescription className="sr-only">{t('org.nameLabel')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor={inputId} className="text-small font-medium">
              {t('org.nameLabel')}
            </label>
            <input
              id={inputId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={ORG_NAME_MAX}
              required
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? errorId : undefined}
              className="h-(--size-hit-main) rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-4 text-foreground outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
            />
            {problem ? (
              <p id={errorId} role="alert" className="text-small text-(--color-danger)">
                {problem}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => close(false)}>
              {t('ui.cancel')}
            </Button>
            <Button type="submit" disabled={busy || name.trim() === '' || name.trim() === current}>
              {t('org.rename')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
