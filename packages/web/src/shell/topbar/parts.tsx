// 上の帯の小さな部品: 開いている人の丸いアイコン、状態の言葉、編集と閲覧の切り替え。
import { type ArtifactRole, canRole } from '@app/shared'
import { Bot, Check, ChevronDown, CloudOff, Eye, LoaderCircle, MessageSquare, Pencil, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { ConnectionStatus, FrameMode, PresencePerson } from './frame'

// 人の色（トークンの4色）。色だけで人を分けない: 丸の中に名前の最初の字を出し、読み上げは名前を読む。
const PERSON_COLORS = [
  'bg-(--color-person-matsuba)',
  'bg-(--color-person-akane)',
  'bg-(--color-person-kuchiba)',
  'bg-(--color-person-asagi)',
] as const

export function colorOf(id: string): string {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return PERSON_COLORS[hash % PERSON_COLORS.length]
}

export function initialOf(name: string | null | undefined): string {
  const trimmed = name?.trim()
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : '?'
}

/** 人は丸、エージェントは角の丸い四角に絵（色ではなく形と絵で分ける）。飾りなので読み上げから外す。 */
export function FaceIcon({
  id,
  name,
  kind,
  size = 'md',
}: {
  id: string
  name: string | null
  kind: 'person' | 'agent' | 'system'
  size?: 'sm' | 'md'
}) {
  const box = size === 'sm' ? 'size-6 text-caption' : 'size-8 text-small'
  if (kind !== 'person') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'grid flex-none place-items-center rounded-(--radius-agent) bg-(--color-ai) text-(--color-text-on-dark)',
          box,
        )}
      >
        {kind === 'agent' ? <Bot className="size-4" /> : <RefreshCw className="size-3.5" />}
      </span>
    )
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid flex-none place-items-center rounded-full font-semibold leading-none text-(--color-on-person)',
        colorOf(id),
        box,
      )}
    >
      {initialOf(name)}
    </span>
  )
}

const MAX_FACES = 5

/** 開いている人。5人を超えたら「+N」。読み上げは、全員の名前を1つの文で読む。 */
export function PeopleStack({ people }: { people: PresencePerson[] }) {
  if (people.length === 0) return null
  const nameOf = (person: PresencePerson) => {
    const name = person.name?.trim() || t('frame.someone')
    return person.kind === 'agent' ? t('frame.agentName', { name }) : name
  }
  const shown = people.slice(0, MAX_FACES)
  const rest = people.length - shown.length
  return (
    <div
      role="img"
      aria-label={t('frame.people', { names: people.map(nameOf).join('、') })}
      className="flex items-center -space-x-1.5"
    >
      {shown.map((person) => (
        <span key={person.id} title={nameOf(person)} className="rounded-full ring-2 ring-background">
          <FaceIcon id={person.id} name={person.name} kind={person.kind} />
        </span>
      ))}
      {rest > 0 ? (
        <span
          aria-hidden="true"
          title={t('frame.morePeople', { count: rest })}
          className="grid size-8 place-items-center rounded-full bg-secondary text-caption font-semibold ring-2 ring-background"
        >
          +{rest}
        </span>
      ) : null}
    </div>
  )
}

/** 帯の題の横の、状態の言葉。絵と文字の両方で伝える（色だけにしない）。 */
export function StatusText({ status, readOnly }: { status: ConnectionStatus | null; readOnly: boolean }) {
  const view = (() => {
    switch (status) {
      case 'saved':
        return { icon: <Check aria-hidden="true" />, text: t('frame.status.saved'), tone: 'text-muted-foreground' }
      case 'saving':
        return {
          icon: <LoaderCircle aria-hidden="true" />,
          text: t('frame.status.saving'),
          tone: 'text-muted-foreground',
        }
      case 'reconnecting':
        return { icon: <RefreshCw aria-hidden="true" />, text: t('frame.status.reconnecting'), tone: 'text-warning' }
      case 'offline':
        return { icon: <CloudOff aria-hidden="true" />, text: t('frame.status.offline'), tone: 'text-destructive' }
      case 'save-failed':
        return { icon: <CloudOff aria-hidden="true" />, text: t('frame.status.saveFailed'), tone: 'text-destructive' }
      default:
        return readOnly
          ? { icon: <Eye aria-hidden="true" />, text: t('frame.status.readOnly'), tone: 'text-muted-foreground' }
          : null
    }
  })()
  return (
    <p role="status" className="flex min-w-0 items-center gap-1.5 text-caption max-lg:sr-only">
      {view ? (
        <span className={cn('flex min-w-0 items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:flex-none', view.tone)}>
          {view.icon}
          <span className="min-w-0 break-words">{view.text}</span>
        </span>
      ) : null}
    </p>
  )
}

/**
 * 右上の「編集中 ▾」。編集できる人は、編集と閲覧（打ちまちがいを防ぐ）を切り替えられる。
 * コメント・閲覧だけの人には、押せない札で「コメントできます」「閲覧のみ」と伝える（切り替える先が無いため）。
 */
export function ModeControl({
  role,
  mode,
  onMode,
}: {
  role: ArtifactRole | null
  mode: FrameMode
  onMode: (mode: FrameMode) => void
}) {
  if (role === null) return null
  if (!canRole(role, 'content.edit')) {
    const commenter = canRole(role, 'comment.write')
    return (
      <span className="flex h-(--size-ctl) items-center gap-1.5 rounded-(--radius-btn) bg-secondary px-3 text-small font-medium whitespace-nowrap [&_svg]:size-4">
        {commenter ? <MessageSquare aria-hidden="true" /> : <Eye aria-hidden="true" />}
        <span className="max-sm:sr-only">{t(commenter ? 'frame.role.commenter' : 'frame.role.viewer')}</span>
      </span>
    )
  }
  const current = t(mode === 'edit' ? 'frame.mode.edit' : 'frame.mode.view')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="secondary"
          aria-label={t('frame.mode.menu', { mode: current })}
          title={t('frame.mode.menu', { mode: current })}
        >
          {mode === 'edit' ? <Pencil aria-hidden="true" /> : <Eye aria-hidden="true" />}
          <span className="max-sm:sr-only">{current}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56 p-1.5">
        <DropdownMenuRadioGroup value={mode} onValueChange={(value) => onMode(value as FrameMode)}>
          <DropdownMenuRadioItem value="edit">{t('frame.mode.toEdit')}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="view">{t('frame.mode.toView')}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
