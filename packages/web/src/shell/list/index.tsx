// 一覧（T1-5b）。道は /（router.tsx。触らない）。見本: t0-6/png/U-C_01（タイル）、U-C_02（リスト）、
// U-C_03（空）、U-C_12（暗い画面）、U-C_13（スマホ幅）、U-C_17（焦点の輪）。
// 骨組みは設計書の案2: 大きな題 → 新しく作る（タイル3つ）→ 絞り込みのタブと道具 → カードの格子かリスト。
import type { ArtifactKind } from '@app/shared'
import { Bot, FileUp, Plus, Search } from 'lucide-react'
import { type ReactNode, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ImportDialog } from '@/doc/import'
import { t } from '@/i18n'
import { KIND_UI } from '@/lib/kinds'
import { useSingleKeys, useSingleKeysOn } from '@/lib/single-keys'
import { useCurrentOrg } from '@/lib/current-org'
import { useShell } from '@/shell/nav/shell-context'
import { useArtifactActions } from './actions'
import { AgentGuide } from './agent-guide'
import { useCreatableKinds } from './creatable'
import {
  type ArtifactItem,
  artifactPath,
  failureReason,
  type KindFilter,
  type ListedOrg,
  type ListFilter,
  type ListSort,
  listApi,
} from './api'
import { ArtifactGrid, ArtifactTable, GridSkeleton } from './results'
import { FilterSortMenu, FilterTabs, ViewToggle } from './tools'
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

export function ListPage() {
  const navigate = useNavigate()
  const shell = useShell()
  const [params] = useSearchParams()
  const folderId = params.get('folder')
  const folder = folderId ? shell.folders.find((value) => value.id === folderId) : undefined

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

  // 今の組織（TK-1b）。「共有されたもの」は、ゲストとして見えるほかの組織のものも出す（F6 の 3）。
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
    guestOrgs: filter === 'shared',
  })
  const { actions, moveDialog, menuOpen } = useArtifactActions(reload)
  const fromOrg = (item: ArtifactItem) => fromOrgText(item, orgId, listedOrgs)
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
    if (creating || creatingRef.current) return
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

  const narrowed = q !== '' || kind !== 'all' || sort !== 'updated'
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

  return (
    <main className="min-w-0 px-5 pt-3 pb-10 min-[900px]:px-(--size-page-pad) min-[900px]:pt-8 min-[900px]:pb-12">
      <h1 className="mb-5 font-display text-h1 tracking-tight max-[520px]:text-h2 min-[900px]:mb-6">
        {folder ? folder.name : t('list.title')}
      </h1>

      <section aria-labelledby="new-heading">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="new-heading" className="font-sans text-small font-medium text-muted-foreground">
            {t('list.new')}
          </h2>
          {/* 取り込み（T2b-11）。タイルの並びを崩さないよう、見出しの横の控えめなボタンにする。 */}
          <Button id="import-open" variant="ghost" size="sm" aria-haspopup="dialog" onClick={() => setImporting(true)}>
            <FileUp aria-hidden="true" />
            {t('import.tile')}
            {/* 読み上げには、何から取り込むかも伝える。 */}
            <span className="sr-only">{t('import.tile.desc')}</span>
          </Button>
        </div>
        <ul className="mb-8 grid grid-cols-2 gap-4 min-[900px]:flex min-[900px]:flex-wrap min-[900px]:gap-(--size-gap)">
          {creatable.map((k) => {
            const ui = KIND_UI[k]
            const Icon = ui.icon
            return (
              <NewTile
                key={k}
                icon={<Icon className="size-6" strokeWidth={1.75} aria-hidden="true" />}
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

      <div className="mb-6 flex flex-wrap items-center gap-2.5 border-b border-(--color-line-div)">
        <FilterTabs value={filter} onChange={setFilter} />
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
          <FilterSortMenu kind={kind} sort={sort} onKind={setKind} onSort={setSort} />
          <ViewToggle value={view} />
          <NewMenu kinds={creatable} busy={creating !== null} onCreate={create} onImport={() => setImporting(true)} />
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
                {folderId ? t('list.emptyFolder') : filter === 'mine' ? t('list.emptyMine') : t('list.emptyShared')}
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
                folders={shell.folders}
                fromOrg={fromOrg}
              />
            ) : (
              <ArtifactGrid items={items} actions={actions} meId={shell.me?.id ?? null} fromOrg={fromOrg} />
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
  name,
  desc,
  busy = false,
  haspopup = false,
  shortcut,
  onClick,
}: {
  icon: ReactNode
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
        className="group flex w-full flex-col rounded-(--radius-card) text-left outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus) min-[900px]:w-47"
      >
        <span className="grid h-18 place-items-center rounded-(--radius-card) bg-(--color-bg-sunken) text-foreground transition-colors duration-(--motion-fast) group-hover:bg-(--color-bg-pressed) min-[521px]:h-24">
          {icon}
        </span>
        <span className="mt-2.5 px-1 font-semibold">{busy ? t('list.creating') : name}</span>
        <span className="px-1 text-caption text-muted-foreground">{desc}</span>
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
              <Icon aria-hidden="true" />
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
