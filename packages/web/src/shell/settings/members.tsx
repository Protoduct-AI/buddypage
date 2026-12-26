// 組織: 外部共有のオンオフ（C10）と、メンバー（T1-10 の /api/org、/api/org/members）。
// 設定のタブ（R1）: 組織の節は OrgPanel がタブごとに出す（組織の決まり・メンバー・使用量・記録）。外部共有の面（SharingRow）は
// 組織の決まりの「共有」の小見出しに入る。
//
// - ゲスト（と組織に居ない人）には、この区切りを出さない（サーバーが /api/org を断る。メンバーの一覧も見えない）。
// - メールは、管理者にだけ、名前の下に添えて出す（SPEC 6.1 の例外 (1)）。名前の無い人は「利用者」。
// - 人を外す・ゲストに替えるとき、その人が持ち主の文書があれば、移す先を選ばせる（選ばなければ、押せない。
//   サーバーも断る）。最後のオーナーかどうかは、サーバーが決める（画面では先回りしない）。
// - 人が書いた名前・組織の名前は、React の文字としてだけ出す。
// - 外した人は、管理者にだけ、別の区切り「外した人」に出し、「メンバーとして戻す」「ゲストとして戻す」を置く。
//   外したときに移した文書の持ち主は戻らないと書く（直しの一覧の 44）。
// - 外すと、その人あての指名の共有を全部取り消す（組織が1つの配置では、API キーとつないだエージェントも）。
//   外す前の窓に件数（サーバーが数えた `namedShareCount`）を出し、戻す区切りに「前の共有は戻りません」と、
//   キーとエージェントがどうなるか（配置で違う）を書く（直しの一覧の 60。SPEC 9.1）。
// - オーナーにかかわる変更はオーナーだけ（直しの一覧の 47）。画面では先回りせず、サーバーの断り
//   （`owner_required`）を理由つきで出す。
import type { OrgRole } from '@app/shared'
import { UserMinus } from 'lucide-react'
import { useCallback, useId, useState } from 'react'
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
import { IconButton } from '@/components/ui/icon-button'
import { t, formatDate } from '@/i18n'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { displayName, failureText, type Member, type OrgInfo, type RemovedMember, settingsApi } from './api'
import { Chip, cell, Failed, head, Initial, Loading, Section, TableBox } from './parts'
import { useLoad } from './use-load'
import { InviteSection } from './invites'
import { AdminSection } from './admin'
import { TeamOrgSection } from './team-org'
import { useCurrentOrg } from '@/lib/current-org'
import { AuditSection } from './audit'
import { UsageSection, type UsageLoad } from './usage'
import { MembershipSection } from './membership'

const ROLES: OrgRole[] = ['owner', 'admin', 'member', 'guest']
const roleLabel = (role: OrgRole) => t(`settings.members.role.${role}`)

/** 組織の情報（`GET /api/org`）。設定の画面が1回だけ読み、タブを決めるのにも使う（R1）。 */
export function useOrgInfo() {
  // 今の組織（TK-1b）。切り替えると、外枠が設定の画面を作り直す（読み直す）。
  const orgId = useCurrentOrg().currentOrgId
  const load = useCallback(() => settingsApi.org(orgId), [orgId])
  return useLoad(load)
}
export type OrgLoad = ReturnType<typeof useOrgInfo>

/** 組織の設定を見られない人（ゲスト、組織に居ない人）か。そういう人には、組織の節を1つも出さない。 */
export function orgRefused(state: OrgLoad['state']): boolean {
  if (state.status !== 'error') return false
  const status = state.error instanceof ApiError ? state.error.status : 0
  return status === 403 || status === 404 || status === 401
}

/**
 * 組織の節（前の OrgSection の中身）を、タブごとに出す（R1）。節の中身と、出す条件は前のまま。
 * - rules: 組織の名前（チーム）、組織の決まり（外部共有を「共有」の小見出しに入れた）
 * - members: 招く、メンバー（と外した人）、自分の所属
 * - usage: 使用量（と、プランと支払い）
 * - audit: 監査の記録
 */
export function OrgPanel({
  org,
  tab,
  generation,
  onMembershipChanged,
  usage,
}: {
  org: OrgLoad
  /** 使用量（画面が読んだもの）。 */
  usage?: UsageLoad
  tab: 'rules' | 'members' | 'usage' | 'audit'
  /** 持ち主を渡した後（TK-1d）: 役割が変わるので、メンバーの一覧を作り直す。 */
  generation: number
  onMembershipChanged: () => void
}) {
  const { state, setState, reload } = org
  if (state.status === 'loading') return <Loading label={t('settings.loading')} />
  if (state.status === 'error') {
    // 組織の設定を見られない人には、区切りそのものを出さない。
    if (orgRefused(state)) return null
    return <Failed text={t('settings.members.error')} onRetry={() => reload()} />
  }
  const info = state.data
  const changed = (next: Pick<OrgInfo, 'org' | 'settings'>) => setState({ status: 'ready', data: { ...info, ...next } })
  if (tab === 'rules') {
    return (
      <>
        {/* チームの組織の名前を変える・空の組織を消す（TK-1b。TK-1a の経路。チームの組織の管理者だけ）。 */}
        {info.org.kind === 'team' && info.canManage ? (
          <TeamOrgSection
            info={info}
            onRenamed={(name) => changed({ org: { ...info.org, name }, settings: info.settings })}
          />
        ) : null}
        {/* 外部共有は、組織の決まりの「共有」の小見出しの中（R1）。決まりが読めないときだけ、前の形の区切りで出す。 */}
        {info.settings ? (
          <AdminSection info={info} onChanged={changed} sharing={<SharingRow info={info} onChanged={changed} />} />
        ) : (
          <SharingSection info={info} onChanged={changed} />
        )}
      </>
    )
  }
  if (tab === 'usage') return <UsageSection orgId={info.org.id} usage={usage} />
  if (tab === 'audit') return info.canManage ? <AuditSection orgId={info.org.id} /> : null
  // 招く（TM-2）: 管理者。組織の決まりで「メンバーも」なら、メンバーも（TC-3。メンバーは member としてだけ）。
  // 個人の場所には招けない。人（画面でログインした人）だけ。
  const canInvite = info.canManage || (info.role === 'member' && info.settings?.invitePolicy === 'members')
  return (
    <>
      {canInvite && info.org.kind !== 'personal' ? (
        <InviteSection orgId={info.org.id} adminRoles={info.canManage} />
      ) : null}
      <MembersSection key={`members-${generation}`} orgId={info.org.id} />
      {/* あなたの所属（TK-1d）: チームの組織だけ。オーナーを渡す（owner）・抜ける（メンバー以上）。 */}
      {info.org.kind === 'team' ? (
        <MembershipSection
          info={info}
          onChanged={() => {
            reload(true)
            onMembershipChanged()
          }}
        />
      ) : null}
    </>
  )
}

/** 外部共有のオンオフの面（C10）。中身は前の「組織」の区切りのまま。 */
export function SharingRow({
  info,
  onChanged,
}: {
  info: OrgInfo
  onChanged: (next: Pick<OrgInfo, 'org' | 'settings'>) => void
}) {
  const [busy, setBusy] = useState(false)
  const ids = useId()
  const on = info.org.externalSharingEnabled
  const toggle = () => {
    if (busy) return
    setBusy(true)
    settingsApi.setExternalSharing(info.org.id, !on).then(
      (res) => {
        setBusy(false)
        onChanged({ org: res.org, settings: res.settings ?? info.settings })
        toast.success(res.org.externalSharingEnabled ? t('settings.org.turnedOn') : t('settings.org.turnedOff'))
      },
      (error) => {
        setBusy(false)
        toast.error(t('settings.failed', { reason: failureText(error) }))
      },
    )
  }
  return (
    <div
      data-slot="settings-org-sharing"
      className="flex flex-wrap items-center justify-between gap-4 rounded-(--radius-card) bg-(--color-list-bg) px-6 py-5"
    >
      <div className="min-w-0 max-w-180">
        <p className="mb-1 text-small text-(--color-text-sub)">{info.org.name}</p>
        <h3 id={`${ids}-label`} className="mb-1 font-semibold">
          {t('settings.org.sharing')}
        </h3>
        <p id={`${ids}-help`} className="text-small text-(--color-text-sub)">
          {t('settings.org.sharingHelp')}
        </p>
        {info.canManage ? null : (
          <p className="mt-1 text-small text-(--color-text-sub)">{t('settings.org.sharingAdminOnly')}</p>
        )}
      </div>
      {info.canManage ? (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${ids}-label`}
          aria-describedby={`${ids}-help`}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={toggle}
          className="inline-flex min-h-11 items-center gap-3 rounded-(--radius-full) px-2 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus) disabled:opacity-50"
        >
          <span
            aria-hidden="true"
            className={cn(
              'relative inline-flex h-7 w-12 shrink-0 items-center rounded-(--radius-full) p-1 transition-colors',
              on ? 'bg-(--color-ai)' : 'bg-(--color-bg-pressed)',
            )}
          >
            <span
              className={cn(
                'size-5 rounded-(--radius-full) bg-(--color-bg-paper) transition-transform',
                on ? 'translate-x-5' : 'translate-x-0',
              )}
            />
          </span>
          {/* 色だけで伝えない: オン・オフを文字でも出す。 */}
          <span className="font-semibold">{on ? t('settings.org.sharingOn') : t('settings.org.sharingOff')}</span>
        </button>
      ) : (
        <Chip tone={on ? 'ok' : 'off'}>{on ? t('settings.org.sharingOn') : t('settings.org.sharingOff')}</Chip>
      )}
    </div>
  )
}

/** 外部共有だけの区切り（組織の決まりが読めないとき）。前の「組織」の区切りと同じ形。 */
function SharingSection({
  info,
  onChanged,
}: {
  info: OrgInfo
  onChanged: (next: Pick<OrgInfo, 'org' | 'settings'>) => void
}) {
  return (
    <Section id="settings-org" title={t('settings.org.title')}>
      <SharingRow info={info} onChanged={onChanged} />
    </Section>
  )
}

type Pending = { member: Member; change: 'remove' | 'guest' } | null

function MembersSection({ orgId }: { orgId: string }) {
  const load = useCallback(() => settingsApi.members(orgId), [orgId])
  const { state, reload } = useLoad(load)
  const [pending, setPending] = useState<Pending>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const changeRole = (member: Member, role: OrgRole) => {
    if (role === member.role) return
    if (role === 'guest') {
      setPending({ member, change: 'guest' })
      return
    }
    setBusy(member.userId)
    settingsApi.setRole(orgId, member.userId, role).then(
      () => {
        setBusy(null)
        toast.success(t('settings.members.changed', { name: displayName(member.name), role: roleLabel(role) }))
        reload(true)
      },
      (error) => {
        setBusy(null)
        toast.error(t('settings.failed', { reason: failureText(error) }))
        reload(true)
      },
    )
  }

  return (
    <Section id="settings-members" title={t('settings.members.title')} lead={t('settings.members.lead')}>
      {state.status === 'loading' ? (
        <Loading label={t('settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('settings.members.error')} onRetry={() => reload()} />
      ) : (
        <>
          <TableBox label={t('settings.members.title')}>
            <thead>
              <tr className="text-caption text-muted-foreground">
                <th scope="col" className={head}>
                  {t('settings.members.col.name')}
                </th>
                <th scope="col" className={head}>
                  {t('settings.members.col.role')}
                </th>
                {state.data.canManage ? (
                  <>
                    <th scope="col" className={cn(head, 'max-[520px]:hidden')}>
                      {t('settings.members.col.owned')}
                    </th>
                    <th scope="col" className={head}>
                      <span className="sr-only">{t('settings.members.col.actions')}</span>
                    </th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {state.data.items.map((member) => {
                const name = displayName(member.name)
                return (
                  <tr key={member.userId}>
                    <th scope="row" className={cn(cell, 'rounded-l-(--radius-row) font-semibold text-foreground')}>
                      <span className="flex items-center gap-3">
                        <Initial name={name} />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-2">
                            <span>{name}</span>
                            {member.isMe ? <Chip>{t('settings.members.you')}</Chip> : null}
                            {member.active ? null : <Chip tone="warn">{t('settings.members.inactive')}</Chip>}
                          </span>
                          {member.email ? (
                            <span className="block text-caption font-normal text-(--color-text-sub)">
                              {member.email}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </th>
                    <td className={cn(cell, 'whitespace-nowrap', !state.data.canManage && 'rounded-r-(--radius-row)')}>
                      {state.data.canManage ? (
                        <select
                          aria-label={t('settings.members.roleLabel', { name })}
                          value={member.role}
                          disabled={busy !== null}
                          onChange={(event) => changeRole(member, event.target.value as OrgRole)}
                          className="h-(--size-hit) rounded-(--radius-input) bg-(--color-btn-fill) px-3 text-foreground outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
                        >
                          {ROLES.map((role) => (
                            <option key={role} value={role}>
                              {roleLabel(role)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        roleLabel(member.role)
                      )}
                    </td>
                    {state.data.canManage ? (
                      <>
                        <td className={cn(cell, 'whitespace-nowrap max-[520px]:hidden')}>
                          {t('settings.members.owned', { count: member.ownedCount ?? 0 })}
                        </td>
                        <td className={cn(cell, 'rounded-r-(--radius-row) text-right')}>
                          <IconButton
                            label={t('settings.members.removeLabel', { name })}
                            disabled={busy !== null}
                            onClick={() => setPending({ member, change: 'remove' })}
                          >
                            <UserMinus aria-hidden="true" />
                          </IconButton>
                        </td>
                      </>
                    ) : null}
                  </tr>
                )
              })}
            </tbody>
          </TableBox>
          {state.data.truncated ? (
            <p className="mt-3 text-small text-(--color-text-sub)">{t('settings.members.truncated')}</p>
          ) : null}
          {state.data.canManage && state.data.removed ? (
            <RemovedPeople
              orgId={orgId}
              people={state.data.removed}
              revokesCredentials={state.data.removeRevokesCredentials === true}
              busy={busy}
              setBusy={setBusy}
              onDone={() => reload(true)}
            />
          ) : null}
          <MoveOutDialog
            pending={pending}
            orgId={orgId}
            members={state.data.items}
            revokesCredentials={state.data.removeRevokesCredentials === true}
            onClose={() => setPending(null)}
            onDone={() => {
              setPending(null)
              reload(true)
            }}
          />
        </>
      )}
    </Section>
  )
}

/** 外した人（管理者だけ）。戻すと、所属が戻る。持ち主は戻らない。 */
function RemovedPeople({
  orgId,
  people,
  revokesCredentials,
  busy,
  setBusy,
  onDone,
}: {
  orgId: string
  people: RemovedMember[]
  /** 外したときに、キーとエージェントも取り消した配置か（戻す区切りの文を選ぶ）。 */
  revokesCredentials: boolean
  busy: string | null
  setBusy: (id: string | null) => void
  onDone: () => void
}) {
  const ids = useId()
  const restore = (person: RemovedMember, role: 'member' | 'guest') => {
    if (busy !== null) return
    const name = displayName(person.name)
    setBusy(person.userId)
    settingsApi.restoreMember(orgId, person.userId, role).then(
      () => {
        setBusy(null)
        toast.success(t('settings.members.restored', { name, role: roleLabel(role) }))
        onDone()
      },
      (error) => {
        setBusy(null)
        toast.error(t('settings.failed', { reason: failureText(error) }))
        onDone()
      },
    )
  }
  const day = (iso: string) => formatDate(iso, { year: 'numeric', month: 'short', day: 'numeric' })
  return (
    <section aria-labelledby={`${ids}-removed`} className="mt-8 grid gap-3" data-slot="removed-members">
      <div>
        <h3 id={`${ids}-removed`} className="mb-1 font-semibold">
          {t('settings.members.removedTitle')}
        </h3>
        <p className="text-small text-(--color-text-sub)">
          {t('settings.members.removedLead')} {t('settings.members.removedShares')}{' '}
          {revokesCredentials
            ? t('settings.members.removedCredentialsGone')
            : t('settings.members.removedCredentialsBack')}
        </p>
      </div>
      {people.length === 0 ? (
        <p className="text-small text-(--color-text-sub)">{t('settings.members.removedEmpty')}</p>
      ) : (
        <TableBox label={t('settings.members.removedTitle')}>
          <thead>
            <tr className="text-caption text-muted-foreground">
              <th scope="col" className={head}>
                {t('settings.members.col.name')}
              </th>
              <th scope="col" className={head}>
                <span className="sr-only">{t('settings.members.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => {
              const name = displayName(person.name)
              return (
                <tr key={person.userId}>
                  <th scope="row" className={cn(cell, 'rounded-l-(--radius-row) font-semibold text-foreground')}>
                    <span className="flex items-center gap-3">
                      <Initial name={name} />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <span>{name}</span>
                          {person.active ? null : <Chip tone="warn">{t('settings.members.inactive')}</Chip>}
                        </span>
                        {person.email ? (
                          <span className="block text-caption font-normal text-(--color-text-sub)">{person.email}</span>
                        ) : null}
                        <span className="block text-caption font-normal text-(--color-text-sub)">
                          {t('settings.members.removedOn', { date: day(person.removedAt) })}
                        </span>
                      </span>
                    </span>
                  </th>
                  <td className={cn(cell, 'rounded-r-(--radius-row) text-right')}>
                    <span className="flex flex-wrap justify-end gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        aria-label={t('settings.members.restoreMemberLabel', { name })}
                        disabled={busy !== null}
                        onClick={() => restore(person, 'member')}
                      >
                        {t('settings.members.restoreMember')}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        aria-label={t('settings.members.restoreGuestLabel', { name })}
                        disabled={busy !== null}
                        onClick={() => restore(person, 'guest')}
                      >
                        {t('settings.members.restoreGuest')}
                      </Button>
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </TableBox>
      )}
    </section>
  )
}

/** 外す・ゲストに替える前の確かめ。持ち物があれば、移す先を選ばせる。 */
function MoveOutDialog({
  pending,
  orgId,
  members,
  revokesCredentials,
  onClose,
  onDone,
}: {
  pending: Pending
  orgId: string
  members: Member[]
  /** 外すと、キーとエージェントも取り消す配置か。 */
  revokesCredentials: boolean
  onClose: () => void
  onDone: () => void
}) {
  const ids = useId()
  const [to, setTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const member = pending?.member ?? null
  const owned = member?.ownedCount ?? 0
  const named = member?.namedShareCount ?? 0
  const name = displayName(member?.name)
  const candidates = members.filter(
    (m) => member !== null && m.userId !== member.userId && m.active && m.role !== 'guest',
  )
  const reset = () => {
    setTo(null)
    setBusy(false)
    setError(null)
  }
  const submit = () => {
    if (!pending || !member || busy) return
    if (owned > 0 && !to) return
    setBusy(true)
    setError(null)
    const call =
      pending.change === 'remove'
        ? settingsApi.removeMember(orgId, member.userId, owned > 0 ? to : null)
        : settingsApi.setRole(orgId, member.userId, 'guest', owned > 0 ? to : null)
    call.then(
      (res) => {
        const receiver = members.find((m) => m.userId === to)
        toast.success(
          pending.change === 'remove'
            ? t('settings.members.removed', { name })
            : t('settings.members.changed', { name, role: roleLabel('guest') }),
        )
        if (res.moved > 0 && receiver) {
          toast.success(t('settings.members.moved', { count: res.moved, name: displayName(receiver.name) }))
        }
        reset()
        onDone()
      },
      (failure) => {
        setBusy(false)
        setError(failureText(failure))
      },
    )
  }
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) {
          reset()
          onClose()
        }
      }}
    >
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {pending?.change === 'remove'
                ? t('settings.members.dialog.removeTitle', { name })
                : t('settings.members.dialog.guestTitle', { name })}
            </DialogTitle>
            <DialogDescription>
              {pending?.change === 'remove' ? (
                <>
                  {t('settings.members.dialog.removeBody')}
                  {/* 外すと止まるもの（直しの一覧の 60）。ゲストに替えるだけなら、指名の共有は残る。 */}
                  {named > 0 ? (
                    <span className="mt-2 block" data-slot="revoked-shares">
                      {t('settings.members.dialog.sharesRevoked', { count: named })}
                    </span>
                  ) : null}
                  {revokesCredentials ? (
                    <span className="mt-2 block" data-slot="revoked-credentials">
                      {t('settings.members.dialog.credentialsRevoked')}
                    </span>
                  ) : null}
                </>
              ) : (
                t('settings.members.dialog.guestBody')
              )}
            </DialogDescription>
          </DialogHeader>
          {owned > 0 ? (
            <fieldset className="grid gap-1" aria-describedby={`${ids}-owned`}>
              <legend className="mb-1 text-small font-semibold">{t('settings.members.dialog.recipient')}</legend>
              <p id={`${ids}-owned`} className="mb-2 text-small text-(--color-text-sub)">
                {t('settings.members.dialog.owned', { count: owned })}{' '}
                {pending?.change === 'guest' ? t('settings.members.dialog.ownedAfter') : null}
              </p>
              {candidates.length === 0 ? (
                <p className="text-small">{t('settings.members.dialog.noRecipient')}</p>
              ) : (
                candidates.map((m) => (
                  <label
                    key={m.userId}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-(--radius-item) px-3 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)"
                  >
                    <input
                      type="radio"
                      name={`${ids}-to`}
                      value={m.userId}
                      checked={to === m.userId}
                      onChange={() => setTo(m.userId)}
                      className="size-5 accent-(--color-on) outline-none"
                    />
                    <span className="min-w-0">
                      <span className="block truncate">
                        {m.isMe
                          ? t('ui.withNote', { text: displayName(m.name), note: t('settings.members.you') })
                          : displayName(m.name)}
                      </span>
                      {m.email ? (
                        <span className="block truncate text-caption text-(--color-text-sub)">{m.email}</span>
                      ) : null}
                    </span>
                  </label>
                ))
              )}
            </fieldset>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="rounded-(--radius-item) bg-(--color-danger-wash) px-3 py-2 text-(--color-danger)"
            >
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                reset()
                onClose()
              }}
            >
              {t('ui.cancel')}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={busy || (owned > 0 && !to)}
              aria-busy={busy || undefined}
            >
              {pending?.change === 'remove'
                ? t('settings.members.dialog.confirmRemove')
                : t('settings.members.dialog.confirmGuest')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
