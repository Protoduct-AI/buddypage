// 共有が止まっている（停止中）プロジェクトの帯と「確かめ直す」（SPEC_projects 5.5。T4b-2。切り替えが `on` のときだけ）。
// プロジェクトのホームと、設定とメンバーの上に出す。止めるのも戻すのも、いつもサーバー（ここは状態を見せて、頼むだけ）。
import { CirclePause } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { useCurrentOrg } from '@/lib/current-org'
import { projectReason, projectsApi } from './api'

export function PausedBand({
  project,
  manager,
  onChecked,
  children,
}: {
  project: { id: string; orgId: string; name: string; memberCount: number }
  /** 管理の人か（「確かめ直す」は、管理の人だけができる）。 */
  manager: boolean
  /** 確かめ直した後（読み直す）。 */
  onChecked: () => void
  /** 帯の中のほかの操作（ホームでは「設定とメンバー」）。 */
  children?: ReactNode
}) {
  const textId = useId()
  const org = useCurrentOrg()
  const owner = org.orgs.some((o) => o.id === project.orgId && o.role === 'owner')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<string | null>(null)

  const recheck = () => {
    if (busy) return
    setBusy(true)
    setAnswer(null)
    projectsApi.recheck(project.id).then(
      ({ state }) => {
        setBusy(false)
        if (state === 'on') toast.success(t('projectShare.paused.resumed', { name: project.name }))
        else if (state === 'paused') setAnswer(t('projectShare.paused.still'))
        onChecked()
      },
      (error) => {
        setBusy(false)
        setAnswer(projectReason(error))
      },
    )
  }

  return (
    <section
      aria-labelledby={textId}
      data-testid="project-paused"
      className="grid max-w-180 gap-3 rounded-(--radius-box) bg-(--color-warn-wash) px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <CirclePause className="mt-0.5 size-4.5 flex-none" aria-hidden="true" />
        <p id={textId} className="min-w-0 flex-1">
          {manager || owner
            ? t('projectShare.paused.manager', { count: project.memberCount })
            : t('projectShare.paused.member')}
        </p>
      </div>
      {manager || children ? (
        <div className="flex flex-wrap items-center gap-2">
          {manager ? (
            <Button size="sm" onClick={recheck} disabled={busy} aria-busy={busy || undefined}>
              {t('projectShare.paused.recheck')}
            </Button>
          ) : null}
          {children}
        </div>
      ) : null}
      {/* 押した結果（まだ止まっている、今は確かめられない）は、同じ所に出して読み上げる。 */}
      <p role="status" className={answer ? 'text-small' : 'sr-only'}>
        {answer}
      </p>
    </section>
  )
}
