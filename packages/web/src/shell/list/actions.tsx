// カード・行のメニュー（開く、リンクをコピー、複製、移す、ピン留め、ごみ箱へ）と、その動き。
// 出すかどうかは役割の目安（@app/shared の canRole）で決める。本当の判定はサーバー（断られたら理由を出す）。
import { canRole } from '@app/shared'
import {
  Copy,
  CopyPlus,
  Ellipsis,
  ExternalLink,
  Folder,
  FolderClosed,
  FolderInput,
  Star,
  StarOff,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { t } from '@/i18n'
import { duplicateTarget } from '@/lib/current-org'
import { cn } from '@/lib/utils'
import { useShell } from '@/shell/nav/shell-context'
import { type ArtifactItem, artifactPath, type Folder as FolderRow, failureReason, listApi } from './api'
import { chainOf, flatFoldersOf, folderTree } from './places'

export interface ArtifactActions {
  open: (item: ArtifactItem) => void
  copyLink: (item: ArtifactItem) => void
  duplicate: (item: ArtifactItem) => void
  askMove: (item: ArtifactItem) => void
  /** スターを付ける／外す（SPEC_projects T1。前の名前はピン留め）。 */
  toggleStar: (item: ArtifactItem) => void
  trash: (item: ArtifactItem) => void
  /** 行のメニューが開いた・閉じた（開いている間、一覧は描き直しを後に回す。R21）。 */
  menuOpenChange: (open: boolean) => void
}

/** メニューの動き。`changed` は、一覧を読み直す合図（ピン・移動・ごみ箱・複製のあと）。 */
export function useArtifactActions(changed: () => void) {
  const navigate = useNavigate()
  const shell = useShell()
  const [moving, setMoving] = useState<ArtifactItem | null>(null)
  // 開いている行のメニューの数（閉じる知らせと開く知らせが前後しても数え違えないよう、数で持つ）。
  const [openMenus, setOpenMenus] = useState(0)
  const menuOpenChange = useCallback((open: boolean) => setOpenMenus((n) => Math.max(0, n + (open ? 1 : -1))), [])

  const fail = (error: unknown) => toast.error(t('toast.failed', { reason: failureReason(error) }))

  const actions: ArtifactActions = {
    open: (item) => navigate(artifactPath(item)),
    copyLink: (item) => {
      const done = () => toast.success(t('toast.linkCopied'))
      const failed = () => toast.error(t('toast.copyFailed', { url: item.url }))
      try {
        navigator.clipboard.writeText(item.url).then(done, failed)
      } catch {
        failed()
      }
    },
    duplicate: (item) => {
      listApi.duplicate(item, duplicateTarget(item.orgId)).then((copy) => {
        changed()
        toast.success(t('toast.duplicated', { title: item.title }), {
          action: { label: t('toast.openCopy'), onClick: () => navigate(artifactPath(copy)) },
        })
      }, fail)
    },
    askMove: (item) => setMoving(item),
    toggleStar: (item) => {
      listApi.star(item.id, !item.starred).then(() => {
        changed()
        shell.reload()
        toast.success(t(item.starred ? 'toast.unstarred' : 'toast.starred'))
      }, fail)
    },
    menuOpenChange,
    trash: (item) => {
      listApi.trash(item.id).then(() => {
        changed()
        if (item.starred) shell.reload()
        toast.success(t('toast.trashed', { title: item.title }), {
          action: {
            label: t('toast.undo'),
            onClick: () => {
              listApi.restore(item.id).then(() => {
                changed()
                if (item.starred) shell.reload()
                toast.success(t('toast.restored', { title: item.title }))
              }, fail)
            },
          },
        })
      }, fail)
    },
  }

  const moveDialog = (
    <MoveDialog
      item={moving}
      onClose={() => setMoving(null)}
      onMove={(item, folderId, folderName) => {
        listApi.move(item, folderId).then(() => {
          setMoving(null)
          changed()
          toast.success(t('toast.moved', { folder: folderName }))
        }, fail)
      }}
    />
  )
  return { actions, moveDialog, menuOpen: openMenus > 0 }
}

/** カード・行の「⋯」のメニュー。名前は「（題） のメニュー」と読む。 */
export function ArtifactMenu({
  item,
  actions,
  className,
}: {
  item: ArtifactItem
  actions: ArtifactActions
  className?: string
}) {
  const { projectsMode } = useShell()
  const owner = canRole(item.role, 'meta.move')
  const canTrash = canRole(item.role, 'artifact.trash')
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 開いたまま行が消えた（ほかの画面へ移ったなど）ときも、「開いている」の数を戻す（一覧が止まったままにならない）。
  const openRef = useRef(false)
  const { menuOpenChange } = actions
  useEffect(
    () => () => {
      if (openRef.current) menuOpenChange(false)
    },
    [menuOpenChange],
  )
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (openRef.current === open) return
        openRef.current = open
        menuOpenChange(open)
      }}
    >
      <DropdownMenuTrigger asChild>
        <IconButton
          ref={triggerRef}
          label={t('list.menuFor', { title: item.title })}
          size="icon-sm"
          className={cn('relative z-10', className)}
        >
          <Ellipsis className="size-4.5" aria-hidden="true" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-56 p-1.5"
        onCloseAutoFocus={(event) => {
          // 閉じた後に、行が無くなっていた（閉じて描き直した並びに、この行が無い）ときは、焦点を一覧の欄へ（body に落とさない）。
          if (triggerRef.current?.isConnected) return
          event.preventDefault()
          document.getElementById('results')?.focus({ preventScroll: true })
        }}
      >
        <DropdownMenuItem onSelect={() => actions.open(item)}>
          <ExternalLink aria-hidden="true" />
          {t('menu.open')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.copyLink(item)}>
          <Copy aria-hidden="true" />
          {t('menu.copyLink')}
        </DropdownMenuItem>
        {canRole(item.role, 'artifact.duplicate') ? (
          <DropdownMenuItem onSelect={() => actions.duplicate(item)}>
            <CopyPlus aria-hidden="true" />
            {t('menu.duplicate')}
          </DropdownMenuItem>
        ) : null}
        {owner ? (
          <DropdownMenuItem onSelect={() => actions.askMove(item)}>
            <FolderInput aria-hidden="true" />
            {t(projectsMode === 'on' ? 'menu.movePlace' : 'menu.move')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => actions.toggleStar(item)}>
          {item.starred ? <StarOff aria-hidden="true" /> : <Star aria-hidden="true" />}
          {t(item.starred ? 'menu.unstar' : 'menu.star')}
        </DropdownMenuItem>
        {canTrash ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => actions.trash(item)}>
              <Trash2 aria-hidden="true" />
              {t('menu.trash')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 移すダイアログの段の字下げ（深さ 0 から。フォルダは 8 段まで）。 */
const INDENT = ['ps-3', 'ps-9', 'ps-15', 'ps-21', 'ps-27', 'ps-33', 'ps-39', 'ps-45'] as const

/**
 * 移す（SPEC_projects 4.3）。行き先は、組織の直下、プロジェクト、その中のフォルダ（段を字下げで出す）。選ぶのは丸い選択（矢印で動く）。
 * 今の置き場がフォルダの一覧に無い（見えない置き場。6章の「既知で、許すこと」）ときは、どれも選ばずに開き、名前も出さない。
 * 選ぶまで「移す」は押せない（黙って直下へ移さない）。
 * 切り替えが `off` の間は、T4a の前の平らな並びと文言（「フォルダなし」と、全部の段のフォルダ。10章の表）。今の置き場が一覧に
 * 無いときに選ばずに開くこと、選ぶまで押せないことは、切り替えによらない。
 */
/**
 * 移す先と今の置き場で、開ける人がどう変わるか（SPEC_projects 4.3。T4b-1。`on` のときだけ）。
 * 共有のプロジェクトへ入れる: そのプロジェクトの人数（組織の外の人が居れば、そう添える。外の人の数は口に無い）。
 * 共有のプロジェクトから出す: 今のメンバーは開けなくなる。同じプロジェクトの中で動かすときは、何も言わない。
 */
export function movePeopleText(folders: readonly FolderRow[], from: string | null, to: string | null): string[] {
  const top = (id: string | null) => {
    const head = chainOf(folders, id)[0]
    return head && head.parentId === null ? head : undefined
  }
  const before = top(from)
  const after = top(to)
  if (before?.id === after?.id) return []
  const shared = (folder: FolderRow | undefined) =>
    folder?.project?.state === 'on' || folder?.project?.state === 'paused'
  const lines: string[] = []
  if (after && shared(after) && after.project) {
    const count = after.project.memberCount
    lines.push(t(after.project.hasGuests ? 'projectShare.move.intoGuests' : 'projectShare.move.into', { count }))
  }
  if (shared(before)) lines.push(t('projectShare.move.out'))
  return lines
}

/**
 * 共有が止まっているプロジェクトの中か（ほかから入れられない。SPEC_projects 5.5）。同じプロジェクトの中で動かすのと、
 * 出すのはできるので、今の置き場と同じプロジェクトなら false。
 */
export function isPausedPlace(folders: readonly FolderRow[], from: string | null, to: string): boolean {
  const top = chainOf(folders, to)[0]
  return top?.project?.state === 'paused' && chainOf(folders, from)[0]?.id !== top.id
}

function MoveDialog({
  item,
  onClose,
  onMove,
}: {
  item: ArtifactItem | null
  onClose: () => void
  onMove: (item: ArtifactItem, folderId: string | null, folderName: string) => void
}) {
  const { folders, projectsMode } = useShell()
  const projectsOn = projectsMode === 'on'
  const name = useId()
  const [choice, setChoice] = useState<string | null>(null)
  const tree = projectsOn
    ? folderTree(folders, item?.orgId ?? null)
    : flatFoldersOf(folders)
        .filter((folder) => !item || folder.orgId === item.orgId)
        .map((folder) => ({ folder, depth: 0 }))
  const nameOf = new Map(tree.map((row) => [row.folder.id, row.folder.name]))
  const options: { id: string; name: string; depth: number; parent: string | null; paused: boolean }[] = [
    { id: '', name: t(projectsOn ? 'move.root' : 'list.noFolder'), depth: 0, parent: null, paused: false },
    ...tree.map((row) => ({
      id: row.folder.id,
      name: row.folder.name,
      depth: row.depth,
      parent: !projectsOn || row.folder.parentId === null ? null : (nameOf.get(row.folder.parentId) ?? null),
      paused: projectsOn && isPausedPlace(folders, item?.folderId ?? null, row.folder.id),
    })),
  ]
  const title = t(projectsOn ? 'move.titlePlace' : 'move.title')
  const current = item?.folderId ?? ''
  const currentListed = options.some((option) => option.id === current)
  const selected = choice ?? (currentListed ? current : null)
  const target = selected === null ? undefined : options.find((option) => option.id === selected && !option.paused)
  const people = projectsOn && item && target ? movePeopleText(folders, item.folderId ?? null, target.id || null) : []
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) {
          setChoice(null)
          onClose()
        }
      }}
    >
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!item || !target) return
            setChoice(null)
            onMove(item, target.id || null, target.name)
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {t('move.description', { title: item?.title ?? '' })}
              {projectsOn && item && !currentListed ? ` ${t('move.currentHidden')}` : ''}
            </DialogDescription>
          </DialogHeader>
          <fieldset className={projectsOn ? 'grid max-h-[50vh] gap-1 overflow-y-auto' : 'grid gap-1'}>
            <legend className="sr-only">{title}</legend>
            {options.map((option) => (
              <label
                key={option.id || 'none'}
                // 段は字下げで出す（読み上げには、どこの中かを、名前の後の文で伝える）。
                className={cn(
                  'flex min-h-11 items-center gap-3 rounded-(--radius-item) has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)',
                  option.paused ? 'text-(--color-text-sub)' : 'cursor-pointer hover:bg-accent',
                  projectsOn ? ['pr-3', INDENT[Math.min(option.depth, INDENT.length - 1)]] : 'px-3',
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={option.id}
                  checked={selected === option.id}
                  disabled={option.paused}
                  onChange={() => setChoice(option.id)}
                  className={cn('size-5 accent-(--color-on) outline-none', projectsOn && 'flex-none')}
                />
                {!projectsOn ? (
                  <span className="truncate">{option.name}</span>
                ) : option.id === '' ? null : option.depth === 0 ? (
                  <FolderClosed className="size-4.5 flex-none text-(--color-text-sub)" aria-hidden="true" />
                ) : (
                  <Folder className="size-4 flex-none text-(--color-text-sub)" aria-hidden="true" />
                )}
                {projectsOn ? <span className="min-w-0 truncate">{option.name}</span> : null}
                {option.parent ? (
                  <span className="sr-only">{` ${t('move.inside', { name: option.parent })}`}</span>
                ) : null}
                {/* 選べない理由を、色だけにせず言葉で添える（左のメニューと同じ印）。 */}
                {option.paused ? (
                  <span className="flex-none rounded-(--radius-chip) bg-(--color-bg-pressed) px-1.5 text-caption">
                    {` ${t('projectShare.nav.paused')}`}
                  </span>
                ) : null}
              </label>
            ))}
          </fieldset>
          {people.length > 0 ? (
            <div data-testid="move-people" className="grid gap-1 text-small text-(--color-text-sub)">
              {people.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setChoice(null)
                onClose()
              }}
            >
              {t('ui.cancel')}
            </Button>
            <Button type="submit" disabled={!target}>
              {t('move.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
