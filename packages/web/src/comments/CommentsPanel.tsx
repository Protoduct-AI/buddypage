// 右の欄のコメント（T1-7b。T2a-8 で選んだ文字へのコメント）。
// - 全体へのコメントと、選んだ文字へのコメント（付けた文字の写しつき）を、同じ並びに出す。
// - 付けた文字が本文から全部消えたスレッドは、「元の文字が消えました」と残す（本文の印は、本文が知らせる）。
// - 浮く帯の「コメント」から来た下書き（`draft`）は、欄の上に、付ける文字の写しと一緒に出す。
// - 持ち主（人）は、ほかの人のコメントを消せる（直せない）。消したことはサーバーが監査と出来事に残す。
// - 「エージェントに送る」（T2a-9）: コメントの役割から、開いているスレッドを外のエージェントに送れる。送ったことと
//   送った人を出す。取りやめは、送った本人と持ち主。エージェントのコメントは、いつも「エージェント」の印と、頼んだ人の
//   名前を出す（SPEC v05 5章。エージェントの名前は、サーバーが見る人の決まりで絞って渡す）。
import { isBoardAnchor } from '@app/board'
import { isCommentAnchor } from '@app/editor'
import { type ArtifactRole, canRole } from '@app/shared'
import { Bot, Check, X } from 'lucide-react'
import { createContext, type FormEvent, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { useDocTabs } from '@/doc/tabs/store'
import { formatDate, getLocale, type Locale } from '@/i18n'
import { type CommentLabels, commentLabels } from './strings'
import { MentionMenu, type MenuItem, optionId, useMentionSearch } from './mention-menu'
import {
  fromTokens,
  insertMention,
  mentionLabel,
  mentionQuery,
  type PickedMention,
  splitMentions,
  toTokens,
} from './mentions'
import type { CommentStore } from './store'
import { type CommentItem, type CommentThreadItem, type Mutation, useComments, type WriteProblem } from './use-comments'

/** 書き込みの失敗を、画面の言葉にする。知らない理由は、一般の言葉に API の文を添える（fix 17）。 */
function problemText(problem: WriteProblem, labels: CommentLabels): string {
  if (problem.kind === 'failed') return labels.writeError
  const known = Object.hasOwn(labels.rejected, problem.code) ? labels.rejected[problem.code] : undefined
  if (known) return known
  return problem.message ? `${labels.rejectedOther} (${problem.message})` : labels.rejectedOther
}

/** 欄の中のメンション（T2b-7）: 候補を探す文書、今の名前、言葉。 */
interface MentionScope {
  artifactId: string
  people: ReadonlyMap<string, string | null>
  labels: CommentLabels
  fetcher: typeof fetch
}
const MentionContext = createContext<MentionScope | null>(null)

export interface CommentsPanelProps {
  artifactId: string
  artifactRole: ArtifactRole | null
  /** null also covers a public link or a signed-out reader. */
  viewerId: string | null
  open: boolean
  onClose: () => void
  locale?: Locale
  fetcher?: typeof fetch
  /**
   * 種類（T3b-1）。`board` なら、位置は要素か点。ピンを出せないスレッド（要素が消えた・位置の形が違う）は、
   * 「位置の無いコメント」と出す。言わなければ文書（今までどおり）。
   */
  artifactKind?: string
}

export function CommentsPanel(props: CommentsPanelProps) {
  const { open, viewerId, artifactRole, artifactId } = props
  if (!open || viewerId === null || !canRole(artifactRole, 'comment.read')) return null
  return <Panel key={JSON.stringify([artifactId, viewerId])} {...props} viewerId={viewerId} />
}

function Panel({
  artifactId,
  viewerId,
  artifactRole,
  onClose,
  locale = getLocale(),
  fetcher = fetch,
  artifactKind,
}: CommentsPanelProps & { viewerId: string }) {
  const labels = useMemo(() => commentLabels(locale), [locale])
  const onBoard = artifactKind === 'board'
  const canWrite = canRole(artifactRole, 'comment.write')
  const canModerate = canRole(artifactRole, 'comment.moderate')
  const canSend = canRole(artifactRole, 'comment.send_to_agent')
  // 文書のタブ（T2b-9）: タブが2つ以上なら、スレッドのあるタブの名前を出す（今あるタブだけ）。
  const docTabsNow = useDocTabs(artifactId).tabs
  const tabNameOf = (tabId: string | null) => {
    if (docTabsNow.length < 2 || tabId === null) return null
    const at = docTabsNow.findIndex((x) => x.id === tabId)
    if (at < 0) return null
    return docTabsNow[at]?.title.trim() || labels.untitledTab.replace('{n}', String(at + 1))
  }
  const { state, stale, busy, writeError, refresh, mutate, listPath, draft, active, live, store } = useComments(
    artifactId,
    viewerId,
    fetcher,
  )
  const heading = useRef<HTMLHeadingElement>(null)
  const draftBox = useRef<HTMLDivElement>(null)
  const headingId = useId()

  // 開く前に焦点があった所（描く前に読む。下書きの欄は、描いた直後に自分へ焦点を移すため）。
  const [opener] = useState(() => document.activeElement)
  const openedWithDraft = useRef(draft !== null)
  useEffect(() => {
    // 選んだ文字へのコメントで開いたときは、下書きの欄に焦点を置いたまま（すぐ打てるように）。ほかは見出しへ。
    if (!openedWithDraft.current) heading.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [opener])

  useEffect(() => {
    if (state.status === 'denied') onClose()
  }, [state.status, onClose])

  if (state.status === 'denied') return null
  const threads = state.status === 'ready' ? state.threads : []
  const mentionScope: MentionScope = {
    artifactId,
    people: state.status === 'ready' ? state.people : new Map(),
    labels,
    fetcher,
  }
  const openCount = threads.filter((thread) => thread.status === 'open').length

  return (
    <MentionContext.Provider value={mentionScope}>
      <aside
        aria-labelledby={headingId}
        className="flex min-h-0 w-80 max-w-full shrink-0 flex-col gap-3 bg-background text-foreground"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <div className="flex min-w-0 items-center gap-2 px-2">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="rounded-(--radius-focus) text-ui font-semibold focus-visible:ring-2 focus-visible:ring-ring"
          >
            {labels.heading}
          </h2>
          {state.status === 'ready' && (
            <p className="text-small text-muted-foreground">{labels.openCount(openCount)}</p>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="ms-auto"
            onClick={onClose}
            aria-label={labels.close}
            title={labels.close}
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        {state.status === 'loading' && (
          <p role="status" className="px-2 text-small text-muted-foreground">
            {labels.loading}
          </p>
        )}
        {state.status === 'load-error' && (
          <div className="space-y-2 px-2">
            <p role="alert" className="text-ui">
              {labels.loadError}
            </p>
            <Button type="button" variant="secondary" size="sm" onClick={() => void refresh()}>
              {labels.retry}
            </Button>
          </div>
        )}
        {state.status === 'ready' && (
          <>
            {stale && (
              <div className="flex flex-wrap items-center gap-2 px-2">
                <p role="status" className="text-small text-muted-foreground">
                  {labels.stale}
                </p>
                <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()}>
                  {labels.retry}
                </Button>
              </div>
            )}
            <div className="min-h-0 space-y-3 overflow-y-auto px-2">
              {canWrite && draft && (
                <div
                  ref={draftBox}
                  className="space-y-2 rounded-(--radius-card) bg-(--color-bg-sunken) p-4"
                  data-testid="comment-draft"
                >
                  {(!onBoard || draft.quote !== '') && <Quote text={draft.quote} label={labels.quote} />}
                  <Composer
                    label={
                      onBoard
                        ? isBoardAnchor(draft.anchor) && 'point' in draft.anchor
                          ? labels.onPoint
                          : labels.onElement
                        : labels.onSelection
                    }
                    action={labels.post}
                    busy={busy}
                    cancel={() => {
                      // 下書きの欄が消えると焦点が頁の外（body）へ落ちるので、先に欄の見出しへ移す（TF-6）。
                      heading.current?.focus()
                      store.clearDraft()
                    }}
                    cancelLabel={labels.cancel}
                    submit={async (body) => {
                      const { anchor, quote, blockId, tabId } = draft
                      const sent = await mutate(listPath, 'POST', { body, anchor, quote, blockId, tabId })
                      if (sent) {
                        // 投稿した後も同じ（前は焦点が body に落ち、キーボードの人は欄の頭から辿り直していた。TF-6）。
                        // 答えを待つ間に人が本文などへ移っていたら、引き戻さない（焦点が下書きの欄か body の時だけ移す）。
                        const at = document.activeElement
                        const inDraft = at === null || at === document.body || draftBox.current?.contains(at)
                        if (inDraft) heading.current?.focus()
                        store.clearDraft()
                      }
                      return sent
                    }}
                  />
                </div>
              )}
              {threads.length === 0 && !draft && <p className="text-small text-muted-foreground">{labels.empty}</p>}
              {threads.map((thread) => (
                <ThreadCard
                  key={thread.id}
                  {...{ thread, labels, locale, viewerId, canWrite, canModerate, canSend, busy, mutate, store }}
                  active={active === thread.id}
                  gone={
                    live !== null &&
                    !live.has(thread.id) &&
                    // ボード（T3b-1）: 位置があってピンを出せない（要素が消えた・R9 の前の形）なら、位置の無いコメント。
                    (onBoard ? thread.anchor !== null && thread.anchor !== undefined : isCommentAnchor(thread.anchor))
                  }
                  shown={live?.has(thread.id) === true}
                  onBoard={onBoard}
                  tabName={tabNameOf(thread.tabId)}
                />
              ))}
            </div>
            {canWrite && (
              <div className="px-2 pb-2">
                <Composer
                  label={onBoard ? labels.newBoardComment : labels.newComment}
                  action={labels.post}
                  busy={busy}
                  submit={(body) => mutate(listPath, 'POST', { body })}
                />
              </div>
            )}
            {writeError && (
              <p role="alert" className="px-2 text-ui text-destructive">
                {problemText(writeError, labels)}
              </p>
            )}
          </>
        )}
      </aside>
    </MentionContext.Provider>
  )
}

/** コメントの本文（T2b-7）: メンションは、今の名前のチップ。見られない人は名前を出さずに「見られない人」。 */
function CommentBody({ body }: { body: string }) {
  const scope = useContext(MentionContext)
  const parts = splitMentions(body)
  if (!scope || parts.every((p) => 'text' in p)) return <>{body}</>
  return (
    <>
      {parts.map((part, i) => {
        // biome-ignore lint/suspicious/noArrayIndexKey: 本文の切れ目の並び（並べ替えない）
        if ('text' in part) return <span key={i}>{part.text}</span>
        const known = scope.people.has(part.mention)
        const label = known
          ? scope.people.get(part.mention)?.trim() || scope.labels.authorUnknown
          : scope.labels.hiddenPerson
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: 本文の切れ目の並び（並べ替えない）
            key={i}
            className={known ? 'chip chip-mention' : 'chip chip-mention chip-hidden'}
            data-mention={part.mention}
          >
            @{label}
          </span>
        )
      })}
    </>
  )
}

function Composer({
  label,
  action,
  busy,
  submit,
  initial = '',
  cancel,
  cancelLabel,
}: {
  label: string
  action: string
  busy: boolean
  submit: (body: string) => Promise<boolean>
  initial?: string
  cancel?: () => void
  cancelLabel?: string
}) {
  const scope = useContext(MentionContext)
  // 欄には `@名前` と見せ、選んだ人を覚えておく（送るときに `@[名前](person:ID)` に直す。T2b-7）。
  const [start] = useState(() =>
    scope
      ? fromTokens(initial, scope.people, scope.labels.hiddenPerson, scope.labels.authorUnknown)
      : { text: initial, picked: [] as PickedMention[] },
  )
  const [body, setBody] = useState(start.text)
  const [picked, setPicked] = useState<PickedMention[]>(start.picked)
  const id = useId()
  const menuId = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  const focusOnMount = cancel !== undefined
  const [caret, setCaret] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  const query = scope && caret !== null ? mentionQuery(body, caret) : null
  const open = query !== null && dismissed !== query.start
  const { people, loading } = useMentionSearch(scope?.artifactId, 'comment', open ? query.query : null, scope?.fetcher)
  const items: MenuItem[] = scope
    ? people.map((person) => ({ kind: 'person', person, label: mentionLabel(person, scope.labels.authorUnknown) }))
    : []
  // biome-ignore lint/correctness/useExhaustiveDependencies: 打った言葉が変わったら、選びを頭に戻す
  useEffect(() => {
    setActive(0)
  }, [query?.query, query?.start])
  useEffect(() => {
    if (!open || !box.current) {
      setAt(null)
      return
    }
    const r = box.current.getBoundingClientRect()
    setAt({ top: r.bottom + 4, left: r.left })
  }, [open])
  const readCaret = () => setCaret(box.current?.selectionStart ?? null)
  const pick = (item: MenuItem) => {
    if (item.kind !== 'person' || caret === null || !scope) return
    const next = insertMention(body, caret, item.person, scope.labels.authorUnknown)
    setBody(next.text)
    setPicked((list) => [
      ...list.filter((p) => p.id !== item.person.id),
      { id: item.person.id, label: mentionLabel(item.person, scope.labels.authorUnknown) },
    ])
    setCaret(next.caret)
    requestAnimationFrame(() => {
      box.current?.setSelectionRange(next.caret, next.caret)
      box.current?.focus()
    })
  }

  useEffect(() => {
    if (focusOnMount) box.current?.focus()
  }, [focusOnMount])

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!busy && body.trim() && (await submit(toTokens(body.trim(), picked).body))) {
      setBody('')
      setPicked([])
      box.current?.focus()
    }
  }

  return (
    <form onSubmit={send} className="grid gap-2">
      <label htmlFor={id} className="text-small font-medium">
        {label}
      </label>
      <textarea
        id={id}
        ref={box}
        rows={2}
        maxLength={10_000}
        value={body}
        onChange={(event) => {
          setBody(event.target.value)
          setCaret(event.target.selectionStart)
        }}
        onSelect={readCaret}
        onBlur={() => setCaret(null)}
        onKeyDown={(event) => {
          // 候補を出している間は、上下・Enter・Tab・Esc は候補の窓へ（Esc は、先に候補の窓だけを閉じる）。
          if (!open || event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setDismissed(query.start)
          } else if (items.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            setActive((i) => (i + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
          } else if (items.length > 0 && (event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
            event.preventDefault()
            pick(items[Math.min(active, items.length - 1)]!)
          }
        }}
        // 欄は textbox のまま（本文の欄と同じ）。候補の窓は aria-controls と aria-activedescendant で結ぶ。
        aria-autocomplete="list"
        aria-controls={open ? menuId : undefined}
        aria-activedescendant={open && items.length > 0 ? optionId(menuId, active) : undefined}
        className="w-full resize-y rounded-(--radius-card) border border-(--color-line-input) bg-background px-3 py-2 text-ui outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {open && at && scope ? (
        <MentionMenu
          id={menuId}
          items={items}
          active={active}
          loading={loading}
          at={at}
          labels={{
            title: scope.labels.mentionMenu,
            loading: scope.labels.mentionLoading,
            empty: scope.labels.mentionEmpty,
          }}
          onPick={pick}
          onHover={setActive}
        />
      ) : null}
      <div className="flex flex-wrap justify-end gap-1">
        {cancel && (
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            {cancelLabel}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={busy || !body.trim()}>
          {action}
        </Button>
      </div>
    </form>
  )
}

/** 付けた文字の写し（文字として出す）。 */
function Quote({ text, label }: { text: string; label: string }) {
  return (
    <blockquote
      aria-label={label}
      className="line-clamp-3 whitespace-pre-wrap wrap-anywhere border-s-2 border-(--color-line-input) ps-3 text-small text-(--color-text-sub)"
    >
      {text}
    </blockquote>
  )
}

function ThreadCard({
  thread,
  labels,
  locale,
  viewerId,
  canWrite,
  canModerate,
  canSend,
  busy,
  mutate,
  store,
  active,
  gone,
  shown,
  tabName = null,
  onBoard = false,
}: {
  thread: CommentThreadItem
  /** ボードのスレッド（T3b-1）。消えた位置と「見る」の言葉が変わる。 */
  onBoard?: boolean
  /** スレッドのあるタブの名前（文書のタブが2つ以上のときだけ。T2b-9）。 */
  tabName?: string | null
  labels: CommentLabels
  locale: Locale
  viewerId: string
  canWrite: boolean
  canModerate: boolean
  /** 「エージェントに送る」ができる（コメントの役割から。T2a-9）。 */
  canSend: boolean
  busy: boolean
  mutate: Mutation
  store: CommentStore
  /** 本文の印から選ばれた。 */
  active: boolean
  /** 付けた文字が本文から全部消えた。 */
  gone: boolean
  /** 本文に印がある（「本文で見る」を出す）。 */
  shown: boolean
}) {
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (active) card.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  const [replying, setReplying] = useState(false)
  const replyButton = useRef<HTMLButtonElement>(null)
  const path = `/api/threads/${encodeURIComponent(thread.id)}`
  const resolved = thread.status === 'resolved'
  const closeReply = () => {
    setReplying(false)
    requestAnimationFrame(() => replyButton.current?.focus())
  }
  const anchored = thread.anchor !== null && thread.anchor !== undefined
  const sent = thread.sentToAgent ?? null
  const mayTakeBack = sent !== null && (sent.by === viewerId || canModerate)
  return (
    <article
      ref={card}
      data-thread={thread.id}
      data-active={active ? '' : undefined}
      className={`space-y-3 rounded-(--radius-card) bg-(--color-bg-sunken) p-4 ${active ? 'ring-2 ring-ring' : ''}`}
    >
      {resolved && (
        <p className="flex items-center gap-1 text-small text-muted-foreground">
          <Check className="size-4" aria-hidden="true" />
          {labels.resolved}
        </p>
      )}
      {anchored && tabName && (
        <p className="text-small text-(--color-text-sub)" data-testid="thread-tab">
          {labels.inTab.replace('{title}', tabName)}
        </p>
      )}
      {anchored && typeof thread.quote === 'string' && thread.quote !== '' && (
        <Quote text={thread.quote} label={labels.quote} />
      )}
      {anchored && gone && (
        <p className="text-small text-(--color-text-sub)" data-testid="thread-text-gone">
          {onBoard ? labels.elementGone : labels.textGone}
        </p>
      )}
      {anchored && shown && (
        <Button type="button" variant="ghost" size="sm" onClick={() => store.reveal(thread.id)}>
          {onBoard ? labels.revealOnBoard : labels.reveal}
        </Button>
      )}
      {sent !== null && (
        <div className="flex flex-wrap items-center gap-2 text-small text-(--color-text-sub)" data-testid="thread-sent">
          <Bot className="size-4" aria-hidden="true" />
          <p>{labels.sentToAgent(sent.byName ?? labels.authorUnknown)}</p>
          {mayTakeBack && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void mutate(`${path}/send-to-agent`, 'DELETE')}
            >
              {labels.takeBack}
            </Button>
          )}
        </div>
      )}
      <ol className="space-y-3">
        {thread.comments.map((comment) => (
          <li key={comment.id}>
            <CommentRow
              comment={comment}
              path={path}
              {...{ labels, locale, viewerId, canWrite, canModerate, busy, mutate }}
            />
          </li>
        ))}
      </ol>
      {canWrite && (
        <>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void mutate(path, 'PATCH', { status: resolved ? 'open' : 'resolved' })}
            >
              {!resolved && <Check aria-hidden="true" />}
              {resolved ? labels.reopen : labels.resolve}
            </Button>
            {canSend && !resolved && sent === null && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                title={labels.sendToAgentHint}
                onClick={() => void mutate(`${path}/send-to-agent`, 'POST')}
              >
                <Bot aria-hidden="true" />
                {labels.sendToAgent}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={replying}
              ref={replyButton}
              onClick={() => setReplying(!replying)}
            >
              {labels.reply}
            </Button>
          </div>
          {replying && (
            <Composer
              label={labels.replyBody}
              action={labels.postReply}
              busy={busy}
              cancel={closeReply}
              cancelLabel={labels.cancel}
              submit={async (body) => {
                const sent = await mutate(`${path}/replies`, 'POST', { body })
                if (sent) closeReply()
                return sent
              }}
            />
          )}
        </>
      )}
    </article>
  )
}

function CommentRow({
  comment,
  path,
  labels,
  locale,
  viewerId,
  canWrite,
  canModerate,
  busy,
  mutate,
}: {
  comment: CommentItem
  path: string
  labels: CommentLabels
  locale: Locale
  viewerId: string
  canWrite: boolean
  canModerate: boolean
  busy: boolean
  mutate: Mutation
}) {
  const [action, setAction] = useState<'edit' | 'delete' | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const cancelDelete = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (action === 'delete') cancelDelete.current?.focus()
  }, [action])
  const cancel = () => {
    const button = action === 'edit' ? editButton : deleteButton
    setAction(null)
    requestAnimationFrame(() => button.current?.focus())
  }
  const target = `${path}/comments/${encodeURIComponent(comment.id)}`
  const author = comment.authorDeleted ? labels.authorDeleted : (comment.author ?? labels.authorUnknown)
  const time = new Date(comment.createdAt)
  const owned = canWrite && viewerId === comment.authorId && !comment.deleted
  // 持ち主は、ほかの人のコメントを消せる（直せない。T2a-8）。
  const moderated = !owned && canModerate && !comment.deleted
  const removable = owned || moderated
  const isAgent = comment.authorKind === 'agent'
  // エージェントは、名前（あれば）と「エージェント」の印と、頼んだ人の名前（SPEC v05 5章）。人のふりはできない。
  const asker =
    comment.requestedByName ?? (comment.authorDeleted ? labels.authorDeleted : comment.author) ?? labels.authorUnknown
  // だれのエージェントか（鍵・許可を出した人）も出す（T2a-9 のレビュー1）。送られたスレッドには、送った人が選んで
  // いない人のエージェントも答えられるので、「送った人の依頼」だけでは、だれの答えかが分からない。
  const askedBySomeoneElse =
    comment.requestedBy !== undefined && comment.requestedBy !== null && comment.requestedBy !== comment.authorId

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-small">
        <Avatar size="sm" aria-hidden="true">
          <AvatarFallback className={isAgent ? 'bg-primary text-primary-foreground' : undefined}>
            {isAgent ? <Bot className="size-4" /> : Array.from(author)[0]}
          </AvatarFallback>
        </Avatar>
        {isAgent ? (
          <>
            {comment.agentName ? <span className="min-w-0 break-all font-semibold">{comment.agentName}</span> : null}
            <span className="rounded-full bg-muted px-2 py-1 text-muted-foreground">{labels.agent}</span>
            <span className="min-w-0 break-all text-muted-foreground">{labels.agentOf(author)}</span>
            {askedBySomeoneElse && (
              <span className="min-w-0 break-all text-muted-foreground">{labels.onBehalfOf(asker)}</span>
            )}
          </>
        ) : (
          <span className="min-w-0 break-all font-semibold">{author}</span>
        )}
        <time className="text-muted-foreground" dateTime={time.toISOString()}>
          {formatDate(time, { dateStyle: 'short', timeStyle: 'short' }, locale)}
        </time>
        {comment.editedAt !== null && !comment.deleted && (
          <span className="text-muted-foreground">{labels.edited}</span>
        )}
      </div>
      {owned && action === 'edit' ? (
        <Composer
          label={labels.editBody}
          action={labels.save}
          initial={comment.body ?? ''}
          busy={busy}
          cancel={cancel}
          cancelLabel={labels.cancel}
          submit={async (body) => {
            const saved = await mutate(target, 'PATCH', { body })
            if (saved) cancel()
            return saved
          }}
        />
      ) : (
        <p className="whitespace-pre-wrap wrap-anywhere text-ui">
          {comment.deleted ? labels.deleted : <CommentBody body={comment.body ?? ''} />}
        </p>
      )}
      {removable && action === 'delete' && (
        <div className="flex flex-wrap items-center gap-1 text-small">
          <p role="status">{moderated ? labels.removeOthersConfirmation : labels.deleteConfirmation}</p>
          <Button type="button" size="sm" variant="secondary" ref={cancelDelete} onClick={cancel}>
            {labels.cancel}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() =>
              void mutate(target, 'DELETE').then((removed) => {
                if (removed) cancel()
              })
            }
          >
            {labels.delete}
          </Button>
        </div>
      )}
      {removable && action === null && (
        <div className="flex flex-wrap gap-1">
          {owned && (
            <Button type="button" size="sm" variant="ghost" ref={editButton} onClick={() => setAction('edit')}>
              {labels.edit}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" ref={deleteButton} onClick={() => setAction('delete')}>
            {moderated ? labels.removeOthers : labels.delete}
          </Button>
        </div>
      )}
    </div>
  )
}
