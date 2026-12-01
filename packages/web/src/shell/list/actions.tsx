// カード・行のメニュー（開く、リンクをコピー、複製、フォルダへ移す、ピン留め、ごみ箱へ）と、その動き。
// 出すかどうかは役割の目安（@app/shared の canRole）で決める。本当の判定はサーバー（断られたら理由を出す）。
import { canRole } from '@app/shared'
import { Copy, CopyPlus, Ellipsis, ExternalLink, FolderInput, Pin, PinOff, Trash2 } from 'lucide-react'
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
import { type ArtifactItem, artifactPath, failureReason, listApi } from './api'

export interface ArtifactActions {
  open: (item: ArtifactItem) => void
  copyLink: (item: ArtifactItem) => void
  duplicate: (item: ArtifactItem) => void
  askMove: (item: ArtifactItem) => void
  togglePin: (item: ArtifactItem) => void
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
    togglePin: (item) => {
      listApi.pin(item.id, !item.pinned).then(() => {
        changed()
        shell.reload()
        toast.success(t(item.pinned ? 'toast.unpinned' : 'toast.pinned'))
      }, fail)
    },
    menuOpenChange,
    trash: (item) => {
      listApi.trash(item.id).then(() => {
        changed()
        if (item.pinned) shell.reload()
        toast.success(t('toast.trashed', { title: item.title }), {
          action: {
            label: t('toast.undo'),
            onClick: () => {
              listApi.restore(item.id).then(() => {
                changed()
                if (item.pinned) shell.reload()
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
            {t('menu.move')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => actions.togglePin(item)}>
          {item.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          {t(item.pinned ? 'menu.unpin' : 'menu.pin')}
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

/** フォルダへ移す。選ぶのは丸い選択（矢印で動く）。「フォルダなし」はいちばん上。 */
function MoveDialog({
  item,
  onClose,
  onMove,
}: {
  item: ArtifactItem | null
  onClose: () => void
  onMove: (item: ArtifactItem, folderId: string | null, folderName: string) => void
}) {
  const { folders } = useShell()
  const name = useId()
  const [choice, setChoice] = useState<string | null>(null)
  const options = [
    { id: '', name: t('list.noFolder') },
    ...folders.filter((folder) => !item || folder.orgId === item.orgId),
  ]
  const selected = choice ?? item?.folderId ?? ''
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
            if (!item) return
            const target = options.find((option) => option.id === selected) ?? options[0]
            setChoice(null)
            onMove(item, target.id || null, target.name)
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('move.title')}</DialogTitle>
            <DialogDescription>{t('move.description', { title: item?.title ?? '' })}</DialogDescription>
          </DialogHeader>
          <fieldset className="grid gap-1">
            <legend className="sr-only">{t('move.title')}</legend>
            {options.map((option) => (
              <label
                key={option.id || 'none'}
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-(--radius-item) px-3 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-solid has-focus-visible:outline-(--color-focus)"
              >
                <input
                  type="radio"
                  name={name}
                  value={option.id}
                  checked={selected === option.id}
                  onChange={() => setChoice(option.id)}
                  className="size-5 accent-(--color-on) outline-none"
                />
                <span className="truncate">{option.name}</span>
              </label>
            ))}
          </fieldset>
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
            <Button type="submit">{t('move.submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
