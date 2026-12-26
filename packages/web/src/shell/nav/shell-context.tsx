// 左のメニューと、その中の画面（一覧・ごみ箱）が分け合う状態: 自分、フォルダ、スター（前の名前はピン留め。SPEC_projects T1）、
// 最近使ったもの、保存容量、「エージェントから作る」の手引きを開く口。一覧でスターやフォルダを変えたら `reload()` を呼ぶ。
//
// 切り替え `projectsMode`（SPEC_projects v10 の 6章、10章「切り替えと画面」）: `GET /api/folders` の答えの欄だけで決める。
// 読めた答えで、欄が無い、`on` でない値は `off`。読めた答えは、すぐに使う（`on` から `off` へも、その逆も）。
// 読み直しが失敗したら（通信、サーバーの誤り、断り）、画面を開いてから最後に読めた値を使い続ける（v12）。まだ1回も読めて
// いない間は `off`（今の画面）。組織を切り替えても値はそのまま（配置の値で、組織ごとではない）。新しい組織の答えで置き換える。
// `off` の配置で、「プロジェクト」の言葉と新しい部品が一瞬でも出ないよう、前の値を端末に覚えない（初めの
// 読み込みの間は、どちらの言葉も出さず骨組みにする）。
//
// 資料から一覧へ戻ると外枠ごと作り直すので、読めた中身をこの頁のメモリに控え（lib/memo.ts）、すぐ出して裏で読み直す。
// 控えが無い初めの読み込みの間は `ready` が false（メニューは骨組みを出し、そろってから1回で替える）。
import type { OrgLimitUsage } from '@app/shared'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/lib/api'
import { seedCurrentOrg, seedCurrentOrgFailed, useCurrentOrg } from '@/lib/current-org'
import { memoClear, memoDrop, memoRead, memoTicket, memoWrite } from '@/lib/memo'
import { preferencesTicket, seedPreferences } from '@/lib/preferences'
import { type ArtifactItem, type Folder, listApi, type Me } from '@/shell/list/api'
import { settingsApi } from '@/shell/settings/api'
import { tellMailLocale } from '@/lib/mail-locale'

export interface ShellState {
  me: Me['user'] | null
  folders: Folder[]
  /** 配置の切り替え（`GET /api/folders` の `projectsMode`）。`on` のときだけ、プロジェクトの画面（T4a）を出す。 */
  projectsMode: ProjectsMode
  /** フォルダの一覧を一度でも読めた（読む前と、読めなかったときは false。無いフォルダの画面を出す前に見る）。 */
  foldersLoaded: boolean
  /**
   * プロジェクト（いちばん上のフォルダ）の上限 `topFolders`（SPEC_projects 5.4）。上限の口が無い・見られない・読み込み中は null
   * （画面は止めず、断られたらサーバーの答えを出す）。切り替えが `off` の間も null（上限を見ない。10章）。
   */
  topFolders: OrgLimitUsage | null
  /** メンバーと使う（共有の）プロジェクトの上限 `sharedProjects`（5.4。T4b-2）。読み方と null の意味は `topFolders` と同じ。 */
  sharedProjects: OrgLimitUsage | null
  /** スターを付けたもの（新しく付けた順、50件まで）。 */
  starred: ArtifactItem[]
  /** 最近使ったもの（今の組織。自分が開いた新しい順に数件）。読めなければ空（メニューは黙って出さない）。 */
  recent: ArtifactItem[]
  /** 保存容量（今の組織の添付の合計）。上限の無いサーバー・見られない人・読めない・読み込み中は null（出さない）。 */
  storage: StorageUsage | null
  /** メニューの中身を一度は読み終えた（失敗も）。false の間は骨組み。 */
  ready: boolean
  /** 切り替え `projectsMode` を一度は読めた（まだの間は、「フォルダ」か「プロジェクト」かが分からないので、見出しも出さない）。 */
  modeRead: boolean
  /** メニューの中身（フォルダ・スター）を読めなかった。 */
  failed: boolean
  reload: () => void
  openAgentGuide: () => void
  openNewFolder: () => void
}

/** 保存容量。`max` が null は、上限の無い項目（使った量だけ出す）。 */
export type ProjectsMode = 'off' | 'on'

/** 答えの `projectsMode` を読む。`on` のときだけ `on`（欄が無い・ほかの値は `off`）。 */
export function readProjectsMode(page: unknown): ProjectsMode {
  return typeof page === 'object' && page !== null && (page as { projectsMode?: unknown }).projectsMode === 'on'
    ? 'on'
    : 'off'
}

export interface StorageUsage {
  used: number
  max: number | null
}

/** メニューに出す「最近使ったもの」の数。 */
export const RECENT_IN_NAV = 5

const noop = () => {}
const ShellContext = createContext<ShellState>({
  me: null,
  folders: [],
  projectsMode: 'off',
  foldersLoaded: false,
  topFolders: null,
  sharedProjects: null,
  starred: [],
  recent: [],
  storage: null,
  ready: false,
  modeRead: false,
  failed: false,
  reload: noop,
  openAgentGuide: noop,
  openNewFolder: noop,
})

export const useShell = () => useContext(ShellContext)

const NO_FOLDERS: Folder[] = []

/** 控えの形。別々に届くので、別々の鍵に置く。 */
interface KeptMenu {
  folders: Folder[]
  projectsMode: ProjectsMode
  starred: ArtifactItem[]
}
interface KeptLimits {
  storage: StorageUsage | null
  topFolders: OrgLimitUsage | null
  sharedProjects: OrgLimitUsage | null
}
/** どの組織の分かと一緒に持つ値。組織を切り替えた直後に、前の組織のものを出さない。 */
interface Owned<T> {
  orgId: string | null
  value: T
}
const own = <T,>(held: Owned<T> | null, orgId: string | null): T | null =>
  held !== null && held.orgId === orgId ? held.value : null
/** ログインが切れた・入れない人になった。 */
const denied = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.status === 403)
const NO_ITEMS: ArtifactItem[] = []

const ME = 'nav:me'
const menuKey = (orgId: string | null) => `nav:menu:${orgId ?? ''}`
const recentKey = (orgId: string | null) => `nav:recent:${orgId ?? ''}`
const limitsKey = (orgId: string | null) => `nav:limits:${orgId ?? ''}`
/** フォルダとスターが届いた後、「最近使ったもの」を待つ長さの上限（遅いときに、フォルダまで待たせない）。 */
const RECENT_GRACE_MS = 300

/**
 * メニューの中身を読む（自分、フォルダ、スター）。古い答えが新しい答えを上書きしないよう、番号で比べる。
 * フォルダとスターは、今の組織（TK-1b）が分かってから、その組織で読む（組織を言わずに読むと、全部の組織が混ざるため）。
 * 組織を切り替えたら、読み直す。
 */
export function useShellData() {
  const org = useCurrentOrg()
  const [me, setMe] = useState<Me['user'] | null>(() => memoRead<Me['user']>(ME))
  // 控え（初めの描画だけで使う）。組織が分からない間は使わない。
  const [kept] = useState(() => ({
    menu: org.loaded ? memoRead<KeptMenu>(menuKey(org.currentOrgId)) : null,
    recent: org.loaded ? memoRead<ArtifactItem[]>(recentKey(org.currentOrgId)) : null,
    limits: org.loaded ? memoRead<KeptLimits>(limitsKey(org.currentOrgId)) : null,
  }))
  // 中身は、どの組織の分かと一緒に持つ。組織を切り替えた直後は、前の組織のものを出さず、読み終えていないことにする
  // （前の組織の一覧で、新しい組織のフォルダを「見つかりません」にしない）。
  const keep = <T,>(value: T | null | undefined): Owned<T> | null =>
    value == null ? null : { orgId: org.currentOrgId, value }
  // `fresh` は、この画面で読めた答えか（false は控え。「見つかりません」は、読めた答えだけで決める）。
  const [menu, setMenu] = useState(() => keep(kept.menu && { ...kept.menu, fresh: false }))
  const [projectsMode, setProjectsMode] = useState<ProjectsMode>(kept.menu?.projectsMode ?? 'off')
  const [recent, setRecent] = useState(() => keep(kept.recent))
  const [limits, setLimits] = useState(() => keep(kept.limits))
  const [ready, setReady] = useState(() => keep(kept.menu ? true : null))
  const [modeRead, setModeRead] = useState(kept.menu !== null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)

  useEffect(() => {
    let live = true
    const ticket = preferencesTicket()
    const asked = memoTicket()
    listApi.me().then(
      (value) => {
        // 画面の設定は、画面を離れても置き場に入れてよい（その人の値）。
        seedPreferences(value.preferences, ticket)
        // 頼んだ後に書き換えなどで控えが捨てられていたら、この答えは控えない（seedCurrentOrg も番号を進めるので、先に比べる）。
        const usable = asked === memoTicket()
        seedCurrentOrg(value)
        if (usable && value.user) memoWrite(ME, value.user, memoTicket())
        // 画面の言語を、メールの言語としてサーバーに伝える（その人の分が変わったときだけ。失敗は黙って次に。lib/mail-locale.ts）。
        void tellMailLocale({ me: async () => value.user?.id })
        if (live) setMe(value.user)
      },
      (error) => {
        // 控えから出した名前も下げる（別の人が断られたのかもしれない）。
        if (denied(error)) memoClear()
        else memoDrop(ME)
        if (live) setMe(null)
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
    const ticket = memoTicket()
    let grace: ReturnType<typeof setTimeout> | undefined
    // スターは、ゲストとして見えるもの（ほかの組織のもの）も出す（「共有されたもの」と同じ。F6 の 3）。
    // フォルダも、ゲストとして入っているほかの組織の共有のプロジェクトを頼む（左の「ほかの組織」。T4b-1）。切り替えが
    // `off` の間は、その行を画面が除く（places.ts の `flatFoldersOf`）ので、見た目は変わらない。
    const menuRead = Promise.all([
      listApi.folders(orgId, true),
      listApi.list({ filter: 'starred', limit: 50, orgId, guestOrgs: true }),
    ]).then(
      ([folderPage, starPage]) => {
        const mode = readProjectsMode(folderPage)
        const next: KeptMenu = { folders: folderPage.items, projectsMode: mode, starred: starPage.items }
        memoWrite(menuKey(orgId), next, ticket)
        if (mine !== seq.current) return
        setMenu({ orgId, value: { ...next, fresh: true } })
        setProjectsMode(mode)
        setFailed(false)
      },
      (error) => {
        if (mine !== seq.current) return
        // 断られたら、出ている中身を下げる。控えから出したまま一度も読めていないものも、ほかの失敗でも下げる
        // （ログインが切れて、答えが転送の失敗になる配置もある）。読めた後の一時の失敗なら、今の中身のまま。
        const gone = denied(error)
        if (gone) memoClear()
        else memoDrop(menuKey(orgId))
        setMenu((now) => (gone || !now?.value.fresh ? null : now))
        // 切り替えの値は、最後に読めた値のまま（v12。まだ読めていなければ、初めの `off` のまま）。
        setFailed(true)
      },
    )
    // 最近使ったもの・保存容量は、読めなくても黙って出さない（メニューの「読めませんでした」はフォルダとスターだけ）。
    // 最近使ったものは、スターと同じく、ゲストとして見えるものも出す。
    const recents = listApi.list({ filter: 'recent', limit: RECENT_IN_NAV, orgId, guestOrgs: true }).then(
      (page) => {
        const items = page.items.slice(0, RECENT_IN_NAV)
        memoWrite(recentKey(orgId), items, ticket)
        if (mine === seq.current) setRecent({ orgId, value: items })
      },
      () => {
        if (mine === seq.current) setRecent(null)
      },
    )
    // 骨組みから中身へは、そろってから1回で替える（届いた順に押し下げない）。
    const show = () => {
      clearTimeout(grace)
      if (mine !== seq.current) return
      setReady({ orgId, value: true })
      setModeRead(true)
    }
    void menuRead.then(() => {
      grace = setTimeout(show, RECENT_GRACE_MS)
      void recents.then(show)
    })
    const stop = () => clearTimeout(grace)
    // 保存容量は、設定の使用量と同じ口（`GET /api/org/limits`）。上限の無いサーバー（`source: 'none'`）と、組織の設定を
    // 見られない人（ゲスト。403・404）には出さない。組織が決まらないときも出さない。
    if (!orgId) {
      setLimits(null)
      return stop
    }
    settingsApi.limits(orgId).then(
      (allowance) => {
        const bytes = allowance.items.attachmentBytes
        const none = allowance.source === 'none'
        const next: KeptLimits = {
          storage: none || !bytes ? null : { used: bytes.used, max: bytes.max },
          // 古いサーバーの答えには `topFolders` が無い（上限なしと同じに扱う）。
          topFolders: none ? null : (allowance.items.topFolders ?? null),
          sharedProjects: none ? null : (allowance.items.sharedProjects ?? null),
        }
        memoWrite(limitsKey(orgId), next, ticket)
        if (mine === seq.current) setLimits({ orgId, value: next })
      },
      () => {
        if (mine === seq.current) setLimits(null)
      },
    )
    return stop
  }, [tick, org.loaded, orgId])

  const reload = useCallback(() => setTick((value) => value + 1), [])
  const shownMenu = own(menu, orgId)
  const shownLimits = own(limits, orgId)
  return {
    me,
    folders: shownMenu?.folders ?? NO_FOLDERS,
    projectsMode,
    foldersLoaded: shownMenu?.fresh ?? false,
    // 切り替えが `off` の間は、上限 `topFolders` を見ない（作る窓は今のまま。10章の表）。
    topFolders: projectsMode === 'on' ? (shownLimits?.topFolders ?? null) : null,
    sharedProjects: projectsMode === 'on' ? (shownLimits?.sharedProjects ?? null) : null,
    starred: shownMenu?.starred ?? NO_ITEMS,
    recent: own(recent, orgId) ?? NO_ITEMS,
    storage: shownLimits?.storage ?? null,
    ready: own(ready, orgId) ?? false,
    modeRead,
    failed,
    reload,
  }
}

export function ShellProvider({ value, children }: { value: ShellState; children: ReactNode }) {
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>
}
