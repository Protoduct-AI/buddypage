// 左のメニューと、その中の画面（一覧・ごみ箱）が分け合う状態: 自分、フォルダ、ピン留め、
// 「エージェントから作る」の手引きを開く口。一覧でピン留めやフォルダを変えたら `reload()` を呼ぶ。
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { seedCurrentOrg, seedCurrentOrgFailed, useCurrentOrg } from '@/lib/current-org'
import { preferencesTicket, seedPreferences } from '@/lib/preferences'
import { type ArtifactItem, type Folder, listApi, type Me } from '@/shell/list/api'

export interface ShellState {
  me: Me['user'] | null
  folders: Folder[]
  pinned: ArtifactItem[]
  /** メニューの中身（フォルダ・ピン留め）を読めなかった。 */
  failed: boolean
  reload: () => void
  openAgentGuide: () => void
  openNewFolder: () => void
}

const noop = () => {}
const ShellContext = createContext<ShellState>({
  me: null,
  folders: [],
  pinned: [],
  failed: false,
  reload: noop,
  openAgentGuide: noop,
  openNewFolder: noop,
})

export const useShell = () => useContext(ShellContext)

/**
 * メニューの中身を読む（自分、フォルダ、ピン留め）。古い答えが新しい答えを上書きしないよう、番号で比べる。
 * フォルダとピン留めは、今の組織（TK-1b）が分かってから、その組織で読む（組織を言わずに読むと、全部の組織が混ざるため）。
 * 組織を切り替えたら、読み直す。
 */
export function useShellData() {
  const org = useCurrentOrg()
  const [me, setMe] = useState<Me['user'] | null>(null)
  const [folders, setFolders] = useState<Folder[]>([])
  const [pinned, setPinned] = useState<ArtifactItem[]>([])
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)

  useEffect(() => {
    let live = true
    const ticket = preferencesTicket()
    listApi.me().then(
      (value) => {
        // 画面の設定は、画面を離れても置き場に入れてよい（その人の値）。
        seedPreferences(value.preferences, ticket)
        seedCurrentOrg(value)
        if (live) setMe(value.user)
      },
      () => {
        /* 名前が無くても使える（「自分」と出す）。組織は送らない（前と同じ動き）。 */
        seedCurrentOrgFailed()
      },
    )
    return () => {
      live = false
    }
  }, [])

  const orgId = org.currentOrgId
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は読み直しの合図
  useEffect(() => {
    if (!org.loaded) return
    const mine = ++seq.current
    // ピン留めは、ゲストとして見えるもの（ほかの組織のもの）も出す（「共有されたもの」と同じ。F6 の 3）。
    Promise.all([listApi.folders(orgId), listApi.list({ filter: 'pinned', limit: 50, orgId, guestOrgs: true })]).then(
      ([folderPage, pinPage]) => {
        if (mine !== seq.current) return
        setFolders(folderPage.items)
        setPinned(pinPage.items)
        setFailed(false)
      },
      () => {
        if (mine === seq.current) setFailed(true)
      },
    )
  }, [tick, org.loaded, orgId])

  const reload = useCallback(() => setTick((value) => value + 1), [])
  return { me, folders, pinned, failed, reload }
}

export function ShellProvider({ value, children }: { value: ShellState; children: ReactNode }) {
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
}
