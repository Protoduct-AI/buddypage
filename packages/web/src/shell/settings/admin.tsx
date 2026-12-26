// 組織の決まり（TC-3。管理者の設定）: 公開リンク・ページ・エージェントのオンオフ、組織に人を招ける人、招ける相手の
// ドメイン、通報の宛先。外部共有の面（members.tsx の SharingRow）も、ここの「共有」の小見出しに入れる（R1）。
//
// - 小見出しは3つ（R1。SPEC_oss_release_v01 4.1）: 共有（外部共有、公開リンク、ページ）、エージェント（API キーと MCP）、
//   招待と通報（招ける人、相手のメールのドメイン、通報の宛先）。「共有」の小見出しは、古いリンク `#settings-org` の行き先。
// - 管理者にはスイッチと入力。メンバーには、今の値を文字で出す（変えられないと書く）。ゲストには出さない（OrgSection が出さない）。
// - 変えるとすぐに保存する（スイッチ・選択）。ドメインと通報の宛先は「保存」で送る。
// - 本当の判定と検めはサーバー（ここで権限を決めない）。断られたら、値を戻して理由を出す。
// - 色だけで伝えない: オン・オフを文字でも出す。スイッチは role="switch"（members.tsx と同じ作り）。
import type { InvitePolicy, OrgSettings } from '@app/shared'
import { type FormEvent, type ReactNode, useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { type MessageKey, t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type OrgInfo, type OrgSettingsView, failureText, settingsApi } from './api'
import { Chip, Section } from './parts'

type Saver = (patch: Partial<OrgSettings>) => Promise<boolean>

/** 組織の決まりの区切り。 */
export function AdminSection({
  info,
  onChanged,
  sharing = null,
}: {
  info: OrgInfo
  onChanged: (next: Pick<OrgInfo, 'org' | 'settings'>) => void
  /** 外部共有の面（「共有」の小見出しの頭に置く）。 */
  sharing?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const settings = info.settings
  const save: Saver = async (patch) => {
    if (busy) return false
    setBusy(true)
    try {
      const res = await settingsApi.updateSettings(info.org.id, patch)
      onChanged({ org: res.org, settings: res.settings })
      toast.success(t('admin.saved'))
      return true
    } catch (error) {
      toast.error(t('settings.failed', { reason: failureText(error) }))
      return false
    } finally {
      setBusy(false)
    }
  }
  const manage = info.canManage
  const switchRow = (key: 'publicLinks' | 'pages' | 'agents') => (
    <SwitchRow
      key={key}
      label={t(`admin.${key}` as MessageKey)}
      help={t(`admin.${key}Help` as MessageKey)}
      on={settings[key]}
      manage={manage}
      busy={busy}
      onToggle={() => void save({ [key]: !settings[key] })}
    />
  )
  return (
    <Section id="settings-admin" title={t('admin.title')} lead={t('admin.lead')}>
      {manage ? null : <p className="mb-3 text-small text-(--color-text-sub)">{t('admin.readOnly')}</p>}
      <Group id="settings-org" title={t('settings.rules.group.sharing')}>
        {sharing}
        {(['publicLinks', 'pages'] as const).map((key) => switchRow(key))}
      </Group>
      <Group id="settings-rules-agents" title={t('settings.rules.group.agents')}>
        {switchRow('agents')}
      </Group>
      <Group id="settings-rules-invite" title={t('settings.rules.group.invite')}>
        <InvitePolicyRow value={settings.invitePolicy} manage={manage} busy={busy} save={save} />
        <DomainsRow settings={settings} manage={manage} busy={busy} save={save} />
        <ReportRow value={settings.reportContact} manage={manage} busy={busy} save={save} />
      </Group>
    </Section>
  )
}

/** 小見出しと、その下の決まりの面の並び。 */
function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="mb-8 grid grid-cols-1 gap-3 last:mb-0">
      <h3 id={`${id}-title`} className="text-ui font-semibold text-(--color-text-sub)">
        {title}
      </h3>
      {children}
    </section>
  )
}

/** 1つの決まりの面（大きな丸み、線なし）。 */
function Row({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-4 rounded-(--radius-card) bg-(--color-list-bg) px-6 py-5',
        className,
      )}
    >
      {children}
    </div>
  )
}

function SwitchRow({
  label,
  help,
  on,
  manage,
  busy,
  onToggle,
}: {
  label: string
  help: string
  on: boolean
  manage: boolean
  busy: boolean
  onToggle: () => void
}) {
  const ids = useId()
  const words = on ? t('admin.on') : t('admin.off')
  return (
    <Row>
      <div className="min-w-0 max-w-180">
        <h3 id={`${ids}-label`} className="mb-1 font-semibold">
          {label}
        </h3>
        <p id={`${ids}-help`} className="text-small text-(--color-text-sub)">
          {help}
        </p>
      </div>
      {manage ? (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${ids}-label`}
          aria-describedby={`${ids}-help`}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={onToggle}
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
          <span className="font-semibold">{words}</span>
        </button>
      ) : (
        <Chip tone={on ? 'ok' : 'off'}>{words}</Chip>
      )}
    </Row>
  )
}

const POLICIES: InvitePolicy[] = ['admins', 'members']

function InvitePolicyRow({
  value,
  manage,
  busy,
  save,
}: {
  value: InvitePolicy
  manage: boolean
  busy: boolean
  save: Saver
}) {
  const ids = useId()
  const label = (p: InvitePolicy) => t(`admin.invitePolicy.${p}` as MessageKey)
  return (
    <Row>
      <div className="min-w-0 max-w-180">
        <h3 id={`${ids}-label`} className="mb-1 font-semibold">
          {t('admin.invitePolicy')}
        </h3>
        <p id={`${ids}-help`} className="text-small text-(--color-text-sub)">
          {t('admin.invitePolicyHelp')}
        </p>
      </div>
      {manage ? (
        // 本物の丸い選択（矢印のキーで選べる）。見た目は、丸い2つの押しボタン。
        <div
          role="radiogroup"
          aria-labelledby={`${ids}-label`}
          aria-describedby={`${ids}-help`}
          className="inline-flex gap-1 rounded-(--radius-full) bg-(--color-bg-paper) p-1"
        >
          {POLICIES.map((p) => (
            <label
              key={p}
              className={cn(
                'inline-flex min-h-11 cursor-pointer items-center rounded-(--radius-full) px-4 font-semibold has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus) has-disabled:opacity-50',
                value === p ? 'bg-(--color-text) text-(--color-bg-paper)' : 'text-(--color-text-sub)',
              )}
            >
              <input
                type="radio"
                name={`${ids}-policy`}
                value={p}
                checked={value === p}
                disabled={busy}
                onChange={() => void save({ invitePolicy: p })}
                className="sr-only"
              />
              {label(p)}
            </label>
          ))}
        </div>
      ) : (
        <Chip>{label(value)}</Chip>
      )}
    </Row>
  )
}

function DomainsRow({
  settings,
  manage,
  busy,
  save,
}: {
  settings: OrgSettingsView
  manage: boolean
  busy: boolean
  save: Saver
}) {
  const ids = useId()
  const saved = settings.inviteDomains.join('\n')
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const domains = text
      .split(/[\s,]+/)
      .map((d) => d.trim())
      .filter(Boolean)
    void save({ inviteDomains: domains })
  }
  return (
    <Row className="items-start">
      <div className="min-w-0 max-w-180 flex-1">
        <h3 id={`${ids}-label`} className="mb-1 font-semibold">
          {t('admin.domains')}
        </h3>
        <p id={`${ids}-help`} className="text-small text-(--color-text-sub)">
          {t('admin.domainsHelp')}
        </p>
        {settings.inviteDomainsBroken ? (
          <p role="alert" className="mt-2 text-small font-semibold text-(--color-danger)">
            {t('admin.domainsBroken')}
          </p>
        ) : null}
        {manage ? (
          <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
            <div className="grid min-w-60 flex-1 grid-cols-1 gap-1">
              <label htmlFor={`${ids}-input`} className="text-caption text-muted-foreground">
                {t('admin.domainsLabel')}
              </label>
              <textarea
                id={`${ids}-input`}
                value={text}
                rows={3}
                spellCheck={false}
                autoCapitalize="none"
                aria-describedby={`${ids}-help`}
                onChange={(e) => setText(e.target.value)}
                placeholder="example.com"
                className="rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 py-2 font-mono text-small outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
              />
            </div>
            <Button type="submit" disabled={busy || text === saved}>
              {busy ? t('admin.saving') : t('admin.save')}
            </Button>
          </form>
        ) : (
          <p className="mt-2">
            {settings.inviteDomains.length === 0 ? (
              <Chip>{t('admin.domainsNone')}</Chip>
            ) : (
              <span className="font-mono text-small">{settings.inviteDomains.join(', ')}</span>
            )}
          </p>
        )}
      </div>
    </Row>
  )
}

function ReportRow({
  value,
  manage,
  busy,
  save,
}: {
  value: string | null
  manage: boolean
  busy: boolean
  save: Saver
}) {
  const ids = useId()
  const saved = value ?? ''
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const v = text.trim()
    void save({ reportContact: v === '' ? null : v })
  }
  return (
    <Row className="items-start">
      <div className="min-w-0 max-w-180 flex-1">
        <h3 id={`${ids}-label`} className="mb-1 font-semibold">
          {t('admin.report')}
        </h3>
        <p id={`${ids}-help`} className="text-small text-(--color-text-sub)">
          {t('admin.reportHelp')}
        </p>
        {manage ? (
          <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
            <div className="grid min-w-60 flex-1 grid-cols-1 gap-1">
              <label htmlFor={`${ids}-input`} className="text-caption text-muted-foreground">
                {t('admin.reportLabel')}
              </label>
              <input
                id={`${ids}-input`}
                type="text"
                inputMode="url"
                value={text}
                spellCheck={false}
                autoCapitalize="none"
                aria-describedby={`${ids}-help`}
                onChange={(e) => setText(e.target.value)}
                placeholder="https://"
                className="h-(--size-hit-main) rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
              />
            </div>
            <Button type="submit" disabled={busy || text.trim() === saved}>
              {busy ? t('admin.saving') : t('admin.save')}
            </Button>
          </form>
        ) : (
          <p className="mt-2">
            {value ? <span className="break-all text-small">{value}</span> : <Chip>{t('admin.reportNone')}</Chip>}
          </p>
        )}
      </div>
    </Row>
  )
}
