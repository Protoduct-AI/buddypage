// 文書のタブの欄（T2b-9。SPEC v08 3章 T2b-9、D2）。広い画面では本文の左に縦に、狭い画面では題の上に横に並べる。
//
// - 押すと、そのタブの本文に替わる（今のタブは aria-current）。上下の矢印で、タブの間を移る。
// - 編集の人（打てる人）だけ: 足す（最後に足し、すぐ名前を打てる）、名前を変える（F2 か、メニュー）、並べ替える
//   （Alt+Shift+上下か、メニュー）、消す（確かめの窓。中身は版の履歴から戻せる）。最後の1つは消せない。上限 MAX_TABS。
// - タブの一覧は部屋だけが書くので、変えるのは部屋の書く口に頼む（api.ts）。答えを待つ間は同じボタンを押せない。
// - 見た目 C: 線を使わず、面の濃さで今のタブを示す。丸みは左のメニューと同じ。
import { MAX_TABS, type TabInfo, TAB_TITLE_MAX } from '@app/editor'
import { ArrowDown, ArrowUp, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type TabOp, TabEditError, editTabs } from './api'
import { currentTab, docTabs, shownTabTitle } from './store'

export { shownTabTitle }

export interface TabRailProps {
  artifactId: string
  tabs: TabInfo[]
  current: string | null
  /** タブを変えられるか（編集の人で、今打てる）。 */
  canEdit: boolean
  /** 縦（本文の左）か横（狭い画面。題の上）か。 */
  layout: 'side' | 'strip'
}

/** 足すタブの名前（今ある名前と重ならない「タブ n」）。 */
const orderKey = (list: TabInfo[]) => list.map((x) => x.id).join('\n')

export function nextTabTitle(tabs: TabInfo[]): string {
  const used = new Set(tabs.map((tab, i) => shownTabTitle(tab, i)))
  for (let n = tabs.length + 1; ; n++) {
    const title = t('doc.tabs.newTitle', { n })
    if (!used.has(title)) return title
  }
}

const problemText = (err: unknown) => {
  const problem = err instanceof TabEditError ? err.problem : 'failed'
  return t(`doc.tabs.problem.${problem}`, { max: MAX_TABS })
}

export function TabRail({ artifactId, tabs, current, canEdit, layout }: TabRailProps) {
  const headingId = useId()
  const keysId = useId()
  const listRef = useRef<HTMLUListElement>(null)
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [asking, setAsking] = useState<TabInfo | null>(null)
  const [said, setSaid] = useState('')
  const returnFocus = useRef<HTMLElement | null>(null)
  const side = layout === 'side'
  const full = tabs.length >= MAX_TABS

  const focusTab = (id: string) => {
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLButtonElement>(`[data-tab-id="${CSS.escape(id)}"]`)?.focus(),
    )
  }

  // 頼みは1つずつ、順に送る（TF-6）。前は、答えを待つ間に来た操作を捨てていた。名前を変えて Enter の直後に
  // Alt+Shift+矢印を押すと（名前は部屋の配信で先に変わって見えるので、人にも押せる）、並べ替えが黙って消えていた。
  // 待っている操作は、前の頼みが終わってから、その時の一覧で中身を決める（`ops` を後で呼ぶ）。
  const queue = useRef<Promise<void>>(Promise.resolve())
  const waiting = useRef(0)
  // 通った並べ替えの後の並び。部屋の配信より HTTP の答えが先に届くと、手元の一覧はまだ動く前のままなので、
  // 続けて押した次の並べ替えは、こちらで決める（部屋の一覧が動く前のままの間だけ。変われば部屋の一覧に戻す）。
  const moved = useRef<{ from: string; order: TabInfo[] } | null>(null)
  const latestTabs = () => {
    const list = docTabs.get(artifactId).tabs
    const m = moved.current
    if (m && orderKey(list) === m.from) return m.order
    moved.current = null
    return list
  }

  /** 部屋に頼む。通れば知らせの文を読み上げ、断られたら理由を出す。`ops` が null なら送らない。 */
  const run = (ops: () => TabOp[] | null, done: (results: { tab?: string }[]) => string | null) => {
    waiting.current += 1
    setBusy(true)
    queue.current = queue.current.then(async () => {
      try {
        const list = ops()
        if (!list) return
        const answer = await editTabs(artifactId, list)
        const text = done(answer.results)
        if (text) setSaid(text)
      } catch (err) {
        toast.error(problemText(err))
      } finally {
        waiting.current -= 1
        if (waiting.current === 0) setBusy(false)
      }
    })
  }

  const add = () => {
    let title = ''
    run(
      () => {
        // 続けて押した2つ目は、1つ目が足された後の一覧から名前を決める（同じ名前が2つにならない）。
        title = nextTabTitle(latestTabs())
        return [{ op: 'add_tab', title }]
      },
      (results) => {
        const id = results[0]?.tab
        if (id) {
          docTabs.select(artifactId, id)
          setRenaming(id)
        }
        return t('doc.tabs.added', { title })
      },
    )
  }

  const move = (tab: TabInfo, by: -1 | 1) => {
    let title = ''
    let to = -1
    let order: TabInfo[] = []
    run(
      () => {
        // 前の頼みが終わった後の一覧で決める（続けて押した2回目は、1回目で動いた後の位置から）。
        const list = latestTabs()
        const at = list.findIndex((x) => x.id === tab.id)
        to = at + by
        if (at < 0 || to < 0 || to >= list.length) return null
        // 動かした後の、直前のタブ（上へ: 2つ上の後ろ。下へ: 1つ下の後ろ）。
        const after = by < 0 ? (list[to - 1]?.id ?? null) : (list[to]?.id ?? null)
        title = shownTabTitle(list[at] ?? tab, at)
        order = list.filter((x) => x.id !== tab.id)
        order.splice(to, 0, list[at] ?? tab)
        return [{ op: 'move_tab', tab: tab.id, after }]
      },
      () => {
        const room = docTabs.get(artifactId).tabs
        // 配信がもう届いていれば覚えない。
        moved.current = orderKey(room) === orderKey(order) ? null : { from: orderKey(room), order }
        focusTab(tab.id)
        return t('doc.tabs.moved', { title, n: to + 1 })
      },
    )
  }

  const rename = (tab: TabInfo, raw: string) => {
    setRenaming(null)
    focusTab(tab.id)
    const title = raw.trim()
    if (!title || title === tab.title) return
    run(
      () => [{ op: 'rename_tab', tab: tab.id, title }],
      () => t('doc.tabs.renamed', { title }),
    )
  }

  const remove = (tab: TabInfo) => {
    let title = ''
    let next: TabInfo | undefined
    let wasCurrent = false
    run(
      () => {
        // 前の頼みが終わった後の一覧で、消した後に移る先を決める（前の頼みで並びが変わっていることがある）。
        const list = latestTabs()
        const at = list.findIndex((x) => x.id === tab.id)
        if (at < 0) return null
        title = shownTabTitle(list[at] ?? tab, at)
        next = list[at + 1] ?? list[at - 1]
        wasCurrent = currentTab(docTabs.get(artifactId)) === tab.id
        return [{ op: 'delete_tab', tab: tab.id }]
      },
      () => {
        if (next) {
          if (wasCurrent) docTabs.select(artifactId, next.id)
          focusTab(next.id)
        }
        return t('doc.tabs.deleted', { title })
      },
    )
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, tab: TabInfo, index: number) => {
    const vertical = side ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
    const back = event.key === vertical[0] || (side && event.key === 'ArrowLeft') || (!side && event.key === 'ArrowUp')
    const fwd =
      event.key === vertical[1] || (side && event.key === 'ArrowRight') || (!side && event.key === 'ArrowDown')
    if (canEdit && event.altKey && event.shiftKey && (back || fwd)) {
      event.preventDefault()
      move(tab, back ? -1 : 1)
      return
    }
    if (canEdit && event.key === 'F2') {
      event.preventDefault()
      setRenaming(tab.id)
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let target: TabInfo | undefined
    if (back) target = tabs[index - 1]
    else if (fwd) target = tabs[index + 1]
    else if (event.key === 'Home') target = tabs[0]
    else if (event.key === 'End') target = tabs[tabs.length - 1]
    if (!target) return
    event.preventDefault()
    focusTab(target.id)
  }

  return (
    <nav
      aria-labelledby={headingId}
      className={cn(side ? 'grid gap-1' : 'flex flex-wrap items-center gap-2')}
      data-testid="doc-tabs"
      data-layout={layout}
    >
      <h2
        id={headingId}
        className={cn('text-caption font-semibold text-(--color-text-sub)', side ? 'px-3 pb-1' : 'sr-only')}
      >
        {t('doc.tabs.nav')}
      </h2>
      <p id={keysId} className="sr-only">
        {t('doc.tabs.keys')}
      </p>
      <ul ref={listRef} className={cn(side ? 'grid gap-0.5' : 'flex flex-wrap gap-1')}>
        {tabs.map((tab, index) => {
          const title = shownTabTitle(tab, index)
          const selected = tab.id === current
          return (
            <li key={tab.id} className="group relative flex min-w-0 items-center" data-tab-row={tab.id}>
              {renaming === tab.id && canEdit ? (
                <RenameField
                  tab={tab}
                  title={title}
                  onDone={(value) => {
                    if (value !== null) return rename(tab, value)
                    setRenaming(null)
                    focusTab(tab.id)
                  }}
                />
              ) : (
                <button
                  type="button"
                  data-tab-id={tab.id}
                  aria-current={selected ? 'true' : undefined}
                  aria-describedby={keysId}
                  onClick={() => docTabs.select(artifactId, tab.id)}
                  onDoubleClick={() => canEdit && setRenaming(tab.id)}
                  onKeyDown={(event) => onKeyDown(event, tab, index)}
                  className={cn(
                    'flex min-h-10 min-w-0 items-center rounded-(--radius-nav) px-3 text-left text-ui text-(--color-text-sub) transition-colors duration-(--motion-fast) hover:bg-(--color-bg-pressed) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    side ? 'w-full pr-10' : 'max-w-60 pr-3',
                    selected && 'bg-(--color-bg-pressed) font-semibold text-foreground',
                    !side && canEdit && 'pr-10',
                  )}
                >
                  <span className="truncate">{title}</span>
                </button>
              )}
              {canEdit && renaming !== tab.id ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      label={t('doc.tabs.menu', { title })}
                      size="icon-sm"
                      disabled={busy}
                      className={cn(
                        'absolute right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100',
                        selected && 'opacity-100',
                        // 触る画面には「乗せる」が無いので、いつも出す。
                        '[@media(hover:none)]:opacity-100',
                      )}
                    >
                      <Ellipsis aria-hidden="true" />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => setRenaming(tab.id)}>
                      <Pencil aria-hidden="true" />
                      {t('doc.tabs.rename')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={index === 0} onSelect={() => move(tab, -1)}>
                      <ArrowUp aria-hidden="true" />
                      {t('doc.tabs.moveUp')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={index === tabs.length - 1} onSelect={() => move(tab, 1)}>
                      <ArrowDown aria-hidden="true" />
                      {t('doc.tabs.moveDown')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={tabs.length <= 1}
                      onSelect={() => {
                        // メニューを開いたボタンへ、窓を閉じた後に戻す（trigger の無い確かめの窓）。
                        returnFocus.current =
                          listRef.current?.querySelector<HTMLElement>(
                            `[data-tab-row="${CSS.escape(tab.id)}"] [data-slot="dropdown-menu-trigger"]`,
                          ) ?? null
                        setAsking(tab)
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      {t('doc.tabs.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </li>
          )
        })}
      </ul>
      {canEdit ? (
        <div className={cn(side && 'pt-1')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={add}
            disabled={busy || full}
            aria-describedby={full ? `${headingId}-full` : undefined}
            className={cn('text-(--color-text-sub)', side && 'w-full justify-start px-3')}
          >
            <Plus aria-hidden="true" />
            {t('doc.tabs.add')}
          </Button>
          {full ? (
            <p id={`${headingId}-full`} className="px-3 pt-1 text-small text-(--color-text-sub)">
              {t('doc.tabs.full', { max: MAX_TABS })}
            </p>
          ) : null}
        </div>
      ) : null}
      <p role="status" className="sr-only">
        {said}
      </p>
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // 押したメニューのボタンへ戻す。行が消えていたら（消した後）、残ったタブか欄の見出しへ。
            event.preventDefault()
            const target = returnFocus.current
            returnFocus.current = null
            if (target?.isConnected && target !== document.body) target.focus()
            else
              (
                listRef.current?.querySelector<HTMLElement>('[aria-current="true"]') ??
                listRef.current?.querySelector<HTMLElement>('[data-tab-id]')
              )?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('doc.tabs.deleteTitle', {
                title: asking
                  ? shownTabTitle(
                      asking,
                      tabs.findIndex((x) => x.id === asking.id),
                    )
                  : '',
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('doc.tabs.deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('ui.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const target = asking
                setAsking(null)
                if (target) remove(target)
              }}
            >
              {t('doc.tabs.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </nav>
  )
}

/** 名前を打つ欄。Enter・外へ出ると決める。Esc でやめる（null）。 */
function RenameField({ tab, title, onDone }: { tab: TabInfo; title: string; onDone(value: string | null): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const settled = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = (value: string | null) => {
    if (settled.current) return
    settled.current = true
    onDone(value)
  }
  return (
    <input
      ref={ref}
      defaultValue={tab.title || title}
      maxLength={TAB_TITLE_MAX}
      aria-label={t('doc.tabs.nameLabel')}
      data-testid="doc-tab-name"
      className="min-h-10 w-full min-w-0 rounded-(--radius-nav) bg-(--color-bg-paper) px-3 text-ui text-foreground outline-2 outline-ring"
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          finish(event.currentTarget.value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          finish(null)
        }
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}
