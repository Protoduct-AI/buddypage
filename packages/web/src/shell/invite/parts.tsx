// 招待の部品（TM-2）: 作った直後のリンクの箱と、招待中の1行。共有の窓（shell/share）と、メンバーの設定が使う。
//
// 決まり:
// - リンクは、作った答えか、作り直した答えにだけ入る（D1 には印の SHA-256 しか無い）。今しか表示されないことを書く。
// - メールの様子（送る・遅れ・無い・送れない）を隠さない（SPEC v08 6.1「none でも、全部の機能が成り立つ」）。
// - セルフホスト（Access）では「Access の許可リストにも足す」と出す（6.2）。
// - 人が書いた文字（メール）は React の文字としてだけ出す。
import { Check, Copy, Mail, MoreHorizontal, X } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { type MessageKey, t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { failureReason } from '@/shell/list/api'
import { formatShortDate } from '@/shell/history/time'
import type { InvitationItem, InviteMailState, InviteRole } from './api'

/** 断られた理由を、利用者に見せる文にする（中の言葉はそのまま見せない）。 */
export function inviteReason(error: unknown): string {
  if (error instanceof ApiError) {
    const key = `invite.error.${error.message}` as MessageKey
    const text = t(key)
    if (text !== key) return text
    const shareKey = `share.error.${error.message}` as MessageKey
    const shareText = t(shareKey)
    if (shareText !== shareKey) return shareText
  }
  return failureReason(error)
}

export function inviteRoleLabel(role: InviteRole): string {
  if (role === 'member' || role === 'admin') return t(`settings.members.role.${role}` as MessageKey)
  return t(`share.role.${role}` as MessageKey)
}

/** 作った直後（作り直した直後）のリンクの箱。 */
export function InviteLinkBox({
  who,
  url,
  mail,
  accessNote,
  onClose,
}: {
  who: string
  url: string
  /** 作り直したときは無い（メールは送らない）。 */
  mail: InviteMailState | null
  accessNote: boolean
  onClose: () => void
}) {
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      className="grid grid-cols-1 gap-2 rounded-(--radius-box) bg-secondary p-4"
      data-slot="invite-link"
    >
      <div className="flex items-start justify-between gap-2">
        <p id={headingId} className="flex min-w-0 items-center gap-2 text-ui font-semibold">
          <Mail aria-hidden="true" className="size-4 flex-none" />
          <span className="min-w-0 break-words">
            {mail === null ? t('invite.relinked') : t('invite.made', { who })}
          </span>
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label={t('invite.close')}>
          <X aria-hidden="true" />
        </Button>
      </div>
      {mail ? <p className="text-small">{t(`invite.mail.${mail}` as MessageKey)}</p> : null}
      {accessNote ? <p className="text-small">{t('invite.accessNote')}</p> : null}
      <CopyField url={url} />
      <p className="text-caption text-muted-foreground">{t('invite.onlyThem')}</p>
      <p className="text-caption text-muted-foreground">{t('invite.once')}</p>
    </section>
  )
}

function CopyField({ url }: { url: string }) {
  const inputId = useId()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = () => {
    try {
      navigator.clipboard.writeText(url).then(
        () => setState('copied'),
        () => setState('failed'),
      )
    } catch {
      setState('failed')
    }
  }
  return (
    <div className="grid grid-cols-1 gap-1">
      <label htmlFor={inputId} className="text-caption text-muted-foreground">
        {t('invite.urlLabel')}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={inputId}
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
          className="h-(--size-hit-main) min-w-0 flex-1 rounded-(--radius-input) bg-(--color-bg-paper) px-3 font-mono text-caption outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
        />
        <Button type="button" size="big" onClick={copy}>
          {state === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span aria-live="polite">{state === 'copied' ? t('invite.copied') : t('invite.copy')}</span>
        </Button>
      </div>
      {state === 'failed' ? (
        <p role="alert" className="text-caption text-destructive">
          {t('invite.copyFailed')}
        </p>
      ) : null}
    </div>
  )
}

/** 招待中の1行（メールと役割と、期限。メニューで作り直す・取り消す）。 */
export function InvitationRow({
  item,
  disabled,
  relinkBlocked,
  onRelink,
  onRevoke,
}: {
  item: InvitationItem
  disabled: boolean
  /** リンクを作り直せない理由（あれば、項目を押せなくして、文を添える）。 */
  relinkBlocked?: string
  onRelink: () => void
  onRevoke: () => void
}) {
  const who = item.email ?? ''
  const role = inviteRoleLabel(item.role)
  const expired = item.state === 'expired'
  return (
    <li className="flex min-h-11 items-center gap-3" data-slot="invitation">
      <span
        aria-hidden="true"
        className="flex size-8 flex-none items-center justify-center rounded-full bg-secondary text-(--color-text-sub)"
      >
        <Mail className="size-4" />
      </span>
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
        <p className="truncate text-ui font-medium">{who}</p>
        <span className="flex flex-wrap gap-1">
          <span className="rounded-(--radius-chip) bg-secondary px-2 py-0.5 text-caption text-(--color-text-sub)">
            {t('invite.pendingTag')}
          </span>
          <span className="rounded-(--radius-chip) bg-secondary px-2 py-0.5 text-caption text-(--color-text-sub)">
            {expired ? t('invite.expiredTag') : t('invite.until', { date: formatShortDate(item.expiresAt) })}
          </span>
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <Button type="button" variant="ghost" size="sm" aria-label={t('invite.menu', { who, role })}>
            <span>{role}</span>
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52 p-1.5">
          <DropdownMenuLabel className="text-caption text-muted-foreground">
            {t('invite.menu', { who, role })}
          </DropdownMenuLabel>
          {!expired ? (
            <DropdownMenuItem onSelect={onRelink} disabled={relinkBlocked !== undefined}>
              <Copy aria-hidden="true" />
              <span className="min-w-0">
                {t('invite.relink')}
                {relinkBlocked ? <span className="block max-w-60 text-caption">{relinkBlocked}</span> : null}
              </span>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onRevoke}>
            <X aria-hidden="true" />
            {t('invite.revoke')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}
