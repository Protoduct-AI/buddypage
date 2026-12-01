// `@` の候補の選び窓（T2b-7）。文書の本文とコメントの欄が使う。
// - 候補は、サーバーが「その文書を今見られる人」だけを返す（GET /api/artifacts/:id/mentionable）。名前だけを出す
//   （メールは、答えにも無い）。
// - 焦点は、打っている欄に置いたまま（候補の窓は焦点を取らない）。打つ欄に `aria-activedescendant` と
//   `aria-controls` を付ける（読み上げが、選んでいる候補を読む）。上下で選び、Enter・Tab で入れ、Esc で閉じる。
import { AtSign, CalendarDays } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import type { MentionUser } from './mentions'

export type MentionPlace = 'body' | 'comment'

/** 候補の1つ（人か、日付）。 */
export type MenuItem =
  | { kind: 'person'; person: MentionUser; label: string }
  | { kind: 'date'; date: string; label: string }

/** 候補を、少し待ってから読む（打つたびに読まない）。`query` が null の間は読まない。 */
export function useMentionSearch(
  artifactId: string | undefined,
  place: MentionPlace,
  query: string | null,
  fetcher: typeof fetch = fetch,
): { people: MentionUser[]; loading: boolean } {
  const [people, setPeople] = useState<MentionUser[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (query === null || !artifactId) {
      setPeople([])
      setLoading(false)
      return
    }
    const ctl = new AbortController()
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ q: query, in: place })
        const res = await fetcher(`/api/artifacts/${encodeURIComponent(artifactId)}/mentionable?${qs}`, {
          signal: ctl.signal,
          credentials: 'include',
          cache: 'no-store',
        })
        const body = res.ok ? ((await res.json()) as { people?: MentionUser[] }) : { people: [] }
        if (!ctl.signal.aborted) {
          setPeople(Array.isArray(body.people) ? body.people.map((p) => ({ id: p.id, name: p.name ?? null })) : [])
          setLoading(false)
        }
      } catch {
        if (!ctl.signal.aborted) {
          setPeople([])
          setLoading(false)
        }
      }
    }, 120)
    return () => {
      ctl.abort()
      clearTimeout(timer)
    }
  }, [artifactId, place, query, fetcher])
  return { people, loading }
}

/** 今日から数えた日（見る人の時計で）を `YYYY-MM-DD` に。 */
export function dayFrom(offset: number, now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${String(d.getFullYear()).padStart(4, '0')}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 打った言葉が日付なら、その日（`2026-12-01`、`2026/12/1`、`12/1`（今年）。暦に無い日は null）。
 */
export function dateFromQuery(query: string, now: Date = new Date()): string | null {
  const m = /^(?:(\d{4})[-/])?(\d{1,2})[-/](\d{1,2})$/.exec(query.trim())
  if (!m) return null
  const y = m[1] ? Number(m[1]) : now.getFullYear()
  const mo = Number(m[2])
  const d = Number(m[3])
  const date = new Date(y, mo - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d || y < 1) return null
  const p = (n: number) => String(n).padStart(2, '0')
  return `${String(y).padStart(4, '0')}-${p(mo)}-${p(d)}`
}

export interface MentionMenuProps {
  id: string
  items: MenuItem[]
  active: number
  loading: boolean
  /** 窓を置く所（画面の座標。打つ欄の `@` の下）。 */
  at: { top: number; left: number }
  labels: { title: string; loading: string; empty: string }
  onPick(item: MenuItem): void
  onHover(index: number): void
}

export const optionId = (menuId: string, index: number) => `${menuId}-opt-${index}`

export function MentionMenu({ id, items, active, loading, at, labels, onPick, onHover }: MentionMenuProps) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`#${CSS.escape(optionId(id, active))}`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [id, active])
  return (
    <div
      className="fixed z-50 w-72 max-w-[calc(100vw-2rem)] rounded-(--radius-menu) border border-(--color-line-float) bg-popover p-1 text-popover-foreground shadow-(--shadow-float)"
      style={{ top: at.top, left: at.left }}
      data-testid="mention-menu"
    >
      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label={labels.title}
        className="max-h-64 overflow-y-auto"
        // 押しても、打つ欄の焦点を取らない。
        onMouseDown={(e) => e.preventDefault()}
      >
        {items.map((item, i) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: キーは、焦点のある打つ欄が受ける（上下・Enter・Tab。combobox の形）
          <div
            key={item.kind === 'person' ? `p:${item.person.id}` : `d:${item.date}`}
            id={optionId(id, i)}
            role="option"
            aria-selected={i === active}
            tabIndex={-1}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-(--radius-item) px-2 py-1.5 text-small',
              i === active ? 'bg-accent text-accent-foreground' : '',
            )}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(item)}
          >
            {item.kind === 'person' ? (
              <AtSign aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
            ) : (
              <CalendarDays aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
          </div>
        ))}
      </div>
      {items.length === 0 ? (
        <p role="status" className="px-3 py-2 text-small text-muted-foreground">
          {loading ? labels.loading : labels.empty}
        </p>
      ) : null}
    </div>
  )
}
