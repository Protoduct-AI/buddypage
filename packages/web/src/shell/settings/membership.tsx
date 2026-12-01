// あなたの所属: 持ち主（owner）を渡す・自分で抜ける（TK-1d。経路は `POST /api/orgs/:orgId/owner`・`/leave`）。
//
// - 出すのは、今の組織がチームの組織のときだけ（members.tsx が決める）。人ごとの組織・セルフホストには出さない。
// - 渡すボタンは owner にだけ。抜けるボタンは、メンバー以上の全員。どちらも取り返しにくいので、確かめの窓を出す。
// - 抜ける窓は、開くときに下見（`GET /leave`）を読む。最後の owner なら理由だけを出し、抜けるボタンを出さない。
//   持ち物があれば、引き継ぐ人を選ばせる（選ばなければ押せない。サーバーも断る）。
// - 先回りの表示は下見の数だけ。最後に決めるのはサーバー（断られたら理由を出す）。
// - 抜けたら、切り替えの置き場から外し、残りの先頭（既定の組織）に替えて、一覧の頭に戻る。
// - 人が書いた名前・組織の名前は、React の文字としてだけ出す。
import type { OrgRole } from '@app/shared'
import { Crown, LogOut } from 'lucide-react'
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
import { currentOrgId, forgetOrg, setOrgRole, switchOrg } from '@/lib/current-org'
import { displayName, failureText, type LeavePreview, type Member, type OrgInfo, settingsApi } from './api'
import { Section } from './parts'

const roleLabel = (role: OrgRole) => t(`settings.members.role.${role}`)

const choice =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-(--radius-item) px-3 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)'

export function MembershipSection({ info, onChanged }: { info: OrgInfo; onChanged: () => void }) {
  const [dialog, setDialog] = useState<'hand' | 'leave' | null>(null)
  return (
    <Section
      id="settings-membership"
      title={t('org.membership.title')}
      lead={t('org.membership.lead', { role: roleLabel(info.role) })}
    >
      <div className="flex flex-wrap gap-3">
        {info.role === 'owner' ? (
          <Button variant="secondary" onClick={() => setDialog('hand')} aria-haspopup="dialog">
            <Crown className="size-4" aria-hidden="true" />
            {t('org.handOver')}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => setDialog('leave')} aria-haspopup="dialog">
          <LogOut className="size-4" aria-hidden="true" />
          {t('org.leave')}
        </Button>
      </div>
      <HandOverDialog
        open={dialog === 'hand'}
        info={info}
        onClose={() => setDialog(null)}
        onDone={() => {
          setDialog(null)
          onChanged()
        }}
      />
      <LeaveDialog open={dialog === 'leave'} info={info} onClose={() => setDialog(null)} />
    </Section>
  )
}

/** 窓の中で、メンバーの一覧（と下見）を読む。開くたびに読み直す。 */
function useOnOpen<T>(open: boolean, load: () => Promise<T>) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'ready'; data: T } | { status: 'error' }>({
    status: 'loading',
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開いたときだけ読む（load は毎回作られる）
  useEffect(() => {
    if (!open) return
    let live = true
    setState({ status: 'loading' })
    load().then(
      (data) => live && setState({ status: 'ready', data }),
      () => live && setState({ status: 'error' }),
    )
    return () => {
      live = false
    }
  }, [open])
  return state
}

function Problem({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-(--radius-item) bg-(--color-danger-wash) px-3 py-2 text-(--color-danger)">
      {text}
    </p>
  )
}

function PeoplePicker({
  name,
  legend,
  people,
  value,
  onChange,
  empty,
}: {
  name: string
  legend: string
  people: Member[]
  value: string | null
  onChange: (id: string) => void
  empty: string
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="mb-2 text-small font-semibold">{legend}</legend>
      {people.length === 0 ? (
        <p className="text-small">{empty}</p>
      ) : (
        people.map((m) => (
          <label key={m.userId} className={choice}>
            <input
              type="radio"
              name={name}
              value={m.userId}
              checked={value === m.userId}
              onChange={() => onChange(m.userId)}
              className="size-5 accent-(--color-on) outline-none"
            />
            <span className="min-w-0">
              <span className="block truncate">{displayName(m.name)}</span>
              <span className="block truncate text-caption text-(--color-text-sub)">{roleLabel(m.role)}</span>
            </span>
          </label>
        ))
      )}
    </fieldset>
  )
}

/** 渡せる人・引き継げる人: 自分ではない、無効でない、メンバーか管理者（渡す）／メンバー以上（引き継ぐ）。 */
const eligible = (members: Member[], roles: readonly OrgRole[]) =>
  members.filter((m) => !m.isMe && m.active && roles.includes(m.role))

function HandOverDialog({
  open,
  info,
  onClose,
  onDone,
}: {
  open: boolean
  info: OrgInfo
  onClose: () => void
  onDone: () => void
}) {
  const ids = useId()
  const loaded = useOnOpen(open, () => settingsApi.members(info.org.id))
  const [to, setTo] = useState<string | null>(null)
  const [keepAs, setKeepAs] = useState<'admin' | 'member'>('admin')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (open) {
      setTo(null)
      setKeepAs('admin')
      setBusy(false)
      setError(null)
    }
  }, [open])
  const people = loaded.status === 'ready' ? eligible(loaded.data.items, ['member', 'admin']) : []
  const submit = () => {
    if (!to || busy) return
    const receiver = people.find((m) => m.userId === to)
    setBusy(true)
    setError(null)
    settingsApi.handOver(info.org.id, to, keepAs).then(
      (res) => {
        setBusy(false)
        setOrgRole(info.org.id, res.role)
        toast.success(t('org.handedOver', { name: displayName(receiver?.name) }))
        onDone()
      },
      (failure: unknown) => {
        setBusy(false)
        setError(t('org.handOverFailed', { reason: failureText(failure) }))
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('org.handOverTitle', { name: info.org.name })}</DialogTitle>
            <DialogDescription>{t('org.handOverLead')}</DialogDescription>
          </DialogHeader>
          {loaded.status === 'loading' ? (
            <p className="text-small text-(--color-text-sub)" aria-live="polite">
              {t('org.loading')}
            </p>
          ) : loaded.status === 'error' ? (
            <Problem text={t('org.loadFailed')} />
          ) : (
            <>
              <PeoplePicker
                name={`${ids}-to`}
                legend={t('org.handOverTo')}
                people={people}
                value={to}
                onChange={setTo}
                empty={t('org.handOverNone')}
              />
              {people.length > 0 ? (
                <fieldset className="grid gap-1">
                  <legend className="mb-2 text-small font-semibold">{t('org.handOverKeep')}</legend>
                  {(['admin', 'member'] as const).map((role) => (
                    <label key={role} className={choice}>
                      <input
                        type="radio"
                        name={`${ids}-keep`}
                        value={role}
                        checked={keepAs === role}
                        onChange={() => setKeepAs(role)}
                        className="size-5 accent-(--color-on) outline-none"
                      />
                      <span>{roleLabel(role)}</span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
            </>
          )}
          {error ? <Problem text={error} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('ui.cancel')}
            </Button>
            {people.length > 0 ? (
              <Button type="submit" disabled={busy || !to} aria-busy={busy || undefined}>
                {t('org.handOverConfirm')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function LeaveDialog({ open, info, onClose }: { open: boolean; info: OrgInfo; onClose: () => void }) {
  const ids = useId()
  const navigate = useNavigate()
  const loaded = useOnOpen(open, async () => {
    const preview: LeavePreview = await settingsApi.leavePreview(info.org.id)
    const members = preview.owned > 0 && !preview.lastOwner ? (await settingsApi.members(info.org.id)).items : []
    return { preview, members }
  })
  const [to, setTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (open) {
      setTo(null)
      setBusy(false)
      setError(null)
    }
  }, [open])
  const ready = loaded.status === 'ready' ? loaded.data : null
  const owned = ready?.preview.owned ?? 0
  const lastOwner = ready?.preview.lastOwner === true
  const people = ready ? eligible(ready.members, ['member', 'admin', 'owner']) : []
  const canLeave = ready !== null && !lastOwner && (owned === 0 || to !== null)
  const submit = () => {
    if (!canLeave || busy) return
    setBusy(true)
    setError(null)
    settingsApi.leave(info.org.id, owned > 0 ? to : null).then(
      () => {
        setBusy(false)
        toast.success(t('org.left', { name: info.org.name }))
        forgetOrg(info.org.id)
        // 覚えた組織も、残りの先頭に替えておく（失敗しても、サーバーは抜けた組織を選ばず既定に戻す）。
        const next = currentOrgId()
        if (next) switchOrg(next).catch(() => {})
        onClose()
        navigate('/')
      },
      (failure: unknown) => {
        setBusy(false)
        setError(t('org.leaveFailed', { reason: failureText(failure) }))
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('org.leaveTitle', { name: info.org.name })}</DialogTitle>
            <DialogDescription>
              {t('org.leaveLead')}
              {ready && !lastOwner && ready.preview.sharesRevoked > 0 ? (
                <span className="mt-2 block" data-slot="leave-shares">
                  {t('org.leaveShares', { count: ready.preview.sharesRevoked })}
                </span>
              ) : null}
              <span className="mt-2 block">{t('org.leaveKeys')}</span>
            </DialogDescription>
          </DialogHeader>
          {loaded.status === 'loading' ? (
            <p className="text-small text-(--color-text-sub)" aria-live="polite">
              {t('org.loading')}
            </p>
          ) : loaded.status === 'error' ? (
            <Problem text={t('org.loadFailed')} />
          ) : lastOwner ? (
            <p className="rounded-(--radius-item) bg-(--color-list-bg) px-3 py-2" data-slot="leave-last-owner">
              {t('org.leaveLastOwner')}
            </p>
          ) : owned > 0 ? (
            <div className="grid gap-2">
              <p id={`${ids}-owned`} className="text-small text-(--color-text-sub)">
                {t('org.leaveOwned', { count: owned })}
              </p>
              <PeoplePicker
                name={`${ids}-to`}
                legend={t('org.leaveRecipient')}
                people={people}
                value={to}
                onChange={setTo}
                empty={t('org.leaveNoRecipient')}
              />
            </div>
          ) : null}
          {error ? <Problem text={error} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('ui.cancel')}
            </Button>
            {ready && !lastOwner ? (
              <Button type="submit" variant="destructive" disabled={busy || !canLeave} aria-busy={busy || undefined}>
                {t('org.leaveConfirm')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
