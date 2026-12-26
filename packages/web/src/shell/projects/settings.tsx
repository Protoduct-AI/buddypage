// 共有のプロジェクトの「設定とメンバー」（1ページ。SPEC_projects 4.3、5.5、5.6、9.1。T4b-1）。
// 道は `/?folder=<プロジェクト>&view=settings`（router.tsx は触らない。一覧の画面が、ここを出す）。
// 上から: 名前と説明 → 見える人 → メンバー（足す・メールで招く・招待中）→ 取り消しにくい操作（共有をやめる・消す）。
// 変えられるのは管理の人だけ（ほかの人には同じ所を読むだけで出す）。ゲストにはメンバーの一覧を出さない（口も 404）。
// 本当の判定は、いつもサーバー。
import type { ShareRole } from '@app/shared'
import { ArrowLeft, UserMinus, UserPlus } from 'lucide-react'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { InvitationItem, InviteMailState } from '@/shell/invite/api'
import { InvitationRow, InviteLinkBox } from '@/shell/invite/parts'
import { type Folder, listApi } from '@/shell/list/api'
import { DeleteProjectDialog } from '@/shell/list/folder-dialogs'
import { useCurrentOrg } from '@/lib/current-org'
import { useShell } from '@/shell/nav/shell-context'
import { type Member as OrgMember, displayName, settingsApi } from '@/shell/settings/api'
import { Chip, Confirm, Failed, Initial, Loading, Section, useHashTarget } from '@/shell/settings/parts'
import { useLoad } from '@/shell/settings/use-load'
import {
  INVITE_ROLES,
  type MemberList,
  PROJECT_ROLES,
  type ProjectMember,
  type ProjectRead,
  type ProjectRole,
  projectReason,
  projectsApi,
} from './api'
import { projectRoleDesc, projectRoleLabel, visibilityLabel } from './roles'
import { LeaveRow } from './leave'
import { PausedBand } from './paused'
import { Problem, StopSharingDialog, selectClass } from './share'

/** メンバーの区切りの ID（ホームの「メンバーを足す」が `#project-members` で送る）。 */
export const MEMBERS_SECTION = 'project-members'

/** 道: そのプロジェクトの「設定とメンバー」。 */
export const projectSettingsPath = (projectId: string, hash?: string) =>
  `/?folder=${encodeURIComponent(projectId)}&view=settings${hash ? `#${hash}` : ''}`

const VISIBILITY: readonly (ShareRole | null)[] = [null, 'viewer', 'commenter', 'editor']

const inputClass =
  'w-full min-w-0 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 text-ui outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus) disabled:bg-(--color-bg-sunken) disabled:text-(--color-text-sub)'

export function ProjectSettings({ folder }: { folder: Folder }) {
  const shell = useShell()
  const navigate = useNavigate()
  const { state, reload } = useLoad<ProjectRead>(() => projectsApi.get(folder.id))
  const home = `/?folder=${encodeURIComponent(folder.id)}`
  // ほかの組織のプロジェクト（自分はゲスト）。メンバーの一覧は出さない（口も 404。9.1）。
  const guest = folder.org !== undefined

  const back = (
    <Link
      to={home}
      className="mb-2 inline-flex min-h-8 items-center gap-1 rounded-(--radius-focus) px-1 text-small text-(--color-text-sub) hover:text-foreground hover:underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      {t('projectShare.settings.back', { name: folder.name })}
    </Link>
  )

  return (
    <main
      data-testid="project-settings"
      className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12"
    >
      {back}
      <h1 className="mb-6 font-display text-h1 tracking-tight break-words max-[520px]:text-h2">
        {t('projectShare.settings.title')}
      </h1>
      {state.status === 'loading' ? (
        <Loading label={t('projectShare.settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('projectShare.settings.loadFailed')} onRetry={() => reload()} />
      ) : state.data.project.state === 'off' ? (
        <p className="text-(--color-text-sub)">{t('projectShare.settings.notShared')}</p>
      ) : (
        <SettingsBody
          read={state.data}
          folder={folder}
          guest={guest}
          meId={shell.me?.id ?? null}
          refresh={() => {
            reload(true)
            shell.reload()
          }}
          onStopped={() => {
            shell.reload()
            navigate(home)
          }}
        />
      )}
    </main>
  )
}

function SettingsBody({
  read,
  folder,
  guest,
  meId,
  refresh,
  onStopped,
}: {
  read: ProjectRead
  folder: Folder
  guest: boolean
  meId: string | null
  refresh: () => void
  onStopped: () => void
}) {
  const shell = useShell()
  const { project, role } = read
  const canManage = role === 'manager'
  // 止まっている間は、狭める操作だけができる（足す、招く、役割を上げる、見える範囲を広げる、は押せない。5.5）。
  const paused = project.state === 'paused'
  const [stopping, setStopping] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const deleteButton = useRef<HTMLButtonElement>(null)
  // いまの版（`rev`）。名前と説明・見える人は同じ版で照らすので、保存の答えの新しい版を、読み直しを待たずに使う。
  // 読み直しが重なって古い答えが後から着いても、版を戻さない。
  const [rev, setRev] = useState(project.rev)
  useEffect(() => setRev((r) => Math.max(r, project.rev)), [project.rev])
  // メンバーの一覧（読めたら）。管理の人が自分だけかを、抜ける行が使う。
  const [members, setMembers] = useState<readonly ProjectMember[] | null>(null)
  const org = useCurrentOrg()
  const soleManager =
    role === 'manager' &&
    members !== null &&
    !members.some((m) => m.userId !== meId && m.role === 'manager' && m.active !== false)
  // 役割を持つ人の全員（ゲストも）に出す。止まっている間も出す（管理できるかに結び付けない。v14）。
  const leave =
    role !== null ? (
      <LeaveRow
        projectId={project.id}
        name={folder.name}
        meId={meId}
        soleManager={soleManager}
        orgWide={project.orgRole !== null && org.orgs.some((o) => o.id === project.orgId)}
        refresh={refresh}
      />
    ) : null
  return (
    <>
      {paused ? (
        <div className="mb-8">
          <PausedBand
            project={{ id: project.id, orgId: project.orgId, name: folder.name, memberCount: project.memberCount }}
            manager={canManage}
            onChecked={refresh}
          />
        </div>
      ) : null}
      {canManage ? null : (
        <p data-testid="settings-read-only" className="mb-8 text-(--color-text-sub)">
          {t('projectShare.settings.readOnly')}
        </p>
      )}
      <AboutSection read={read} rev={rev} onRev={setRev} folder={folder} canManage={canManage} refresh={refresh} />
      <VisibilitySection read={read} rev={rev} onRev={setRev} canManage={canManage} paused={paused} refresh={refresh} />
      {guest ? (
        <Section id={MEMBERS_SECTION} title={t('projectShare.members.title')}>
          <p className="text-(--color-text-sub)">{t('projectShare.members.guestHidden')}</p>
        </Section>
      ) : (
        <MembersSection
          read={read}
          canManage={canManage}
          paused={paused}
          meId={meId}
          refresh={refresh}
          onLoaded={setMembers}
        />
      )}
      {canManage ? (
        <Section id="project-danger" title={t('projectShare.danger.title')} lead={t('projectShare.danger.lead')}>
          <div className="grid max-w-180 gap-3">
            {leave}
            <DangerRow
              lead={t('projectShare.stop.lead')}
              action={
                <Button variant="outline" onClick={() => setStopping(true)} aria-haspopup="dialog">
                  {t('projectShare.stop.action')}
                </Button>
              }
            />
            <DangerRow
              lead={t('projectShare.delete.lead')}
              action={
                <Button
                  ref={deleteButton}
                  variant="destructive"
                  onClick={() => setDeleting(true)}
                  aria-haspopup="dialog"
                >
                  {t('project.delete')}
                </Button>
              }
            />
          </div>
          <StopSharingDialog
            project={{ id: project.id, name: folder.name }}
            rev={rev}
            memberCount={project.memberCount}
            paused={paused}
            open={stopping}
            onOpenChange={setStopping}
            onStopped={onStopped}
          />
          <DeleteProjectDialog
            project={folder}
            open={deleting}
            onOpenChange={setDeleting}
            limit={shell.topFolders}
            returnTo={deleteButton.current}
            reload={shell.reload}
          />
        </Section>
      ) : leave ? (
        // 管理でない人（ゲストも）には、この1行だけの節を、同じ所に出す。
        <Section id="project-danger" title={t('projectShare.danger.title')}>
          <div className="grid max-w-180 gap-3">{leave}</div>
        </Section>
      ) : null}
    </>
  )
}

function DangerRow({ lead, action }: { lead: string; action: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-(--radius-box) border border-(--color-line) px-4 py-3">
      <p className="min-w-0 flex-1 basis-60 text-(--color-text-sub)">{lead}</p>
      {action}
    </div>
  )
}

/** 名前と説明。名前はフォルダの口（共有のプロジェクトの名前を替える = 管理）、説明はプロジェクトの口（`rev` で照らす）。 */
function AboutSection({
  read,
  rev,
  onRev,
  folder,
  canManage,
  refresh,
}: {
  read: ProjectRead
  rev: number
  onRev: (rev: number) => void
  folder: Folder
  canManage: boolean
  refresh: () => void
}) {
  const ids = useId()
  const [name, setName] = useState(folder.name)
  const [description, setDescription] = useState(read.project.description ?? '')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // 読み直した値を、打っていない間は映す。
  useEffect(() => setName(folder.name), [folder.name])
  useEffect(() => setDescription(read.project.description ?? ''), [read.project.description])

  const nameChanged = name.trim() !== '' && name.trim() !== folder.name
  const descChanged = description.trim() !== (read.project.description ?? '').trim()

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || (!nameChanged && !descChanged)) return
    setBusy(true)
    setProblem(null)
    // 説明（プロジェクトの口）と名前（フォルダの口）は別々に保存する。片方だけ失敗したら、どちらが残ったかを出す。
    let descFailed: unknown = null
    let nameFailed: unknown = null
    if (descChanged) {
      const value = description.trim()
      try {
        const res = await projectsApi.update(read.project.id, { rev, description: value === '' ? null : value })
        onRev(res.project.rev)
      } catch (error) {
        descFailed = error
      }
    }
    if (nameChanged) {
      try {
        await listApi.renameFolder(folder.id, name.trim())
      } catch (error) {
        nameFailed = error
      }
    }
    if (descFailed === null && nameFailed === null) toast.success(t('projectShare.about.saved'))
    else if (descChanged && nameChanged && descFailed === null)
      setProblem(t('projectShare.about.nameFailed', { reason: projectReason(nameFailed) }))
    else if (descChanged && nameChanged && nameFailed === null)
      setProblem(t('projectShare.about.descriptionFailed', { reason: projectReason(descFailed) }))
    else setProblem(t('projectShare.about.failed', { reason: projectReason(descFailed ?? nameFailed) }))
    refresh()
    setBusy(false)
  }

  return (
    <Section id="project-about" title={t('projectShare.about.title')}>
      <form onSubmit={(event) => void submit(event)} className="grid max-w-180 gap-4">
        <div className="grid gap-1">
          <label htmlFor={`${ids}-name`} className="text-caption text-muted-foreground">
            {t('projectShare.about.name')}
          </label>
          <input
            id={`${ids}-name`}
            value={name}
            maxLength={100}
            disabled={!canManage}
            onChange={(event) => setName(event.target.value)}
            className={cn(inputClass, 'h-(--size-hit-main)')}
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor={`${ids}-desc`} className="text-caption text-muted-foreground">
            {t('projectShare.about.description')}
          </label>
          {canManage ? (
            <>
              <textarea
                id={`${ids}-desc`}
                value={description}
                rows={3}
                maxLength={500}
                aria-describedby={`${ids}-hint`}
                onChange={(event) => setDescription(event.target.value)}
                className={cn(inputClass, 'py-2')}
              />
              <p id={`${ids}-hint`} className="text-caption text-muted-foreground">
                {t('projectShare.about.descriptionHint')}
              </p>
            </>
          ) : (
            <p id={`${ids}-desc`} className="break-words whitespace-pre-line text-(--color-text-sub)">
              {read.project.description || t('projectShare.about.noDescription')}
            </p>
          )}
        </div>
        {problem ? <Problem>{problem}</Problem> : null}
        {canManage ? (
          <div>
            <Button type="submit" disabled={busy || (!nameChanged && !descChanged)} aria-busy={busy || undefined}>
              {t('projectShare.about.save')}
            </Button>
          </div>
        ) : null}
      </form>
    </Section>
  )
}

/** 止まっている間に押せない操作に添える、理由の文（押せない所から `aria-describedby` で指す。5.5）。 */
function PausedReason({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} data-slot="paused-reason" className="text-small text-(--color-text-sub)">
      {children}
    </p>
  )
}

/** 見える人（メンバーだけ・組織の全員）。 */
function VisibilitySection({
  read,
  rev,
  onRev,
  canManage,
  paused,
  refresh,
}: {
  read: ProjectRead
  rev: number
  onRev: (rev: number) => void
  canManage: boolean
  paused: boolean
  refresh: () => void
}) {
  const fieldId = useId()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const current = read.project.orgRole
  const change = (value: string) => {
    const next = value === '' ? null : (value as ShareRole)
    if (next === current || busy) return
    setBusy(true)
    setProblem(null)
    projectsApi.update(read.project.id, { rev, orgRole: next }).then(
      (res) => {
        onRev(res.project.rev)
        setBusy(false)
        toast.success(t('projectShare.visibility.saved'))
        refresh()
      },
      (error) => {
        setBusy(false)
        setProblem(t('projectShare.about.failed', { reason: projectReason(error) }))
        refresh()
      },
    )
  }
  return (
    <Section
      id="project-visibility"
      title={t('projectShare.visibility.title')}
      lead={t('projectShare.visibility.lead')}
    >
      <div className="grid max-w-180 gap-3">
        {canManage ? (
          <div className="grid gap-1">
            <label htmlFor={fieldId} className="text-caption text-muted-foreground">
              {t('projectShare.visibility.label')}
            </label>
            <select
              id={fieldId}
              value={current ?? ''}
              disabled={busy}
              aria-describedby={paused ? `${fieldId}-paused` : undefined}
              onChange={(event) => change(event.target.value)}
              className={cn(selectClass, 'w-full min-[521px]:w-auto min-[521px]:justify-self-start')}
            >
              {VISIBILITY.map((value, index) => (
                <option
                  key={value ?? 'members'}
                  value={value ?? ''}
                  disabled={paused && index > VISIBILITY.indexOf(current)}
                >
                  {visibilityLabel(value)}
                </option>
              ))}
            </select>
            {paused ? <PausedReason id={`${fieldId}-paused`}>{t('projectShare.paused.noWiden')}</PausedReason> : null}
          </div>
        ) : (
          <p data-testid="visibility-value" className="font-medium">
            {visibilityLabel(current)}
          </p>
        )}
        {problem ? <Problem>{problem}</Problem> : null}
      </div>
    </Section>
  )
}

/** メンバー（1人1枚。役割と、役割の1行の説明）。管理の人は、足す・役割を変える・外す・メールで招く。 */
function MembersSection({
  read,
  canManage,
  paused,
  meId,
  refresh,
  onLoaded,
}: {
  read: ProjectRead
  canManage: boolean
  paused: boolean
  meId: string | null
  refresh: () => void
  onLoaded: (members: readonly ProjectMember[] | null) => void
}) {
  const projectId = read.project.id
  const pausedId = useId()
  const { state, reload } = useLoad<MemberList>(() => projectsApi.members(projectId))
  useEffect(() => {
    if (state.status === 'ready') onLoaded(state.data.items)
    else if (state.status === 'error') onLoaded(null)
  }, [state, onLoaded])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [removing, setRemoving] = useState<ProjectMember | null>(null)
  useHashTarget(MEMBERS_SECTION, state.status !== 'loading')

  const run = async (change: () => Promise<unknown>, done: string) => {
    if (busy) return false
    setBusy(true)
    setProblem(null)
    try {
      await change()
      toast.success(done)
      return true
    } catch (error) {
      setProblem(t('projectShare.members.failed', { reason: projectReason(error) }))
      return false
    } finally {
      reload(true)
      refresh()
      setBusy(false)
    }
  }

  const members = state.status === 'ready' ? state.data.items : []
  const onlyMe = state.status === 'ready' && members.length <= 1

  return (
    <Section id={MEMBERS_SECTION} title={t('projectShare.members.title')} lead={t('projectShare.members.lead')}>
      <div className="grid max-w-180 gap-6">
        {state.status === 'loading' ? (
          <Loading label={t('projectShare.settings.loading')} />
        ) : state.status === 'error' ? (
          // 一覧の口が 404 = メンバーの一覧を見られない人（ほかの組織のゲスト。9.1）。読めなかった、とは出さない。
          state.error instanceof ApiError && state.error.status === 404 ? (
            <p className="text-(--color-text-sub)">{t('projectShare.members.guestHidden')}</p>
          ) : (
            <Failed text={t('projectShare.members.loadFailed')} onRetry={() => reload()} />
          )
        ) : (
          <ul aria-label={t('projectShare.members.label')} className="grid gap-2" data-testid="project-members">
            {members.map((member) => (
              <MemberCard
                key={member.userId}
                member={member}
                isMe={member.userId === meId}
                canManage={canManage}
                pausedReason={paused ? pausedId : undefined}
                busy={busy}
                onRole={(role) =>
                  void run(
                    () => projectsApi.setMember(projectId, member.userId, role),
                    t('projectShare.members.changed', {
                      name: displayName(member.name),
                      role: projectRoleLabel(role),
                    }),
                  )
                }
                onRemove={() => setRemoving(member)}
              />
            ))}
          </ul>
        )}
        {paused && canManage ? <PausedReason id={pausedId}>{t('projectShare.paused.noRaise')}</PausedReason> : null}
        {onlyMe && !paused ? <p className="text-(--color-text-sub)">{t('projectShare.members.onlyYou')}</p> : null}
        {problem ? <Problem>{problem}</Problem> : null}
        <RoleLegend />
        {canManage && state.status === 'ready' ? (
          <>
            <AddFromOrg
              orgId={read.project.orgId}
              members={members}
              busy={busy}
              paused={paused}
              onAdd={(person, role) =>
                run(
                  () => projectsApi.setMember(projectId, person.userId, role),
                  t('projectShare.add.done', { name: displayName(person.name) }),
                )
              }
            />
            <InviteByEmail projectId={projectId} paused={paused} />
          </>
        ) : null}
      </div>
      <Confirm
        open={removing !== null}
        title={t('projectShare.members.removeTitle', { name: displayName(removing?.name) })}
        body={t('projectShare.members.removeBody', { name: displayName(removing?.name) })}
        action={t('projectShare.members.remove')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const member = removing
          setRemoving(null)
          if (!member) return
          void run(
            () => projectsApi.removeMember(projectId, member.userId),
            t('projectShare.members.removed', { name: displayName(member.name) }),
          )
        }}
      />
    </Section>
  )
}

function MemberCard({
  member,
  isMe,
  canManage,
  pausedReason,
  busy,
  onRole,
  onRemove,
}: {
  member: ProjectMember
  isMe: boolean
  canManage: boolean
  /** 止まっている間だけ: 役割を上げられない理由の文の ID。 */
  pausedReason: string | undefined
  busy: boolean
  onRole: (role: ProjectRole) => void
  onRemove: () => void
}) {
  const name = displayName(member.name)
  // ゲストは管理の人になれない（選びに出さない。サーバーも断る）。
  const roles = member.guest ? PROJECT_ROLES.filter((role) => role !== 'manager') : PROJECT_ROLES
  return (
    <li
      data-slot="project-member"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-(--radius-card) bg-(--color-list-bg) px-4 py-3"
    >
      <span className="flex min-w-0 flex-1 basis-56 items-center gap-3">
        <Initial name={name} />
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2 font-semibold">
            <span className="break-words">{name}</span>
            {isMe ? <Chip>{t('projectShare.members.you')}</Chip> : null}
            {member.guest ? <Chip tone="warn">{t('projectShare.members.guest')}</Chip> : null}
          </span>
          {member.email ? (
            <span className="block text-caption break-all text-(--color-text-sub)">{member.email}</span>
          ) : null}
        </span>
      </span>
      <span className="flex items-center gap-2 max-[520px]:w-full">
        {canManage ? (
          <>
            <select
              aria-label={t('projectShare.members.roleLabel', { name })}
              value={member.role}
              disabled={busy}
              aria-describedby={pausedReason}
              onChange={(event) => onRole(event.target.value as ProjectRole)}
              className={cn(selectClass, 'h-(--size-hit) max-[520px]:flex-1')}
            >
              {roles.map((role) => (
                <option
                  key={role}
                  value={role}
                  // 並びは強い順。止まっている間は、今より強い役割を選べない。
                  disabled={
                    pausedReason !== undefined && PROJECT_ROLES.indexOf(role) < PROJECT_ROLES.indexOf(member.role)
                  }
                >
                  {projectRoleLabel(role)}
                </option>
              ))}
            </select>
            {/* 自分は外さない（自分で抜ける口は、まだ無い）。 */}
            {isMe ? null : (
              <IconButton label={t('projectShare.members.removeLabel', { name })} disabled={busy} onClick={onRemove}>
                <UserMinus aria-hidden="true" />
              </IconButton>
            )}
          </>
        ) : (
          <span className="text-(--color-text-sub)">{projectRoleLabel(member.role)}</span>
        )}
      </span>
    </li>
  )
}

/** 役割ごとにできること（1行ずつ）。 */
function RoleLegend() {
  return (
    <dl
      data-testid="role-legend"
      className="grid gap-2 rounded-(--radius-box) bg-(--color-bg-sunken) px-4 py-3 text-small"
    >
      {PROJECT_ROLES.map((role) => (
        <div key={role} className="grid gap-0.5 min-[521px]:grid-cols-[9rem_1fr] min-[521px]:gap-3">
          <dt className="font-semibold">{projectRoleLabel(role)}</dt>
          <dd className="text-(--color-text-sub)">{projectRoleDesc(role)}</dd>
        </div>
      ))}
    </dl>
  )
}

/** 組織の人から足す（まだメンバーでない、外されていない人）。 */
function AddFromOrg({
  orgId,
  members,
  busy,
  paused,
  onAdd,
}: {
  orgId: string
  members: readonly ProjectMember[]
  busy: boolean
  paused: boolean
  onAdd: (person: OrgMember, role: ProjectRole) => Promise<boolean>
}) {
  const ids = useId()
  const { state } = useLoad(() => settingsApi.members(orgId))
  const [chosen, setChosen] = useState('')
  const [role, setRole] = useState<ProjectRole>('editor')
  const blockedBy = paused ? `${ids}-paused` : undefined
  const inProject = new Set(members.map((member) => member.userId))
  const candidates =
    state.status === 'ready' ? state.data.items.filter((p) => p.active && !inProject.has(p.userId)) : []
  const person = candidates.find((p) => p.userId === chosen)
  // 組織のゲストは管理の人になれない（サーバーも断る）。
  const guestPick = person?.role === 'guest'
  const roles = guestPick ? PROJECT_ROLES.filter((value) => value !== 'manager') : PROJECT_ROLES
  useEffect(() => {
    if (guestPick && role === 'manager') setRole('editor')
  }, [guestPick, role])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!person || busy || paused || !roles.includes(role)) return
    if (await onAdd(person, role)) setChosen('')
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="grid gap-3">
      <div>
        <h3 id={`${ids}-title`} className="font-semibold">
          {t('projectShare.add.title')}
        </h3>
        <p className="text-small text-(--color-text-sub)">{t('projectShare.add.lead')}</p>
        {paused ? <PausedReason id={`${ids}-paused`}>{t('projectShare.paused.noAdd')}</PausedReason> : null}
      </div>
      {state.status === 'ready' && candidates.length === 0 ? (
        <p className="text-small text-(--color-text-sub)">{t('projectShare.add.none')}</p>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="grid gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-0 flex-1 basis-56 gap-1">
              <label htmlFor={`${ids}-person`} className="text-caption text-muted-foreground">
                {t('projectShare.add.person')}
              </label>
              <select
                id={`${ids}-person`}
                value={chosen}
                disabled={paused || state.status !== 'ready'}
                aria-describedby={blockedBy}
                onChange={(event) => setChosen(event.target.value)}
                className={selectClass}
              >
                <option value="">{t('projectShare.add.choose')}</option>
                {candidates.map((p) => (
                  <option key={p.userId} value={p.userId}>
                    {p.email ? `${displayName(p.name)} (${p.email})` : displayName(p.name)}
                  </option>
                ))}
              </select>
            </div>
            <RoleSelect id={`${ids}-role`} value={role} roles={roles} onChange={setRole} blockedBy={blockedBy} />
            <Button type="submit" size="big" disabled={paused || !person || busy} aria-describedby={blockedBy}>
              <UserPlus aria-hidden="true" />
              {t('projectShare.add.submit')}
            </Button>
          </div>
          <p className="text-caption text-(--color-text-sub)">{projectRoleDesc(role)}</p>
        </form>
      )}
    </section>
  )
}

function RoleSelect<R extends ProjectRole>({
  id,
  value,
  roles,
  onChange,
  blockedBy,
}: {
  id: string
  value: R
  roles: readonly R[]
  onChange: (role: R) => void
  /** 押せないときの、理由の文の ID。 */
  blockedBy: string | undefined
}) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-caption text-muted-foreground">
        {t('projectShare.add.role')}
      </label>
      <select
        id={id}
        value={value}
        disabled={blockedBy !== undefined}
        aria-describedby={blockedBy}
        onChange={(event) => onChange(event.target.value as R)}
        className={selectClass}
      >
        {roles.map((role) => (
          <option key={role} value={role}>
            {projectRoleLabel(role)}
          </option>
        ))}
      </select>
    </div>
  )
}

type Box = { who: string; url: string; mail: InviteMailState | null; accessNote: boolean }

/** 組織の外の人を、メールで招く（招待中の一覧で、作り直す・取り消す）。 */
function InviteByEmail({ projectId, paused }: { projectId: string; paused: boolean }) {
  const ids = useId()
  const blockedBy = paused ? `${ids}-paused` : undefined
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<ShareRole>('editor')
  const [items, setItems] = useState<InvitationItem[] | null>(null)
  const [accessNote, setAccessNote] = useState(false)
  const [box, setBox] = useState<Box | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const load = async () => {
    try {
      const list = await projectsApi.invitations(projectId)
      setItems(list.items)
      setAccessNote(list.accessNote)
    } catch {
      setItems((prev) => prev ?? [])
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: プロジェクトが替わったときだけ読み直す
  useEffect(() => {
    void load()
  }, [projectId])

  const run = async (change: () => Promise<void>, done: string) => {
    if (busy) return false
    setBusy(true)
    setProblem(null)
    try {
      await change()
      toast.success(done)
      return true
    } catch (error) {
      setProblem(t('invite.failed', { reason: projectReason(error) }))
      return false
    } finally {
      await load()
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = email.trim()
    if (!value || paused) return
    const ok = await run(
      async () => {
        const made = await projectsApi.invite(projectId, value, role)
        setBox({ who: value, url: made.url, mail: made.mail, accessNote: made.accessNote })
      },
      t('invite.made', { who: value }),
    )
    if (ok) setEmail('')
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="grid gap-3">
      <h3 id={`${ids}-title`} className="font-semibold">
        {t('projectShare.add.byEmail')}
      </h3>
      {paused ? <PausedReason id={`${ids}-paused`}>{t('projectShare.paused.noInvite')}</PausedReason> : null}
      <form onSubmit={(event) => void submit(event)} className="grid gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-0 flex-1 basis-56 gap-1">
            <label htmlFor={`${ids}-email`} className="text-caption text-muted-foreground">
              {t('projectShare.add.email')}
            </label>
            <input
              id={`${ids}-email`}
              type="email"
              autoComplete="off"
              value={email}
              disabled={paused}
              aria-describedby={blockedBy}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t('share.addPlaceholder')}
              className={cn(inputClass, 'h-(--size-hit-main)')}
            />
          </div>
          <RoleSelect id={`${ids}-role`} value={role} roles={INVITE_ROLES} onChange={setRole} blockedBy={blockedBy} />
          <Button
            type="submit"
            size="big"
            disabled={paused || busy || email.trim() === ''}
            aria-describedby={blockedBy}
          >
            {t('projectShare.add.invite')}
          </Button>
        </div>
        <p className="text-caption text-(--color-text-sub)">{projectRoleDesc(role)}</p>
      </form>
      {problem ? <Problem>{problem}</Problem> : null}
      {box ? (
        <InviteLinkBox
          who={box.who}
          url={box.url}
          mail={box.mail}
          accessNote={box.accessNote}
          onClose={() => setBox(null)}
        />
      ) : null}
      {items && items.length > 0 ? (
        <div className="grid gap-2">
          <h4 className="text-small text-muted-foreground">{t('invite.pendingTitle')}</h4>
          <ul aria-label={t('invite.pendingTitle')} className="grid gap-1">
            {items.map((item) => (
              <InvitationRow
                key={item.id}
                item={item}
                disabled={busy}
                relinkBlocked={paused ? t('projectShare.paused.noInvite') : undefined}
                onRelink={() =>
                  void run(async () => {
                    const made = await projectsApi.relinkInvitation(projectId, item.id)
                    setBox({ who: item.email ?? '', url: made.url, mail: null, accessNote })
                  }, t('invite.relinked'))
                }
                onRevoke={() =>
                  void run(
                    async () => {
                      await projectsApi.revokeInvitation(projectId, item.id)
                      setBox(null)
                    },
                    t('invite.revoked', { who: item.email ?? '' }),
                  )
                }
              />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
