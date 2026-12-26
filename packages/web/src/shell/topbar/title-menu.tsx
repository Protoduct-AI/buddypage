// 題と ▾ のメニュー（名前を変える、版の履歴、複製する、ピン留め、ごみ箱へ）と、その場で題を直す欄。
// 出すかどうかは役割の目安（canRole）。本当の判定はサーバー（断られたら理由を出す）。
import { canRole } from '@app/shared'
import { ChevronDown, CopyPlus, History, Pencil, Star, StarOff, Trash2 } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { kindUi } from '@/lib/kinds'
import { cn } from '@/lib/utils'
import type { ArtifactInfo } from './api'

/** 画面に出す題（空なら「無題の文書」など）。 */
export function shownTitle(artifact: Pick<ArtifactInfo, 'title' | 'kind'>): string {
  return artifact.title.trim() || t(kindUi(artifact.kind).untitled)
}

/** 題の長さの上限（API.md: 題200文字）。 */
const TITLE_MAX = 200

export function TitleMenu({
  artifact,
  onRename,
  onHistory,
  onDuplicate,
  onToggleStar,
  onTrash,
  onMenuCloseFocus,
  showFullTitle = false,
}: {
  artifact: ArtifactInfo
  onRename: (title: string) => Promise<boolean>
  /** 版の履歴を開く。`opener` は、欄を閉じたときに焦点を戻す先。 */
  onHistory: (opener: HTMLElement | null) => void
  /** メニューが閉じるときの焦点（版の履歴を開いたら、欄の見出しへ）。 */
  onMenuCloseFocus?: (event: Event) => void
  onDuplicate: () => void
  onToggleStar: () => void
  onTrash: () => void
  /** メニューの頭に題の全文を出す（狭い画面では、帯の題が途中で切れるため。2026-12-11）。 */
  showFullTitle?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const title = shownTitle(artifact)
  const trigger = useRef<HTMLButtonElement>(null)
  const role = artifact.role

  if (editing) {
    return (
      <RenameField
        initial={artifact.title}
        onDone={async (next) => {
          if (next !== null && next !== artifact.title) await onRename(next)
          setEditing(false)
          // 直し終えたら、題のボタンに焦点を戻す（描き直しの後）。
          requestAnimationFrame(() => trigger.current?.focus())
        }}
      />
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={trigger}
          type="button"
          aria-label={t('frame.titleMenu', { title })}
          title={title}
          className="flex h-(--size-ctl) min-w-0 items-center gap-1 rounded-(--radius-btn) px-2 text-ui font-semibold outline-none hover:bg-accent focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
        >
          {/* 利用者が付けた題だけを「利用者の文」とする（空のときの「無題の…」は画面の言葉）。 */}
          <span className="truncate" data-user-text={artifact.title.trim() ? '' : undefined}>
            {title}
          </span>
          <ChevronDown className="size-4 flex-none text-(--color-text-sub)" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56 p-1.5" onCloseAutoFocus={onMenuCloseFocus}>
        {showFullTitle ? (
          <>
            {/* 読み上げは、題のボタンの名前で全文を読むので、ここは目で読む分だけ。 */}
            <DropdownMenuLabel
              aria-hidden="true"
              data-testid="title-menu-full"
              className="max-w-[min(20rem,calc(100vw-2rem))] text-ui font-semibold break-words whitespace-normal"
            >
              <span data-user-text={artifact.title.trim() ? '' : undefined}>{title}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {canRole(role, 'meta.rename') ? (
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <Pencil aria-hidden="true" />
            {t('frame.rename')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => onHistory(trigger.current)}>
          <History aria-hidden="true" />
          {t('frame.history')}
        </DropdownMenuItem>
        {canRole(role, 'artifact.duplicate') ? (
          <DropdownMenuItem onSelect={onDuplicate}>
            <CopyPlus aria-hidden="true" />
            {t('menu.duplicate')}
          </DropdownMenuItem>
        ) : null}
        {canRole(role, 'artifact.star') ? (
          <DropdownMenuItem onSelect={onToggleStar}>
            {artifact.starred ? <StarOff aria-hidden="true" /> : <Star aria-hidden="true" />}
            {t(artifact.starred ? 'menu.unstar' : 'menu.star')}
          </DropdownMenuItem>
        ) : null}
        {canRole(role, 'artifact.trash') ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onTrash}>
              <Trash2 aria-hidden="true" />
              {t('menu.trash')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** その場で題を直す欄。Enter か欄を離れると決める。Esc でやめる。 */
function RenameField({ initial, onDone }: { initial: string; onDone: (title: string | null) => Promise<void> }) {
  const [value, setValue] = useState(initial)
  const input = useRef<HTMLInputElement>(null)
  const settled = useRef(false)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  const finish = (next: string | null) => {
    if (settled.current) return
    settled.current = true
    void onDone(next === null ? null : next.trim())
  }

  return (
    <input
      ref={input}
      aria-label={t('frame.renameLabel')}
      value={value}
      maxLength={TITLE_MAX}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          finish(value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          finish(null)
        }
      }}
      className={cn(
        'h-(--size-ctl) w-md max-w-full min-w-0 rounded-(--radius-input) border border-(--color-line-input) bg-(--color-bg-paper) px-3 text-ui font-semibold',
        'outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)',
      )}
    />
  )
}
