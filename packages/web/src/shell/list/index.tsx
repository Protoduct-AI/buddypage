// 一覧（T1-5b）。道は /（router.tsx。触らない）。見本: t0-6/png/U-C_01（タイル）、U-C_02（リスト）、
// U-C_03（空）、U-C_12（暗い画面）、U-C_13（スマホ幅）、U-C_17（焦点の輪）。
// 骨組みは設計書の案2: 大きな題 → 新しく作る（タイル3つ）→ 絞り込みのタブと道具 → カードの格子かリスト。
import type { ArtifactKind } from '@app/shared'
import {
  Bot,
  ChevronRight,
  Ellipsis,
  FileUp,
  Folder as FolderIcon,
  FolderPlus,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { NameAsk } from '@/components/display-name'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { ImportDialog } from '@/doc/import'
import { t } from '@/i18n'
import { KIND_UI } from '@/lib/kinds'
import { cn } from '@/lib/utils'
import { useSingleKeys, useSingleKeysOn } from '@/lib/single-keys'
import { useCurrentOrg } from '@/lib/current-org'
import { useShell } from '@/shell/nav/shell-context'
import { ProjectStateLine } from '@/shell/projects/lead'
import { ProjectSettings } from '@/shell/projects/settings'
import { useArtifactActions } from './actions'
import { AgentGuide } from './agent-guide'
import { useCreatableKinds } from './creatable'
import {
  type ArtifactItem,
  artifactPath,
  type Folder,
  failureReason,
  type KindFilter,
  type ListedOrg,
  type ListFilter,
  type ListSort,
  listApi,
} from './api'
import { DeleteProjectDialog, NewFolderDialog } from './folder-dialogs'
import { chainOf, childrenOf, flatFoldersOf, isListedProject, isUnmanagedRow } from './places'
import { ArtifactGrid, ArtifactTable, GridSkeleton } from './results'
import { defaultSort, FilterSortMenu, FilterTabs, ViewToggle } from './tools'
import { useArtifactList, useHeldWhile } from './use-artifact-list'
import { useViewMode } from './view-mode'

/** ほかの組織のもの（ゲストとして見えるもの）に添える文（TK-1b）。今の組織のもの・組織の名前が分からないものは null。 */
export function fromOrgText(item: Pick<ArtifactItem, 'orgId'>, orgId: string | null, orgs: readonly ListedOrg[]) {
  if (orgId === null || item.orgId === orgId) return null
  const org = orgs.find((o) => o.id === item.orgId)
  if (!org) return null
  return org.kind === 'personal' ? t('org.fromPersonal') : t('org.from', { name: org.name })
}

export function Component() {
  return <ListPage />
}

const focusRing =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)'

/**
 * 項目の置き場（プロジェクトから、その置き場まで）。直下なら空。
 * フォルダの一覧に無い・途中が見えない置き場も空（置き場が無い項目と同じ見せ方。名前を出さない。6章）。
 */
export function placeOf(item: Pick<ArtifactItem, 'folderId'>, folders: readonly Folder[]): Folder[] {
  if (!item.folderId) return []
  const chain = chainOf(folders, item.folderId)
  return chain.length > 0 && isListedProject(chain[0]) ? chain : []
}

/**
 * 切り替えが `off` の間の置き場: そのフォルダ1つ（T4a の前の表のまま。10章の表）。直下と、一覧に無い置き場は空
 * （名前を出さない。6章。切り替えによらない）。
 */
export function flatPlaceOf(item: Pick<ArtifactItem, 'folderId'>, folders: readonly Folder[]): Folder[] {
  if (!item.folderId) return []
  const folder = flatFoldersOf(folders).find((value) => value.id === item.folderId)
  return folder ? [folder] : []
}

export function ListPage() {
  const shell = useShell()
  const [params] = useSearchParams()
  const folderId = params.get('folder')
  const listed = shell.projectsMode === 'on' ? shell.folders : flatFoldersOf(shell.folders)
  const known = folderId ? listed.some((value) => value.id === folderId) : true
  // 無い・見えないフォルダ（一覧を読めた後で、一覧に無い）: あるかどうかを言わない 404 の画面（4.3）。中の項目も読まない。
  if (!known && shell.foldersLoaded && !shell.failed) return <FolderNotFound />
  // 共有のプロジェクトの「設定とメンバー」と、管理の人を決めるだけの行（T4b-1。`on` のときだけ）。
  if (shell.projectsMode === 'on' && folderId) {
    const top = listed.find((value) => value.id === folderId && value.parentId === null)
    if (top && isUnmanagedRow(top)) return <UnmanagedProject key={top.id} project={top} />
    if (top && params.get('view') === 'settings' && top.project && top.project.state !== 'off') {
      return <ProjectSettings key={top.id} folder={top} />
    }
  }
  return <ListView folderId={folderId} />
}

/**
 * メンバーでない組織の管理者にだけ届く、管理の人が居ない共有のプロジェクト（中は開けない。名前と「管理の人を決める」だけ。
 * SPEC_projects 5.5。T4b-1）。
 */
function UnmanagedProject({ project }: { project: Folder }) {
  return (
    <main className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12">
      <h1 className="mb-5 font-display text-h1 tracking-tight break-words max-[520px]:text-h2 min-[900px]:mb-6">
        {project.name}
      </h1>
      <div className="-mt-2 mb-7 max-w-160">
        <ProjectStateLine project={project} />
      </div>
    </main>
  )
}

function FolderNotFound() {
  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <h1 className="text-h2">{t('app.notFound.title')}</h1>
      <p className="mt-3 text-muted-foreground">{t('app.notFound.body')}</p>
      <Button asChild className="mt-6">
        <Link to="/">{t('app.notFound.back')}</Link>
      </Button>
    </main>
  )
}

function ListView({ folderId }: { folderId: string | null }) {
  const navigate = useNavigate()
  const shell = useShell()
  // 切り替えが `off` の間は、T4a の前の画面のまま: フォルダの名前と、項目の一覧だけ（道しるべ、中のフォルダの段、説明と
  // 共有の状態の行、「⋯」を出さない）。カードに名札を出さず、表の置き場はフォルダの名前1つ（10章「切り替えと画面」）。
  const projectsOn = shell.projectsMode === 'on'
  const chain = projectsOn ? chainOf(shell.folders, folderId) : flatPlaceOf({ folderId }, shell.folders)
  const folder = chain.at(-1)
  // プロジェクトのホーム（いちばん上のフォルダ）か、中のフォルダか（`on` のときだけ）。
  const project = projectsOn && folder && folder.parentId === null ? folder : undefined
  const isProject = project !== undefined
  const children = folder ? childrenOf(shell.folders, folder.id) : []
  // ほかの組織の共有のプロジェクト（自分はゲスト。T4b-1）: 一覧はゲストの分も頼む。ゲストは中で作れない・入れられない
  // （9.1。project.items.add・project.folder.create はゲストに無い）ので、作る・取り込む・フォルダを作るを出さない。
  const asGuest = projectsOn && folder?.org !== undefined
  // 共有が止まっているプロジェクトの中（中のフォルダでも）。作る操作は隠さず、押すと理由を出す（5.5。T4b-2）。
  const paused = projectsOn && chain[0]?.project?.state === 'paused'
  /** 止まっている間なら、理由を出して true。 */
  const stopIfPaused = () => {
    if (paused) toast(t('projectShare.paused.noCreate'), { id: 'project-paused' })
    return paused
  }
  const openImport = () => {
    if (!stopIfPaused()) setImporting(true)
  }
  const [newFolderOpen, setNewFolderOpen] = useState(false)

  const [filter, setFilter] = useState<ListFilter>('all')
  const [sort, setSort] = useState<ListSort>('updated')
  const [kind, setKind] = useState<KindFilter>('all')
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState<ArtifactKind | null>(null)
  // 作れる種類（組織がページを切っていれば、ページを出さない。TP-4 × TC-3）。
  const creatable = useCreatableKinds()
  // 取り込みの窓（T2b-11）。
  const [importing, setImporting] = useState(false)
  const view = useViewMode()

  // 今の組織（TK-1b）。「共有されたもの」と「スター」は、ゲストとして見えるほかの組織のものも出す（F6 の 3。左のスターと同じ）。
  const orgId = useCurrentOrg().currentOrgId
  const {
    state: latest,
    orgs: listedOrgs,
    reload,
    loadMore,
  } = useArtifactList({
    filter,
    sort,
    kind,
    q,
    folderId,
    orgId,
    guestOrgs: asGuest || filter === 'shared' || filter === 'starred',
  })
  const { actions, moveDialog, menuOpen } = useArtifactActions(reload)
  const fromOrg = (item: ArtifactItem) => fromOrgText(item, orgId, listedOrgs)
  const placeIn = (item: ArtifactItem) => (projectsOn ? placeOf(item, shell.folders) : flatPlaceOf(item, shell.folders))
  const projectName = (item: ArtifactItem) => placeIn(item)[0]?.name ?? null
  // 行のメニューが開いている間は、読み直した並びを後で出す（開いたメニューとその行を作り直さない。R21）。
  const state = useHeldWhile(latest, menuOpen)

  // 探す: 打つたびに少し待って探す。Enter ならすぐ探す。
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null)
  const search = (value: string, now = false) => {
    setTyped(value)
    if (timer) clearTimeout(timer)
    if (now) {
      setTimer(null)
      setQ(value.trim())
      return
    }
    setTimer(setTimeout(() => setQ(value.trim()), 300))
  }

  // 作っている間は、次を受けない（D・B を速く2回押しても1つ。state は次の描画まで変わらないので、ref でも見る）。
  const creatingRef = useRef(false)
  const create = (value: ArtifactKind) => {
    if (asGuest || creating || creatingRef.current || stopIfPaused()) return
    creatingRef.current = true
    setCreating(value)
    listApi.create(value, folderId, orgId).then(
      (item) => navigate(artifactPath(item)),
      (error) => {
        creatingRef.current = false
        setCreating(null)
        toast.error(t('list.createFailed', { reason: failureReason(error) }))
      },
    )
  }

  // 1文字のキー（T2b-4。D21）: D 文書を作る、B ボードを作る、/ 題から探す。設定で切れる。打つ欄では効かない。
  const searchRef = useRef<HTMLInputElement>(null)
  const singleKeys = useSingleKeysOn()
  useSingleKeys({
    d: () => create('doc'),
    b: () => create('board'),
    '/': () => searchRef.current?.focus(),
  })
  const shortcutOf = (k: ArtifactKind) =>
    !singleKeys ? undefined : k === 'doc' ? 'd' : k === 'board' ? 'b' : undefined

  const narrowed = q !== '' || kind !== 'all' || sort !== defaultSort(filter === 'starred')
  // タブを替えたら、並びをそのタブの決まった並びに戻す（スターを付けた順は、スターのタブにだけある）。
  const changeFilter = (next: ListFilter) => {
    if (next === filter) return
    setFilter(next)
    setSort(defaultSort(next === 'starred'))
  }
  const clearFilters = () => {
    search('', true)
    setKind('all')
    setSort('updated')
    setFilter('all')
  }

  const items = state.items
  const empty = state.status === 'ready' && items.length === 0
  // 本当に何も無い（作ったものも共有されたものも無い）ときだけ、手引きつきの「まだ何もありません」。
  const nothingAtAll = empty && filter === 'all' && !folderId && q === '' && kind === 'all'

  // 一覧に無いフォルダの ID は、一覧を読み終えるまで「読み込み中」（読み終えたら、無いフォルダの画面。ListPage）。
  // 一覧が読めなかったときは、main と同じく「一覧」の題（読み込み中のまま止めない）。
  const title = folder ? folder.name : folderId && !shell.failed ? t('app.loading') : t('list.title')

  return (
    <main className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12">
      {projectsOn && folder && folder.parentId !== null ? <Breadcrumb chain={chain} /> : null}
      {projectsOn ? (
        <div className="mb-5 flex items-start gap-3 min-[900px]:mb-6">
          <h1 className="min-w-0 flex-1 font-display text-h1 tracking-tight break-words max-[520px]:text-h2">
            {title}
          </h1>
          {project && project.project?.state !== 'on' && project.project?.state !== 'paused' ? (
            <ProjectMenu project={project} />
          ) : null}
        </div>
      ) : (
        <h1 className="mb-5 font-display text-h1 tracking-tight max-[520px]:text-h2 min-[900px]:mb-6">{title}</h1>
      )}
      {project ? <ProjectLead project={project} /> : null}

      {folder ? null : <NameAsk />}

      {projectsOn && folder ? (
        <section aria-labelledby="folders-heading" className="mb-8">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id="folders-heading" className="font-sans text-small font-medium text-muted-foreground">
              {t('folder.inside')}
            </h2>
            {/* 作れない組織でも隠さない（押すと、作れないことを出す。5.4）。ゲストには出さない（いつも断られる）。 */}
            {asGuest ? null : (
              <Button
                id="new-folder-open"
                variant="ghost"
                size="sm"
                aria-haspopup={paused ? undefined : 'dialog'}
                onClick={() => {
                  if (!stopIfPaused()) setNewFolderOpen(true)
                }}
              >
                <FolderPlus aria-hidden="true" />
                {t('folder.dialogTitle')}
              </Button>
            )}
          </div>
          {children.length > 0 ? (
            <ul className="grid grid-cols-1 gap-2 min-[521px]:grid-cols-2 min-[1180px]:grid-cols-3">
              {children.map((child) => (
                <li key={child.id} className="min-w-0">
                  <Link
                    to={`/?folder=${encodeURIComponent(child.id)}`}
                    title={child.name}
                    className={cn(
                      'flex min-h-12 items-center gap-3 rounded-(--radius-card) bg-(--color-bg-sunken) px-4 font-medium transition-colors duration-(--motion-fast) hover:bg-(--color-bg-pressed)',
                      focusRing,
                    )}
                  >
                    <FolderIcon className="size-4.5 flex-none text-(--color-text-sub)" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{child.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-small text-muted-foreground">{t('folder.insideEmpty')}</p>
          )}
          <NewFolderDialog
            open={newFolderOpen}
            onOpenChange={setNewFolderOpen}
            parentId={folder.id}
            limit={shell.topFolders}
            reload={shell.reload}
          />
        </section>
      ) : null}

      {asGuest ? null : (
        <section aria-labelledby="new-heading" className="@container">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id="new-heading" className="font-sans text-small font-medium text-muted-foreground">
              {t('list.new')}
            </h2>
            {/* 取り込み（T2b-11）。タイルの並びを崩さないよう、見出しの横の控えめなボタンにする。 */}
            <Button
              id="import-open"
              variant="ghost"
              size="sm"
              aria-haspopup={paused ? undefined : 'dialog'}
              onClick={openImport}
            >
              <FileUp aria-hidden="true" />
              {t('import.tile')}
              {/* 読み上げには、何から取り込むかも伝える。 */}
              <span className="sr-only">{t('import.tile.desc')}</span>
            </Button>
          </div>
          {/* 広い画面の列の数は、この欄の幅で決める（左のメニューを畳むと広がる）。2・3・6 列なので、6つのタイルの
              最後の1つだけが次の段に落ちない。 */}
          <ul className="mb-8 grid grid-cols-2 gap-4 min-[900px]:grid-cols-3 min-[900px]:@min-[1020px]:grid-cols-6">
            {creatable.map((k) => {
              const ui = KIND_UI[k]
              const Icon = ui.icon
              return (
                <NewTile
                  key={k}
                  icon={<Icon className="size-6" strokeWidth={1.75} aria-hidden="true" />}
                  tone={ui.tone}
                  name={t(ui.label)}
                  desc={t(ui.createDesc ?? ui.label)}
                  busy={creating === k}
                  shortcut={shortcutOf(k)}
                  onClick={() => create(k)}
                />
              )
            })}
            <NewTile
              icon={<Bot className="size-6" strokeWidth={1.75} aria-hidden="true" />}
              name={t('agentGuide.title')}
              desc={t('list.tile.agent.desc')}
              haspopup
              onClick={() => shell.openAgentGuide()}
            />
          </ul>
        </section>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-2.5 border-b border-(--color-line-div)">
        <FilterTabs value={filter} onChange={changeFilter} />
        <span className="min-w-0 flex-1" />
        <div className="flex w-full flex-wrap items-center gap-2 min-[900px]:w-auto min-[900px]:flex-nowrap">
          <form
            className="flex min-w-30 flex-1 min-[900px]:w-60 min-[900px]:flex-none"
            onSubmit={(event) => {
              event.preventDefault()
              search(typed, true)
            }}
          >
            <label className="flex h-(--size-hit-main) w-full min-w-0 items-center gap-2 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-4 text-foreground focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-solid focus-within:outline-(--color-focus)">
              <Search className="size-4.5 flex-none text-(--color-text-sub)" aria-hidden="true" />
              <input
                ref={searchRef}
                aria-keyshortcuts={singleKeys ? '/' : undefined}
                type="search"
                value={typed}
                onChange={(event) => search(event.target.value)}
                placeholder={t('list.searchPlaceholder')}
                aria-label={t('list.search')}
                maxLength={100}
                className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
              />
            </label>
          </form>
          <FilterSortMenu
            kind={kind}
            sort={sort}
            onKind={setKind}
            onSort={setSort}
            starredOrder={filter === 'starred'}
          />
          <ViewToggle value={view} />
          {asGuest ? null : (
            <NewMenu kinds={creatable} busy={creating !== null} onCreate={create} onImport={openImport} />
          )}
        </div>
      </div>

      <section
        id="results"
        aria-label={t('list.results')}
        aria-busy={latest.status === 'loading'}
        // 行のメニューを閉じた後に、その行が無くなっていたときの焦点の戻り先（actions.tsx）。
        tabIndex={-1}
        className="outline-none"
      >
        {state.status === 'error' ? (
          <div
            role="alert"
            className="mx-auto max-w-160 rounded-(--radius-box) bg-(--color-bg-sunken) px-7 py-8 text-center"
          >
            <p className="mb-4 font-semibold">{t('list.error')}</p>
            <Button variant="secondary" onClick={reload}>
              {t('list.retry')}
            </Button>
          </div>
        ) : state.status === 'loading' && items.length === 0 ? (
          <GridSkeleton view={view} />
        ) : nothingAtAll ? (
          <div className="mx-auto mt-2 max-w-160 text-center">
            <h2 className="mb-2 text-h2">{t('list.empty.title')}</h2>
            <p className="leading-loose text-(--color-text-sub)">
              {t('list.empty.body1')}
              <br />
              {t('list.empty.body2')}
            </p>
            <AgentGuide className="mt-7" />
          </div>
        ) : empty ? (
          <div className="mx-auto mt-2 max-w-160 text-center">
            {narrowed ? (
              <>
                <h2 className="mb-2 text-h2">{t('list.notFound.title')}</h2>
                <p className="mb-5 text-(--color-text-sub)">
                  {q ? t('list.notFound.body', { q }) : t('list.notFound.bodyNoQuery')}
                </p>
                <Button variant="secondary" onClick={clearFilters}>
                  {t('list.clearFilters')}
                </Button>
              </>
            ) : (
              <p className="text-(--color-text-sub)">
                {folderId
                  ? t(isProject ? 'list.emptyProject' : 'list.emptyFolder')
                  : filter === 'mine'
                    ? t('list.emptyMine')
                    : filter === 'starred'
                      ? t('list.emptyStarred')
                      : t('list.emptyShared')}
              </p>
            )}
          </div>
        ) : (
          <>
            {view === 'list' ? (
              <ArtifactTable
                items={items}
                actions={actions}
                meId={shell.me?.id ?? null}
                placeOf={placeIn}
                projects={projectsOn}
                fromOrg={fromOrg}
              />
            ) : (
              <ArtifactGrid
                items={items}
                actions={actions}
                meId={shell.me?.id ?? null}
                fromOrg={fromOrg}
                // フォルダの中では、どれも同じ置き場なので添えない。`off` の間は、名札を出さない。
                projectOf={projectsOn && !folderId ? projectName : undefined}
              />
            )}
            <div className="mt-7 flex flex-col items-center gap-3">
              <p className="text-caption text-muted-foreground" aria-live="polite">
                {t(state.status === 'ready' && state.nextCursor ? 'list.countMore' : 'list.count', {
                  count: items.length,
                })}
              </p>
              {state.status === 'ready' && state.nextCursor ? (
                <Button
                  variant="secondary"
                  onClick={loadMore}
                  disabled={state.loadingMore}
                  aria-busy={state.loadingMore}
                >
                  {state.loadingMore ? t('app.loading') : t('list.more')}
                </Button>
              ) : null}
              {state.status === 'ready' && state.moreFailed ? (
                <p role="alert" className="text-caption text-destructive">
                  {t('list.error')}
                </p>
              ) : null}
            </div>
          </>
        )}
      </section>
      {moveDialog}
      <ImportDialog
        open={importing}
        onOpenChange={setImporting}
        folderId={folderId}
        onCreated={reload}
        returnFocus={() => document.getElementById('import-open')}
      />
    </main>
  )
}

function NewTile({
  icon,
  tone,
  name,
  desc,
  busy = false,
  haspopup = false,
  shortcut,
  onClick,
}: {
  icon: ReactNode
  /** 種類の色（無ければ灰。「エージェントから作る」は種類ではないので灰のまま）。 */
  tone?: { icon: string; tile: string }
  name: string
  desc: string
  busy?: boolean
  haspopup?: boolean
  /** 1文字のキー（読み上げに伝える。aria-keyshortcuts）。 */
  shortcut?: string
  onClick: () => void
}) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onClick}
        aria-busy={busy || undefined}
        aria-haspopup={haspopup ? 'dialog' : undefined}
        aria-keyshortcuts={shortcut}
        className="group flex w-full flex-col rounded-(--radius-card) text-left outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
      >
        <span
          data-slot="new-tile-face"
          className={cn(
            'grid h-18 place-items-center rounded-(--radius-card) transition-colors duration-(--motion-fast) min-[521px]:h-24',
            tone
              ? [tone.tile, tone.icon]
              : 'bg-(--color-bg-sunken) text-foreground group-hover:bg-(--color-bg-pressed)',
          )}
        >
          {icon}
        </span>
        <span className="mt-2.5 px-1 font-semibold">{busy ? t('list.creating') : name}</span>
        <span className="px-1 text-caption text-balance text-muted-foreground [word-break:auto-phrase]">{desc}</span>
      </button>
    </li>
  )
}

function NewMenu({
  kinds,
  busy,
  onCreate,
  onImport,
}: {
  /** 作れる種類（組織の設定で、ページを除くことがある）。 */
  kinds: readonly ArtifactKind[]
  busy: boolean
  onCreate: (kind: ArtifactKind) => void
  onImport: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="big" disabled={busy} className="max-[520px]:w-(--size-hit-main) max-[520px]:px-0">
          <Plus className="size-4.5" aria-hidden="true" />
          <span className="max-[520px]:sr-only">{t('list.new')}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52 p-1.5">
        {kinds.map((k) => {
          const Icon = KIND_UI[k].icon
          return (
            <DropdownMenuItem key={k} onSelect={() => onCreate(k)}>
              <Icon aria-hidden="true" className={KIND_UI[k].tone.icon} />
              {t(KIND_UI[k].label)}
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onImport}>
          <FileUp aria-hidden="true" />
          {t('import.menu')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 道しるべ（中のフォルダの上。「プロジェクト › フォルダ」。押して戻れる。4.3、4.5）。一覧に無い親は出さない。 */
function Breadcrumb({ chain }: { chain: readonly Folder[] }) {
  return (
    <nav aria-label={t('folder.breadcrumb')} className="mb-2">
      <ol className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-small text-(--color-text-sub)">
        {chain.map((step, index) => {
          const last = index === chain.length - 1
          return (
            <li key={step.id} className="flex min-w-0 items-center gap-1">
              {last ? (
                <span aria-current="page" className="min-w-0 truncate font-medium text-foreground">
                  {step.name}
                </span>
              ) : (
                <>
                  <Link
                    to={`/?folder=${encodeURIComponent(step.id)}`}
                    className={cn(
                      'inline-flex min-h-8 min-w-0 items-center truncate rounded-(--radius-focus) px-1 hover:text-foreground hover:underline',
                      focusRing,
                    )}
                  >
                    {step.name}
                  </Link>
                  <ChevronRight className="size-4 flex-none" aria-hidden="true" />
                </>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

/** プロジェクトの頭の説明と、共有の状態の1行と、そこから行く操作（4.3。T4b-1）。止まっている間は、帯（T4b-2）。 */
function ProjectLead({ project }: { project: Folder }) {
  const summary = project.project
  if (!summary) return null
  return (
    <div className="-mt-2 mb-7 grid max-w-160 gap-1.5">
      {summary.description ? (
        <p className="break-words whitespace-pre-line text-(--color-text-sub)">{summary.description}</p>
      ) : null}
      <ProjectStateLine project={project} />
    </div>
  )
}

/** プロジェクトの「⋯」（整理だけのプロジェクト: 消す）。消す確かめの後、焦点はこのボタンへ戻す。 */
function ProjectMenu({ project }: { project: Folder }) {
  const shell = useShell()
  const trigger = useRef<HTMLButtonElement>(null)
  const [deleting, setDeleting] = useState(false)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton ref={trigger} label={t('project.menu', { name: project.name })} className="mt-1 flex-none">
            <Ellipsis className="size-4.5" aria-hidden="true" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56 p-1.5">
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2 aria-hidden="true" />
            {t('project.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteProjectDialog
        project={project}
        open={deleting}
        onOpenChange={setDeleting}
        limit={shell.topFolders}
        returnTo={trigger.current}
        reload={shell.reload}
      />
    </>
  )
}
