// アカウント: 退会（TK-5。SPEC v08 の 7.5、2a 章 X3。経路は `GET/POST /api/account/deletion`）。
//
// - 出すのは、クラウド版（`GET /api/me` の `teams`。人ごとの組織の配置）のときだけ。セルフホスト（Access）には道が無い。
// - ボタンは枠線のボタン（取り返しにくい操作の入口）。押すと確かめの窓を出し、開くたびに下見を読む。
// - 窓に出すもの: 消えるもの（数）、ほかの組織で移るもの、残るもの（コメント・監査の記録の ID・請求の記録）、
//   自分だけがオーナーのチームの組織（先に渡すか、組織ごと消すかを選ぶ）、断る理由（有料のプランが残っている、など）。
// - 申し込めるのは、組織を全部選び、「理解しました」に印を付けたときだけ（赤の「退会を申し込む」）。最後に決めるのはサーバー。
// - 申し込んだら、ログアウトする（次に入ると「退会の手続き中」の画面が出て、取り消せる）。
// - 人が書いた名前・組織の名前は、React の文字としてだけ出す。
import { UserX } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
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
import { useCurrentOrg } from '@/lib/current-org'
import { login } from '@/lib/login'
import { type DeletionPreview, failureText, settingsApi } from './api'
import { Section } from './parts'

/** 猶予の日数（下見を読む前の文に使う。サーバーの値が来たら、そちらを出す）。 */
const GRACE_DAYS = 30

const choice =
  'flex min-h-11 cursor-pointer items-start gap-3 rounded-(--radius-item) px-3 py-2 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)'

export function AccountSection({ signOut = () => login.signOut() }: { signOut?: () => Promise<void> | void } = {}) {
  const { teams } = useCurrentOrg()
  const [open, setOpen] = useState(false)
  if (!teams) return null
  return (
    <Section id="settings-account" title={t('account.title')} lead={t('account.lead', { days: GRACE_DAYS })}>
      <Button variant="outline" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <UserX className="size-4" aria-hidden="true" />
        {t('account.delete')}
      </Button>
      <DeleteAccountDialog open={open} onClose={() => setOpen(false)} signOut={signOut} />
    </Section>
  )
}

function Problem({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-(--radius-item) bg-(--color-danger-wash) px-3 py-2 text-(--color-danger)">
      {text}
    </p>
  )
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="grid gap-2">
      <h3 className="text-small font-semibold">{title}</h3>
      <ul className="grid list-disc gap-1 pl-5 text-small">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  )
}

/** 失敗の理由（退会の窓の分）。 */
function deleteFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.message === 'account_deletion_blocked') return t('account.blocked.subscription')
    if (error.message === 'owned_orgs_unresolved') return t('account.error.orgs')
    if (error.message === 'account_not_active' || error.message === 'account_deletion_pending')
      return t('account.error.notActive')
  }
  return failureText(error)
}

function DeleteAccountDialog({
  open,
  onClose,
  signOut,
}: {
  open: boolean
  onClose: () => void
  signOut: () => Promise<void> | void
}) {
  const ids = useId()
  const [loaded, setLoaded] = useState<
    { status: 'loading' } | { status: 'ready'; data: DeletionPreview } | { status: 'error' }
  >({ status: 'loading' })
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    setLoaded({ status: 'loading' })
    setChosen(new Set())
    setUnderstood(false)
    setBusy(false)
    setError(null)
    settingsApi.deletionPreview().then(
      (data) => live && setLoaded({ status: 'ready', data }),
      () => live && setLoaded({ status: 'error' }),
    )
    return () => {
      live = false
    }
  }, [open])

  const data = loaded.status === 'ready' ? loaded.data : null
  const days = data?.graceDays ?? GRACE_DAYS
  const blocked = (data?.blockers.length ?? 0) > 0
  const allChosen = data ? data.soleOwnedOrgs.every((o) => chosen.has(o.id)) : false
  const canSubmit = data !== null && !blocked && allChosen && understood && !busy

  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const submit = () => {
    if (!canSubmit || !data) return
    setBusy(true)
    setError(null)
    settingsApi.requestDeletion(data.soleOwnedOrgs.filter((o) => chosen.has(o.id)).map((o) => o.id)).then(
      async () => {
        // 申し込んだ時点で、この人は入れない。ログアウトして、次に入ると「退会の手続き中」の画面になる。
        try {
          await signOut()
        } catch {
          window.location.assign('/')
        }
      },
      (failure: unknown) => {
        setBusy(false)
        setError(t('account.failed', { reason: deleteFailure(failure) }))
      },
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('account.deleteTitle')}</DialogTitle>
            <DialogDescription>{t('account.deleteLead', { days })}</DialogDescription>
          </DialogHeader>
          {loaded.status === 'loading' ? (
            <p className="text-small text-(--color-text-sub)" aria-live="polite">
              {t('account.loading')}
            </p>
          ) : loaded.status === 'error' || !data ? (
            <Problem text={t('account.loadFailed')} />
          ) : (
            <div className="grid max-h-[55vh] gap-5 overflow-y-auto pr-1">
              <List
                title={t('account.goes')}
                items={[
                  t('account.goes.personal', { count: data.personalItems }),
                  t('account.goes.keys', { keys: data.keys, agents: data.agents }),
                  t('account.goes.profile'),
                  t('account.goes.mail'),
                  t('account.goes.links'),
                ]}
              />
              {data.ownedElsewhere > 0 ? (
                <p className="text-small" data-slot="account-moves">
                  {t('account.moves', { count: data.ownedElsewhere })}
                </p>
              ) : null}
              <List
                title={t('account.stays')}
                items={[
                  t('account.stays.comments'),
                  t('account.stays.audit'),
                  t('account.stays.billing'),
                  t('account.stays.consent'),
                ]}
              />
              {data.soleOwnedOrgs.length > 0 ? (
                <fieldset className="grid gap-1" data-slot="account-orgs">
                  <legend className="mb-1 text-small font-semibold">{t('account.orgs')}</legend>
                  <p className="mb-2 text-small text-(--color-text-sub)">{t('account.orgs.lead')}</p>
                  {data.soleOwnedOrgs.map((o) => (
                    <label key={o.id} className={choice}>
                      <input
                        type="checkbox"
                        checked={chosen.has(o.id)}
                        onChange={() => toggle(o.id)}
                        className="mt-0.5 size-5 shrink-0 accent-(--color-on) outline-none"
                      />
                      <span className="min-w-0">
                        {t('account.orgs.deleteWith', { name: o.name, others: o.others, items: o.items })}
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {blocked ? (
                <Problem
                  text={
                    data.blockers.includes('subscription_active')
                      ? t('account.blocked.subscription')
                      : t('account.blocked.other')
                  }
                />
              ) : (
                <label className={choice}>
                  <input
                    id={`${ids}-understood`}
                    type="checkbox"
                    checked={understood}
                    onChange={(event) => setUnderstood(event.target.checked)}
                    className="mt-0.5 size-5 shrink-0 accent-(--color-on) outline-none"
                  />
                  <span>{t('account.confirm', { days })}</span>
                </label>
              )}
            </div>
          )}
          {error ? <Problem text={error} /> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
              {t('ui.cancel')}
            </Button>
            {data && !blocked ? (
              <Button type="submit" variant="destructive" disabled={!canSubmit} aria-busy={busy || undefined}>
                {t('account.deleteConfirm')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
