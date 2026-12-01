// 表示（段2a 波2の小さな直し。SPEC v05 5章「道具のボタンは、絵だけを既定にする（設定で名前を出せる）」）。
// その人だけの設定（サーバーの users.preferences）。だれでも変えられる（ゲストも。自分の画面のことなので）。
// スイッチの形は、組織の「外部共有」と同じ（members.tsx）。色だけで伝えない: オン・オフを文字でも出す。
// 「1文字のキーを使う」（T2b-4。D21）は、このブラウザーに覚える（lib/single-keys.ts）。サーバーの設定を読めなくても出す。
import { type ReactNode, useId, useState } from 'react'
import { toast } from 'sonner'
import { t } from '@/i18n'
import { loadPreferences, savePreferences, usePreferences } from '@/lib/preferences'
import { setSingleKeys, useSingleKeysOn } from '@/lib/single-keys'
import { cn } from '@/lib/utils'
import { failureText } from './api'
import { Failed, Loading, Section } from './parts'
import { useLoad } from './use-load'

export function DisplaySection() {
  const { state, reload } = useLoad(loadPreferences)
  const prefs = usePreferences()
  return (
    <Section id="settings-display" title={t('settings.display.title')} lead={t('settings.display.lead')}>
      <div className="grid gap-3">
        {state.status === 'loading' ? (
          <Loading label={t('settings.loading')} />
        ) : state.status === 'error' ? (
          <Failed text={t('settings.display.error')} onRetry={() => reload()} />
        ) : (
          <ToolbarLabelsSwitch on={prefs.toolbarLabels} />
        )}
        <SingleKeysSwitch />
      </div>
    </Section>
  )
}

function SingleKeysSwitch() {
  const on = useSingleKeysOn()
  return (
    <SettingSwitch
      label={t('settings.display.singleKeys')}
      help={t('settings.display.singleKeysHelp')}
      on={on}
      busy={false}
      onToggle={() => {
        setSingleKeys(!on)
        toast.success(on ? t('settings.display.singleKeysTurnedOff') : t('settings.display.singleKeysTurnedOn'))
      }}
    />
  )
}

function ToolbarLabelsSwitch({ on }: { on: boolean }) {
  const [busy, setBusy] = useState(false)
  const toggle = () => {
    if (busy) return
    setBusy(true)
    savePreferences({ toolbarLabels: !on }).then(
      (saved) => {
        setBusy(false)
        toast.success(
          saved.toolbarLabels ? t('settings.display.labelsTurnedOn') : t('settings.display.labelsTurnedOff'),
        )
      },
      (error) => {
        setBusy(false)
        toast.error(t('settings.failed', { reason: failureText(error) }))
      },
    )
  }
  return (
    <SettingSwitch
      label={t('settings.display.labels')}
      help={t('settings.display.labelsHelp')}
      on={on}
      busy={busy}
      onToggle={toggle}
    />
  )
}

/** オン・オフのスイッチ（設定の画面で共通。TM-3 のメールの設定も使う）。`disabled` は、上の設定で効かないとき。 */
export function SettingSwitch({
  label,
  help,
  on,
  busy,
  disabled = false,
  onToggle,
}: {
  label: string
  help: ReactNode
  on: boolean
  busy: boolean
  disabled?: boolean
  onToggle: () => void
}) {
  const ids = useId()
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-(--radius-card) bg-(--color-list-bg) px-6 py-5">
      <div className="min-w-0 max-w-180">
        <h3 id={`${ids}-label`} className="mb-1 font-semibold">
          {label}
        </h3>
        <p id={`${ids}-help`} className="text-small text-(--color-text-sub)">
          {help}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${ids}-label`}
        aria-describedby={`${ids}-help`}
        aria-busy={busy || undefined}
        disabled={busy || disabled}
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
        <span className="font-semibold">{on ? t('settings.display.on') : t('settings.display.off')}</span>
      </button>
    </div>
  )
}
