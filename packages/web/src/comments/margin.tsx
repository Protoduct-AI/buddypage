// 本文の横のコメント（T2b-13。SPEC v08 3章の D10）の見た目。置く場所（高さ）は文書の側（doc/comment-margin.tsx）が決める。
// - カード（広い画面）: 書いた人・最初のコメントの頭（3行まで）・返信の数。押すと右の欄でスレッドを開く。
// - アイコン（狭い画面）: 吹き出しと数。押すと右の欄で、その行の最初のスレッドを開く。
// どちらも、欄と同じ一覧（store.ts）の写しで、ここでは書き込まない。本文は文字として出す（メンションは今の名前）。
import { MessageSquare } from 'lucide-react'
import { forwardRef } from 'react'
import { cn } from '@/lib/utils'
import { splitMentions } from './mentions'
import type { CommentLabels } from './strings'
import type { CommentThreadItem } from './store'

/** カードに出す、最初のコメントの書いた人。 */
export function marginAuthor(thread: CommentThreadItem, labels: CommentLabels): string {
  const first = thread.comments[0]
  if (!first) return labels.authorUnknown
  if (first.authorKind === 'agent') return first.agentName?.trim() || labels.agent
  if (first.authorDeleted) return labels.authorDeleted
  return first.author?.trim() || labels.authorUnknown
}

/** カードに出す、最初のコメントの文（メンションは今の名前、見られない人は名前を出さない）。 */
export function marginText(
  thread: CommentThreadItem,
  labels: CommentLabels,
  people: ReadonlyMap<string, string | null> | null,
): string {
  const first = thread.comments[0]
  if (!first || first.deleted || first.body === null) return labels.deleted
  return splitMentions(first.body)
    .map((part) => {
      if ('text' in part) return part.text
      if (!people?.has(part.mention)) return `@${labels.hiddenPerson}`
      return `@${people.get(part.mention)?.trim() || labels.authorUnknown}`
    })
    .join('')
}

const shortText = (text: string, max = 80) => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max)}…` : one
}

export interface MarginCardProps {
  thread: CommentThreadItem
  labels: CommentLabels
  people: ReadonlyMap<string, string | null> | null
  active: boolean
  top: number
  onOpen: () => void
}

export const MarginCard = forwardRef<HTMLButtonElement, MarginCardProps>(function MarginCard(
  { thread, labels, people, active, top, onOpen },
  ref,
) {
  const who = marginAuthor(thread, labels)
  const text = marginText(thread, labels, people)
  const replies = Math.max(0, thread.comments.length - 1)
  return (
    <button
      ref={ref}
      type="button"
      data-margin-card={thread.id}
      data-active={active ? '' : undefined}
      aria-label={labels.marginOpen(who, shortText(text))}
      aria-current={active ? 'true' : undefined}
      onClick={onOpen}
      style={{ top }}
      className={cn(
        'absolute inset-x-0 grid gap-1 rounded-(--radius-card) px-4 py-3 text-start text-small transition-[top,background-color] duration-150 motion-reduce:transition-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--color-focus)',
        active ? 'bg-background shadow-(--shadow-float)' : 'bg-(--color-bg-sunken) hover:bg-(--color-bg-pressed)',
      )}
    >
      <span className="truncate font-semibold text-(--color-text)" aria-hidden="true">
        {who}
      </span>
      <span className="line-clamp-3 break-words text-(--color-text-sub)" aria-hidden="true">
        {text}
      </span>
      {replies > 0 ? (
        <span className="text-caption text-(--color-text-muted)" aria-hidden="true">
          {labels.marginReplies(replies)}
        </span>
      ) : null}
    </button>
  )
})

export interface MarginIconProps {
  /** その行のスレッド（上から順）。押すと最初のものを開く。 */
  threads: CommentThreadItem[]
  labels: CommentLabels
  active: boolean
  top: number
  onOpen: () => void
}

export function MarginIcon({ threads, labels, active, top, onOpen }: MarginIconProps) {
  const n = threads.length
  return (
    <button
      type="button"
      data-margin-icon={threads.map((x) => x.id).join(' ')}
      data-active={active ? '' : undefined}
      aria-label={labels.marginIcon(n)}
      aria-current={active ? 'true' : undefined}
      onClick={onOpen}
      style={{ top }}
      className={cn(
        'absolute start-1 inline-flex h-8 min-w-8 items-center justify-center gap-0.5 rounded-(--radius-full) px-2 text-caption font-semibold [&_svg]:size-4',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--color-focus)',
        active
          ? 'bg-(--color-on) text-(--color-on-text)'
          : 'bg-(--color-bg-sunken) text-(--color-text-sub) hover:bg-(--color-bg-pressed) hover:text-(--color-text)',
      )}
    >
      {n > 1 ? <span aria-hidden="true">{n}</span> : <MessageSquare aria-hidden="true" strokeWidth={1.75} />}
    </button>
  )
}
