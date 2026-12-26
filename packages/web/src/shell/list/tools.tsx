// 一覧の道具: 絞り込みのタブ、絞る・並べ替え、タイル／リストの切り替え。
import { LayoutGrid, List, SlidersHorizontal } from 'lucide-react'
import { useRef } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { type MessageKey, t } from '@/i18n'
import { FILTER_KINDS, KIND_UI } from '@/lib/kinds'
import { cn } from '@/lib/utils'
import type { KindFilter, ListFilter, ListSort } from './api'
import { setViewMode, type ViewMode } from './view-mode'

const TABS: { value: ListFilter; key: MessageKey }[] = [
  { value: 'all', key: 'list.tab.all' },
  { value: 'mine', key: 'list.tab.mine' },
  { value: 'shared', key: 'list.tab.shared' },
  { value: 'starred', key: 'list.tab.starred' },
]

/**
 * 絞り込みのタブ（すべて／自分のもの／共有されたもの／スター。スターは SPEC_projects T1）。Tab で入るのは選んでいるタブだけ。
 * 中は ← → で動き、動いた先がすぐ選ばれる（Home・End も効く）。選んでいる印は、色ではなく太字と下の線。
 */
export function FilterTabs({ value, onChange }: { value: ListFilter; onChange: (value: ListFilter) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  const move = (index: number) => {
    const next = (index + TABS.length) % TABS.length
    onChange(TABS[next].value)
    refs.current[next]?.focus()
  }
  return (
    <div role="tablist" aria-label={t('list.tabs')} className="flex gap-6">
      {TABS.map((tab, index) => {
        const selected = tab.value === value
        return (
          <button
            key={tab.value}
            ref={(node) => {
              refs.current[index] = node
            }}
            type="button"
            role="tab"
            id={`tab-${tab.value}`}
            aria-selected={selected}
            aria-controls="results"
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') move(index + 1)
              else if (event.key === 'ArrowLeft') move(index - 1)
              else if (event.key === 'Home') move(0)
              else if (event.key === 'End') move(TABS.length - 1)
              else return
              event.preventDefault()
            }}
            className={cn(
              'relative inline-flex h-(--size-hit-main) items-center whitespace-nowrap rounded-(--radius-focus) font-medium text-muted-foreground outline-none transition-colors duration-(--motion-fast) hover:text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)',
              selected &&
                "font-semibold text-foreground after:absolute after:inset-x-0 after:bottom-1 after:h-0.75 after:rounded-(--radius-tick) after:bg-(--color-on) after:content-['']",
            )}
          >
            {t(tab.key)}
          </button>
        )
      })}
    </div>
  )
}

/** 決まった並び。スターのタブはスターを付けた順、ほかは更新順。 */
export const defaultSort = (starredTab: boolean): ListSort => (starredTab ? 'starred' : 'updated')

/** 絞る・並べ替え（種類と並び）。変えてあるときは、名前でそれを伝える（色の点だけにしない）。 */
export function FilterSortMenu({
  kind,
  sort,
  onKind,
  onSort,
  starredOrder = false,
}: {
  kind: KindFilter
  sort: ListSort
  onKind: (value: KindFilter) => void
  onSort: (value: ListSort) => void
  /** スターのタブ: 「スターを付けた順」を出し、それを決まった並びにする（SPEC_projects 4.4）。 */
  starredOrder?: boolean
}) {
  const changed = kind !== 'all' || sort !== defaultSort(starredOrder)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={t(changed ? 'list.filterSortActive' : 'list.filterSort')}>
          <SlidersHorizontal className="size-4.5" aria-hidden="true" />
          {changed ? (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 size-2 rounded-(--radius-chip) bg-(--color-on)"
            />
          ) : null}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56 p-1.5">
        <DropdownMenuLabel className="text-caption text-muted-foreground">{t('list.kind')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={kind} onValueChange={(value) => onKind(value as KindFilter)}>
          <DropdownMenuRadioItem value="all">{t('list.kind.all')}</DropdownMenuRadioItem>
          {FILTER_KINDS.map((k) => (
            <DropdownMenuRadioItem key={k} value={k}>
              {t(KIND_UI[k].filter ?? KIND_UI[k].label)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-caption text-muted-foreground">{t('list.sort')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sort} onValueChange={(value) => onSort(value as ListSort)}>
          {starredOrder ? (
            <DropdownMenuRadioItem value="starred">{t('list.sort.starred')}</DropdownMenuRadioItem>
          ) : null}
          <DropdownMenuRadioItem value="updated">{t('list.sort.updated')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="created">{t('list.sort.created')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="title">{t('list.sort.title')}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** タイル／リストの切り替え。押している方は aria-pressed と、黒地に白の絵で示す。 */
export function ViewToggle({ value }: { value: ViewMode }) {
  const option = (mode: ViewMode) => {
    const pressed = value === mode
    return (
      <IconButton
        label={t(mode === 'grid' ? 'list.view.grid' : 'list.view.list')}
        aria-pressed={pressed}
        onClick={() => setViewMode(mode)}
        className={cn('size-9', pressed && 'bg-(--color-on) text-(--color-on-text) hover:bg-(--color-on)')}
      >
        {mode === 'grid' ? (
          <LayoutGrid className="size-4.5" aria-hidden="true" />
        ) : (
          <List className="size-4.5" aria-hidden="true" />
        )}
      </IconButton>
    )
  }
  return (
    <fieldset className="m-0 inline-flex min-w-0 flex-none gap-0.5 rounded-(--radius-btn) border-0 bg-(--color-bg-sunken) p-0.75">
      <legend className="sr-only">{t('list.view')}</legend>
      {option('grid')}
      {option('list')}
    </fieldset>
  )
}
