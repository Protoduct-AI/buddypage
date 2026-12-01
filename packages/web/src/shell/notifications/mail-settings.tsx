// 設定の画面の「メールの通知」（TM-3。SPEC v08 6.1「設定の画面で、種類ごとに切れる」）。
// サーバーは routes/notifications.ts の GET/PUT /api/notifications/mail。止めるリンクで止めたものも、ここに出て、戻せる。
// 見た目は「表示」の区切りと同じスイッチ（白と黒、大きな丸み。色だけで伝えず、オン・オフを文字でも出す）。
// メールの言葉は、この画面の言葉に合わせる（変えるたびに、今の言葉も送る）。
import { useState } from 'react'
import { toast } from 'sonner'
import { getLocale, t } from '@/i18n'
import { api } from '@/lib/api'
import { SettingSwitch } from '../settings/display'
import { failureText } from '../settings/api'
import { Failed, Loading, Section } from '../settings/parts'
import { useLoad } from '../settings/use-load'

export const MAIL_CATEGORIES = ['mention', 'reply', 'comment', 'approval', 'question'] as const
export type MailCategory = (typeof MAIL_CATEGORIES)[number]

export interface MailSettings {
  mail: 'on' | 'none' | 'unavailable'
  hasEmail: boolean
  locale: 'ja' | 'en'
  all: boolean
  categories: Record<MailCategory, boolean>
  undeliverable: boolean
}

export const mailSettingsApi = {
  get: () => api.get<MailSettings>('/api/notifications/mail'),
  put: (change: { all?: boolean; categories?: Partial<Record<MailCategory, boolean>>; locale?: 'ja' | 'en' }) =>
    api.put<MailSettings>('/api/notifications/mail', change),
}

const CATEGORY_LABEL = {
  mention: 'notices.mail.cat.mention',
  reply: 'notices.mail.cat.reply',
  comment: 'notices.mail.cat.comment',
  approval: 'notices.mail.cat.approval',
  question: 'notices.mail.cat.question',
} as const satisfies Record<MailCategory, Parameters<typeof t>[0]>

const CATEGORY_HELP = {
  mention: 'notices.mail.cat.mentionHelp',
  reply: 'notices.mail.cat.replyHelp',
  comment: 'notices.mail.cat.commentHelp',
  approval: 'notices.mail.cat.approvalHelp',
  question: 'notices.mail.cat.questionHelp',
} as const satisfies Record<MailCategory, Parameters<typeof t>[0]>

function Note({ children, tone = 'plain' }: { children: string; tone?: 'plain' | 'warn' }) {
  return (
    <p
      role={tone === 'warn' ? 'status' : undefined}
      className={
        tone === 'warn'
          ? 'rounded-(--radius-card) bg-(--color-list-bg) px-6 py-4 font-semibold'
          : 'rounded-(--radius-card) bg-(--color-list-bg) px-6 py-4 text-(--color-text-sub)'
      }
    >
      {children}
    </p>
  )
}

export function MailSection() {
  const { state, setState, reload } = useLoad(mailSettingsApi.get)
  const [busy, setBusy] = useState<string | null>(null)

  const change = (key: string, body: Parameters<typeof mailSettingsApi.put>[0], done: string) => {
    if (busy) return
    setBusy(key)
    mailSettingsApi.put({ ...body, locale: getLocale() }).then(
      (saved) => {
        setBusy(null)
        setState({ status: 'ready', data: saved })
        toast.success(done)
      },
      (error) => {
        setBusy(null)
        toast.error(t('settings.failed', { reason: failureText(error) }))
      },
    )
  }

  return (
    <Section id="settings-mail" title={t('notices.mail.title')} lead={t('notices.mail.lead')}>
      {state.status === 'loading' ? (
        <Loading label={t('settings.loading')} />
      ) : state.status === 'error' ? (
        <Failed text={t('notices.mail.error')} onRetry={() => reload()} />
      ) : (
        <MailSwitches settings={state.data} busy={busy} change={change} />
      )}
    </Section>
  )
}

function MailSwitches({
  settings,
  busy,
  change,
}: {
  settings: MailSettings
  busy: string | null
  change: (key: string, body: Parameters<typeof mailSettingsApi.put>[0], done: string) => void
}) {
  if (settings.mail === 'none') return <Note>{t('notices.mail.none')}</Note>
  if (settings.mail === 'unavailable') return <Note tone="warn">{t('notices.mail.unavailable')}</Note>
  if (!settings.hasEmail) return <Note>{t('notices.mail.noEmail')}</Note>
  return (
    <div className="grid gap-3">
      {settings.undeliverable ? <Note tone="warn">{t('notices.mail.undeliverable')}</Note> : null}
      <SettingSwitch
        label={t('notices.mail.all')}
        help={t('notices.mail.allHelp')}
        on={settings.all}
        busy={busy === 'all'}
        onToggle={() =>
          change('all', { all: !settings.all }, settings.all ? t('notices.mail.allOff') : t('notices.mail.allOn'))
        }
      />
      {MAIL_CATEGORIES.map((c) => (
        <SettingSwitch
          key={c}
          label={t(CATEGORY_LABEL[c])}
          help={t(CATEGORY_HELP[c])}
          on={settings.all && settings.categories[c]}
          busy={busy === c}
          disabled={!settings.all}
          onToggle={() =>
            change(
              c,
              { categories: { [c]: !settings.categories[c] } },
              settings.categories[c] ? t('notices.mail.catOff') : t('notices.mail.catOn'),
            )
          }
        />
      ))}
      <p className="px-2 text-small text-(--color-text-sub)">{t('notices.mail.privacy')}</p>
    </div>
  )
}
