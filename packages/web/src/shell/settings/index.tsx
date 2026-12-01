// 設定（T1-10）。道は /settings（router.tsx。触らない）。外枠は一覧と同じ左のメニュー（AppLayout）。
// 見本に設定の画面は無いので、一覧（U-C_01・U-C_02）の作りに合わせた: 大きな題、説明、白と黒の表の面。
//
// 区切り（上から）:
//   1. 表示（その人だけの画面の設定。道具の帯の名前。段2a 波2）
//   2. メールの通知（TM-3。種類ごとのオン・オフ。中身は shell/notifications/mail-settings.tsx）
//   3. API キー（自分のキーだけ。作った直後に1回だけ見せる）
//   4. つないだエージェント（OAuth の許可。取り消すと、すぐ止まる）
//   5. 組織: 外部共有のオンオフ（C10）と、メンバー（ゲストには出さない）
//   6. アカウント: 退会（TK-5。クラウド版だけ）
import { t } from '@/i18n'
import { MailSection } from '../notifications/mail-settings'
import { AccountSection } from './account'
import { AgentsSection } from './agents'
import { DisplaySection } from './display'
import { KeysSection } from './keys'
import { OrgSection } from './members'

export function Component() {
  return <SettingsPage />
}

export function SettingsPage() {
  return (
    <main className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12">
      <h1
        id="settings-title"
        tabIndex={-1}
        className="mb-2 font-display text-h1 tracking-tight outline-none max-[520px]:text-h2"
      >
        {t('settings.title')}
      </h1>
      <p className="mb-10 text-(--color-text-sub)">{t('settings.lead')}</p>
      <DisplaySection />
      <MailSection />
      <KeysSection />
      <AgentsSection />
      <OrgSection />
      <AccountSection />
    </main>
  )
}
