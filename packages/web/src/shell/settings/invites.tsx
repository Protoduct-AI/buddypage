// 組織に人を招く（TM-2。SPEC v08 6.2）。設定の「メンバー」の上に、管理者にだけ出す（個人の場所には出さない）。
//
// - メールと役割（メンバー・管理者）で招く。答えはいつも同じ（相手が利用者か・もう居るかを、サーバーは調べない）。
// - 作った直後に、リンクの箱（メールの様子・コピー・Access の許可リストの注意）を出す。招待中の一覧で、作り直す・取り消す。
// - 本当の判定はサーバー（招いた人の権限は、受ける時にもう一度見る）。
import { UserPlus } from 'lucide-react'
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { NameNudge } from '@/components/display-name'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { type InvitationItem, inviteApi } from '@/shell/invite/api'
import { InvitationRow, InviteLinkBox, inviteReason } from '@/shell/invite/parts'
import { Section } from './parts'

type Box = { who: string; url: string; mail: 'queued' | 'delayed' | 'off' | 'not_sent' | null; accessNote: boolean }

export function InviteSection({ orgId, adminRoles = true }: { orgId: string; adminRoles?: boolean }) {
  const ids = useId()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [items, setItems] = useState<InvitationItem[] | null>(null)
  const [accessNote, setAccessNote] = useState(false)
  const [box, setBox] = useState<Box | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const list = await inviteApi.listForOrg(orgId)
      setItems(list.items)
      setAccessNote(list.accessNote)
    } catch {
      setItems((prev) => prev ?? [])
    }
  }, [orgId])

  useEffect(() => {
    void load()
  }, [load])

  const run = async (change: () => Promise<void>, done: string) => {
    if (busy) return false
    setBusy(true)
    setProblem(null)
    try {
      await change()
      toast.success(done)
      return true
    } catch (error) {
      setProblem(t('invite.failed', { reason: inviteReason(error) }))
      return false
    } finally {
      await load()
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = email.trim()
    if (!value) return
    const ok = await run(
      async () => {
        const made = await inviteApi.inviteToOrg(orgId, value, role)
        setBox({ who: value, url: made.url, mail: made.mail, accessNote: made.accessNote })
      },
      t('invite.made', { who: value }),
    )
    if (ok) setEmail('')
  }

  return (
    <Section id="settings-invite" title={t('invite.org.title')} lead={t('invite.org.lead')}>
      <div className="grid max-w-180 grid-cols-1 gap-4">
        <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-60 flex-1 grid-cols-1 gap-1">
            <label htmlFor={`${ids}-email`} className="text-caption text-muted-foreground">
              {t('invite.org.emailLabel')}
            </label>
            <div className="flex h-(--size-hit-main) items-center gap-2 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)">
              <UserPlus aria-hidden="true" className="size-4 flex-none text-(--color-text-sub)" />
              <input
                id={`${ids}-email`}
                type="email"
                autoComplete="off"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t('share.addPlaceholder')}
                className="h-full min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor={`${ids}-role`} className="text-caption text-muted-foreground">
              {t('invite.org.roleLabel')}
            </label>
            <select
              id={`${ids}-role`}
              value={role}
              onChange={(event) => setRole(event.target.value === 'admin' ? 'admin' : 'member')}
              className="h-(--size-hit-main) rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 text-ui outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
            >
              <option value="member">{t('settings.members.role.member')}</option>
              {/* メンバーが招けるのは member まで（TC-3。サーバーも断る）。 */}
              {adminRoles ? <option value="admin">{t('settings.members.role.admin')}</option> : null}
            </select>
          </div>
          <Button type="submit" size="big" disabled={busy || email.trim() === ''}>
            {t('invite.org.submit')}
          </Button>
        </form>
        {problem ? (
          <p
            role="alert"
            className="rounded-(--radius-box) bg-(--color-danger-wash) px-3 py-2 text-small text-destructive"
          >
            {problem}
          </p>
        ) : null}
        <NameNudge />
        {box ? (
          <InviteLinkBox
            who={box.who}
            url={box.url}
            mail={box.mail}
            accessNote={box.accessNote}
            onClose={() => setBox(null)}
          />
        ) : null}
        <div className="grid grid-cols-1 gap-2">
          <h3 className="text-small text-muted-foreground">{t('invite.pendingTitle')}</h3>
          {items === null ? null : items.length === 0 ? (
            <p className="text-small text-(--color-text-sub)">{t('invite.org.empty')}</p>
          ) : (
            <ul aria-label={t('invite.pendingTitle')} className="grid grid-cols-1 gap-1">
              {items.map((item) => (
                <InvitationRow
                  key={item.id}
                  item={item}
                  disabled={busy}
                  onRelink={() =>
                    void run(async () => {
                      const made = await inviteApi.relink(item.id)
                      setBox({ who: item.email ?? '', url: made.url, mail: null, accessNote })
                    }, t('invite.relinked'))
                  }
                  onRevoke={() =>
                    void run(
                      async () => {
                        await inviteApi.revoke(item.id)
                        setBox(null)
                      },
                      t('invite.revoked', { who: item.email ?? '' }),
                    )
                  }
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </Section>
  )
}
