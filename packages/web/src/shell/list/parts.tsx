// 一覧とごみ箱で使う小さな部品: 種類の絵、人の丸いアイコン、カードの種類の絵（サムネイルの代わり）、日時。
import type { ArtifactKind } from '@app/shared'
import { Bot } from 'lucide-react'
import { dateTimeFormat, getLocale, type Locale, relativeTimeFormat, t } from '@/i18n'
import { kindUi } from '@/lib/kinds'
import { cn } from '@/lib/utils'

type Kind = ArtifactKind | 'page'

export function kindLabel(kind: Kind): string {
  return t(kindUi(kind).label)
}

/** 種類の絵。読み上げでは種類の名前を読む（色や形だけで伝えない）。 */
export function KindIcon({ kind, className }: { kind: Kind; className?: string }) {
  const ui = kindUi(kind)
  const Icon = ui.icon
  return (
    <span
      role="img"
      aria-label={kindLabel(kind)}
      className={cn('inline-grid flex-none place-items-center', ui.tone.icon, className)}
    >
      <Icon className="size-4.5" strokeWidth={1.75} aria-hidden="true" />
    </span>
  )
}

// 人の色（トークンの4色）。色だけで人を区別させない: 丸の中に名前の最初の字を出し、横に名前を書く。
const PERSON_COLORS = [
  'bg-(--color-person-matsuba)',
  'bg-(--color-person-akane)',
  'bg-(--color-person-kuchiba)',
  'bg-(--color-person-asagi)',
] as const

function colorOf(id: string): string {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return PERSON_COLORS[hash % PERSON_COLORS.length]
}

export function initialOf(name: string | null | undefined): string {
  const trimmed = name?.trim()
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : '?'
}

/** 人の丸いアイコン（飾り。名前は横の文字で伝える）。自分は面の色。 */
export function PersonAvatar({
  id,
  name,
  self,
  size = 'sm',
}: {
  id: string
  name: string | null
  self?: boolean
  size?: 'sm' | 'md'
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid flex-none place-items-center rounded-(--radius-chip) font-bold leading-none',
        size === 'sm' ? 'size-5.5 text-caption' : 'size-7 text-caption',
        self ? 'bg-(--color-bg-pressed) text-(--color-text)' : cn(colorOf(id), 'text-(--color-on-person)'),
      )}
    >
      {initialOf(name)}
    </span>
  )
}

/** エージェントの印（角の丸い四角に絵。人の丸と、色ではなく形と絵で分ける。T2a-11）。飾り: 言葉は横の札で伝える。 */
export function AgentAvatar({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid flex-none place-items-center rounded-(--radius-agent) bg-(--color-ai) text-(--color-text-on-dark)',
        size === 'sm' ? 'size-5.5' : 'size-7',
      )}
    >
      <Bot className={size === 'sm' ? 'size-3.5' : 'size-4'} />
    </span>
  )
}

/** カードの上の、種類の絵（中身の絵ではない。SPEC 4.2 の決まり8: 段1は種類の絵と題だけ）。 */
export function KindPicture({ kind }: { kind: Kind }) {
  if (kind === 'board') {
    // 付箋の並び（トークンの付箋の色）。決まった形で、中身とは関係ない。
    const cells = ['w', 'w', 'w', '', 'sa', 'so', 'so', '', '', 'sa', 'fu', '', 'k', 'k', '']
    const tone: Record<string, string> = {
      w: 'bg-(--color-sticky-wakaba)',
      so: 'bg-(--color-sticky-sora)',
      sa: 'bg-(--color-sticky-sakura)',
      fu: 'bg-(--color-sticky-fuji)',
      k: 'bg-(--color-sticky-kariyasu)',
    }
    return (
      <div className="absolute inset-0 grid grid-cols-5 grid-rows-3 gap-2 px-7 py-4">
        {cells.map((cell, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 決まった並びの飾り
          <b key={index} className={cn('rounded-(--radius-mini)', cell ? tone[cell] : '')} />
        ))}
      </div>
    )
  }
  if (kind === 'page') {
    // 窓の形（上の帯と、中の部品）。決まった形で、中身とは関係ない（TP-4）。
    return (
      <div className="absolute inset-x-1/6 top-1/6 -bottom-2 rounded-t-(--radius-thumb) bg-(--color-bg-paper) shadow-(--shadow-raise)">
        <div className="flex gap-1.5 px-4 pt-3">
          {[0, 1, 2].map((index) => (
            <i key={index} className="block size-1.5 rounded-full bg-(--color-bg-pressed)" />
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2 px-4 pt-3">
          <i className="col-span-3 block h-2 w-1/2 rounded-(--radius-tick) bg-(--color-text-sub)" />
          {[0, 1, 2].map((index) => (
            <i key={index} className="block h-6 rounded-(--radius-mini) bg-(--color-bg-pressed)" />
          ))}
        </div>
      </div>
    )
  }
  if (kind === 'sheet') {
    // 格子（見出しの行と、数の並ぶ列）。決まった形で、中身とは関係ない（TS-4）。
    return (
      <div className="absolute inset-x-1/6 top-1/6 -bottom-2 grid grid-cols-4 content-start gap-x-2 gap-y-2.5 rounded-t-(--radius-thumb) bg-(--color-bg-paper) px-4 pt-4 shadow-(--shadow-raise)">
        {Array.from({ length: 16 }, (_, index) => (
          <i
            // biome-ignore lint/suspicious/noArrayIndexKey: 決まった並びの飾り
            key={index}
            className={cn(
              'block h-1.5 rounded-(--radius-tick)',
              index < 4 ? 'bg-(--color-text-sub)' : 'bg-(--color-bg-pressed)',
              index % 4 === 3 && index >= 4 && 'ml-auto w-2/3',
            )}
          />
        ))}
      </div>
    )
  }
  if (kind === 'slides') {
    // 横長の1枚（題と、本文の線）。決まった形で、中身とは関係ない（TL-4）。
    return (
      <div className="absolute inset-y-1/6 left-1/2 aspect-video -translate-x-1/2 rounded-(--radius-thumb) bg-(--color-bg-paper) px-5 pt-4 shadow-(--shadow-raise)">
        <i className="mb-3 block h-2 w-1/2 rounded-(--radius-tick) bg-(--color-text-sub)" />
        {['w-5/6', 'w-2/3', 'w-3/4'].map((width, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 決まった並びの飾り
          <i key={index} className={cn('mb-2 block h-1 rounded-(--radius-tick) bg-(--color-bg-pressed)', width)} />
        ))}
      </div>
    )
  }
  return (
    <div className="absolute top-1/6 right-1/5 -bottom-2 left-1/5 rounded-t-(--radius-thumb) bg-(--color-bg-paper) px-5 pt-4 shadow-(--shadow-raise)">
      <i className="mb-3 block h-2 w-3/5 rounded-(--radius-tick) bg-(--color-text-sub)" />
      {['w-full', 'w-3/4', 'w-full', 'w-1/3', 'w-full'].map((width, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 決まった並びの飾り
        <i key={index} className={cn('mb-2 block h-1 rounded-(--radius-tick) bg-(--color-bg-pressed)', width)} />
      ))}
    </div>
  )
}

/** 「3分前」「今日 9:10」「11月20日」の形。 */
export function formatWhen(iso: string, now: number = Date.now(), locale: Locale = getLocale()): string {
  const at = new Date(iso)
  const ms = at.getTime()
  if (Number.isNaN(ms)) return ''
  const diff = Math.max(0, now - ms)
  const rtf = relativeTimeFormat({ numeric: 'auto' }, locale)
  if (diff < 60_000) return rtf.format(0, 'second')
  if (diff < 3_600_000) return rtf.format(-Math.floor(diff / 60_000), 'minute')
  const today = new Date(now)
  if (at.toDateString() === today.toDateString()) {
    const time = dateTimeFormat({ hour: 'numeric', minute: '2-digit' }, locale).format(at)
    return `${rtf.format(0, 'day')} ${time}`
  }
  const sameYear = at.getFullYear() === today.getFullYear()
  return dateTimeFormat(
    sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' },
    locale,
  ).format(at)
}

/** カレンダーの日付（ごみ箱の「消した日」）。 */
export function formatDate(iso: string, locale: Locale = getLocale()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return dateTimeFormat({ year: 'numeric', month: 'short', day: 'numeric' }, locale).format(at)
}
