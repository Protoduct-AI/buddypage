// ページの絵（TP-4）: 中身のオリジンの枠の中で描く。直す画面（index.tsx）と、公開リンク・版の画面（shell/public/page.tsx）が使う。
//
// - 描き直すたびに**新しい枠**（frame-host.ts）。新しい枠は、描けるまで見えない形で古い枠の上に置き、`rendered` が来たら
//   古い枠を捨てて見せる（ちらつかないように）。古い枠からの `error`・`open_link` は、新しい枠を立てた時から捨てる。
// - 枠が移動した・応答しない・大きすぎる: 枠を全部捨てて、理由を出す。応答しないときは「画面を読み込み直す」（Chrome は、
//   読み直すまで次の枠が描けないため。v07 4.8 の P3）。Firefox では、読み直しても新しいタブでも次の枠が描けないことが
//   あるので、「描けないときは、ブラウザーを開き直してください」を足す（v08 2f 章 F8。TP-6。Chrome には出さない）。
// - エラーの引き出し: 枠から来た文を、**文字としてだけ**出す（React の文字。HTML として入れない）。
// - リンクの確かめ: 「外のサイトを開きます: （ホスト名）」を1つずつ。待ちは3つまで（v07 4.4 の 12）。開くのは、人が
//   「開く」を押した時だけ、新しいタブで（noopener・noreferrer）。枠を捨てたら、待ちも消す。窓が閉じる動きの間は、
//   最後に出した URL を出したままにする（空の題が見えないように。TP-5 の B1）。
import type { PageFormat } from '@app/content/protocol'
import { AlertTriangle, ChevronDown, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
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
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { type PageFrame, type PageFrameFailure, mountPageFrame } from './frame-host'
// 枠の置き方（絵の箱いっぱい、描けるまで見えない）。公開リンクの画面からも使うので、ここで読む。
import './page.css'

/** リンクの確かめの待ち（今出しているものを含む）。越えた分は捨てる。 */
export const LINK_QUEUE_MAX = 3

export type PageViewFailure = PageFrameFailure | 'no_origin'

export interface PageViewProps {
  /** 中身のオリジン。`undefined` は読み込み中、`null` は設定が無い。 */
  contentOrigin: string | null | undefined
  format: PageFormat
  source: string
  /** 変わるたびに、同じソースでも描き直す（「描き直す」のボタン）。 */
  renderToken?: number
  /** 枠の名前（読み上げ）に入れる題。 */
  title: string
  /** 応答しない枠の見張りの時間（テスト用）。 */
  timeoutMs?: number
  /** 枠が捨てられた・戻った（画面が「自動で描き直す」を止めるため）。 */
  onFailure?(failure: PageViewFailure | null): void
  /** Firefox か（応答しない枠の文に「ブラウザーを開き直す」を足す。テスト用。既定は navigator.userAgent）。 */
  firefox?: boolean
  /** 「画面を読み込み直す」（テスト用。既定は location.reload）。 */
  reload?(): void
  /** 枠の立て方（テスト用。既定は frame-host.ts の mountPageFrame）。 */
  mount?: typeof mountPageFrame
  className?: string
}

/** Firefox（Gecko）の窓か。Firefox の名を持つ iOS の窓（FxiOS。中は WebKit）は数えない。 */
export function isFirefox(userAgent: string): boolean {
  return /\bFirefox\//.test(userAgent) && !/\bFxiOS\//.test(userAgent)
}

/** 外のサイトの名前（確かめの窓に出す）。読めなければ URL のまま。 */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function PageView({
  contentOrigin,
  format,
  source,
  renderToken = 0,
  title,
  timeoutMs,
  onFailure,
  firefox = typeof navigator !== 'undefined' && isFirefox(navigator.userAgent),
  reload = () => window.location.reload(),
  mount = mountPageFrame,
  className,
}: PageViewProps) {
  const stage = useRef<HTMLDivElement>(null)
  const shown = useRef<PageFrame | null>(null)
  const pending = useRef<PageFrame | null>(null)
  const [failure, setFailure] = useState<PageViewFailure | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [links, setLinks] = useState<string[]>([])
  const [errorsOpen, setErrorsOpen] = useState(false)
  const errorsId = useId()
  const onFailureRef = useRef(onFailure)
  onFailureRef.current = onFailure

  const disposeAll = useCallback(() => {
    pending.current?.dispose()
    pending.current = null
    shown.current?.dispose()
    shown.current = null
  }, [])

  const fail = useCallback((reason: PageViewFailure | null) => {
    setFailure(reason)
    onFailureRef.current?.(reason)
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: renderToken は「描き直す」の合図
  useEffect(() => {
    const parent = stage.current
    if (contentOrigin === undefined || !parent) return
    // 新しい枠を立てる前に、前の枠の待ち（リンク）とエラーを消す（捨てる枠からの知らせは、もう受けない）。
    setLinks([])
    setErrors([])
    pending.current?.dispose()
    pending.current = null
    if (contentOrigin === null) {
      shown.current?.dispose()
      shown.current = null
      setDrawing(false)
      fail('no_origin')
      return
    }
    if (source === '') {
      shown.current?.dispose()
      shown.current = null
      setDrawing(false)
      fail(null)
      return
    }
    fail(null)
    setDrawing(true)
    const isLatest = (f: PageFrame) => (pending.current ? f === pending.current : f === shown.current)
    const frame: PageFrame = mount({
      contentOrigin,
      format,
      source,
      parent,
      title: t('page.frame.title', { title }),
      timeoutMs,
      className: 'page-frame page-frame-pending',
      events: {
        onRendered: () => {
          if (frame !== pending.current) return
          shown.current?.dispose()
          shown.current = frame
          pending.current = null
          frame.element.classList.remove('page-frame-pending')
          setDrawing(false)
        },
        onError: (message) => {
          if (!isLatest(frame)) return
          setErrors((list) => [...list, message])
        },
        onLink: (url) => {
          if (!isLatest(frame)) return
          setLinks((list) => (list.length >= LINK_QUEUE_MAX ? list : [...list, url]))
        },
        onFailed: (reason) => {
          if (frame !== pending.current && frame !== shown.current) return
          disposeAll()
          setLinks([])
          setDrawing(false)
          fail(reason)
        },
      },
    })
    pending.current = frame
  }, [contentOrigin, format, source, renderToken, title, timeoutMs, disposeAll, fail, mount])

  // 画面を閉じたら、枠を全部捨てる。
  useEffect(() => disposeAll, [disposeAll])

  const link = links[0] ?? null
  // 閉じる動きの間（link が null）も、最後の URL を出す（B1）。開く・押す の判断には、今の link だけを使う。
  const lastLink = useRef<string | null>(null)
  if (link !== null) lastLink.current = link
  const shownLink = link ?? lastLink.current
  const empty = contentOrigin !== undefined && contentOrigin !== null && source === ''

  return (
    <div className={cn('page-view flex min-h-0 flex-col gap-2', className)} data-testid="page-view">
      <div
        ref={stage}
        className="page-stage relative min-h-64 flex-1 overflow-hidden rounded-(--radius-box) bg-(--color-bg-sunken)"
        aria-busy={drawing || undefined}
        data-state={failure ?? (empty ? 'empty' : drawing ? 'drawing' : 'shown')}
      >
        {failure !== null || empty ? (
          <div className="absolute inset-0 z-10 grid place-items-center p-6 text-center">
            <div role={failure === null ? 'status' : 'alert'} className="grid max-w-md justify-items-center gap-3">
              {failure !== null ? <AlertTriangle aria-hidden="true" className="size-6 text-warning" /> : null}
              <p className="text-ui font-semibold">
                {t(failure === null ? 'page.empty.title' : `page.failure.${failure}`)}
              </p>
              <p className="text-small text-muted-foreground">
                {t(failure === null ? 'page.empty.body' : `page.failure.${failure}.body`)}
              </p>
              {failure === 'unresponsive' && firefox ? (
                <p className="text-small text-muted-foreground" data-testid="page-unresponsive-firefox">
                  {t('page.failure.unresponsive.firefox')}
                </p>
              ) : null}
              {failure === 'unresponsive' ? (
                <Button className="mt-2" onClick={() => reload()}>
                  <RefreshCw aria-hidden="true" />
                  {t('page.reloadScreen')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {drawing ? (
          <p role="status" className="sr-only">
            {t('page.drawing')}
          </p>
        ) : null}
      </div>
      {errors.length > 0 ? (
        <div className="grid gap-2" data-testid="page-errors">
          {/* 件数の知らせ（ボタンの中に状態の役割を入れると、ボタンの名前から外れるので、別に置く）。 */}
          <p role="status" className="sr-only">
            {t('page.errors.count', { n: errors.length })}
          </p>
          <button
            type="button"
            aria-expanded={errorsOpen}
            aria-controls={errorsId}
            onClick={() => setErrorsOpen((v) => !v)}
            className="flex h-(--size-ctl) w-fit items-center gap-2 rounded-(--radius-btn) px-3 text-small font-medium text-destructive hover:bg-(--color-bg-hover) focus-visible:outline-2 focus-visible:outline-ring"
          >
            <AlertTriangle aria-hidden="true" className="size-4" />
            <span>{t('page.errors.count', { n: errors.length })}</span>
            <ChevronDown aria-hidden="true" className={cn('size-4 transition-transform', errorsOpen && 'rotate-180')} />
          </button>
          {errorsOpen ? (
            <ol
              id={errorsId}
              aria-label={t('page.errors.label')}
              className="grid max-h-56 gap-2 overflow-auto rounded-(--radius-box) bg-(--color-bg-sunken) p-3"
            >
              {errors.map((message, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 届いた順に積むだけ（並べ替えない）
                <li key={i}>
                  <pre className="font-mono text-caption break-words whitespace-pre-wrap text-foreground">
                    {message}
                  </pre>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
      <AlertDialog open={link !== null} onOpenChange={(open) => !open && setLinks((list) => list.slice(1))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('page.link.title', { host: shownLink ? hostOf(shownLink) : '' })}</AlertDialogTitle>
            <AlertDialogDescription className="grid gap-2">
              <span>{t('page.link.body')}</span>
              <span className="font-mono text-caption break-all text-foreground" data-testid="page-link-url">
                {shownLink}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('ui.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (link) window.open(link, '_blank', 'noopener,noreferrer')
              }}
            >
              {t('page.link.open')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
