// アプリの中の知らせ（T2b-1。SPEC v06 の T2b-1 の行）。左のメニューの「お知らせ」と、読んでいない数の印。
// 押すと、知らせの一覧が横に出る（Radix の Popover。キーボードだけで開ける・選べる・Esc で閉じて元のボタンへ戻る）。
//
// - 数は、画面が見えている間だけ、1分ごとに読み直す（画面に戻ったときと、一覧を開いたときにも読む）。
// - 一覧の1件は、種類・文書の題・時刻だけ（中身は無い。サーバーが、今の権限で見える知らせだけを返す）。
//   押すと既読にして、元の画面（承認の画面か、文書・ボード）へ行く。権限は、開いた先の画面がもう一度確かめる。
// - `NoticesProvider` が数を1か所で持つ（狭い幅の上の帯と左のメニューの両方に印があっても、読みに行くのは1つ）。
import { AtSign, Bell, CircleHelp, MessageSquare, ShieldCheck } from 'lucide-react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { t } from '@/i18n'
import { kindUi } from '@/lib/kinds'
import { timeAgo } from '@/lib/time'
import { cn } from '@/lib/utils'
import { type Notice, type NoticeType, noticeHref, noticesApi } from './api'

export { type Notice, noticeHref, noticesApi } from './api'

/** 数を読み直す間隔（画面が見えている間だけ）。 */
export const NOTICE_POLL_MS = 60_000

interface NoticeCount {
  unread: number
  setUnread: (n: number) => void
  refresh: () => void
}

const CountContext = createContext<NoticeCount>({ unread: 0, setUnread: () => {}, refresh: () => {} })

/** 読んでいない数を、1か所で読む。 */
export function NoticesProvider({ children }: { children: ReactNode }) {
  const [unread, setUnread] = useState(0)
  const seq = useRef(0)
  const refresh = useCallback(() => {
    const mine = ++seq.current
    noticesApi.count().then(
      (value) => {
        if (mine === seq.current) setUnread(value.unread)
      },
      () => {
        /* 読めなくても、前の数のまま（印は目安。一覧を開けば読み直す） */
      },
    )
  }, [])
  useEffect(() => {
    refresh()
    const visible = () => document.visibilityState === 'visible'
    const timer = setInterval(() => {
      if (visible()) refresh()
    }, NOTICE_POLL_MS)
    const onVisible = () => {
      if (visible()) refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])
  const set = useCallback((n: number) => {
    seq.current++ // 読みかけの古い数で、上書きしない。
    setUnread(n)
  }, [])
  return <CountContext.Provider value={{ unread, setUnread: set, refresh }}>{children}</CountContext.Provider>
}

export const useNoticeCount = () => useContext(CountContext)

const TYPE_LABEL: Record<NoticeType, Parameters<typeof t>[0]> = {
  'approval.requested': 'notices.type.approval',
  'question.asked': 'notices.type.question',
  'agent.replied': 'notices.type.reply',
  'mention.body': 'notices.type.mentionBody',
  'mention.comment': 'notices.type.mentionComment',
  'comment.thread': 'notices.type.commentThread',
  'comment.reply': 'notices.type.commentReply',
}

function TypeIcon({ type }: { type: NoticeType }) {
  const Icon =
    type === 'approval.requested'
      ? ShieldCheck
      : type === 'question.asked'
        ? CircleHelp
        : type === 'mention.body' || type === 'mention.comment'
          ? AtSign
          : MessageSquare
  return <Icon className="size-4.5 flex-none" aria-hidden="true" />
}

/** 数の印（99 を越えたら 99+）。読み上げは、ボタンの名前が伝えるので、印は隠す。 */
function CountBadge({ unread, className }: { unread: number; className?: string }) {
  if (unread <= 0) return null
  return (
    <span
      aria-hidden="true"
      data-slot="notice-count"
      className={cn(
        'grid h-5 min-w-5 flex-none place-items-center rounded-(--radius-chip) bg-(--color-on) px-1.5 text-caption font-semibold text-(--color-text-on-dark)',
        className,
      )}
    >
      {unread > 99 ? '99+' : unread}
    </span>
  )
}

type ListState = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; items: Notice[] }

/**
 * 「お知らせ」のボタンと一覧。`variant`: `nav` は左のメニューの1行（絵と文字と数）、`icon` は狭い幅の上の帯の
 * 絵だけのボタン（右上に数）。`triggerClass` は、左のメニューの行の見た目（nav/index.tsx の item）。
 */
export function NoticesMenu({
  variant = 'nav',
  triggerClass,
  onNavigate,
}: {
  variant?: 'nav' | 'icon'
  triggerClass?: string
  onNavigate?: () => void
}) {
  const { unread, setUnread, refresh } = useNoticeCount()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<ListState>({ status: 'loading' })
  const seq = useRef(0)

  const load = useCallback(() => {
    const mine = ++seq.current
    setState({ status: 'loading' })
    noticesApi.list().then(
      (value) => {
        if (mine !== seq.current) return
        setState({ status: 'ready', items: value.items })
        setUnread(value.unread)
      },
      () => {
        if (mine === seq.current) setState({ status: 'failed' })
      },
    )
  }, [setUnread])

  const name = unread > 0 ? t('notices.openUnread', { count: unread }) : t('notices.open')

  const openNotice = (notice: Notice) => {
    setOpen(false)
    onNavigate?.()
    if (notice.read) return
    setUnread(Math.max(0, unread - 1))
    noticesApi.read(notice.id).then(refresh, refresh)
  }

  const readAll = () => {
    noticesApi.readAll().then(
      () => {
        setUnread(0)
        setState((s) => (s.status === 'ready' ? { ...s, items: s.items.map((n) => ({ ...n, read: true })) } : s))
        toast.success(t('notices.readAllDone'))
      },
      () => toast.error(t('notices.failed')),
    )
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) load()
      }}
    >
      <PopoverTrigger asChild>
        {variant === 'nav' ? (
          <button type="button" className={triggerClass} aria-label={name}>
            <Bell className="size-4.5 flex-none" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words text-left">{t('notices.title')}</span>
            <CountBadge unread={unread} />
          </button>
        ) : (
          <Button variant="quiet" size="icon" aria-label={name} title={name} className="relative">
            <Bell className="size-4.5" aria-hidden="true" />
            <CountBadge unread={unread} className="absolute -top-0.5 -right-0.5 h-4.5 min-w-4.5 px-1" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        side={variant === 'nav' ? 'right' : 'bottom'}
        align={variant === 'nav' ? 'start' : 'end'}
        className="flex max-h-[min(32rem,80dvh)] w-88 max-w-[calc(100vw-1.5rem)] flex-col gap-0 p-0"
        aria-label={t('notices.title')}
        onOpenAutoFocus={(event) => {
          // 焦点は箱そのものに置く（中で最初の押せる物に飛ばさない）。Tab で最初の知らせへ進む。
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <h2 className="px-4 pt-4 pb-2 font-sans text-ui font-semibold">{t('notices.title')}</h2>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {state.status === 'loading' ? (
            <p role="status" className="px-2 py-6 text-center text-small text-muted-foreground">
              {t('notices.loading')}
            </p>
          ) : state.status === 'failed' ? (
            <p role="alert" className="px-2 py-6 text-center text-small text-muted-foreground">
              {t('notices.failed')}{' '}
              <button
                type="button"
                className="rounded-(--radius-focus) font-semibold text-foreground underline outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
                onClick={load}
              >
                {t('notices.retry')}
              </button>
            </p>
          ) : state.items.length === 0 ? (
            <p className="px-2 py-6 text-center text-small text-muted-foreground">{t('notices.empty')}</p>
          ) : (
            <ul aria-label={t('notices.title')} className="flex flex-col gap-0.5">
              {state.items.map((notice) => (
                <li key={notice.id}>
                  <NoticeRow notice={notice} onOpen={() => openNotice(notice)} />
                </li>
              ))}
            </ul>
          )}
        </div>
        {/* 「すべて既読にする」は下に置く（開いてすぐの焦点や Enter で、うっかり全部を既読にしない）。 */}
        {state.status === 'ready' && state.items.length > 0 ? (
          <div className="flex items-center gap-2 border-t border-(--color-line-div) py-2 pr-2 pl-4">
            <p className="min-w-0 flex-1 text-caption text-muted-foreground">{t('notices.hint')}</p>
            <Button variant="quiet" size="sm" disabled={unread === 0} onClick={readAll}>
              {t('notices.readAll')}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

function NoticeRow({ notice, onOpen }: { notice: Notice; onOpen: () => void }) {
  const title = notice.artifact.title.trim() || t(kindUi(notice.artifact.kind).untitled)
  return (
    <Link
      to={noticeHref(notice)}
      onClick={onOpen}
      data-unread={notice.read ? undefined : ''}
      className="flex items-start gap-3 rounded-(--radius-nav) px-2.5 py-2.5 text-foreground outline-none transition-colors duration-(--motion-fast) hover:bg-(--color-bg-pressed) focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
    >
      <span className="mt-0.5 text-muted-foreground">
        <TypeIcon type={notice.type} />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className={cn('text-small', notice.read ? 'font-medium text-(--color-text-sub)' : 'font-semibold')}>
          {notice.read ? null : <span className="sr-only">{t('notices.unread')}: </span>}
          {t(TYPE_LABEL[notice.type])}
        </span>
        <span className="truncate text-small" title={title}>
          {title}
        </span>
        <span className="text-caption text-muted-foreground">
          {timeAgo(notice.createdAt)}
          {notice.done ? ` · ${t('notices.done')}` : null}
        </span>
      </span>
      {notice.read ? null : (
        <span aria-hidden="true" className="mt-2 size-2 flex-none rounded-(--radius-chip) bg-(--color-on)" />
      )}
    </Link>
  )
}
