// 設定（T1-10）。道は /settings（router.tsx。触らない）。外枠は一覧と同じ左のメニュー（AppLayout）。
// 見本に設定の画面は無いので、一覧（U-C_01・U-C_02）の作りに合わせた: 大きな題、説明、白と黒の表の面。
//
// タブ（R1。SPEC_oss_release_v01 4.1）。節の中身は変えず、入れ物と並びだけを変えた。道と古いリンクは tabs.tsx。
//   自分:         表示名（TV-2）、表示、メールの通知（TM-3）、外へのリンク（クラウド版）、アカウント（クラウド版）
//   エージェント: エージェントをつなぐ（TA-1。中は agents.tsx のまま）、API キー（上級者向け。たたむ）
//   組織の決まり: 組織の名前（チーム）、組織の決まり（外部共有を「共有」の小見出しに入れた）
//   メンバー:     招く、メンバー（と外した人）、自分の所属
//   使用量:       使用量（と、プランと支払い）。上限なし（OSS の既定）のときはタブごと出さない
//   記録:         監査の記録（管理者だけ）
// 組織のタブは、前の画面でその節が見えた人にだけ出す（組織の情報 `GET /api/org` を1回読んで決める）。
import { useState } from 'react'
import { useLocation } from 'react-router'
import { type MessageKey, t } from '@/i18n'
import { MailSection } from '../notifications/mail-settings'
import { AccountSection } from './account'
import { AgentsSection } from './agents'
import { DisplaySection } from './display'
import { KeysSection } from './keys'
import { LinksSection } from './links'
import { OrgPanel, orgRefused, useOrgInfo } from './members'
import { ProfileSection } from './profile'
import { readTabFromLocation, type SettingsTab, SettingsTabs, useFocusSection } from './tabs'
import { usageVisible, useUsageLoad } from './usage'

export function Component() {
  return <SettingsPage />
}

const LEADS: Partial<Record<SettingsTab, MessageKey>> = {
  me: 'settings.tabLead.me',
  agents: 'settings.tabLead.agents',
  rules: 'settings.tabLead.rules',
}

export function SettingsPage() {
  const { search, hash } = useLocation()
  const { wanted, section } = readTabFromLocation(search, hash)
  const org = useOrgInfo()
  const orgReady = org.state.status === 'ready' ? org.state.data : null
  const usage = useUsageLoad(orgReady ? orgReady.org.id : null)
  // 持ち主を渡した後（TK-1d）: メンバーの一覧を作り直す。
  const [generation, setGeneration] = useState(0)

  // 見えるタブ（null はまだ分からない）。組織を読めない人（ゲスト・組織の外）には、組織のタブを出さない。
  // 読めなかった（ほかの理由）ときは、組織の決まりとメンバーのタブで「つなぎ直す」を出す（前の画面と同じ）。
  const refused = orgRefused(org.state)
  const orgKnown = org.state.status !== 'loading'
  const orgShown = orgKnown ? !refused : null
  const visible: Record<SettingsTab, boolean | null> = {
    me: true,
    agents: true,
    rules: orgShown,
    members: orgShown,
    usage: orgReady ? usageVisible(usage.state) : orgShown === false || org.state.status === 'error' ? false : null,
    audit: orgReady ? orgReady.canManage : orgKnown ? false : null,
  }
  const tabs = (Object.keys(visible) as SettingsTab[]).filter((tab) => visible[tab] === true)
  // 見えないタブの道なら「自分」。まだ分からない間は、そのタブ（読み込み中を出す）。
  const current: SettingsTab = visible[wanted] === false ? 'me' : wanted
  const settled = visible[current] !== null
  useFocusSection(current === wanted ? section : null, settled)

  const lead = LEADS[current]
  return (
    <main className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12">
      <h1
        id="settings-title"
        tabIndex={-1}
        className="mb-2 font-display text-h1 tracking-tight outline-none max-[520px]:text-h2"
      >
        {t('settings.title')}
      </h1>
      <p className="mb-6 text-(--color-text-sub)">{t('settings.lead')}</p>
      <SettingsTabs tabs={tabs} current={current} />
      <div data-slot="settings-panel" data-tab={current}>
        {lead ? (
          <p className="mb-8 font-semibold" data-slot="settings-tab-lead">
            {t(lead)}
          </p>
        ) : (
          <div className="mb-8" />
        )}
        {current === 'me' ? (
          <>
            <ProfileSection />
            <DisplaySection />
            <MailSection />
            <LinksSection />
            <AccountSection />
          </>
        ) : current === 'agents' ? (
          <>
            <AgentsSection />
            <KeysSection />
          </>
        ) : (
          <OrgPanel
            org={org}
            tab={current}
            usage={usage}
            generation={generation}
            onMembershipChanged={() => setGeneration((n) => n + 1)}
          />
        )}
      </div>
    </main>
  )
}
