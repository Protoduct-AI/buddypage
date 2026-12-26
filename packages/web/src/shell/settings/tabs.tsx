// 設定のタブ（R1。SPEC_oss_release_v01 4.1）。1枚の長い画面を、6つのタブに分ける。節の中身は変えない。
//
// - タブは道の `?tab=<名前>` に出す（読み直しても、戻るボタンでも同じタブ）。「自分」は `?tab` 無し（初めに開くタブ）。
// - 古いリンク（`/settings#settings-keys` など）は、そのまま効く: # の節があるタブを開き、その節の見出しに焦点を移す。
//   # が分かるときは、# が `?tab` より勝つ（設定の中で手引きのリンクを押したときも、その節へ行く）。
// - 見えないタブの道を開いたら「自分」を出す。見えるタブが1つだけなら、タブの並びを出さない。
// - タブの並びはリンクの並び（`nav`）。今のタブは `aria-current="page"`。狭い画面では、並びだけが横に送れる。
import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router'
import { type MessageKey, t } from '@/i18n'
import { cn } from '@/lib/utils'

export const TABS = ['me', 'agents', 'rules', 'members', 'usage', 'audit'] as const
export type SettingsTab = (typeof TABS)[number]

/** 節の id（`#<id>` の古いリンク）→ その節があるタブ。 */
export const SECTION_TAB: Record<string, SettingsTab> = {
  'settings-profile': 'me',
  'settings-display': 'me',
  'settings-mail': 'me',
  'settings-links': 'me',
  'settings-account': 'me',
  'settings-agents': 'agents',
  'settings-keys': 'agents',
  'settings-org': 'rules',
  'settings-admin': 'rules',
  'settings-team-org': 'rules',
  'settings-invite': 'members',
  'settings-members': 'members',
  'settings-membership': 'members',
  usage: 'usage',
  'settings-audit': 'audit',
}

const isTab = (value: string | null): value is SettingsTab => TABS.includes(value as SettingsTab)

/** 道から、開きたいタブと、焦点を移したい節（# の古いリンク）を読む。 */
export function readTabFromLocation(search: string, hash: string): { wanted: SettingsTab; section: string | null } {
  let section = ''
  if (hash.startsWith('#')) {
    try {
      section = decodeURIComponent(hash.slice(1))
    } catch {
      // 壊れた # （例 `#%`）は、無いものとして扱う。描画の中で投げると画面が丸ごと落ちる。
      section = ''
    }
  }
  const fromHash = section ? SECTION_TAB[section] : undefined
  if (fromHash) return { wanted: fromHash, section }
  const param = new URLSearchParams(search).get('tab')
  return { wanted: isTab(param) ? param : 'me', section: null }
}

/** タブの道（`?tab=`。ほかの問いの値は残す）。 */
export function tabSearch(search: string, tab: SettingsTab): string {
  const params = new URLSearchParams(search)
  if (tab === 'me') params.delete('tab')
  else params.set('tab', tab)
  const text = params.toString()
  return text ? `?${text}` : ''
}

const tabLink =
  'inline-flex min-h-11 items-center whitespace-nowrap rounded-(--radius-full) px-4 font-semibold outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)'

/** タブの並び。見えるタブが1つだけなら出さない。 */
export function SettingsTabs({ tabs, current }: { tabs: SettingsTab[]; current: SettingsTab }) {
  const { search } = useLocation()
  const nav = useRef<HTMLElement>(null)
  const shown = tabs.length >= 2
  // タブは組織を読んだ後に増える（増えたときにも送り直す）。
  const tabKey = tabs.join(' ')
  // 狭い画面で、今のタブが並びの外に隠れないよう、並びだけを横に送る（画面の縦は動かさない）。
  useEffect(() => {
    const box = nav.current
    if (!tabKey.split(' ').includes(current)) return
    const link = box?.querySelector<HTMLElement>(`[data-tab="${current}"]`)
    if (!box || !link || box.scrollWidth <= box.clientWidth) return
    const left = link.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft
    if (left < box.scrollLeft || left + link.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = Math.max(0, left - (box.clientWidth - link.offsetWidth) / 2)
    }
  }, [current, tabKey])
  if (!shown) return null
  return (
    <nav ref={nav} aria-label={t('settings.tabs.label')} className="-mx-1 mb-6 max-w-full overflow-x-auto px-1 py-1">
      <ul className="flex w-max gap-1 rounded-(--radius-full) bg-(--color-bg-sunken) p-1" data-slot="settings-tabs">
        {tabs.map((tab) => {
          const active = tab === current
          return (
            <li key={tab}>
              <Link
                to={{ search: tabSearch(search, tab), hash: '' }}
                aria-current={active ? 'page' : undefined}
                data-tab={tab}
                className={cn(
                  tabLink,
                  active ? 'bg-(--color-text) text-(--color-bg-paper)' : 'text-(--color-text-sub) hover:bg-accent',
                )}
              >
                {t(`settings.tab.${tab}` as MessageKey)}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/**
 * 古いリンクの # の節に焦点を移す。節は読み込みの後に出ることがあるので、出るまで（5 秒まで）待つ。
 * 見出しに焦点が乗らなければ `tabindex="-1"` を付ける。見出しがボタンの中（API キーのたたみ）なら、そのボタンへ。
 */
export function useFocusSection(section: string | null, ready: boolean) {
  useEffect(() => {
    if (!section || !ready || typeof document === 'undefined') return
    let done = false
    const tryFocus = () => {
      if (done) return true
      const title = document.getElementById(`${section}-title`)
      if (!title) return false
      const button = title.closest('button')
      const target = (button ?? title) as HTMLElement
      if (!button && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
      target.scrollIntoView?.({ block: 'start' })
      target.focus({ preventScroll: true })
      done = true
      return true
    }
    if (tryFocus()) return
    const observer = new MutationObserver(() => {
      if (tryFocus()) observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    const stop = setTimeout(() => observer.disconnect(), 5000)
    return () => {
      done = true
      observer.disconnect()
      clearTimeout(stop)
    }
  }, [section, ready])
}
