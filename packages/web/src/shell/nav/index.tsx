// 一覧・ごみ箱・設定を包む外枠（T1-5b）。左のメニュー（見本 U-C_01 の左）と、狭い幅の上の帯（U-C_13）。
// router.tsx が、`/`、`/trash`、`/settings` をこの `AppLayout` で包む。中の画面は <Outlet /> に出る。
//
// 左のメニュー: 印と名前 → 一覧、エージェントとつなぐ → スター（前の名前はピン留め。SPEC_projects T1）→ 最近使ったもの →
// フォルダ（全部の段が平らに並ぶ。右に「フォルダを作る」）→ 下に 保存容量（設定の使用量へ）、ごみ箱、設定、自分。
// 幅が 900px より狭いときは閉じて、上の帯の「メニューを開く」から横に出す。
// 切り替え `projectsMode` が `on` のときだけ、「フォルダ」の所が「プロジェクト」（いちばん上のフォルダだけ。右に
// 「プロジェクトを作る」。SPEC_projects 4.2。T4a）になる。`off` の間は、T4a の前の画面のまま（10章「切り替えと画面」）。
import { LOCALE_INFO, PRODUCT, TRANSLATION_ISSUE_URL } from '@app/shared'
import {
  Bot,
  ExternalLink,
  Folder,
  FolderPlus,
  HardDrive,
  Library,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Star,
  Trash2,
  Users,
} from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { BrandMark } from '@/components/brand-mark'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { APP_LOCALES, getLocale, type Locale, setLocale, t } from '@/i18n'
import { login } from '@/lib/login'
import { artifactPathFor } from '@/lib/kinds'
import { formatUsageBytes } from '@/lib/usage-bytes'
import { useOwnerEpoch } from '@/lib/memo'
import { prefetchFrom } from '@/lib/prefetch'
import { cn } from '@/lib/utils'
import { AgentGuide } from '@/shell/list/agent-guide'
import { NewFolderDialog } from '@/shell/list/folder-dialogs'
import { initialOf, KindIcon } from '@/shell/list/parts'
import { chainOf, flatFoldersOf, guestProjectsOf, projectsOf, unmanagedProjectsOf } from '@/shell/list/places'
import type { Folder as FolderRow } from '@/shell/list/api'
import { NoticesMenu, NoticesProvider } from '@/shell/notifications'
import { useCurrentOrg } from '@/lib/current-org'
import { readNavCollapsed, saveNavCollapsed } from './collapsed'
import { OrgSwitcher } from './org-switcher'
import { CreateClosedNotice, RenameNotice, StarRenameNotice } from './rename-notice'
import { ShellProvider, type StorageUsage, useShell, useShellData } from './shell-context'

const focusRing =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)'
const item = cn(
  'relative flex min-h-10 w-full items-center gap-3 rounded-(--radius-nav) px-(--size-nav-pad) font-medium text-(--color-text-sub) transition-colors duration-(--motion-fast) hover:bg-(--color-bg-pressed)',
  focusRing,
)
// 今いる所: 面の色に加えて、太字と左の黒い短い線（色だけで伝えない）。
const current =
  "aria-[current=page]:bg-(--color-bg-pressed) aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:before:absolute aria-[current=page]:before:top-3 aria-[current=page]:before:bottom-3 aria-[current=page]:before:left-1 aria-[current=page]:before:w-0.75 aria-[current=page]:before:rounded-(--radius-tick) aria-[current=page]:before:bg-(--color-on) aria-[current=page]:before:content-['']"
// 今いるのがプロジェクトの中のフォルダのとき: そのプロジェクトを、同じ形で示す（読み上げは「今いる場所」。aria-current=location）。
const currentWithin =
  "aria-[current=location]:bg-(--color-bg-pressed) aria-[current=location]:font-semibold aria-[current=location]:text-foreground aria-[current=location]:before:absolute aria-[current=location]:before:top-3 aria-[current=location]:before:bottom-3 aria-[current=location]:before:left-1 aria-[current=location]:before:w-0.75 aria-[current=location]:before:rounded-(--radius-tick) aria-[current=location]:before:bg-(--color-on) aria-[current=location]:before:content-['']"

/** 人が替わったら（ほかのタブでログインし直した）、メニューも中の画面も作り直す（前の人の中身を持ち越さない）。 */
export function AppLayout() {
  return <AppFrame key={useOwnerEpoch()} />
}

function AppFrame() {
  const data = useShellData()
  const org = useCurrentOrg()
  const [collapsed, setCollapsed] = useState(readNavCollapsed)
  // 畳む・開くを押した後の焦点: 押したボタンは見えなくなるので、反対のボタンへ移す（焦点が頁の頭へ落ちないように）。
  const frameRef = useRef<HTMLDivElement>(null)
  const toggled = useRef(false)
  const collapse = (next: boolean) => {
    toggled.current = true
    saveNavCollapsed(next)
    setCollapsed(next)
  }
  useLayoutEffect(() => {
    if (!toggled.current) return
    toggled.current = false
    frameRef.current?.querySelector<HTMLElement>(`[data-nav-toggle="${collapsed ? 'open' : 'close'}"] button`)?.focus()
  }, [collapsed])
  const [sheetOpen, setSheetOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [folderOpen, setFolderOpen] = useState(false)

  const openAgentGuide = useCallback(() => {
    setSheetOpen(false)
    setGuideOpen(true)
  }, [])
  const openNewFolder = useCallback(() => {
    setSheetOpen(false)
    setFolderOpen(true)
  }, [])

  return (
    <ShellProvider value={{ ...data, openAgentGuide, openNewFolder }}>
      <NoticesProvider>
        <a
          href="#main"
          className="absolute -top-20 left-3 z-50 rounded-(--radius-btn) bg-(--color-bg-paper) px-4.5 py-3 font-semibold shadow-(--shadow-float) focus:top-3"
        >
          {t('ui.skipToMain')}
        </a>
        {/* 広い幅の開閉: 左の列と上の帯の段の大きさを、同じ長さ・同じ曲線で動かす。メニューは幅を変えず、列の端に付いて横へ
            出入りする（中の文字を折り返し直さない）。隠れた側は `visibility: hidden`（押せない・読み上げない）。見えるように
            なる側は visibility をすぐ替える（替えた直後に焦点を移せるように）。 */}
        <div
          ref={frameRef}
          onPointerOver={prefetchFrom}
          onFocus={prefetchFrom}
          className={cn(
            'grid h-dvh w-full grid-rows-[auto_minmax(0,1fr)] overflow-x-clip',
            'min-[900px]:transition-[grid-template-columns,grid-template-rows] min-[900px]:duration-(--motion-base) min-[900px]:ease-(--motion-ease)',
            collapsed
              ? 'min-[900px]:grid-cols-[0px_minmax(0,1fr)] min-[900px]:grid-rows-[3.5rem_minmax(0,1fr)]'
              : 'min-[900px]:grid-cols-[var(--size-nav)_minmax(0,1fr)] min-[900px]:grid-rows-[0px_minmax(0,1fr)]',
          )}
        >
          <nav
            aria-label={t('nav.label')}
            aria-hidden={collapsed || undefined}
            inert={collapsed}
            data-nav-toggle="close"
            className={cn(
              'm-(--size-inset) mr-0 hidden min-h-0 w-[calc(var(--size-nav)-var(--size-inset))] flex-col overflow-y-auto rounded-(--radius-panel) border-r border-(--color-line-div) bg-(--color-bg-sunken) px-3 pt-4 pb-3 duration-(--motion-base) ease-(--motion-ease) min-[900px]:col-start-1 min-[900px]:row-span-2 min-[900px]:row-start-1 min-[900px]:flex',
              collapsed
                ? 'invisible -translate-x-(--size-nav) transition-[translate,visibility]'
                : 'transition-[translate]',
            )}
          >
            <NavContent onClose={() => collapse(true)} closeLabel={t('nav.close')} />
          </nav>
          <div
            data-nav-toggle="open"
            className={cn(
              'flex h-14 items-center gap-2 px-2 font-semibold duration-(--motion-base) ease-(--motion-ease) min-[900px]:col-start-2 min-[900px]:row-start-1',
              collapsed
                ? 'transition-opacity'
                : 'min-[900px]:invisible min-[900px]:opacity-0 min-[900px]:transition-[opacity,visibility]',
            )}
          >
            <IconButton
              label={t('nav.open')}
              aria-expanded={collapsed ? false : sheetOpen}
              onClick={() => {
                if (collapsed && window.matchMedia('(min-width: 900px)').matches) collapse(false)
                else setSheetOpen(true)
              }}
            >
              {collapsed ? <PanelLeftOpen className="size-4.5 max-[899px]:hidden" aria-hidden="true" /> : null}
              <Menu className={cn('size-4.5', collapsed && 'min-[900px]:hidden')} aria-hidden="true" />
            </IconButton>
            <Brand />
            <span className="min-w-0 flex-1" />
            {/* 狭い幅・メニューを畳んだとき: 知らせの印を上の帯に出す（左のメニューが見えないため。T2b-1）。 */}
            <NoticesMenu variant="icon" />
          </div>
          <div
            id="main"
            tabIndex={-1}
            className="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto outline-none min-[900px]:col-start-2 min-[900px]:row-start-2"
          >
            {/* 今の組織（TK-1b）が分かってから中の画面を出す（組織を言わずに一覧を読むと、全部の組織が混ざるため）。
                切り替えたら、中の画面を作り直す（前の組織の並び・フォルダ・読み込みを持ち越さない）。 */}
            {org.loaded ? <Outlet key={org.currentOrgId ?? 'none'} /> : null}
          </div>
        </div>

        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent
            side="left"
            className="w-(--size-nav) max-w-[85vw] gap-0 bg-(--color-bg-sunken) px-3 pt-4 pb-3"
            showCloseButton={false}
          >
            <SheetTitle className="sr-only">{t('nav.label')}</SheetTitle>
            <SheetDescription className="sr-only">{t('nav.label')}</SheetDescription>
            <nav aria-label={t('nav.label')} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <NavContent
                onClose={() => setSheetOpen(false)}
                closeLabel={t('nav.close')}
                onNavigate={() => setSheetOpen(false)}
              />
            </nav>
          </SheetContent>
        </Sheet>

        <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
          <DialogContent className="max-w-xl p-0 sm:max-w-xl">
            <DialogTitle className="sr-only">{t('agentGuide.title')}</DialogTitle>
            <DialogDescription className="sr-only">{t('list.tile.agent.desc')}</DialogDescription>
            <AgentGuide
              headingLevel={2}
              className="rounded-(--radius-float) px-7 pt-7 pb-6"
              onNavigate={() => setGuideOpen(false)}
            />
          </DialogContent>
        </Dialog>

        <NewFolderDialog
          open={folderOpen}
          onOpenChange={setFolderOpen}
          parentId={null}
          limit={data.topFolders}
          projects={data.projectsMode === 'on'}
          reload={data.reload}
        />
      </NoticesProvider>
    </ShellProvider>
  )
}

function Brand() {
  return (
    <span className="flex min-w-0 items-center gap-2.5 font-semibold">
      <BrandMark className="size-7.5" />
      <span className="truncate">{PRODUCT.name}</span>
    </span>
  )
}

/** 初めの読み込みの間の骨組み（読み上げない）。 */
function NavSkeleton({ className }: { className?: string }) {
  return (
    <div data-testid="nav-skeleton" aria-hidden="true" className={className}>
      {['w-16', 'w-36', 'w-28', 'w-40', 'w-32'].map((width) => (
        <div key={width} className="flex min-h-10 items-center px-(--size-nav-pad)">
          <span className={cn('h-3 rounded-full bg-(--color-bg-pressed)', width)} />
        </div>
      ))}
    </div>
  )
}

function NavContent({
  onClose,
  closeLabel,
  onNavigate,
}: {
  onClose: () => void
  closeLabel: string
  onNavigate?: () => void
}) {
  const shell = useShell()
  const projectsOn = shell.projectsMode === 'on'
  const starHeading = useRef<HTMLHeadingElement>(null)
  const location = useLocation()
  const [params] = useSearchParams()
  const folderId = location.pathname === '/' ? params.get('folder') : null
  const onList = location.pathname === '/' && !folderId
  // `off` の間: 全部の段のフォルダを平らに（今の組織の、見える行。10章の表）。
  const folders = flatFoldersOf(shell.folders)

  return (
    <>
      <div className="flex items-center gap-2.5 pt-1 pr-1 pb-4.5 pl-2">
        <Brand />
        <span className="min-w-0 flex-1" />
        <IconButton label={closeLabel} onClick={onClose}>
          <PanelLeftClose className="size-4.5" aria-hidden="true" />
        </IconButton>
      </div>
      <OrgSwitcher triggerClass={item} onNavigate={onNavigate} />
      <ul className="flex flex-col gap-0.5">
        <li>
          <Link to="/" aria-current={onList ? 'page' : undefined} className={cn(item, current)} onClick={onNavigate}>
            <Library className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{t('nav.list')}</span>
          </Link>
        </li>
        <li>
          <button type="button" aria-haspopup="dialog" className={item} onClick={shell.openAgentGuide}>
            <Bot className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words text-left">{t('nav.agents')}</span>
          </button>
        </li>
        <li>
          <NoticesMenu triggerClass={item} onNavigate={onNavigate} />
        </li>
      </ul>

      {shell.ready || shell.modeRead ? null : <NavSkeleton className="mt-5" />}
      {shell.ready && shell.starred.length > 0 ? (
        <>
          <h2
            ref={starHeading}
            tabIndex={projectsOn ? undefined : -1}
            data-testid="nav-starred-heading"
            className="mt-5 mb-0.5 flex min-h-9 items-center gap-2 px-(--size-nav-pad) font-sans text-caption font-medium text-muted-foreground outline-none"
          >
            <Star className="size-3.5 flex-none" aria-hidden="true" />
            {t('nav.starred')}
          </h2>
          {/* `off` の間: T1 の知らせ（今の場所）。閉じたら、焦点をスターの見出しへ（焦点が頁の頭へ落ちないように）。 */}
          {projectsOn ? null : <StarRenameNotice onDismissed={() => starHeading.current?.focus()} />}
          <ul className="flex flex-col gap-0.5">
            {shell.starred.map((star) => (
              <li key={star.id}>
                <Link to={artifactPathFor(star.kind, star.id)} title={star.title} className={item} onClick={onNavigate}>
                  <KindIcon kind={star.kind} />
                  <span className="min-w-0 flex-1 truncate">{star.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {shell.ready && shell.recent.length > 0 ? (
        <>
          <h2 className="mt-5 mb-0.5 flex min-h-9 items-center px-(--size-nav-pad) font-sans text-caption font-medium text-muted-foreground">
            {t('nav.recent')}
          </h2>
          <ul className="flex flex-col gap-0.5">
            {shell.recent.map((entry) => (
              <li key={entry.id}>
                <Link
                  to={artifactPathFor(entry.kind, entry.id)}
                  title={entry.title}
                  className={item}
                  onClick={onNavigate}
                >
                  <KindIcon kind={entry.kind} />
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {!shell.ready && !shell.modeRead ? null : projectsOn ? (
        <ProjectsSection folderId={folderId} onNavigate={onNavigate} />
      ) : (
        <>
          <h2 className="mt-5 mb-0.5 flex min-h-9 items-center pr-1 pl-(--size-nav-pad) font-sans text-caption font-medium text-muted-foreground">
            <span className="flex-1">{t('nav.folders')}</span>
            <IconButton label={t('nav.newFolder')} size="icon-sm" aria-haspopup="dialog" onClick={shell.openNewFolder}>
              <FolderPlus className="size-4" aria-hidden="true" />
            </IconButton>
          </h2>
          {shell.ready && folders.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {folders.map((folder) => (
                <li key={folder.id}>
                  <Link
                    to={`/?folder=${encodeURIComponent(folder.id)}`}
                    aria-current={folderId === folder.id ? 'page' : undefined}
                    title={folder.name}
                    className={cn(item, current)}
                    onClick={onNavigate}
                  >
                    <Folder className="size-4.5 flex-none" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : !shell.ready ? (
            <NavSkeleton />
          ) : (
            <p className="px-(--size-nav-pad) text-caption text-muted-foreground">{t('nav.foldersEmpty')}</p>
          )}
        </>
      )}
      {shell.failed ? (
        <p role="alert" className="mt-2 px-(--size-nav-pad) text-caption text-muted-foreground">
          {t('nav.readFailed')}{' '}
          <button
            type="button"
            className={cn('rounded-(--radius-focus) font-semibold underline', focusRing)}
            onClick={shell.reload}
          >
            {t('nav.retry')}
          </button>
        </p>
      ) : null}

      <div className="min-h-3 flex-1" />
      {shell.storage ? <StorageMeter usage={shell.storage} onNavigate={onNavigate} /> : null}
      <ul className="flex flex-col gap-0.5">
        <li>
          <NavLink to="/trash" className={cn(item, current)} onClick={onNavigate}>
            <Trash2 className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{t('nav.trash')}</span>
          </NavLink>
        </li>
        <li>
          <NavLink to="/settings" className={cn(item, current)} onClick={onNavigate}>
            <Settings className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{t('nav.settings')}</span>
          </NavLink>
        </li>
        <li>
          <MeMenu triggerClass={item} />
        </li>
      </ul>
    </>
  )
}

/**
 * 保存容量（今の組織の添付の合計）。押すと設定の使用量（`/settings#usage`）へ。
 * 量は文字で出し、棒は目安（`role="meter"`。読み上げは文字と同じ）。上限の無い項目は、使った量だけで棒を出さない。
 */
function StorageMeter({ usage, onNavigate }: { usage: StorageUsage; onNavigate?: () => void }) {
  const used = formatUsageBytes(usage.used)
  const max = usage.max
  const amount =
    max === null ? t('nav.storage.used', { used }) : t('nav.storage.of', { used, max: formatUsageBytes(max) })
  const ratio = max === null ? null : max <= 0 ? 1 : Math.min(1, usage.used / max)
  return (
    <div className="mb-1 grid gap-1.5 pb-1">
      <Link to="/settings#usage" className={item} onClick={onNavigate}>
        <HardDrive className="size-4.5 flex-none" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words">{t('nav.storage')}</span>
        {/* 棒があれば、量は棒が読み上げる（2度読まない）。 */}
        <span className="flex-none text-caption tabular-nums" aria-hidden={ratio === null ? undefined : true}>
          {amount}
        </span>
      </Link>
      {ratio === null || max === null ? null : (
        // biome-ignore lint/a11y/useSemanticElements: <meter> の棒は、ブラウザーごとに描き方が違い、色と角を揃えられない（役割と値は同じものを付ける）
        <div
          role="meter"
          aria-label={t('nav.storage')}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={Math.min(usage.used, max)}
          aria-valuetext={amount}
          className="mx-(--size-nav-pad) h-1.5 overflow-hidden rounded-full bg-(--color-bg-pressed)"
        >
          <div className="h-full rounded-full bg-(--color-on)" style={{ width: `${Math.round(ratio * 1000) / 10}%` }} />
        </div>
      )}
    </div>
  )
}

/**
 * 切り替えが `on` のときの「プロジェクト」の所（いちばん上のフォルダだけ。SPEC_projects 4.2、4.4。T4a）。
 * T4b-1: 共有のプロジェクトには人の印と、読み上げの「共有」。管理の人が居ない行（組織の管理者だけに届く）は
 * 「管理の人がいません」を添えて後ろに。ゲストとして入っているほかの組織のプロジェクトは、組織の名前を添えて別の見出しの下に。
 */
function ProjectsSection({ folderId, onNavigate }: { folderId: string | null; onNavigate?: () => void }) {
  const shell = useShell()
  const projectsHeading = useRef<HTMLHeadingElement>(null)
  const projects = projectsOf(shell.folders)
  const unmanaged = unmanagedProjectsOf(shell.folders)
  const guests = guestProjectsOf(shell.folders)
  // 今いるフォルダが入っているプロジェクト（一覧に無い置き場なら無し。ほかの組織のものも含む）。
  const top = chainOf(shell.folders, folderId)[0]
  const withinId = top && top.parentId === null ? top.id : null
  // 上限 0 の組織で、プロジェクトがあるとき（4.4。読み込み中・上限の分からないときは出さない）。
  const createClosed = shell.topFolders?.max === 0 && projects.length > 0
  const focusProjects = () => projectsHeading.current?.focus()
  const row = (project: FolderRow, note?: string) => (
    <li key={project.id}>
      <ProjectLink
        project={project}
        note={note}
        here={folderId === project.id ? 'page' : withinId === project.id ? 'location' : undefined}
        onNavigate={onNavigate}
      />
    </li>
  )
  return (
    <>
      <div className="mt-5 mb-0.5 flex min-h-9 items-center pr-1 pl-(--size-nav-pad)">
        <h2
          ref={projectsHeading}
          tabIndex={-1}
          data-testid="nav-projects-heading"
          className="flex-1 rounded-(--radius-focus) font-sans text-caption font-medium text-muted-foreground outline-none"
        >
          {t('nav.projects')}
        </h2>
        {/* 作れない組織でも隠さない（押すと、作れないことと案内を出す。4.2）。 */}
        <IconButton label={t('nav.newProject')} size="icon-sm" aria-haspopup="dialog" onClick={shell.openNewFolder}>
          <FolderPlus className="size-4" aria-hidden="true" />
        </IconButton>
      </div>
      {/* 閉じたら、焦点をプロジェクトの見出しへ（閉じるボタンが消えて、焦点が頁の頭へ落ちないように）。 */}
      <RenameNotice onDismissed={focusProjects} />
      {createClosed ? <CreateClosedNotice onDismissed={focusProjects} /> : null}
      {shell.ready && (projects.length > 0 || unmanaged.length > 0) ? (
        <ul className="flex flex-col gap-0.5">
          {projects.map((project) => row(project))}
          {unmanaged.map((project) => row(project, t('projectShare.nav.needsManager')))}
        </ul>
      ) : !shell.ready ? (
        <NavSkeleton />
      ) : (
        <p className="px-(--size-nav-pad) text-caption text-muted-foreground">{t('nav.projectsEmpty')}</p>
      )}
      {shell.ready && guests.length > 0 ? (
        <>
          <h2
            data-testid="nav-guest-projects-heading"
            className="mt-4 mb-0.5 flex min-h-9 items-center px-(--size-nav-pad) font-sans text-caption font-medium text-muted-foreground"
          >
            {t('projectShare.nav.guestProjects')}
          </h2>
          <ul className="flex flex-col gap-0.5">
            {guests.map((project) =>
              row(project, project.org?.name ? t('org.from', { name: project.org.name }) : t('org.fromPersonal')),
            )}
          </ul>
        </>
      ) : null}
    </>
  )
}

/** 左のメニューのプロジェクトの1行。共有のもの（止まっている間も）は人の印と、読み上げの「共有」。`note` は2行目の添え書き。 */
function ProjectLink({
  project,
  note,
  here,
  onNavigate,
}: {
  project: FolderRow
  note?: string
  here: 'page' | 'location' | undefined
  onNavigate?: () => void
}) {
  const shared = project.project?.state === 'on' || project.project?.state === 'paused'
  const Icon = shared ? Users : Folder
  return (
    <Link
      to={`/?folder=${encodeURIComponent(project.id)}`}
      aria-current={here}
      title={project.name}
      className={cn(item, current, currentWithin)}
      onClick={onNavigate}
    >
      <Icon className="size-4.5 flex-none" aria-hidden="true" data-testid={shared ? 'nav-project-shared' : undefined} />
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          {project.name}
          {shared ? <span className="sr-only">{` ${t('projectShare.nav.shared')}`}</span> : null}
        </span>
        {note ? <span className="block truncate text-caption text-muted-foreground">{note}</span> : null}
      </span>
      {/* 止まっていることは、色や印だけにせず、言葉で添える（5.5）。 */}
      {project.project?.state === 'paused' ? (
        <span
          data-testid="nav-project-paused"
          className="flex-none rounded-(--radius-chip) bg-(--color-bg-pressed) px-1.5 text-caption text-(--color-text-sub)"
        >
          {t('projectShare.nav.paused')}
        </span>
      ) : null}
    </Link>
  )
}

/** 「自分」のメニュー: 名前、画面の言葉の切り替え、ログアウト（ログインの提供元のログアウトへ送る。lib/login.ts）。 */
function MeMenu({ triggerClass }: { triggerClass: string }) {
  const { me } = useShell()
  const [locale, setLocaleState] = useState<Locale>(getLocale())
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={triggerClass} aria-label={t('nav.meMenu')}>
          <span
            aria-hidden="true"
            className="grid size-7 flex-none place-items-center rounded-(--radius-chip) bg-(--color-bg-pressed) text-caption font-bold text-foreground"
          >
            {initialOf(me?.name ?? t('nav.me'))}
          </span>
          <span className="min-w-0 flex-1 break-words text-left">{t('nav.me')}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-60 p-1.5">
        {me?.name || me?.email ? (
          <>
            <DropdownMenuLabel className="grid">
              {me.name ? <span className="truncate font-semibold">{me.name}</span> : null}
              {me.email ? <span className="truncate text-caption text-muted-foreground">{me.email}</span> : null}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuLabel className="text-caption text-muted-foreground">{t('nav.language')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(value) => {
            const next = value as Locale
            setLocale(next)
            setLocaleState(next)
            // 言葉は描くときに読むので、画面を読み直して全部を切り替える。
            window.location.reload()
          }}
        >
          {APP_LOCALES.map((code) => {
            const info = LOCALE_INFO[code]
            return (
              <DropdownMenuRadioItem key={code} value={code} lang={code}>
                <span className="min-w-0 flex-1 break-words">{info.nativeName}</span>
                {info.tier === 'beta' ? (
                  <span className="ml-2 flex-none rounded-(--radius-chip) bg-(--color-bg-pressed) px-1.5 text-caption text-muted-foreground">
                    {t('nav.language.beta')}
                  </span>
                ) : null}
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
        <DropdownMenuItem asChild>
          <a
            href={TRANSLATION_ISSUE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-caption text-muted-foreground"
          >
            <ExternalLink className="size-4" aria-hidden="true" />
            {t('nav.language.report')}
            <span className="sr-only">{t('nav.language.opensNewTab')}</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            login.signOut().catch(() => toast.error(t('nav.signOutFailed')))
          }}
        >
          <LogOut className="size-4" aria-hidden="true" />
          {t('nav.signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
