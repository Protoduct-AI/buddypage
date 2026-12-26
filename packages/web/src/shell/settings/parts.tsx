// 設定の画面の小さな部品。見た目は一覧（U-C_02）の表の形に合わせる（白と黒、線を減らす、大きな丸み）。
// 共通の部品（components/ui）は変えずに使う。
import { type ReactNode, useEffect } from 'react'
import { useLocation } from 'react-router'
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
import { Skeleton } from '@/components/ui/skeleton'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

/** 表のセルと見出しの形（ごみ箱・一覧の表と同じ）。 */
export const cell =
  'h-15 border-t border-(--color-line) px-1.5 py-1.5 text-left font-normal text-(--color-text-sub) min-[521px]:px-3'
export const head = 'px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap'

/**
 * 道の `#<id>` がこの区切りを指しているか。指していて、中身が出そろった（`ready`）ら、見出しまで送る。
 * 設定の中で手引きのリンクを押したとき（同じ画面のまま # だけ変わる）にも効くよう、道の # を見る。
 */
export function useHashTarget(id: string, ready = true): boolean {
  const { hash } = useLocation()
  const targeted = hash === `#${id}`
  useEffect(() => {
    if (!targeted || !ready) return
    document.getElementById(`${id}-title`)?.scrollIntoView?.({ block: 'start' })
  }, [id, targeted, ready])
  return targeted
}

/** 区切り（見出しと説明と中身）。 */
export function Section({
  id,
  title,
  lead,
  action,
  children,
}: {
  id: string
  title: string
  lead?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="mb-12">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 max-w-180">
          <h2 id={`${id}-title`} className="mb-1 text-h2">
            {title}
          </h2>
          {lead ? <p className="text-(--color-text-sub)">{lead}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/** 表を入れる面（横に送れる。キーボードでも送れるよう、焦点を受ける）。 */
export function TableBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    // 区切り（Section）が同じ名前の領域なので、ここは領域にせず、名前つきの組にする。
    // biome-ignore lint/a11y/useSemanticElements: 表を横に送る入れ物で、入力の組ではない（fieldset にしない）
    <div
      role="group"
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 横に送れる表を、キーボードでも送れるようにする
      tabIndex={0}
      className="relative overflow-x-auto rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad) outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
    >
      <table className="w-full border-collapse">{children}</table>
    </div>
  )
}

export function Loading({ label }: { label: string }) {
  return (
    <div role="status">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true" className="grid gap-2 rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad)">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-12 rounded-(--radius-row)" />
        ))}
      </div>
    </div>
  )
}

export function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-(--radius-box) bg-(--color-bg-sunken) px-7 py-6 text-center">
      <p className="mb-4 font-semibold">{text}</p>
      <Button variant="secondary" onClick={onRetry}>
        {t('settings.retry')}
      </Button>
    </div>
  )
}

export function Empty({ text }: { text: string }) {
  return <p className="rounded-(--radius-box) bg-(--color-bg-sunken) px-7 py-6 text-(--color-text-sub)">{text}</p>
}

/** 状態の札（色だけで伝えない: いつも文字を出す）。 */
export function Chip({ tone = 'plain', children }: { tone?: 'plain' | 'ok' | 'warn' | 'off'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-(--radius-chip) px-2 py-0.5 text-caption font-semibold whitespace-nowrap',
        tone === 'ok' && 'bg-(--color-ok-wash) text-(--color-ok)',
        tone === 'warn' && 'bg-(--color-warn-wash) text-(--color-warn)',
        tone === 'off' && 'bg-(--color-bg-sunken) text-(--color-text-muted)',
        tone === 'plain' && 'bg-(--color-bg-sunken) text-foreground',
      )}
    >
      {children}
    </span>
  )
}

/** 名前の頭文字の丸（絵ではなく飾り。名前は横に文字で出す）。 */
export function Initial({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-(--radius-full) bg-(--color-bg-sunken) text-caption font-semibold text-foreground"
    >
      {Array.from(name)[0] ?? '?'}
    </span>
  )
}

/** 取り消すなど、戻せない操作の確かめ。 */
export function Confirm({
  open,
  title,
  body,
  action,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  body: string
  action: string
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('ui.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
