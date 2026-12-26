// 表示名（TV-2）。ログイン（提供元）に名前が無い人だけに出す（メールの確認コードで登録した人など）。
// ログインに名前がある人は、そちらが正なので出さない。部品は components/display-name.tsx。
import { DisplayNameForm } from '@/components/display-name'
import { t } from '@/i18n'
import { useMyName } from '@/lib/my-name'
import { Section } from './parts'

export function ProfileSection() {
  const me = useMyName()
  if (!me.loaded || !me.editable) return null
  return (
    <Section id="settings-profile" title={t('settings.profile.title')} lead={t('settings.profile.lead')}>
      <div className="max-w-120">
        <DisplayNameForm key={me.name ?? ''} initial={me.name} />
      </div>
    </Section>
  )
}
