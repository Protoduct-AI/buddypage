// シートの画面の窓（TS-5）: 列の幅、シートの名前、シートを消す確認。それと、右クリック・Shift+F10 で開く、押した所のメニュー。
//
// 窓は trigger を持たない（メニューの項目や、キーから開く）。開く前に焦点のあった所を、呼ぶ側が `returnTo` で渡す。閉じた後は
// そこへ戻し、もう無い（メニューの項目は閉じると消える）・body のときは、格子の入力へ戻す（skill radix の手順）。
// 実行は確かめのボタンの onClick だけ（Esc・やめるでは何もしない）。
import { DEFAULT_COL_WIDTH, isValidSheetName, MAX_COL_WIDTH, MIN_COL_WIDTH } from '@app/sheet'
import { type FormEvent, useEffect, useId, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { t } from '@/i18n'
import { type LineAction, LinesMenuItems } from './toolbar'

/** 閉じた後の焦点（覚えた所。無くなっていれば、格子へ）。 */
export function returnFocus(event: Event, returnTo: HTMLElement | null, fallback: () => void) {
  event.preventDefault()
  // 閉じる動きの後に呼ばれる。その間に人がもう別の所（開いたメニュー、セル）へ動いていたら、そのままにする。
  const active = document.activeElement
  const stranded =
    !active ||
    active === document.body ||
    !active.isConnected ||
    active.closest('[role="dialog"],[role="alertdialog"]') !== null ||
    active.closest('[role="menu"]')?.getAttribute('data-state') === 'closed'
  if (!stranded) return
  if (returnTo?.isConnected && returnTo !== document.body) returnTo.focus({ preventScroll: true })
  else fallback()
}

interface Common {
  returnTo: HTMLElement | null
  onFallbackFocus(): void
  onClose(): void
}

export function WidthDialog({
  cols,
  width,
  onApply,
  ...c
}: Common & { cols: string; width: number; onApply(width: number): void }) {
  const [text, setText] = useState(String(width))
  const [bad, setBad] = useState(false)
  const inputId = useId()
  const errId = useId()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(text.trim())
    if (!Number.isInteger(n) || n < MIN_COL_WIDTH || n > MAX_COL_WIDTH) {
      setBad(true)
      return
    }
    onApply(n)
    c.onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && c.onClose()}>
      <DialogContent
        data-testid="sheet-width-dialog"
        className="sm:max-w-sm"
        onCloseAutoFocus={(e) => returnFocus(e, c.returnTo, c.onFallbackFocus)}
      >
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sheet.width.title')}</DialogTitle>
            <DialogDescription>
              {t('sheet.width.body', { cols, min: MIN_COL_WIDTH, max: MAX_COL_WIDTH, def: DEFAULT_COL_WIDTH })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor={inputId} className="text-small">
              {t('sheet.width.label')}
            </label>
            <Input
              id={inputId}
              inputMode="numeric"
              autoFocus
              value={text}
              aria-invalid={bad || undefined}
              aria-describedby={bad ? errId : undefined}
              onChange={(e) => {
                setText(e.target.value)
                setBad(false)
              }}
            />
            {bad ? (
              <p id={errId} role="alert" className="sheet-error px-0">
                {t('sheet.width.bad', { min: MIN_COL_WIDTH, max: MAX_COL_WIDTH })}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={c.onClose}>
              {t('sheet.cancel')}
            </Button>
            <Button type="submit" data-testid="sheet-width-apply">
              {t('sheet.width.apply')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function RenameDialog({
  name,
  taken,
  onApply,
  ...c
}: Common & { name: string; taken(name: string): boolean; onApply(name: string): void }) {
  const [text, setText] = useState(name)
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()
  const errId = useId()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const next = text
    if (!isValidSheetName(next)) {
      setError(t('sheet.rename.bad'))
      return
    }
    if (next.toUpperCase() !== name.toUpperCase() && taken(next)) {
      setError(t('sheet.rename.taken'))
      return
    }
    if (next !== name) onApply(next)
    c.onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && c.onClose()}>
      <DialogContent
        data-testid="sheet-rename-dialog"
        className="sm:max-w-sm"
        onCloseAutoFocus={(e) => returnFocus(e, c.returnTo, c.onFallbackFocus)}
      >
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('sheet.rename.title')}</DialogTitle>
            <DialogDescription className="sr-only">{name}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor={inputId} className="text-small">
              {t('sheet.rename.label')}
            </label>
            <Input
              id={inputId}
              autoFocus
              maxLength={64}
              value={text}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errId : undefined}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setText(e.target.value)
                setError(null)
              }}
            />
            {error ? (
              <p id={errId} role="alert" className="sheet-error px-0">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={c.onClose}>
              {t('sheet.cancel')}
            </Button>
            <Button type="submit" data-testid="sheet-rename-apply">
              {t('sheet.rename.apply')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteSheetDialog({ name, onConfirm, ...c }: Common & { name: string; onConfirm(): void }) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && c.onClose()}>
      <AlertDialogContent
        data-testid="sheet-delete-dialog"
        onCloseAutoFocus={(e) => returnFocus(e, c.returnTo, c.onFallbackFocus)}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t('sheet.delete.title', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('sheet.delete.body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('sheet.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            data-testid="sheet-delete-confirm"
            onClick={() => {
              onConfirm()
              c.onClose()
            }}
          >
            {t('sheet.delete.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** 押した所（右クリック・Shift+F10）に開く、行と列のメニュー。 */
export function PointMenu({
  x,
  y,
  actions,
  onClose,
  onClosed,
}: {
  x: number
  y: number
  actions: readonly LineAction[]
  onClose(): void
  onClosed(event: Event): void
}) {
  const [open, setOpen] = useState(false)
  // 位置の印を置いてから開く（Radix が位置を測れるように）。
  useEffect(() => setOpen(true), [])
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) onClose()
      }}
    >
      <DropdownMenuTrigger asChild>
        <span aria-hidden="true" className="fixed size-0" style={{ left: x, top: y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-56 p-1.5 data-[state=closed]:animate-none"
        data-testid="sheet-point-menu"
        onCloseAutoFocus={onClosed}
      >
        <LinesMenuItems actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
