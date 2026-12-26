// 一覧の中身: カードの格子（タイル表示）と、表（リスト表示）と、読み込み中の骨組み。
import { Building2, Folder as FolderIcon, Link as LinkIcon, Lock, Star, Users } from 'lucide-react'
import { type KeyboardEvent, type MouseEvent, type ReactNode, useId } from 'react'
import { Link } from 'react-router'
import { Skeleton } from '@/components/ui/skeleton'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type ArtifactActions, ArtifactMenu } from './actions'
import { type ArtifactItem, artifactPath, type Folder, type LastEditor } from './api'
import { AgentAvatar, formatWhen, KindIcon, KindPicture, kindLabel, PersonAvatar } from './parts'
import type { ViewMode } from './view-mode'

const focusRing =
  'focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)'

function personName(id: string, name: string | null, meId: string | null): string {
  if (meId && id === meId) return t('list.me')
  return name?.trim() || t('list.noName')
}

/**
 * 最後に直した人と時（T2a-11。SPEC v04 付録B の A1）。記録が無いもの（前からある文書）は、段1と同じく持ち主と、最後に
 * 変わった時。エージェントは、頼んだ人の名前と「エージェント」の札（四角い印。色だけで分けない）。
 */
function editorOf(item: ArtifactItem): { by: LastEditor; at: string } {
  if (item.lastEditedBy && item.lastEditedAt) return { by: item.lastEditedBy, at: item.lastEditedAt }
  return {
    by: { kind: 'person', userId: item.owner.id, name: item.owner.name, avatarUrl: item.owner.avatarUrl },
    at: item.updatedAt,
  }
}

function EditedBy({
  item,
  meId,
  timeClassName,
  timeSeparator,
  whoClassName = 'contents',
  tagClassName = 'flex-none',
  tailClassName,
  trailing,
}: {
  item: ArtifactItem
  meId: string | null
  timeClassName?: string
  /** 前に付ける区切りの字（CSS の before で出す。読み上げで読まれることがある）。 */
  timeSeparator?: string
  /** 名前と「エージェント」の札を包む箱の class（既定は contents＝箱を作らない。カードでは、縮んで切れる箱にする）。 */
  whoClassName?: string
  /** 「エージェント」の札に足す class（カードでは、狭いカードで隠す）。 */
  tagClassName?: string
  /** 時刻と trailing を1つの箱に包むときの class（カードでは、時刻と共有の印を一緒に2行めへ回す）。無ければ包まない。 */
  tailClassName?: string
  /** 時刻の後ろに並べるもの（tailClassName があるときだけ。カードの共有の印）。 */
  trailing?: ReactNode
}) {
  const { by, at } = editorOf(item)
  const name = personName(by.userId, by.name, meId)
  const agentName = by.kind === 'agent' ? by.agentName?.trim() || null : null
  const time = (
    <time dateTime={at} className={timeClassName} data-separator={timeSeparator}>
      {formatWhen(at)}
    </time>
  )
  return (
    <>
      {by.kind === 'agent' ? (
        <AgentAvatar />
      ) : (
        <PersonAvatar id={by.userId} name={by.name} self={meId !== null && by.userId === meId} />
      )}
      {by.kind === 'agent' ? (
        <>
          {/* 読み上げは「○○ が頼んだエージェント「名前」」の1文。見た目は名前と札。 */}
          <span className="sr-only">
            {agentName ? t('list.agentByNamed', { name, agent: agentName }) : t('list.agentBy', { name })}
          </span>
          <span className={whoClassName}>
            <span aria-hidden="true" data-testid="editor-name" className="min-w-0 truncate">
              {name}
            </span>
            <span
              aria-hidden="true"
              title={agentName ?? undefined}
              data-testid="agent-tag"
              className={cn(
                'rounded-(--radius-chip) bg-secondary px-1.5 py-0.5 text-caption text-(--color-text-sub)',
                tagClassName,
              )}
            >
              {t('list.agentTag')}
            </span>
          </span>
        </>
      ) : (
        <span className={whoClassName}>
          <span data-testid="editor-name" className="min-w-0 truncate">
            {name}
          </span>
        </span>
      )}
      {tailClassName ? (
        <span className={tailClassName}>
          {time}
          {trailing}
        </span>
      ) : (
        time
      )}
    </>
  )
}

/** 見られる人（持ち主にだけ API が返す。4値。fix 5）。持ち主でなければ分からない。 */
function shareText(item: ArtifactItem): string {
  if (item.sharing === 'link') return t('list.share.link')
  if (item.sharing === 'org') return t('list.share.org')
  if (item.sharing === 'shared') return t('list.share.shared')
  if (item.sharing === 'private') return t('list.share.private')
  return t('list.share.unknown')
}

function ShareIcon({ item, className }: { item: ArtifactItem; className?: string }) {
  if (item.sharing === 'link') return <LinkIcon className={className} aria-hidden="true" />
  if (item.sharing === 'org') return <Building2 className={className} aria-hidden="true" />
  if (item.sharing === 'shared') return <Users className={className} aria-hidden="true" />
  if (item.sharing === 'private') return <Lock className={className} aria-hidden="true" />
  return null
}

/** ほかの組織のもの（ゲストとして見えるもの）に添える札の文（TK-1b）。今の組織のものは null。 */
export type FromOrg = (item: ArtifactItem) => string | null

/** ほかの組織のものの札（TK-1b。F6 の 3: 組織の名前を添える）。色だけで分けず、文字で出す。 */
function OrgTag({ text }: { text: string }) {
  return (
    <span
      data-testid="org-tag"
      className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-(--radius-chip) bg-secondary px-2 py-0.5 text-caption text-(--color-text-sub)"
    >
      <Building2 className="size-3.5 flex-none" aria-hidden="true" />
      <span className="min-w-0 truncate">{text}</span>
    </span>
  )
}

/** 入っているプロジェクトの札（SPEC_projects 4.3「カードに、入っているプロジェクトの名前を小さく添える」）。 */
function ProjectTag({ name }: { name: string }) {
  return (
    <span
      data-testid="project-tag"
      className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-(--radius-chip) bg-secondary px-2 py-0.5 text-caption text-(--color-text-sub)"
    >
      <FolderIcon className="size-3.5 flex-none" aria-hidden="true" />
      <span className="sr-only">{t('list.inProject', { name })}</span>
      <span aria-hidden="true" className="min-w-0 truncate">
        {name}
      </span>
    </span>
  )
}

/** スターの印（SPEC_projects T1。前はピン）。付いているときだけ出す。塗った星の形と、読み上げの名前で伝える。 */
function StarMark({ className }: { className?: string }) {
  return (
    <span role="img" aria-label={t('list.starred')} title={t('list.starred')} className={className}>
      <Star className="size-3.5" fill="currentColor" aria-hidden="true" />
    </span>
  )
}

export function ArtifactGrid({
  items,
  actions,
  meId,
  fromOrg,
  projectOf,
}: {
  items: ArtifactItem[]
  actions: ArtifactActions
  meId: string | null
  fromOrg?: FromOrg
  /** 入っているプロジェクトの名前（フォルダの一覧にある置き場だけ。無ければ null）。 */
  projectOf?: (item: ArtifactItem) => string | null
}) {
  return (
    <ul
      aria-label={t('list.results')}
      className="grid grid-cols-2 gap-x-4 gap-y-6 max-[359px]:grid-cols-1 min-[900px]:grid-cols-3 min-[900px]:gap-x-(--size-gap) min-[900px]:gap-y-7 min-[1180px]:grid-cols-4"
    >
      {items.map((item) => (
        <li key={item.id} className="min-w-0">
          <ArtifactCard
            item={item}
            actions={actions}
            meId={meId}
            from={fromOrg?.(item) ?? null}
            project={projectOf?.(item) ?? null}
          />
        </li>
      ))}
    </ul>
  )
}

function ArtifactCard({
  item,
  actions,
  meId,
  from,
  project,
}: {
  item: ArtifactItem
  actions: ArtifactActions
  meId: string | null
  from: string | null
  project: string | null
}) {
  return (
    <article className="group @container relative flex flex-col rounded-(--radius-card) has-[a:focus-visible]:outline-3 has-[a:focus-visible]:outline-offset-4 has-[a:focus-visible]:outline-solid has-[a:focus-visible]:outline-(--color-focus)">
      <div
        aria-hidden="true"
        className="relative aspect-video overflow-hidden rounded-(--radius-card) border border-(--color-line-card) bg-(--color-bg-sunken) transition-colors duration-(--motion-fast) group-hover:bg-(--color-bg-pressed)"
      >
        <KindPicture kind={item.kind} />
      </div>
      {item.starred ? (
        <StarMark className="absolute top-3 right-3 grid size-7 place-items-center rounded-(--radius-chip) bg-(--color-bg-paper) text-foreground shadow-(--shadow-card)" />
      ) : null}
      <div className="flex items-start gap-2 pt-2.5 pl-1">
        <KindIcon kind={item.kind} className="mt-1.5" />
        <h3 className="line-clamp-2 min-w-0 flex-1 pt-1 font-sans text-ui leading-snug font-semibold text-balance [word-break:auto-phrase]">
          <Link
            to={artifactPath(item)}
            className="outline-none after:absolute after:inset-0 after:rounded-(--radius-card) after:content-['']"
          >
            {item.title}
          </Link>
        </h3>
        <ArtifactMenu item={item} actions={actions} />
      </div>
      {from || project ? (
        <div className="flex min-w-0 flex-wrap gap-1 pt-1 pl-1">
          {from ? <OrgTag text={from} /> : null}
          {project ? <ProjectTag name={project} /> : null}
        </div>
      ) : null}
      <div
        data-testid="card-meta"
        className="flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-0.5 pt-0.5 pl-1 text-caption whitespace-nowrap text-muted-foreground"
      >
        <EditedBy
          item={item}
          meId={meId}
          // 行がカードの幅を越えない（2026-12-07 の本番の不具合: 札と時刻が縮まず、隣のカードや画面の外へ出ていた）。
          // - 行は flex-wrap。絵と名前の箱（4em から、名前の長さまで伸びる）が1行め。時刻と共有の印は1つの箱で、
          //   1行めに入らなければ、まとめて2行めへ回る（それでも入らない長い言葉の言語では、共有の印だけが次の行へ）。
          //   時刻は切らない。名前は入らない分が「…」で切れる。
          // - 20rem より狭いカード（2列のスマートフォン、3・4列の画面など）は札を出さず、名前を読めるようにする。
          //   エージェントは絵で分かり、読み上げは sr-only の1文で伝わる。
          //   区切りの「・」も出さない（2行めの頭に来るため）。
          whoClassName="flex min-w-0 max-w-max shrink grow-[999] basis-[4em] items-center gap-1.5 overflow-hidden"
          tagClassName="max-w-full flex-none truncate @max-[20rem]:hidden"
          tailClassName="flex max-w-full min-w-0 grow flex-wrap items-center gap-x-1.5 gap-y-0.5"
          timeClassName="max-w-full min-w-0 truncate before:content-[attr(data-separator)] @max-[20rem]:before:content-none"
          timeSeparator={t('ui.separator')}
          trailing={
            <>
              <span className="min-w-0 flex-1" />
              {item.sharing && item.sharing !== 'private' ? (
                <span
                  role="img"
                  aria-label={t('list.visibleTo', { who: shareText(item) })}
                  title={t('list.visibleTo', { who: shareText(item) })}
                  className="inline-grid flex-none"
                >
                  <ShareIcon item={item} className="size-4" />
                </span>
              ) : null}
            </>
          }
        />
      </div>
    </article>
  )
}

export function ArtifactTable({
  items,
  actions,
  meId,
  placeOf,
  fromOrg,
  projects = false,
}: {
  items: ArtifactItem[]
  actions: ArtifactActions
  meId: string | null
  /** 置き場（プロジェクトから順に。`off` の間はフォルダ1つ）。直下と、フォルダの一覧に無い置き場は空。 */
  placeOf: (item: ArtifactItem) => Folder[]
  fromOrg?: FromOrg
  /** 切り替えが `on`（列の名前は「置き場」）。`off` の間は、T4a の前の「フォルダ」の列のまま（10章の表）。 */
  projects?: boolean
}) {
  const hintId = useId()
  const folderName = (item: ArtifactItem) => {
    const place = placeOf(item)
    if (place.length === 0) return t(projects ? 'list.noPlace' : 'list.noFolder')
    return place.map((folder) => folder.name).join(t('list.placeSeparator'))
  }
  // 短い言葉の列（置き場・見られる人）の幅。題が長いと、表は日本語の列を1文字の幅まで縮める（「フォルダな／し」。
  // 2026-12-24 の本番の不具合）。中身の長さの分を、11rem まで先に取る。それより長いものは、今までどおり中で折り返す。
  const label = 'w-max max-w-44'
  const cell =
    'h-15 border-t border-(--color-line) px-1.5 py-1.5 text-left font-normal text-(--color-text-sub) group-hover:bg-accent min-[521px]:px-3'
  return (
    <section
      aria-label={t('list.results')}
      aria-describedby={hintId}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 横に送れる表を、キーボードでも送れるようにする
      tabIndex={0}
      // 先に受ける（「⋯」の ↓ は、Radix ではメニューを開くキー。表の中では行を動くキーにする。開くのは Enter・Space・Shift+F10）。
      onKeyDownCapture={moveInTable}
      onContextMenu={stopKeyContextMenu}
      className={cn(
        'relative overflow-x-auto rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad) outline-none',
        focusRing,
      )}
    >
      <p id={hintId} className="sr-only">
        {t('list.tableHint')}
      </p>
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-caption text-muted-foreground">
            <th scope="col" className="px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap">
              {t('list.col.name')}
            </th>
            <th scope="col" className="px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap max-[1179px]:hidden">
              {t('list.col.kind')}
            </th>
            <th scope="col" className="px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap max-[999px]:hidden">
              {t(projects ? 'list.col.place' : 'list.col.folder')}
            </th>
            <th scope="col" className="px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap">
              {t('list.col.editedBy')}
            </th>
            <th scope="col" className="px-3 pt-1.5 pb-2.5 text-left font-medium whitespace-nowrap">
              {t('list.col.share')}
            </th>
            <th scope="col" className="w-12 px-3 pt-1.5 pb-2.5">
              <span className="sr-only">{t('list.col.actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="group">
              <th scope="row" className={cn(cell, 'rounded-l-(--radius-row) font-semibold text-foreground')}>
                <span className="flex items-center gap-3">
                  <KindIcon kind={item.kind} />
                  <Link
                    to={artifactPath(item)}
                    title={item.title}
                    className={cn(
                      'inline-flex min-h-10 items-center rounded-(--radius-focus) outline-none hover:underline',
                      focusRing,
                    )}
                  >
                    {/* 長い題は2行まで（全部は title と、開いた先で読める）。1行だけの行と高さをそろえやすくする。 */}
                    <span className="line-clamp-2 text-balance [word-break:auto-phrase]">{item.title}</span>
                  </Link>
                  {item.starred ? <StarMark className="inline-grid text-muted-foreground" /> : null}
                  {fromOrg?.(item) ? <OrgTag text={fromOrg(item) as string} /> : null}
                </span>
              </th>
              <td className={cn(cell, 'whitespace-nowrap max-[1179px]:hidden')}>{kindLabel(item.kind)}</td>
              <td className={cn(cell, 'max-[999px]:hidden')}>
                <div className={label}>{folderName(item)}</div>
              </td>
              <td className={cell}>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-[1440px]:w-max min-[1440px]:max-w-72">
                  <EditedBy item={item} meId={meId} timeClassName="text-muted-foreground max-[520px]:sr-only" />
                </span>
              </td>
              <td className={cell}>
                <span className="inline-flex items-center gap-1.5">
                  <ShareIcon item={item} className="size-4 flex-none" />
                  <span className={cn(label, item.sharing ? '' : 'text-muted-foreground', 'max-[520px]:sr-only')}>
                    {item.sharing ? shareText(item) : '—'}
                    {item.sharing ? null : <span className="sr-only">{shareText(item)}</span>}
                  </span>
                </span>
              </td>
              <td className={cn(cell, 'w-12 rounded-r-(--radius-row) text-right')}>
                <ArtifactMenu item={item} actions={actions} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

/**
 * 表の中を矢印で動く（T2b-4。D21「表の ↑↓ は、表にフォーカスがあるときだけ」）。
 * ↑↓ で上下の行の同じ所（題のリンクか「⋯」）へ。Home・End で最初・最後の行。←→ で行の中の題と「⋯」を行き来する。
 * Shift+F10 とメニューのキーで、その行のメニューを開く。表そのもの（横に送る欄）に焦点があるときは、↓ で最初の行へ。
 * メニューの中（ポータル）で押したキーも React では表まで届くので、表の中の要素で押されたときだけ受ける。
 * 受けたキーは既定の動きを止める（Radix の部品は、止めたキーを受けない）。
 */
/** Shift+F10・メニューのキーで行のメニューを開いた直後の contextmenu を、1回だけ止める。 */
function stopKeyContextMenu(event: MouseEvent<HTMLElement>) {
  const table = event.currentTarget
  if (table.dataset.keyMenu === undefined) return
  delete table.dataset.keyMenu
  event.preventDefault()
}

function moveInTable(event: KeyboardEvent<HTMLElement>) {
  const table = event.currentTarget
  const target = event.target
  if (!(target instanceof HTMLElement) || !table.contains(target)) return
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')]
  if (rows.length === 0) return
  const row = target.closest('tr')
  const index = row ? rows.indexOf(row) : -1
  const onMenu = target.matches('button[aria-haspopup="menu"]')
  const linkOf = (r: HTMLTableRowElement) => r.querySelector<HTMLElement>('a[href]')
  const menuOf = (r: HTMLTableRowElement) => r.querySelector<HTMLElement>('button[aria-haspopup="menu"]')
  // 行の中で受けたキーは、端で動く先が無くても止める（「⋯」の ↓ は、止めないと Radix がメニューを開く。レビュー1）。
  const go = (r: HTMLTableRowElement | undefined, menu: boolean) => {
    event.preventDefault()
    const next = r ? (menu ? menuOf(r) : linkOf(r)) : null
    next?.focus()
  }
  if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
    const trigger = row ? menuOf(row) : null
    if (!trigger) return
    event.preventDefault()
    // この後に出る contextmenu（Windows の Chromium・Firefox）で、ブラウザーのメニューまで開かないように、1回だけ止める。
    // 出ないブラウザー（Mac）では、後の右クリックを止めないよう、少しで外す。
    table.dataset.keyMenu = ''
    setTimeout(() => delete table.dataset.keyMenu, 1000)
    trigger.focus()
    // Radix のメニューは、キーで開くと最初の項目に焦点を置く（Enter と同じ開き方）。
    trigger.dispatchEvent(new globalThis.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    return
  }
  if (event.shiftKey) return
  if (index < 0) {
    if (target === table && event.key === 'ArrowDown') {
      event.preventDefault()
      linkOf(rows[0])?.focus()
    }
    return
  }
  if (event.key === 'ArrowDown') go(rows[index + 1], onMenu)
  else if (event.key === 'ArrowUp') go(rows[index - 1], onMenu)
  else if (event.key === 'Home') go(rows[0], onMenu)
  else if (event.key === 'End') go(rows[rows.length - 1], onMenu)
  else if (event.key === 'ArrowRight' && !onMenu) go(rows[index], true)
  else if (event.key === 'ArrowLeft' && onMenu) go(rows[index], false)
}

/** 読み込み中の骨組み（カード8枚か、表の8行）。 */
export function GridSkeleton({ view }: { view: ViewMode }) {
  const rows = Array.from({ length: 8 }, (_, index) => index)
  return (
    <div role="status">
      <span className="sr-only">{t('list.loading')}</span>
      {view === 'list' ? (
        <div aria-hidden="true" className="grid gap-2 rounded-(--radius-card) bg-(--color-list-bg) p-(--size-list-pad)">
          {rows.map((row) => (
            <Skeleton key={row} className="h-12 rounded-(--radius-row)" />
          ))}
        </div>
      ) : (
        <div
          aria-hidden="true"
          className="grid grid-cols-2 gap-x-4 gap-y-6 max-[359px]:grid-cols-1 min-[900px]:grid-cols-3 min-[900px]:gap-x-(--size-gap) min-[900px]:gap-y-7 min-[1180px]:grid-cols-4"
        >
          {rows.map((row) => (
            <div key={row} className="grid gap-3">
              <Skeleton className="aspect-video rounded-(--radius-card)" />
              <Skeleton className="h-4 w-3/4 rounded-(--radius-tick)" />
              <Skeleton className="h-3 w-1/2 rounded-(--radius-tick)" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
