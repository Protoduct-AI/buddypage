// 招待を受ける画面（TM-2）。道は /invite#<印>（router.tsx）。外枠なし（承認の画面と同じ形）。
//
// 流れ: 印を `#` の後ろから読み（サーバーの記録に残らない）、本文で送って招待を確かめる（POST /api/invitations/open）→
// 「招待を受ける」→ 受けたら「開く」。下に、ログインしたメールあての、まだ受けていない招待の一覧（印が無くても受けられる。
// 受けられるのは、確かめ済みのメールが同じ人だけ。判定はサーバー）。
//
// 決まり:
// - 別のメールの人には、招待の中身（題・役割）を出さない（サーバーが出さない）。断りは、理由の文だけ。
// - 読み終えたら、見出しに焦点を移す（読み上げが新しい中身から読む）。キーボードだけで受けられる。
import { Check, Inbox, Mail } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { login } from '@/lib/login'
import { limitText } from '@/lib/limit-text'
import { artifactPathFor } from '@/lib/kinds'
import { formatShortDate } from '@/shell/history/time'
import { frameApi } from '@/shell/topbar/api'
import { type InvitationItem, type InvitationOpened, type InviteTarget, inviteApi } from './api'
import { inviteRoleLabel } from './parts'
import { LanguageFooter } from '@/components/language-footer'

/** 招待が「別のアカウント」あてのときの理由（TV-1）。この2つでは「別のアカウントでログイン」を出す。 */
const SWITCH_ACCOUNT_CODES = new Set(['invite_other_email', 'invite_email_unverified'])

const errorCode = (error: unknown): string | undefined => (error instanceof ApiError ? error.message : undefined)

function pageReason(error: unknown): string {
  const limit = limitText(error)
  if (limit) return limit
  if (error instanceof ApiError) {
    const key = `invite.page.error.${error.message}` as MessageKey
    const text = t(key)
    if (text !== key) return text
  }
  return t('invite.page.error.other')
}

const tokenFromHash = (hash: string) => {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  return /^[A-Za-z0-9_-]{20,100}$/.test(raw) ? raw : null
}

const targetPath = (target: InviteTarget | null) =>
  target?.type === 'artifact' ? artifactPathFor(target.artifactKind, target.artifactId) : '/'

export function Component() {
  return (
    <InviteScreen
      hash={typeof window === 'undefined' ? '' : window.location.hash}
      // ログアウトして、同じ招待のリンクへ戻る（戻ると、登録かログインかを選ぶ画面。lib/login.ts）。
      onSwitchAccount={() => login.signOut(window.location.href)}
    />
  )
}

type Step =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'ready'; opened: InvitationOpened }
  | { kind: 'accepting'; opened: InvitationOpened }
  | { kind: 'accepted'; target: InviteTarget | null }
  | { kind: 'error'; reason: string; code?: string }

export function InviteScreen({
  hash,
  onSwitchAccount,
}: {
  hash: string
  /** 「別のアカウントでログイン」（TV-1。12/9 本番の通し試験のつまずき4）。無ければボタンを出さない。 */
  onSwitchAccount?: () => Promise<void> | void
}) {
  const token = tokenFromHash(hash)
  const [step, setStep] = useState<Step>(token ? { kind: 'loading' } : { kind: 'none' })
  const [mine, setMine] = useState<{ items: InvitationItem[]; emailVerified: boolean } | null>(null)
  const [mineBusy, setMineBusy] = useState<string | null>(null)
  const [mineProblem, setMineProblem] = useState<string | null>(null)

  const loadMine = useCallback(async () => {
    try {
      setMine(await inviteApi.mine())
    } catch {
      setMine({ items: [], emailVerified: true })
    }
  }, [])

  useEffect(() => {
    void loadMine()
    if (!token) return
    let live = true
    inviteApi.open(token).then(
      (opened) =>
        live &&
        setStep(
          opened.invitation.state === 'accepted'
            ? { kind: 'accepted', target: opened.target }
            : { kind: 'ready', opened },
        ),
      (error) => live && setStep({ kind: 'error', reason: pageReason(error), code: errorCode(error) }),
    )
    return () => {
      live = false
    }
  }, [token, loadMine])

  const accept = async () => {
    if (step.kind !== 'ready' || !token) return
    setStep({ kind: 'accepting', opened: step.opened })
    try {
      const done = await inviteApi.acceptToken(token)
      setStep({ kind: 'accepted', target: done.target })
      void loadMine()
    } catch (error) {
      setStep({ kind: 'error', reason: pageReason(error), code: errorCode(error) })
    }
  }

  const acceptMine = async (item: InvitationItem) => {
    setMineBusy(item.id)
    setMineProblem(null)
    try {
      const done = await inviteApi.acceptId(item.id)
      setStep({ kind: 'accepted', target: done.target })
      await loadMine()
    } catch (error) {
      setMineProblem(pageReason(error))
    } finally {
      setMineBusy(null)
    }
  }

  const others = (mine?.items ?? []).filter(
    (item) => !(step.kind === 'ready' || step.kind === 'accepting') || item.id !== step.opened.invitation.id,
  )
  // 上に招待を出している（受ける前・受けた後）ときは、ほかの招待が無ければ下の枠を出さない（「あなたあての招待は
  // ありません」と並べると食い違って見える。12/9 本番の通し試験のつまずき5）。
  const showMine = !(
    (step.kind === 'ready' || step.kind === 'accepting' || step.kind === 'accepted') &&
    mine !== null &&
    others.length === 0
  )
  const canSwitch = step.kind === 'error' && step.code !== undefined && SWITCH_ACCOUNT_CODES.has(step.code)
  const [switching, setSwitching] = useState(false)
  // 1d（TV-1）: 別のアカウントのとき、今どのメールで入っているかを出す（自分のメールだけ。読めなければ出さない）。
  const [myEmail, setMyEmail] = useState<string | null>(null)
  useEffect(() => {
    if (!canSwitch) return
    let live = true
    frameApi.me().then(
      (me) => live && setMyEmail(typeof me.user.email === 'string' && me.user.email !== '' ? me.user.email : null),
      () => {},
    )
    return () => {
      live = false
    }
  }, [canSwitch])
  const switchAccount = () => {
    if (!onSwitchAccount) return
    setSwitching(true)
    Promise.resolve()
      .then(onSwitchAccount)
      .catch(() => setSwitching(false))
  }

  return (
    <main
      className="flex min-h-screen items-start justify-center bg-background px-4 py-12 sm:items-center"
      data-slot="invite"
    >
      <div className="flex w-full max-w-lg flex-col gap-6">
        <section className="flex flex-col gap-6 rounded-(--radius-card) bg-card p-8 shadow-(--shadow-card)">
          <Heading key={step.kind}>
            {step.kind === 'accepted' ? t('invite.page.accepted') : t('invite.page.title')}
          </Heading>
          {step.kind === 'none' ? <p className="text-ui text-(--color-text-sub)">{t('invite.page.noToken')}</p> : null}
          {step.kind === 'loading' ? (
            <p role="status" className="text-ui text-muted-foreground">
              {t('invite.page.loading')}
            </p>
          ) : null}
          {step.kind === 'error' ? (
            <p
              role="alert"
              className="rounded-(--radius-box) bg-(--color-danger-wash) px-4 py-3 text-ui text-destructive"
            >
              {step.reason}
            </p>
          ) : null}
          {canSwitch && myEmail ? (
            <p className="text-ui text-(--color-text-sub)">{t('invite.page.signedInAs', { email: myEmail })}</p>
          ) : null}
          {step.kind === 'ready' || step.kind === 'accepting' ? (
            <Offer opened={step.opened} busy={step.kind === 'accepting'} onAccept={() => void accept()} />
          ) : null}
          {step.kind === 'accepted' ? (
            <div className="flex flex-wrap gap-3">
              <Button asChild size="big">
                <Link to={targetPath(step.target)}>
                  <Check aria-hidden="true" />
                  {step.target?.type === 'artifact' ? t('invite.page.open') : t('invite.page.toList')}
                </Link>
              </Button>
              {step.target?.type === 'artifact' ? (
                <Button asChild size="big" variant="secondary">
                  <Link to="/">{t('invite.page.toList')}</Link>
                </Button>
              ) : null}
            </div>
          ) : step.kind !== 'ready' && step.kind !== 'accepting' && step.kind !== 'loading' ? (
            <div className="flex flex-wrap gap-3">
              {canSwitch && onSwitchAccount ? (
                <Button type="button" size="big" disabled={switching} onClick={switchAccount}>
                  {t('app.signupClosed.switch')}
                </Button>
              ) : null}
              <Button asChild variant="secondary" size={canSwitch && onSwitchAccount ? 'big' : undefined}>
                <Link to="/">{t('invite.page.toList')}</Link>
              </Button>
            </div>
          ) : null}
        </section>

        {showMine ? (
          <section
            aria-labelledby="invite-mine"
            className="flex flex-col gap-3 rounded-(--radius-card) bg-card p-8 shadow-(--shadow-card)"
          >
            <h2 id="invite-mine" className="flex items-center gap-2 text-h3">
              <Inbox aria-hidden="true" className="size-5" />
              {t('invite.page.mine')}
            </h2>
            <p className="text-small text-muted-foreground">
              {mine && !mine.emailVerified ? t('invite.page.mineUnverified') : t('invite.page.mineLead')}
            </p>
            {mineProblem ? (
              <p role="alert" className="text-small text-destructive">
                {mineProblem}
              </p>
            ) : null}
            {mine === null ? null : others.length === 0 ? (
              <p className="text-ui text-(--color-text-sub)">{t('invite.page.mineEmpty')}</p>
            ) : (
              <ul className="grid grid-cols-1 gap-2">
                {others.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-3 rounded-(--radius-row) bg-muted p-3">
                    <Mail aria-hidden="true" className="size-4 flex-none text-(--color-text-sub)" />
                    <div className="grid min-w-0 flex-1 grid-cols-1">
                      <span className="text-ui font-medium">
                        {t(`invite.page.kind.${item.kind}` as MessageKey)} · {inviteRoleLabel(item.role)}
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {t('invite.page.from', { who: item.invitedBy.name?.trim() || t('invite.page.someone') })} ·{' '}
                        {t('invite.page.expires', { date: formatShortDate(item.expiresAt) })}
                      </span>
                    </div>
                    <Button type="button" disabled={mineBusy !== null} onClick={() => void acceptMine(item)}>
                      {mineBusy === item.id ? t('invite.page.accepting') : t('invite.page.accept')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
        <LanguageFooter />
      </div>
    </main>
  )
}

function Offer({ opened, busy, onAccept }: { opened: InvitationOpened; busy: boolean; onAccept: () => void }) {
  const who = opened.invitation.invitedBy.name?.trim() || t('invite.page.someone')
  const target = opened.target
  const lead =
    target?.type === 'org'
      ? t('invite.page.org', { who, name: target.name })
      : t('invite.page.artifact', { who, title: target?.title?.trim() || t('invite.page.untitled') })
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ui break-words">{lead}</p>
      <div className="flex flex-col gap-2">
        <p className="rounded-(--radius-row) bg-muted p-3 text-ui">
          {t('invite.page.role', { role: inviteRoleLabel(opened.invitation.role) })}
        </p>
        <p className="rounded-(--radius-row) bg-muted p-3 text-ui">
          {t('invite.page.expires', { date: formatShortDate(opened.invitation.expiresAt) })}
        </p>
      </div>
      <Button type="button" size="big" className="self-start" disabled={busy} onClick={onAccept}>
        {busy ? t('invite.page.accepting') : t('invite.page.accept')}
      </Button>
    </div>
  )
}

function Heading({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <h1 ref={ref} tabIndex={-1} className="font-display text-h2 break-words outline-none">
      {children}
    </h1>
  )
}
