// 一覧・ごみ箱・設定を包む外枠（T1-5b）。左のメニュー（見本 U-C_01 の左）と、狭い幅の上の帯（U-C_13）。
// router.tsx が、`/`、`/trash`、`/settings` をこの `AppLayout` で包む。中の画面は <Outlet /> に出る。
//
// 左のメニュー: 印と名前 → 一覧、エージェントとつなぐ → ピン留め → フォルダ（右に「フォルダを作る」）→
// 下に ごみ箱、設定、自分。幅が 900px より狭いときは閉じて、上の帯の「メニューを開く」から横に出す。
import { PRODUCT } from '@app/shared'
import {
  Bot,
  Folder,
  FolderPlus,
  Library,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Trash2,
} from 'lucide-react'
import { useCallback, useId, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { getLocale, type Locale, setLocale, t } from '@/i18n'
import { login } from '@/lib/login'
import { artifactPathFor } from '@/lib/kinds'
import { cn } from '@/lib/utils'
import { AgentGuide } from '@/shell/list/agent-guide'
import { failureReason, listApi } from '@/shell/list/api'
import { initialOf, KindIcon } from '@/shell/list/parts'
import { NoticesMenu, NoticesProvider } from '@/shell/notifications'
import { currentOrgId, useCurrentOrg } from '@/lib/current-org'
import { OrgSwitcher } from './org-switcher'
import { ShellProvider, useShell, useShellData } from './shell-context'

const focusRing =
  'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)'
const item = cn(
  'relative flex min-h-10 w-full items-center gap-3 rounded-(--radius-nav) px-(--size-nav-pad) font-medium text-(--color-text-sub) transition-colors duration-(--motion-fast) hover:bg-(--color-bg-pressed)',
  focusRing,
)
// 今いる所: 面の色に加えて、太字と左の黒い短い線（色だけで伝えない）。
const current =
  "aria-[current=page]:bg-(--color-bg-pressed) aria-[current=page]:font-semibold aria-[current=page]:text-foreground aria-[current=page]:before:absolute aria-[current=page]:before:top-3 aria-[current=page]:before:bottom-3 aria-[current=page]:before:left-1 aria-[current=page]:before:w-0.75 aria-[current=page]:before:rounded-(--radius-tick) aria-[current=page]:before:bg-(--color-on) aria-[current=page]:before:content-['']"

export function AppLayout() {
  const data = useShellData()
  const org = useCurrentOrg()
  const [collapsed, setCollapsed] = useState(false)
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
        <div
          className={cn(
            'grid h-dvh w-full grid-rows-[auto_minmax(0,1fr)]',
            !collapsed && 'min-[900px]:grid-cols-[var(--size-nav)_minmax(0,1fr)] min-[900px]:grid-rows-1',
          )}
        >
          {collapsed ? null : (
            <nav
              aria-label={t('nav.label')}
              className="m-(--size-inset) mr-0 hidden min-h-0 flex-col overflow-y-auto rounded-(--radius-panel) border-r border-(--color-line-div) bg-(--color-bg-sunken) px-3 pt-4 pb-3 min-[900px]:flex"
            >
              <NavContent onClose={() => setCollapsed(true)} closeLabel={t('nav.close')} />
            </nav>
          )}
          <div className={cn('flex h-14 items-center gap-2 px-2 font-semibold', !collapsed && 'min-[900px]:hidden')}>
            <IconButton
              label={t('nav.open')}
              aria-expanded={collapsed ? false : sheetOpen}
              onClick={() => {
                if (collapsed && window.matchMedia('(min-width: 900px)').matches) setCollapsed(false)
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
          <div id="main" tabIndex={-1} className="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto outline-none">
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

        <NewFolderDialog open={folderOpen} onOpenChange={setFolderOpen} reload={data.reload} />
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
  const location = useLocation()
  const [params] = useSearchParams()
  const folderId = location.pathname === '/' ? params.get('folder') : null
  const onList = location.pathname === '/' && !folderId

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
            <span className="min-w-0 flex-1 truncate">{t('nav.list')}</span>
          </Link>
        </li>
        <li>
          <button type="button" aria-haspopup="dialog" className={item} onClick={shell.openAgentGuide}>
            <Bot className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-left">{t('nav.agents')}</span>
          </button>
        </li>
        <li>
          <NoticesMenu triggerClass={item} onNavigate={onNavigate} />
        </li>
      </ul>

      {shell.pinned.length > 0 ? (
        <>
          <h2 className="mt-5 mb-0.5 flex min-h-9 items-center px-(--size-nav-pad) font-sans text-caption font-medium text-muted-foreground">
            {t('nav.pinned')}
          </h2>
          <ul className="flex flex-col gap-0.5">
            {shell.pinned.map((pin) => (
              <li key={pin.id}>
                <Link to={artifactPathFor(pin.kind, pin.id)} title={pin.title} className={item} onClick={onNavigate}>
                  <KindIcon kind={pin.kind} />
                  <span className="min-w-0 flex-1 truncate">{pin.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <h2 className="mt-5 mb-0.5 flex min-h-9 items-center pr-1 pl-(--size-nav-pad) font-sans text-caption font-medium text-muted-foreground">
        <span className="flex-1">{t('nav.folders')}</span>
        <IconButton label={t('nav.newFolder')} size="icon-sm" aria-haspopup="dialog" onClick={shell.openNewFolder}>
          <FolderPlus className="size-4" aria-hidden="true" />
        </IconButton>
      </h2>
      {shell.folders.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {shell.folders.map((folder) => (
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
      ) : (
        <p className="px-(--size-nav-pad) text-caption text-muted-foreground">{t('nav.foldersEmpty')}</p>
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
      <ul className="flex flex-col gap-0.5">
        <li>
          <NavLink to="/trash" className={cn(item, current)} onClick={onNavigate}>
            <Trash2 className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{t('nav.trash')}</span>
          </NavLink>
        </li>
        <li>
          <NavLink to="/settings" className={cn(item, current)} onClick={onNavigate}>
            <Settings className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{t('nav.settings')}</span>
          </NavLink>
        </li>
        <li>
          <MeMenu triggerClass={item} />
        </li>
      </ul>
    </>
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
          <span className="min-w-0 flex-1 truncate text-left">{t('nav.me')}</span>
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
          <DropdownMenuRadioItem value="ja" lang="ja">
            日本語
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="en" lang="en">
            English
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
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

function NewFolderDialog({
  open,
  onOpenChange,
  reload,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  reload: () => void
}) {
  const navigate = useNavigate()
  const inputId = useId()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const close = (next: boolean) => {
    if (!next) setName('')
    onOpenChange(next)
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            const value = name.trim()
            if (!value || busy) return
            setBusy(true)
            listApi.createFolder(value, currentOrgId()).then(
              (folder) => {
                setBusy(false)
                close(false)
                reload()
                toast.success(t('folder.created', { name: folder.name }))
                navigate(`/?folder=${encodeURIComponent(folder.id)}`)
              },
              (error) => {
                setBusy(false)
                toast.error(t('folder.failed', { reason: failureReason(error) }))
              },
            )
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('folder.dialogTitle')}</DialogTitle>
            <DialogDescription className="sr-only">{t('folder.nameLabel')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor={inputId} className="text-small font-medium">
              {t('folder.nameLabel')}
            </label>
            <input
              id={inputId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              required
              className="h-(--size-hit-main) rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-4 text-foreground outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => close(false)}>
              {t('ui.cancel')}
            </Button>
            <Button type="submit" disabled={busy || name.trim() === ''}>
              {t('folder.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
