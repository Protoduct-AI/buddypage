// 承認の画面（T1-8b。SPEC 4.1 の「承認の画面」、7.4）。見た目 C の見本（共有のメニュー U-C_10 の、白い札・行・
// 黒い主ボタン）に合わせる。同意の画面（shell/consent）と同じ枠。
//
// 決まり:
// - 出すもの: だれ（どのエージェント、だれ経由）が、どれを、どう変えるか（相手・役割・版・期限。変える前と後）、
//   元にした番号、この頼みの期限。「承認する」「断る」。
// - 期限切れと、無効（対象や中身が変わった）を出し分ける。どちらも「何も変えていない」と書く。
// - エージェントの名前・題・人の名前は、人やエージェントが書いた文字。**文字として**出す（React が無害にする）。
//   エージェントの名前は、確かめていないと書く。
// - 承認するときは、見せた中身のハッシュ（`changeHash`）を送り返す。サーバーが、見せた中身と違えば何もしない。
// - キーボードだけで使える（ふつうのボタン。読み終えたら見出しに焦点を移す）。絵だけのボタンには名前を付ける。
// - 公開リンクの URL は、承認した答えに1回だけ来る。今しか出ないと書き、コピーのボタンを付ける。
// - 相手の人は、表示名に加えて、メール（あれば）と短い ID を出す（似せた表示名への対策。直しの一覧の 40）。
// - 承認済みでも実行されなかったもの（`notCarriedOut`）は、「実行されませんでした。もう1度頼んでください」と
//   出す（直しの一覧の 38）。
// - T3a-4: ボードの書き込みは、足す・直す・消す要素の種類と文字を並べる（BoardChange.tsx）。
// - T6: 共有のプロジェクトへ移す頼みは、行き先と見える人の数、組織の外の人が居るかを出す（MoveChange.tsx）。
// - T2a-13: 本文の変更（エージェントの文書の書き込み、版の復元）は、触るブロックの前と後を文字で並べる
//   （ContentChange.tsx）。人が変わるブロックを打っている間に承認したら（409 `block_busy`）、待ちのまま、少し待って
//   もう一度、と出す。

import { Copy } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { type MessageKey, t, formatDate } from '@/i18n'
import { type ApiAnswer, type ApprovalView, type ShareRole, type VersionChoice, approvalApi } from './api'
import {
  ContentDetails,
  contentBindingKey,
  contentLeadKey,
  contentOutcomeKeys,
  contentTitleKey,
  isContentChange,
} from './ContentChange'
import { artifactKindKey } from './kinds'
import { MoveDetails, isMoveChange } from './MoveChange'

type ErrorCode = 'not_found' | 'signin' | 'unavailable' | 'maintenance' | 'rate_limited' | 'busy'

type Screen =
  | { kind: 'loading' }
  | { kind: 'error'; code: ErrorCode }
  | {
      kind: 'ready'
      view: ApprovalView
      busy: boolean
      notice: ErrorCode | null
      url: string | null
      /** 承認した時に、サーバーが返した「実行できなかった理由」（例: 型のスライドをやめた後の型の頼み。TJ-12）。 */
      cause?: string | null
    }

function errorOf(answer: ApiAnswer<unknown>): ErrorCode {
  if (answer.status === 404 || answer.status === 403) return 'not_found'
  if (answer.status === 401) return 'signin'
  if (answer.status === 429) return 'rate_limited'
  if (answer.body?.error === 'maintenance') return 'maintenance'
  return 'unavailable'
}

const formatTime = (iso: string) => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return formatDate(date, { dateStyle: 'medium', timeStyle: 'short' })
}

const roleText = (role: ShareRole) => t(`approval.role.${role}` as MessageKey)
const versionText = (version: VersionChoice) =>
  version === 'latest'
    ? t('approval.version.latest')
    : version === 'current'
      ? t('approval.version.current')
      : t('approval.version.fixed', { n: version })
const expiryText = (expiresAt: string | null) =>
  expiresAt === null ? t('approval.expires.none') : formatTime(expiresAt)

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main
      className="flex min-h-screen items-start justify-center bg-background px-4 py-12 sm:items-center"
      data-slot="approval"
    >
      <section className="flex w-full max-w-lg flex-col gap-6 rounded-(--radius-card) bg-card p-8 shadow-(--shadow-card)">
        {children}
      </section>
    </main>
  )
}

/** 読み終えたら、見出しに焦点を移す（読み上げが、新しい中身から読む）。 */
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

function Row({ label, children, slot }: { label: string; children: React.ReactNode; slot: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-(--radius-row) bg-muted p-3" data-slot={slot}>
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="text-ui break-words">{children}</dd>
    </div>
  )
}

/** 変える前と後（変わらない所は、今の値だけ）。 */
function BeforeAfter<T>({ before, after, show }: { before: T | undefined; after: T; show: (v: T) => string }) {
  if (before === undefined || before === after) return <>{show(after)}</>
  return <>{t('approval.beforeAfter', { before: show(before), after: show(after) })}</>
}

function Details({ view }: { view: ApprovalView }) {
  const change = view.change
  if (!change) return null
  if (isContentChange(change)) return <ContentDetails view={view} change={change} />
  if (isMoveChange(change)) return <MoveDetails view={view} change={change} />
  const subject = change.subject
  const who =
    subject.type === 'org'
      ? t('approval.subject.org')
      : subject.type === 'link'
        ? t('approval.subject.link')
        : [subject.name ?? t('approval.person'), subject.email].filter(Boolean).join(' · ')
  const shortId = subject.type === 'user' ? subject.shortId : null
  const before = change.kind === 'update' ? change.before : undefined
  const role = change.kind === 'add' ? change.after.role : (change.after.role ?? change.before.role)
  const version = change.kind === 'add' ? change.after.version : (change.after.version ?? change.before.version)
  const expires =
    change.kind === 'add'
      ? change.after.expiresAt
      : change.after.expiresAt === undefined
        ? change.before.expiresAt
        : change.after.expiresAt
  return (
    <section aria-labelledby="approval-details" className="flex flex-col gap-2">
      <h2 id="approval-details" className="text-small text-muted-foreground">
        {t('approval.details')} — {t(change.kind === 'add' ? 'approval.change.add' : 'approval.change.update')}
      </h2>
      <dl className="flex flex-col gap-2">
        <Row label={t('approval.target')} slot="target">
          {view.artifact.title}
          <span className="ml-2 text-small text-muted-foreground">{t(artifactKindKey(view.artifact.kind))}</span>
        </Row>
        <Row label={t('approval.subject')} slot="subject">
          {who}
          {shortId && (
            <span className="block text-small text-muted-foreground" data-slot="subject-id">
              {t('approval.subject.id', { id: shortId })}
            </span>
          )}
          {subject.type === 'link' && (
            <span className="block text-small text-muted-foreground">{t('approval.subject.linkNote')}</span>
          )}
          {subject.type === 'user' && subject.outsider && (
            <span className="block text-small text-muted-foreground">{t('approval.subject.outsider')}</span>
          )}
        </Row>
        <Row label={t('approval.role')} slot="role">
          <BeforeAfter before={before?.role} after={role} show={roleText} />
        </Row>
        <Row label={t('approval.version')} slot="version">
          <BeforeAfter<VersionChoice> before={before?.version} after={version} show={versionText} />
        </Row>
        <Row label={t('approval.expires')} slot="expires">
          <BeforeAfter<string | null> before={before?.expiresAt} after={expires} show={expiryText} />
        </Row>
      </dl>
    </section>
  )
}

function Requester({ view }: { view: ApprovalView }) {
  const agent = view.requester.agentName?.trim() || t('approval.agentUnnamed')
  const via = view.requester.via === 'api_key' ? t('approval.via.api_key') : t('approval.via.oauth')
  return (
    <div className="flex flex-col gap-1" data-slot="requester">
      <p className="text-body">
        {t('approval.from', { agent, person: view.requester.onBehalfOf ?? t('approval.person') })}
      </p>
      <p className="text-small text-muted-foreground">
        {via} · {t('approval.agentUnverified')}
      </p>
    </div>
  )
}

function Outcome({ view, url, cause }: { view: ApprovalView; url: string | null; cause?: string | null }) {
  const [copied, setCopied] = useState(false)
  const lost = view.state === 'approved' && view.notCarriedOut
  const content = isContentChange(view.change) ? contentOutcomeKeys(view.change) : null
  const move = isMoveChange(view.change)
  const title = lost
    ? t('approval.state.notCarriedOut.title')
    : view.state === 'approved'
      ? t('approval.state.approved.title')
      : view.state === 'rejected'
        ? t('approval.state.rejected.title')
        : view.state === 'expired'
          ? t('approval.state.expired.title')
          : t('approval.state.invalid.title')
  const body = lost
    ? t(content ? content.notCarriedOut : 'approval.state.notCarriedOut.body')
    : view.state === 'approved'
      ? t(content ? content.approved : move ? 'approval.state.approved.bodyMove' : 'approval.state.approved.body')
      : view.state === 'rejected'
        ? t('approval.state.rejected.body')
        : view.state === 'expired'
          ? t('approval.state.expired.body')
          : `${t(
              view.state === 'invalid' && cause === 'layout_removed'
                ? 'approval.invalid.layout_removed'
                : view.invalidReason === 'content_changed' && content
                  ? content.contentChanged
                  : view.invalidReason
                    ? (`approval.invalid.${view.invalidReason}` as MessageKey)
                    : 'approval.invalid.generic',
            )} ${t('approval.invalid.fix')}`
  return (
    <>
      <header className="flex flex-col gap-2">
        <Heading>{title}</Heading>
        <p
          className="text-body text-muted-foreground"
          data-slot="outcome"
          data-state={lost ? 'not-carried-out' : view.state}
        >
          {body}
        </p>
      </header>
      {url && (
        <div className="flex flex-col gap-2 rounded-(--radius-row) bg-muted p-3" data-slot="link">
          <span className="text-caption text-muted-foreground">{t('approval.link.title')}</span>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate text-small">{url}</code>
            <IconButton
              label={copied ? t('approval.link.copied') : t('approval.link.copy')}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(url)
                  setCopied(true)
                } catch {
                  setCopied(false)
                }
              }}
            >
              <Copy aria-hidden="true" />
            </IconButton>
          </div>
          <p className="text-small" role="note">
            {t('approval.link.once')}
          </p>
        </div>
      )}
      <Details view={view} />
    </>
  )
}

export function ApprovalScreen({ id }: { id: string }) {
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' })

  const load = useCallback(async () => {
    setScreen({ kind: 'loading' })
    const answer = await approvalApi.get(id)
    const approval = answer.body && 'approval' in answer.body ? answer.body.approval : undefined
    if (answer.status === 200 && approval)
      setScreen({ kind: 'ready', view: approval, busy: false, notice: null, url: null })
    else setScreen({ kind: 'error', code: errorOf(answer) })
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  const decide = async (decision: 'approve' | 'reject') => {
    if (screen.kind !== 'ready' || screen.busy) return
    const view = screen.view
    setScreen({ ...screen, busy: true, notice: null })
    const answer =
      decision === 'approve' ? await approvalApi.approve(id, view.changeHash) : await approvalApi.reject(id)
    const approval = answer.body && 'approval' in answer.body ? answer.body.approval : undefined
    if ((answer.status === 200 || answer.status === 409) && approval) {
      const url = answer.body && 'url' in answer.body && typeof answer.body.url === 'string' ? answer.body.url : null
      // 人が変わるブロックを今打っている（承認は待ちのまま）。
      const notice: ErrorCode | null = answer.body?.error === 'block_busy' ? 'busy' : null
      const cause =
        answer.body && 'cause' in answer.body && typeof answer.body.cause === 'string' ? answer.body.cause : null
      setScreen({ kind: 'ready', view: approval, busy: false, notice, url, cause })
      return
    }
    if (answer.status === 404 || answer.status === 401 || answer.status === 403) {
      setScreen({ kind: 'error', code: errorOf(answer) })
      return
    }
    setScreen({ kind: 'ready', view, busy: false, notice: errorOf(answer), url: null })
  }

  if (screen.kind === 'loading') {
    return (
      <Frame>
        <p className="text-body text-muted-foreground" role="status">
          {t('approval.loading')}
        </p>
      </Frame>
    )
  }
  if (screen.kind === 'error') {
    return (
      <Frame>
        <Heading>{t('approval.error.title')}</Heading>
        <p className="text-body text-muted-foreground">{t(`approval.error.${screen.code}` as MessageKey)}</p>
        {screen.code !== 'not_found' && (
          <Button variant="outline" size="lg" className="self-start" onClick={() => void load()}>
            {t('approval.error.retry')}
          </Button>
        )}
      </Frame>
    )
  }

  const { view, busy, notice, url } = screen
  const content = isContentChange(view.change) ? view.change : null
  const move = isMoveChange(view.change)
  if (view.state !== 'pending') {
    return (
      <Frame>
        <Outcome view={view} url={url} cause={screen.cause} />
      </Frame>
    )
  }
  return (
    <Frame>
      <header className="flex flex-col gap-2">
        <Heading>{t(content ? contentTitleKey(content) : move ? 'approval.title.move' : 'approval.title')}</Heading>
        <p className="text-body text-muted-foreground">{t('approval.lead')}</p>
        {content && <p className="text-body text-muted-foreground">{t(contentLeadKey(content))}</p>}
        {move && <p className="text-body text-muted-foreground">{t('approval.move.lead')}</p>}
      </header>
      <Requester view={view} />
      <Details view={view} />
      <div className="flex flex-col gap-1 text-small text-muted-foreground" data-slot="binding">
        {content ? (
          <p>{t(contentBindingKey(content))}</p>
        ) : (
          view.baseMetaRev !== null && (
            <p>{t(move ? 'approval.move.binding' : 'approval.base', { n: view.baseMetaRev })}</p>
          )
        )}
        <p>{t('approval.requestExpires', { time: formatTime(view.expiresAt) })}</p>
      </div>
      {notice && (
        <p className="rounded-(--radius-box) bg-(--color-warn-wash) p-3 text-small" role="alert">
          {t(`approval.error.${notice}` as MessageKey)}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" disabled={busy} onClick={() => void decide('reject')}>
          {t('approval.reject')}
        </Button>
        <Button size="lg" disabled={busy} aria-busy={busy} onClick={() => void decide('approve')}>
          {busy ? t('approval.working') : t('approval.approve')}
        </Button>
      </div>
    </Frame>
  )
}
