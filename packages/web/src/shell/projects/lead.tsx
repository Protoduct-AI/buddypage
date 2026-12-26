// プロジェクトのホームの頭の、共有の状態の1行と、そこから行く操作（SPEC_projects 4.3。T4b-1。切り替えが `on` のときだけ）。
// - 整理だけ: 「自分の整理用」と「メンバーと使う」
// - 共有: 「N 人と使っています」と「設定とメンバー」。自分だけのうちは、管理の人に「メンバーを足す」を主なボタンで
// - 管理の人が居ない（組織の管理者にだけ届く。メンバーでも、メンバーでなくても）: 「管理の人がいません」と「管理の人を決める」
// - 止まっている: 帯（paused.tsx。T4b-2）。管理の人が居なければ、「管理の人を決める」も出す（止まっている間もできる）
import { Settings2, UserPlus, Users } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import type { Folder } from '@/shell/list/api'
import { isUnmanagedRow } from '@/shell/list/places'
import { useShell } from '@/shell/nav/shell-context'
import { MEMBERS_SECTION, projectSettingsPath } from './settings'
import { PausedBand } from './paused'
import { AppointDialog, ShareDialog } from './share'

export function ProjectStateLine({
  project,
  bandShown = false,
}: {
  project: Folder
  /** 止まっている帯を、もう出したか（その下に「管理の人を決める」の行だけを出すとき）。 */
  bandShown?: boolean
}) {
  const shell = useShell()
  const navigate = useNavigate()
  const [sharing, setSharing] = useState(false)
  const [appointing, setAppointing] = useState(false)
  const summary = project.project
  if (!summary) return null

  if (summary.state === 'paused' && !bandShown) {
    return (
      <div className="mt-1.5 grid gap-3">
        <PausedBand
          project={{ id: project.id, orgId: project.orgId, name: project.name, memberCount: summary.memberCount }}
          manager={summary.role === 'manager'}
          onChecked={shell.reload}
        >
          {isUnmanagedRow(project) ? null : (
            <Button asChild variant="outline" size="sm">
              <Link to={projectSettingsPath(project.id)}>
                <Settings2 aria-hidden="true" />
                {t('projectShare.action.settings')}
              </Link>
            </Button>
          )}
        </PausedBand>
        {summary.needsManager === true ? <ProjectStateLine project={project} bandShown /> : null}
      </div>
    )
  }

  if (summary.needsManager === true) {
    // メンバーでない管理者は、決めたら行ごと見えなくなる（読み直すと「見つかりません」）。ホームへ戻す。
    const outsider = isUnmanagedRow(project)
    const done = outsider
      ? () => {
          navigate('/')
          shell.reload()
        }
      : shell.reload
    return (
      <Line text={t('projectShare.state.needsManager')}>
        <Button size="sm" onClick={() => setAppointing(true)} aria-haspopup="dialog">
          <Users aria-hidden="true" />
          {t('projectShare.action.appoint')}
        </Button>
        <AppointDialog project={project} open={appointing} onOpenChange={setAppointing} onDone={done} />
      </Line>
    )
  }

  if (summary.state === 'off') {
    return (
      <Line text={t('project.state.off')}>
        <Button variant="outline" size="sm" onClick={() => setSharing(true)} aria-haspopup="dialog">
          <Users aria-hidden="true" />
          {t('projectShare.action.share')}
        </Button>
        <ShareDialog
          project={project}
          open={sharing}
          onOpenChange={setSharing}
          onShared={shell.reload}
          limit={shell.sharedProjects}
        />
      </Line>
    )
  }

  const manager = summary.role === 'manager'
  const onlyMe = summary.memberCount <= 1
  return (
    <Line text={onlyMe ? t('projectShare.state.onlyMe') : t('project.state.on', { count: summary.memberCount })}>
      {manager && onlyMe ? (
        <Button asChild size="sm">
          <Link to={projectSettingsPath(project.id, MEMBERS_SECTION)}>
            <UserPlus aria-hidden="true" />
            {t('projectShare.action.addMembers')}
          </Link>
        </Button>
      ) : null}
      <Button asChild variant={manager && onlyMe ? 'ghost' : 'outline'} size="sm">
        <Link to={projectSettingsPath(project.id)}>
          <Settings2 aria-hidden="true" />
          {t('projectShare.action.settings')}
        </Link>
      </Button>
    </Line>
  )
}

function Line({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p data-testid="project-state" className="text-small text-muted-foreground">
        {text}
      </p>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}
