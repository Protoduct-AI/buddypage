// 共有のメニュー（T1-6b。SPEC 4.1、9.1、9.2。見本 U-C_10）。上の帯の「共有」から開く。
//
// 上から: 人を足す（メールと役割）→ 人の一覧（役割・期限・外す）→ ほかに見られる人（足した人だけ／組織の全員／
// リンクを知っている人）→ 見せる版（リンクのときだけ）→ リンク。開いている間、焦点は外へ出ない（Esc で閉じて
// 「共有」に戻る）。
//
// 決まり:
// - 開けるのはオーナーだけ（共有の一覧は `share.view`＝オーナー。SPEC 9.1）。
// - **外部共有がオフのとき、「リンクを知っている人」は出さず、理由を出す**（SPEC 4.1、C11）。
// - **公開リンクの URL は、作った答えに1回だけ入る**（D1 には印のハッシュしか無い。SPEC 9.1）。作った直後に URL と
//   コピーのボタンを出し、今しか表示されないことを書く。閉じると二度と出ない（見失ったら作り直す）。
// - 「ほかに見られる人」は、選んだだけでは変えない。「この設定にする」で決める（矢印で選び直す途中で、
//   公開リンクを作ったり組織に広げたりしないため。見本との違いとして報告に書く）。
// - 人の名前は表示名だけ。無ければ「利用者」。メールは、API が持ち主向けに返したときだけ出す（SPEC 6.1 の例外）。
// - 人が書いた文字（名前、メール、題）は React の文字としてだけ出す。
// - **メールで人を足すと、いつも招待を作る**（TM-2。SPEC v08 6.2）。相手が利用者か・メンバーかを、サーバーは調べず、答えも
//   いつも同じ（いる・いないが分からない）。受けるまでは、一覧に「招待中（メール）」とメールだけで出る（X4）。作った直後に、
//   リンクの箱（メールの様子と、コピーのボタン）を出す。メールの無い配置では、リンクをコピーして渡す。
import type { ShareRole } from '@app/shared'
import { SHARE_ROLES } from '@app/shared'
import { Building2, Check, ChevronDown, Copy, Globe, Link2, UserPlus, Users, X } from 'lucide-react'
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { NameNudge } from '@/components/display-name'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { failureReason } from '@/shell/list/api'
import type { ArtifactInfo, MeUser } from '@/shell/topbar/api'
import { FaceIcon } from '@/shell/topbar/parts'
import { formatShortDate, formatWhen } from '@/shell/history/time'
import { type InvitationItem, type InvitationMade, inviteApi } from '@/shell/invite/api'
import { InvitationRow, InviteLinkBox, inviteReason } from '@/shell/invite/parts'
import {
  type ShareItem,
  type HoldNotice,
  type ShareList,
  shareApi,
  type SubjectInput,
  type VersionChoice,
  type VersionSummary,
} from './api'
import { settleRoom } from '@/lib/room-settle'

type Audience = 'people' | 'org' | 'link'
type Expiry = 'none' | '1d' | '7d' | '30d'
const EXPIRY_DAYS: Record<Exclude<Expiry, 'none'>, number> = { '1d': 1, '7d': 7, '30d': 30 }

const roleLabel = (role: ShareRole) => t(`share.role.${role}` as MessageKey)

/** 断られた理由を、利用者に見せる文にする（中の言葉はそのまま見せない）。 */
export function shareReason(error: unknown): string {
  if (error instanceof ApiError) {
    const key = `share.error.${error.message}` as MessageKey
    const text = t(key)
    if (text !== key) return text
  }
  return failureReason(error)
}

function expiryAt(choice: Exclude<Expiry, 'none'>, now = Date.now()): string {
  return new Date(now + EXPIRY_DAYS[choice] * 86_400_000).toISOString()
}

/** 人の名前（表示名だけ。無ければ「利用者」）。 */
const personName = (subject: Extract<ShareItem['subject'], { type: 'user' }>) =>
  subject.name?.trim() || t('share.someone')

export interface SharePanelProps {
  /** 見出しの ID（窓の名前に使う）。 */
  headingId: string
  artifact: ArtifactInfo
  me: MeUser | null
  onClose: () => void
  /** 共有を変えた（`meta_rev` が進んだ）。外枠が、開いているものを読み直す。 */
  onChanged: () => void
}

export function SharePanel({ headingId, artifact, me, onClose, onChanged }: SharePanelProps) {
  const [list, setList] = useState<ShareList | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [newLink, setNewLink] = useState<{ url: string; shareId: string } | null>(null)
  const [choice, setChoice] = useState<Audience | null>(null)
  const [invites, setInvites] = useState<InvitationItem[]>([])
  const [inviteBox, setInviteBox] = useState<{
    who: string
    url: string
    mail: InvitationMade['mail'] | null
    accessNote: boolean
  } | null>(null)
  const [accessNote, setAccessNote] = useState(false)
  const seq = useRef(0)
  const inviteSeq = useRef(0)

  const refreshInvites = useCallback(async () => {
    const mine = ++inviteSeq.current
    try {
      const next = await inviteApi.listForArtifact(artifact.id)
      if (mine !== inviteSeq.current) return
      setInvites(next.items)
      setAccessNote(next.accessNote)
    } catch {
      /* 招待の一覧が読めなくても、共有の窓は使える（足す・取り消すの答えで直る） */
    }
  }, [artifact.id])

  const refresh = useCallback(async () => {
    const mine = ++seq.current
    try {
      const next = await shareApi.list(artifact.id)
      if (mine !== seq.current) return
      setList(next)
      setLoadState('ready')
    } catch {
      if (mine === seq.current) setLoadState((prev) => (prev === 'ready' ? prev : 'error'))
    }
  }, [artifact.id])

  useEffect(() => {
    void refresh()
    void refreshInvites()
  }, [refresh, refreshInvites])

  /** 招待を作る・作り直す・取り消す。失敗したら理由を出す。どの場合も、招待の一覧を読み直す。 */
  const runInvite = async (change: () => Promise<unknown>, done?: string) => {
    if (busy) return false
    setBusy(true)
    setProblem(null)
    try {
      await change()
      if (done) setNotice(done)
      return true
    } catch (error) {
      setProblem(t('invite.failed', { reason: inviteReason(error) }))
      return false
    } finally {
      await refreshInvites()
      setBusy(false)
    }
  }

  /** 変える。失敗したら理由を出して読み直す（前の値に戻る）。成功したら知らせて読み直す。 */
  const run = async (change: (metaRev: number) => Promise<unknown>, done?: string) => {
    if (!list || busy) return false
    setBusy(true)
    setProblem(null)
    try {
      await change(list.metaRev)
      if (done) setNotice(done)
      onChanged()
      return true
    } catch (error) {
      setProblem(t('share.failed', { reason: shareReason(error) }))
      return false
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const items = list?.items ?? []
  const people = items.filter(
    (item): item is ShareItem & { subject: { type: 'user' } } => item.subject.type === 'user',
  ) as Array<ShareItem & { subject: Extract<ShareItem['subject'], { type: 'user' }> }>
  const org = items.find((item) => item.subject.type === 'org') ?? null
  const links = items.filter((item) => item.subject.type === 'link')
  const link = links.length > 0 ? links[links.length - 1] : null
  const external = list?.externalSharingEnabled ?? true
  // 運営の止め（TK-4）: アーティファクトの止めか、見せている公開リンクの止め。
  const heldNotice = list?.hold ?? (link?.pausedBy === 'ops' ? (link.linkHold ?? null) : null)
  const current: Audience = external && link ? 'link' : org ? 'org' : 'people'
  const pending = choice ?? current

  const applyAudience = async () => {
    const target = pending
    setChoice(null)
    if (target === current) return
    const whoKey: MessageKey =
      target === 'link' ? 'share.audience.link' : target === 'org' ? 'share.audience.org' : 'share.audience.people'
    await run(
      async (metaRev) => {
        let rev = metaRev
        if (target === 'link') {
          const made = await shareApi.add(artifact.id, rev, { type: 'link' }, { role: 'viewer', version: 'latest' })
          if (made.url) setNewLink({ url: made.url, shareId: made.share.id })
          return
        }
        if (target === 'org' && !org) {
          rev = (await shareApi.add(artifact.id, rev, { type: 'org' }, { role: 'viewer' })).metaRev
        }
        if (target === 'people' && org) rev = (await shareApi.remove(org.id, rev)).metaRev
        for (const item of links) rev = (await shareApi.remove(item.id, rev)).metaRev
        setNewLink(null)
      },
      t('share.audience.changed', { who: t(whoKey) }),
    )
  }

  const remakeLink = async () => {
    if (!link) return
    await run(async (metaRev) => {
      const made = await shareApi.add(artifact.id, metaRev, { type: 'link' } satisfies SubjectInput, {
        role: 'viewer',
        version: link.version,
        expiresAt: link.expiresAt,
      })
      if (made.url) setNewLink({ url: made.url, shareId: made.share.id })
      await shareApi.remove(link.id, made.metaRev)
    }, t('share.link.remade'))
  }

  return (
    <div className="-m-1 grid max-h-[80vh] grid-cols-1 gap-4 overflow-y-auto p-1" aria-busy={busy}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-h3">
          {t('share.title')}
        </h2>
        <IconButton label={t('share.close')} onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>

      <AddPerson
        disabled={busy || loadState !== 'ready'}
        waiting={loadState === 'loading' ? 'loading' : loadState === 'error' ? 'error' : busy ? 'busy' : null}
        onAdd={(email, role) =>
          runInvite(
            async () => {
              const made = await inviteApi.inviteToArtifact(artifact.id, email, role)
              setInviteBox({ who: email, url: made.url, mail: made.mail, accessNote: made.accessNote })
            },
            t('invite.made', { who: email }),
          )
        }
      />

      <NameNudge />

      {inviteBox ? (
        <InviteLinkBox
          who={inviteBox.who}
          url={inviteBox.url}
          mail={inviteBox.mail}
          accessNote={inviteBox.accessNote}
          onClose={() => setInviteBox(null)}
        />
      ) : null}

      {heldNotice ? <HoldBox hold={heldNotice} /> : null}

      {problem ? (
        <p
          role="alert"
          className="rounded-(--radius-box) bg-(--color-danger-wash) px-3 py-2 text-small text-destructive"
        >
          {problem}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {notice}
      </p>

      {loadState === 'loading' ? (
        <p role="status" className="text-small text-muted-foreground">
          {t('share.loading')}
        </p>
      ) : loadState === 'error' ? (
        <div className="grid grid-cols-1 gap-2">
          <p role="alert" className="text-small">
            {t('share.loadFailed')}
          </p>
          <Button variant="secondary" size="sm" className="justify-self-start" onClick={() => void refresh()}>
            {t('frame.retry')}
          </Button>
        </div>
      ) : (
        <>
          <ul aria-label={t('share.title')} className="grid grid-cols-1 gap-1">
            <li className="flex min-h-11 items-center gap-3">
              <FaceIcon id={artifact.owner.id} name={artifact.owner.name ?? me?.name ?? null} kind="person" />
              <div className="min-w-0">
                <p className="truncate text-ui font-medium">
                  {me && me.id === artifact.owner.id
                    ? t('share.you')
                    : artifact.owner.name?.trim() || t('share.someone')}
                </p>
                <p className="text-caption text-muted-foreground">{t('share.owner')}</p>
              </div>
            </li>
            {people.map((item) => (
              <PersonRow
                key={item.id}
                item={item}
                disabled={busy}
                onRole={(role) => run((metaRev) => shareApi.change(item.id, metaRev, { role }))}
                onExpiry={(expiry) =>
                  run((metaRev) =>
                    shareApi.change(item.id, metaRev, { expiresAt: expiry === 'none' ? null : expiryAt(expiry) }),
                  )
                }
                onRemove={() =>
                  run(
                    (metaRev) => shareApi.remove(item.id, metaRev),
                    t('share.removed', { who: personName(item.subject) }),
                  )
                }
              />
            ))}
            {invites.map((item) => (
              <InvitationRow
                key={item.id}
                item={item}
                disabled={busy}
                onRelink={() =>
                  void runInvite(async () => {
                    const made = await inviteApi.relink(item.id)
                    setInviteBox({ who: item.email ?? '', url: made.url, mail: null, accessNote })
                  }, t('invite.relinked'))
                }
                onRevoke={() =>
                  void runInvite(
                    async () => {
                      await inviteApi.revoke(item.id)
                      setInviteBox(null)
                    },
                    t('invite.revoked', { who: item.email ?? '' }),
                  )
                }
              />
            ))}
          </ul>

          <fieldset className="grid min-w-0 grid-cols-1 gap-1" disabled={busy}>
            <legend className="mb-2 text-small text-muted-foreground">{t('share.audience')}</legend>
            <AudienceOption
              value="people"
              checked={pending === 'people'}
              onPick={setChoice}
              icon={<Users aria-hidden="true" />}
              label={t('share.audience.people')}
              desc={t('share.audience.people.desc')}
            />
            <AudienceOption
              value="org"
              checked={pending === 'org'}
              onPick={setChoice}
              icon={<Building2 aria-hidden="true" />}
              label={t('share.audience.org')}
              desc={t('share.audience.org.desc')}
              extra={
                org && pending === 'org' ? (
                  <RoleMenu
                    who={t('share.audience.org')}
                    role={org.role}
                    disabled={busy}
                    onRole={(role) => run((metaRev) => shareApi.change(org.id, metaRev, { role }))}
                  />
                ) : null
              }
            />
            {external ? (
              <AudienceOption
                value="link"
                checked={pending === 'link'}
                onPick={setChoice}
                icon={<Globe aria-hidden="true" />}
                label={t('share.audience.link')}
                desc={t('share.audience.link.desc')}
              />
            ) : (
              <p className="flex gap-2 rounded-(--radius-box) bg-secondary px-3 py-2 text-small text-(--color-text-sub)">
                <Globe aria-hidden="true" className="mt-0.5 size-4 flex-none" />
                <span>{t(links.length > 0 ? 'share.externalOffPaused' : 'share.externalOff')}</span>
              </p>
            )}
            {pending !== current ? (
              <Button className="mt-2 justify-self-start" onClick={() => void applyAudience()} disabled={busy}>
                {t('share.audience.apply')}
              </Button>
            ) : null}
          </fieldset>

          {newLink ? <NewLinkBox url={newLink.url} /> : null}

          {external && link ? (
            <LinkSettings
              artifactId={artifact.id}
              link={link}
              showRemake={!newLink}
              disabled={busy}
              onVersion={(version) =>
                // TY-1 の S4: 「今」に替えると、今の中身を写す。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
                run(async (metaRev) => {
                  await settleRoom(artifact.id)
                  return shareApi.change(link.id, metaRev, { version })
                })
              }
              onExpiry={(expiry) =>
                run((metaRev) =>
                  shareApi.change(link.id, metaRev, { expiresAt: expiry === 'none' ? null : expiryAt(expiry) }),
                )
              }
              onRemake={() => void remakeLink()}
            />
          ) : null}

          <CopyRow label={t('share.docLink')} url={artifact.url} buttonText={t('share.copy')} primary />
        </>
      )}
    </div>
  )
}

/** 人を足せない間の理由。 */
type Waiting = 'loading' | 'error' | 'busy'
const WAITING_TEXT: Record<Waiting, MessageKey> = {
  loading: 'share.addWait.loading',
  error: 'share.addWait.error',
  busy: 'share.addWait.busy',
}

/**
 * 人を足す欄（メールと役割）。開いたときの焦点はここ（設計書 4.3）。
 * 共有の一覧を読み込み中など、足せない間に Enter を押したら、理由を欄の下に出す（付録B の A42。前は何も起きず、
 * キーボードの人が気づけなかった）。読み終えても自動では送らない（送る前に、もう一度 Enter で決めてもらう）。
 */
function AddPerson({
  disabled,
  waiting,
  onAdd,
}: {
  disabled: boolean
  waiting: Waiting | null
  onAdd: (email: string, role: ShareRole) => Promise<boolean>
}) {
  const inputId = useId()
  const hintId = useId()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<ShareRole>('editor')
  const [hint, setHint] = useState<Waiting | null>(null)
  // 足せるようになったら、理由を消す。
  useEffect(() => {
    if (waiting === null) setHint(null)
  }, [waiting])
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = email.trim()
    if (!value) return
    if (await onAdd(value, role)) setEmail('')
  }
  // 「足す」が使えない間は、ブラウザーは Enter で送らない（暗黙の送信が止まる）。そのときに理由を出す。
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || !disabled || waiting === null) return
    event.preventDefault()
    if (email.trim() !== '') setHint(waiting)
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid grid-cols-1 gap-2">
      {/* 狭い画面や長い言葉（SPEC_i18n_v01 の V3）で、メールの欄が潰れるなら、「足す」を次の行へ送る。 */}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          {t('share.addLabel')}
        </label>
        <div className="flex h-(--size-hit-main) min-w-48 flex-1 items-center gap-2 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)">
          <UserPlus aria-hidden="true" className="size-4 flex-none text-(--color-text-sub)" />
          <input
            id={inputId}
            type="email"
            autoComplete="off"
            data-autofocus
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            onKeyDown={onKeyDown}
            aria-describedby={hint ? hintId : undefined}
            placeholder={t('share.addPlaceholder')}
            className="h-full min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground"
          />
          <RoleMenu who={t('share.newPerson')} role={role} onRole={setRole} disabled={disabled} compact />
        </div>
        <Button type="submit" size="big" disabled={disabled || email.trim() === ''}>
          {t('share.add')}
        </Button>
      </div>
      <p id={hintId} role="status" className={hint ? 'text-small text-muted-foreground' : 'sr-only'}>
        {hint ? t(WAITING_TEXT[hint]) : ''}
      </p>
    </form>
  )
}

/** 役割の選び（▾ のメニュー。↑↓ で動き、Enter で決める）。 */
function RoleMenu({
  who,
  role,
  onRole,
  disabled,
  compact,
  children,
}: {
  who: string
  role: ShareRole
  onRole: (role: ShareRole) => void
  disabled?: boolean
  compact?: boolean
  children?: React.ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant={compact ? 'quiet' : 'ghost'}
          size="sm"
          aria-label={t('share.roleOf', { who, role: roleLabel(role) })}
          title={t('share.roleOf', { who, role: roleLabel(role) })}
          className="flex-none"
        >
          <span>{roleLabel(role)}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52 p-1.5">
        <DropdownMenuLabel className="text-caption text-muted-foreground">
          {t('share.roleMenu', { who })}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={role} onValueChange={(value) => onRole(value as ShareRole)}>
          {SHARE_ROLES.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {roleLabel(value)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ExpiryItems({ expiresAt, onExpiry }: { expiresAt: string | null; onExpiry: (expiry: Expiry) => void }) {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-caption text-muted-foreground">{t('share.expiry')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={expiresAt === null ? 'none' : ''}
        onValueChange={(value) => onExpiry(value as Expiry)}
      >
        {(['none', '1d', '7d', '30d'] as const).map((value) => (
          <DropdownMenuRadioItem key={value} value={value}>
            {t(`share.expiry.${value}` as MessageKey)}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  )
}

/** 申し立ての宛先として出してよい形か（サーバーが整えた値でも、画面でもう一度見る）。 */
const safeAppeal = (href: unknown): string | null =>
  typeof href === 'string' && /^(https:\/\/|mailto:)[^\s<>"'`]+$/.test(href) ? href : null

const HOLD_REASONS = [
  'spam',
  'phishing',
  'malware',
  'sexual',
  'violence',
  'harassment',
  'illegal',
  'copyright',
  'other',
] as const

/** 運営の止めの知らせ（TK-4。止められた人＝持ち主に、理由と申し立ての宛先を出す。SPEC 7.4）。 */
export function HoldBox({ hold }: { hold: HoldNotice }) {
  const reason = (HOLD_REASONS as readonly string[]).includes(hold.reason)
    ? t(`moderation.reason.${hold.reason as (typeof HOLD_REASONS)[number]}`)
    : t('moderation.reason.other')
  const appeal = safeAppeal(hold.appeal)
  return (
    <div
      role="note"
      data-slot="share-hold"
      className="grid gap-1 rounded-(--radius-box) bg-(--color-danger-wash) px-4 py-3 text-small text-(--color-text)"
    >
      <p>{t('moderation.sharingHeld', { reason })}</p>
      {appeal ? (
        <a
          href={appeal}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="justify-self-start font-semibold underline underline-offset-2 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
        >
          {t('moderation.appeal')}
        </a>
      ) : (
        <p>{t('moderation.appealSupport')}</p>
      )}
    </div>
  )
}

/** 状態の札（期限切れ・止まっている・組織の外・外された）。色だけでなく文字で出す。 */
function StateTags({ item }: { item: ShareItem }) {
  const tags: string[] = []
  if (item.subject.type === 'user' && item.subject.guest) tags.push(t('share.guest'))
  if (item.subject.type === 'user' && item.subject.removed) tags.push(t('share.removedPerson'))
  if (item.state === 'expired') tags.push(t('share.state.expired'))
  if (item.state === 'paused') tags.push(t(item.pausedBy === 'plan' ? 'share.state.pausedPlan' : 'share.state.paused'))
  if (item.expiresAt && item.state !== 'expired') tags.push(t('share.until', { date: formatShortDate(item.expiresAt) }))
  if (tags.length === 0) return null
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <span
          key={tag}
          className="rounded-(--radius-chip) bg-secondary px-2 py-0.5 text-caption text-(--color-text-sub)"
        >
          {tag}
        </span>
      ))}
    </span>
  )
}

function PersonRow({
  item,
  disabled,
  onRole,
  onExpiry,
  onRemove,
}: {
  item: ShareItem & { subject: Extract<ShareItem['subject'], { type: 'user' }> }
  disabled: boolean
  onRole: (role: ShareRole) => void
  onExpiry: (expiry: Expiry) => void
  onRemove: () => void
}) {
  const name = personName(item.subject)
  return (
    <li className="flex min-h-11 items-center gap-3">
      <FaceIcon id={item.subject.userId} name={item.subject.name} kind="person" />
      <div className="grid grid-cols-1 min-w-0 flex-1 gap-0.5">
        <p className="truncate text-ui font-medium">{name}</p>
        {item.subject.email ? (
          <p className="truncate text-caption text-muted-foreground">{item.subject.email}</p>
        ) : null}
        <StateTags item={item} />
      </div>
      <RoleMenu who={name} role={item.role} onRole={onRole} disabled={disabled}>
        <ExpiryItems expiresAt={item.expiresAt} onExpiry={onExpiry} />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onRemove}>
          <X aria-hidden="true" />
          {t('share.remove')}
        </DropdownMenuItem>
      </RoleMenu>
    </li>
  )
}

function AudienceOption({
  value,
  checked,
  onPick,
  icon,
  label,
  desc,
  extra,
}: {
  value: Audience
  checked: boolean
  onPick: (value: Audience) => void
  icon: React.ReactNode
  label: string
  desc: string
  extra?: React.ReactNode
}) {
  const descId = useId()
  return (
    <div className="flex items-center gap-2">
      <label className="flex min-h-12 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-(--radius-item) px-2 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)">
        <input
          type="radio"
          name="share-audience"
          value={value}
          checked={checked}
          aria-describedby={descId}
          onChange={() => onPick(value)}
          className="size-5 flex-none accent-(--color-on) outline-none"
        />
        <span className="flex-none text-(--color-text-sub) [&_svg]:size-4.5">{icon}</span>
        <span className="grid grid-cols-1 min-w-0">
          <span className="text-ui font-medium">{label}</span>
          <span id={descId} className="text-caption text-muted-foreground">
            {desc}
          </span>
        </span>
      </label>
      {extra}
    </div>
  )
}

/** 公開リンクを作った直後だけ出す箱（URL は今しか表示されない）。 */
function NewLinkBox({ url }: { url: string }) {
  return (
    <section
      aria-label={t('share.link.new')}
      className="grid grid-cols-1 gap-2 rounded-(--radius-box) bg-secondary p-3"
    >
      <p className="flex items-center gap-2 text-ui font-semibold">
        <Link2 aria-hidden="true" className="size-4" />
        {t('share.link.new')}
      </p>
      <p className="text-small">{t('share.link.once')}</p>
      <CopyRow label={t('share.link.urlLabel')} url={url} buttonText={t('share.link.copyPublic')} primary />
    </section>
  )
}

function LinkSettings({
  artifactId,
  link,
  showRemake,
  disabled,
  onVersion,
  onExpiry,
  onRemake,
}: {
  artifactId: string
  link: ShareItem
  showRemake: boolean
  disabled: boolean
  onVersion: (version: VersionChoice) => void
  onExpiry: (expiry: Expiry) => void
  onRemake: () => void
}) {
  const [versions, setVersions] = useState<VersionSummary[] | null>(null)
  const [picking, setPicking] = useState(link.version !== 'latest')
  const labelId = useId()

  useEffect(() => {
    if (!picking || versions !== null) return
    let live = true
    shareApi.versions(artifactId).then(
      (page) => live && setVersions(page.items),
      () => live && setVersions([]),
    )
    return () => {
      live = false
    }
  }, [picking, versions, artifactId])

  const pinned = link.version === 'latest' ? null : link.version
  return (
    <section aria-labelledby={labelId} className="grid grid-cols-1 gap-2">
      <h3 id={labelId} className="text-small text-muted-foreground">
        {t('share.version')}
      </h3>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-(--radius-btn) bg-secondary p-1">
          <Button
            type="button"
            size="sm"
            variant={picking ? 'ghost' : 'default'}
            aria-pressed={!picking}
            disabled={disabled}
            onClick={() => {
              setPicking(false)
              if (link.version !== 'latest') onVersion('latest')
            }}
          >
            {t('share.version.latest')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={picking ? 'default' : 'ghost'}
            aria-pressed={picking}
            disabled={disabled}
            onClick={() => setPicking(true)}
          >
            {t('share.version.pick')}
          </Button>
        </div>
        <span className="text-caption text-muted-foreground">
          {pinned === null ? t('share.version.showingLatest') : t('share.version.showing', { no: pinned })}
        </span>
      </div>
      {picking ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <Button
              type="button"
              variant="secondary"
              className="justify-self-start"
              aria-label={t('share.version.pickLabel')}
            >
              {pinned === null ? t('share.version.pickLabel') : t('share.version.showing', { no: pinned })}
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 min-w-64 overflow-y-auto p-1.5">
            <DropdownMenuLabel className="text-caption text-muted-foreground">
              {t('share.version.pickLabel')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={pinned === null ? '' : String(pinned)}
              onValueChange={(value) => onVersion(value === 'current' ? 'current' : Number(value))}
            >
              <DropdownMenuRadioItem value="current">{t('share.version.current')}</DropdownMenuRadioItem>
              {(versions ?? []).map((version) => (
                <DropdownMenuRadioItem key={version.versionNo} value={String(version.versionNo)}>
                  {t('share.version.item', { no: version.versionNo, when: formatWhen(version.createdAt) })}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {versions !== null && versions.length === 0 ? (
              <p className="px-2 py-1.5 text-caption text-muted-foreground">{t('share.version.none')}</p>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <StateTags item={link} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`${t('share.audience.link')}: ${t('share.expiry')}`}
            >
              {t('share.expiry')}
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-48 p-1.5">
            <ExpiryItems expiresAt={link.expiresAt} onExpiry={onExpiry} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {showRemake && link.subject.type === 'link' && link.subject.copyable ? <CopyLater shareId={link.id} /> : null}
      {showRemake ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-caption text-muted-foreground">
            {t(
              link.subject.type === 'link' && link.subject.copyable ? 'share.link.existsCopyable' : 'share.link.exists',
            )}
          </p>
          <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={onRemake}>
            {t('share.link.remake')}
          </Button>
        </div>
      ) : null}
    </section>
  )
}

/**
 * 公開リンクの URL を、後からコピーする（T2b-8。この窓は持ち主だけが開ける）。押すとサーバーから読み、クリップボードに
 * 入れ、URL の欄も出す（クリップボードに入れられないブラウザーでも、欄から写せる）。URL は窓を閉じると消える。
 */
function CopyLater({ shareId }: { shareId: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'failed'>('idle')
  const [problem, setProblem] = useState<string | null>(null)
  const read = async () => {
    setState('busy')
    setProblem(null)
    try {
      const { url: next } = await shareApi.linkUrl(shareId)
      setUrl(next)
      try {
        await navigator.clipboard.writeText(next)
        setState('copied')
      } catch {
        setState('failed')
      }
    } catch (error) {
      setState('idle')
      setProblem(t('share.failed', { reason: shareReason(error) }))
    }
  }
  if (url !== null) {
    return (
      <div className="grid grid-cols-1 gap-1">
        <CopyRow label={t('share.link.urlLabel')} url={url} buttonText={t('share.link.copyPublic')} />
        <p role="status" className="text-caption text-muted-foreground">
          {state === 'copied' ? t('share.link.copiedLater') : t('share.link.copyByHand')}
        </p>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-1 gap-1">
      <Button
        type="button"
        variant="secondary"
        className="justify-self-start"
        disabled={state === 'busy'}
        onClick={() => void read()}
      >
        <Copy aria-hidden="true" />
        {t('share.link.copyLater')}
      </Button>
      {problem ? (
        <p role="alert" className="text-caption text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  )
}

/** URL の欄とコピーのボタン。押すと「コピーしました」に変わる（読み上げにも伝える）。 */
function CopyRow({
  label,
  url,
  buttonText,
  primary,
}: {
  label: string
  url: string
  buttonText: string
  primary?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  const inputId = useId()
  const copy = () => {
    const fail = () => setFailed(true)
    try {
      navigator.clipboard.writeText(url).then(() => {
        setCopied(true)
        setFailed(false)
      }, fail)
    } catch {
      fail()
    }
  }
  return (
    <div className="grid grid-cols-1 gap-1">
      <label htmlFor={inputId} className="text-caption text-muted-foreground">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={inputId}
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
          className="h-(--size-hit-main) min-w-0 flex-1 rounded-(--radius-input) bg-secondary px-3 font-mono text-caption outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
        />
        <Button type="button" size="big" variant={primary ? 'default' : 'secondary'} onClick={copy}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span aria-live="polite">{copied ? t('share.copied') : buttonText}</span>
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-caption text-destructive">
          {t('toast.copyFailed', { url: '' })}
        </p>
      ) : null}
    </div>
  )
}

/**
 * 上の帯の「共有」（黒い主なボタン）と、その下に出る共有の窓。開いている間は焦点を窓の中に閉じ込め
 * （modal）、Esc で閉じて「共有」に戻る。開いたときの焦点は「人を足す」の欄。
 */
export function ShareButton({
  artifact,
  me,
  onChanged,
}: {
  artifact: ArtifactInfo
  me: MeUser | null
  onChanged: () => void
}) {
  const [open, setOpen] = useState(false)
  const headingId = useId()
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button size="big" aria-label={t('frame.share')} title={t('frame.share')} className="max-sm:px-3">
          <UserPlus aria-hidden="true" />
          <span className="max-sm:sr-only">{t('frame.share')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-labelledby={headingId}
        className="w-md max-w-[calc(100vw-2rem)] rounded-(--radius-float) p-5"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const target = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-autofocus]')
          target?.focus()
        }}
      >
        <SharePanel
          headingId={headingId}
          artifact={artifact}
          me={me}
          onClose={() => setOpen(false)}
          onChanged={onChanged}
        />
      </PopoverContent>
    </Popover>
  )
}
