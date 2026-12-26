// 読むだけの表示（公開リンク）。T1-6b。SPEC 4.1、9.1、C7。
//
// 道は2つ（T2b-8。SPEC v08 X12）:
// - 新しい形 `/s#<印>`: 印は `#` の後ろ（サーバーに届かず、Referer にも入らない）。画面が `#` から読み、
//   `/s/~/content` にヘッダー `X-Link-Token` で送る。
// - 古い形 `/s/:token`: 同じ道を `Accept: application/json` で読む（T1-6a。今あるリンクは、そのまま生かす）。
// 画像は、答えの `files`（添付ごとの、10分の署名の道。印を含まない）で取る。期限の前に、答えを静かに取り直す。
// 古い形で `files` が無い（サーバーに鍵が無い）ときだけ、印の道で取る。
// - 断られた（404）ときは、どの理由でも「このリンクは使えません」（理由は出さない）。
// - いつも先頭に「利用者が作った未検証の内容」を出す（答えの `notice`。SPEC 9.1、C7）。
// - 部屋・コメント・版の履歴・共有の入口は置かない（公開リンクの人は届かない）。
// - 中身は React の文字としてだけ出す（HTML として解釈しない）。文書の木は blocks.tsx が、同じ決まりで確かめて描く。
import { type PageWidth, pageWidthOf } from '@app/shared'
import { PRODUCT } from '@app/shared'
import { Eye, ShieldAlert } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useParams } from 'react-router'
import { BrandMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { t } from '@/i18n'
import { seedContentOrigin } from '@/doc/diagram/render'
import { publicAttachmentUrl } from '@/doc/images'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/shell/history/time'
import { request } from '@/shell/topbar/api'
import '@/doc/editor.css'
import { PublicBlocks } from './blocks'
import { PublicBoard } from './board'
import { PublicSheet } from './sheet'
import { PublicPageKind } from './page'
import { PublicSlides } from './slides'
import { ReportButton } from './report'
import { LanguageFooter } from '@/components/language-footer'

/** `GET /s/:token` の答え（packages/api/src/routes/public.ts の PublicView）。 */
/** 公開リンクの文書の紙の幅（T2b-13。文書の画面と同じ本文の幅＋左右の余白 24px ずつ）。 */
const PUBLIC_DOC_WIDTH: Record<PageWidth, string> = {
  normal: 'max-w-3xl',
  wide: 'max-w-[1008px]',
  full: 'max-w-none',
}

export interface PublicView {
  /** 題。固定の版で題を覚えていなければ null（決まった言葉を出す。直しの一覧の 11）。 */
  title: string | null
  /** シートとページは、公開の画面がまだ無い（中身は `unsupported`。帯と題だけを出す。A4）。 */
  kind: 'doc' | 'board' | 'slides' | 'sheet' | 'page'
  /**
   * 文書: `blocks` は決まった要素だけの木（T2a-2。新しい形も段1の形も、サーバーが同じ変換で木にする）。`text` は
   * 見える文字（前のサーバーの答えには `blocks` が無いので、そのときは `text` を出す）。
   */
  content:
    | { type: 'text'; text: string; blocks?: unknown[]; tabs?: { title?: unknown; blocks?: unknown[] }[] }
    | { type: 'board'; elements: unknown[] }
    | { type: 'slides'; slides: unknown[]; theme?: unknown; css?: unknown }
    | { type: 'sheet'; book: unknown }
    | { type: 'page'; format: unknown; source: unknown }
    | { type: 'unsupported' }
  /** 添付の ID → 署名の道（T2b-8。前のサーバーの答えには無い）。 */
  files?: Record<string, string>
  /** 署名の道の期限（T2b-8）。 */
  filesExpireAt?: string | null
  /** 中身のオリジン（無い配置は null。前のサーバーの答えには無い。そのときは `/api/config` を読む）。 */
  contentOrigin?: unknown
  savedAt: string
  expiresAt: string | null
  notice: 'unverified_user_content'
  /** 文書のページの幅（T2b-13。文書だけ。古い答えには無い＝ふつう）。 */
  pageWidth?: PageWidth
  /** ページと、HTML のスライドがあるデッキ（TP-4・TG-5）: 作った組織の名前（人ごとの組織は null）。 */
  orgName?: string | null
  /** 通報の宛先（TC-3・A4。組織の管理者が設定したときだけ）。`https://` か `mailto:`。 */
  report?: string
  /** サービスの運営への通報（TK-4。クラウド版だけ）。あれば帯に「通報する」を出す。 */
  reporting?: { reasons?: unknown }
  /** 運営の確認の印で開いた（TK-4）。帯に「運営の確認用」を出し、通報を出さない。 */
  review?: boolean
}

/** 通報の宛先として出してよい形か（サーバーが整えた値でも、画面でもう一度見る）。 */
export const safeReportHref = (href: unknown): string | null =>
  typeof href === 'string' && /^(https:\/\/|mailto:)[^\s<>"'`]+$/.test(href) ? href : null

type State =
  | { status: 'loading' }
  | { status: 'ready'; view: PublicView }
  | { status: 'gone' }
  /** 運営が止めた（TK-4。答えの `error` が `link_held`）。 */
  | { status: 'held' }
  | { status: 'error' }

/** 運営が止めたリンクの答えか（TK-4）。 */
const isHeld = (error: unknown) => error instanceof ApiError && error.status === 404 && error.message === 'link_held'

/** どの形のリンクか（T2b-8）。`hash` は `#` の後ろの印、`path` は道の中の印（古い形）。 */
export type LinkRef = { form: 'hash'; token: string } | { form: 'path'; token: string }

/** 新しい形で、印を送るヘッダー（packages/api/src/routes/public.ts の LINK_TOKEN_HEADER）。 */
export const LINK_TOKEN_HEADER = 'X-Link-Token'

export async function readPublic(link: LinkRef): Promise<PublicView> {
  if (link.form === 'path') {
    return request<PublicView>(`/s/${encodeURIComponent(link.token)}`, { accept: 'application/json' })
  }
  // 印は、道にも問い合わせにも入れない。ヘッダーだけ。Referer に何も足さない。
  const res = await fetch('/s/~/content', {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: { accept: 'application/json', [LINK_TOKEN_HEADER]: link.token },
  })
  if (!res.ok) {
    let body: unknown
    let message = res.statusText
    try {
      body = await res.json()
      const code = (body as { error?: unknown } | null)?.error
      if (typeof code === 'string' && code !== '') message = code
    } catch {
      /* 本文が JSON でない */
    }
    throw new ApiError(res.status, message, body)
  }
  return (await res.json()) as PublicView
}

/** `#` の後ろの印（無ければ空）。`#` のほかは使わない。 */
export function tokenFromHash(hash: string): string {
  return hash.startsWith('#') ? hash.slice(1) : hash
}

/** 署名の道の形（`/s/~/f/<署名>`）。答えの中の道は、この形のものだけを使う（ほかの URL を画像にしない）。 */
const SIGNED_FILE = /^\/s\/~\/f\/[A-Za-z0-9._-]{1,1024}$/
const ATTACHMENT_ID = /^[0-9a-f]{32}$/

/**
 * 画像の URL を作る関数（T2b-8）。答えの `files` の署名の道を引く。古い形のリンクで `files` が無い（前のサーバー、または
 * サーバーに鍵が無い）ときだけ、印の道（`/s/<印>/attachments/<ID>`）で取る。新しい形は、印を道に入れない。
 */
export function publicImageSource(view: PublicView, link: LinkRef | null): (attachment: string) => string | null {
  const files = view.files && typeof view.files === 'object' ? view.files : null
  return (attachment: string) => {
    const id = attachment.toLowerCase()
    if (!ATTACHMENT_ID.test(id)) return null
    const signed = files && Object.hasOwn(files, id) ? files[id] : undefined
    if (typeof signed === 'string' && SIGNED_FILE.test(signed)) return signed
    if (files === null && link?.form === 'path') return publicAttachmentUrl(link.token, id)
    return null
  }
}

/** 署名の道の期限の、この時間前に取り直す。 */
const REFRESH_EARLY_MS = 60_000
/** 取り直しの間の、いちばん短い時間（時計がずれていても、続けて読まない）。 */
const REFRESH_MIN_MS = 15_000

export function PublicPage() {
  const { token: pathToken } = useParams()
  const { hash } = useLocation()
  const hashToken = tokenFromHash(hash)
  // 形と印が変わったときだけ、別のリンクとして扱う。
  const link = useMemo<LinkRef | null>(
    () => (pathToken ? { form: 'path', token: pathToken } : hashToken ? { form: 'hash', token: hashToken } : null),
    [pathToken, hashToken],
  )
  const [state, setState] = useState<State>({ status: 'loading' })
  const seq = useRef(0)
  // 静かな取り直しが失敗した後の、やり直しの時計（T2b-8。レビュー1の3）。
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastQuiet = useRef(0)
  useEffect(
    () => () => {
      if (retry.current) clearTimeout(retry.current)
    },
    [],
  )
  const load = useCallback(
    (quiet = false) => {
      const mine = ++seq.current
      if (retry.current) {
        clearTimeout(retry.current)
        retry.current = null
      }
      if (quiet) lastQuiet.current = Date.now()
      if (!link) {
        setState({ status: 'gone' })
        return
      }
      if (!quiet) setState({ status: 'loading' })
      readPublic(link).then(
        (view) => {
          if (mine !== seq.current) return
          // 描く前に決める。サインインしていない人は、`/api/config` を読めないことがある（Cloudflare Access の後ろ）。
          if (view.contentOrigin !== undefined) seedContentOrigin(view.contentOrigin)
          setState({ status: 'ready', view })
        },
        (error) => {
          if (mine !== seq.current) return
          // 静かな取り直しが失敗したら、今の中身を残し、少し後にもう一度取り直す（期限の時計は、答えが変わらないと
          // 掛け直されないため）。
          if (quiet && !(error instanceof ApiError && error.status === 404)) {
            retry.current = setTimeout(() => load(true), REFRESH_MIN_MS)
            return
          }
          // 404 はどの理由でも同じ（取り消し・期限切れ・外部共有の停止・無い印）。運営が止めたものだけ、別に出す（TK-4）。
          setState(
            isHeld(error)
              ? { status: 'held' }
              : error instanceof ApiError && error.status === 404
                ? { status: 'gone' }
                : { status: 'error' },
          )
        },
      )
    },
    [link],
  )

  useEffect(() => {
    load()
  }, [load])

  // 署名の道の期限の前に、答えを静かに取り直す（T2b-8）。
  const expireAt = state.status === 'ready' ? (state.view.filesExpireAt ?? null) : null
  useEffect(() => {
    if (!expireAt) return
    const at = Date.parse(expireAt)
    if (!Number.isFinite(at)) return
    const wait = Math.max(REFRESH_MIN_MS, at - Date.now() - REFRESH_EARLY_MS)
    const timer = setTimeout(() => load(true), wait)
    return () => clearTimeout(timer)
  }, [expireAt, load])

  // 画像が読めなかったら（署名の道の期限切れなど）、答えを静かに取り直す。続けては読まない（REFRESH_MIN_MS あける）。
  const imageFailed = useCallback(() => {
    if (retry.current || Date.now() - lastQuiet.current < REFRESH_MIN_MS) return
    load(true)
  }, [load])

  useEffect(() => {
    if (state.status === 'ready') document.title = state.view.title?.trim() || PRODUCT.name
  }, [state])

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="flex h-15 items-center gap-3 px-4 sm:px-6">
        <span className="flex items-center gap-2.5 text-ui font-semibold">
          <BrandMark className="size-7" />
          {PRODUCT.name}
        </span>
        {state.status === 'ready' ? (
          <span className="ms-auto flex h-(--size-ctl) items-center gap-1.5 rounded-(--radius-btn) bg-secondary px-3 text-small font-medium [&_svg]:size-4">
            <Eye aria-hidden="true" />
            {t('public.readOnly')}
          </span>
        ) : null}
      </header>
      <main
        className={cn(
          'mx-auto w-full px-6 pb-16',
          state.status === 'ready' && (state.view.kind === 'slides' || state.view.kind === 'page')
            ? 'max-w-5xl'
            : state.status === 'ready' && state.view.kind === 'sheet'
              ? 'max-w-none'
              : state.status === 'ready' && state.view.kind === 'doc'
                ? PUBLIC_DOC_WIDTH[pageWidthOf(state.view.pageWidth)]
                : 'max-w-3xl',
        )}
      >
        {state.status === 'loading' ? (
          <div className="grid gap-4 pt-10" aria-busy="true">
            <p role="status" className="sr-only">
              {t('public.loading')}
            </p>
            <Skeleton className="h-10 w-2/3 rounded-(--radius-chip)" />
            <Skeleton className="h-4 w-full rounded-(--radius-chip)" />
            <Skeleton className="h-4 w-5/6 rounded-(--radius-chip)" />
          </div>
        ) : state.status === 'held' ? (
          <Message title={t('moderation.heldTitle')} body={t('moderation.heldBody')} />
        ) : state.status === 'gone' ? (
          <Message title={t('public.unavailable.title')} body={t('public.unavailable.body')} />
        ) : state.status === 'error' ? (
          <Message title={t('public.error.title')} body={t('public.error.body')}>
            <Button className="mt-6" onClick={() => load()}>
              {t('public.retry')}
            </Button>
          </Message>
        ) : (
          <PublicContent view={state.view} link={link} onImageError={imageFailed} />
        )}
      </main>
      <LanguageFooter className="pb-8" />
    </div>
  )
}

/** 公開リンクの中身。題、注意、保存日、期限、本文。 */
export function PublicContent({
  view,
  link = null,
  onImageError,
}: {
  view: PublicView
  link?: LinkRef | null
  onImageError?: () => void
}) {
  const text = view.content.type === 'text' ? view.content.text : ''
  const images = useMemo(() => publicImageSource(view, link), [view, link])
  return (
    // 列は minmax(0, 1fr)（grid-cols-1）。長い行のコードで本文とページが横に広がらない（2026-12-07）。
    <article className="grid grid-cols-1 gap-6 pt-4">
      {view.review ? (
        <p
          role="note"
          data-slot="public-review"
          className="rounded-(--radius-box) bg-(--color-text) px-4 py-3 text-small font-medium text-(--color-bg-paper)"
        >
          {t('moderation.review')}
        </p>
      ) : null}
      <p
        role="note"
        className="flex items-start gap-2 rounded-(--radius-box) bg-(--color-warn-wash) px-4 py-3 text-small text-(--color-text)"
      >
        <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
        <span>
          {t('public.notice')}
          {safeReportHref(view.report) ? (
            <>
              {' '}
              <a
                href={safeReportHref(view.report) as string}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="font-semibold underline underline-offset-2 outline-none focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--color-focus)"
              >
                {t('admin.reportLink')}
              </a>
            </>
          ) : null}
        </span>
        {!view.review && view.reporting && link ? (
          <span className="ms-auto flex-none">
            <ReportButton reasons={view.reporting.reasons} token={link.token} />
          </span>
        ) : null}
      </p>
      <header className="grid gap-2">
        <h1 className="text-h1 break-words">{publicTitle(view)}</h1>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
          <span>{t('public.savedAt', { date: formatDateTime(view.savedAt) })}</span>
          {view.expiresAt ? <span>{t('public.expiresAt', { date: formatDateTime(view.expiresAt) })}</span> : null}
        </p>
      </header>
      {view.content.type === 'text' ? (
        text.trim() === '' ? (
          <p className="text-muted-foreground">{t('public.emptyDoc')}</p>
        ) : Array.isArray(view.content.tabs) && view.content.tabs.length > 1 ? (
          // タブが2つ以上（T2b-9）: タブの名前の見出しで分けて、全部を出す（名前は人が書いた文字。文字としてだけ出す）。
          <div className="grid gap-10">
            {view.content.tabs.map((tab, i) => {
              const name = (typeof tab.title === 'string' && tab.title.trim()) || t('doc.tabs.untitled', { n: i + 1 })
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: 読むだけの並び（並べ替えない）
                <section key={i} aria-label={name} className="grid grid-cols-1 gap-4">
                  <h2 className="text-h3 break-words">{name}</h2>
                  <PublicBlocks
                    nodes={Array.isArray(tab.blocks) ? tab.blocks : []}
                    imageUrl={images}
                    onImageError={onImageError}
                  />
                </section>
              )
            })}
          </div>
        ) : Array.isArray(view.content.blocks) && view.content.blocks.length > 0 ? (
          <PublicBlocks nodes={view.content.blocks} imageUrl={images} onImageError={onImageError} />
        ) : (
          <div data-slot="public-body" className="text-doc break-words whitespace-pre-wrap">
            {text}
          </div>
        )
      ) : view.content.type === 'slides' ? (
        <PublicSlides
          slides={view.content.slides}
          title={publicTitle(view)}
          images={images}
          theme={view.content.theme}
          css={view.content.css}
          orgName={typeof view.orgName === 'string' ? view.orgName : null}
        />
      ) : view.content.type === 'sheet' ? (
        <PublicSheet book={view.content.book} />
      ) : view.content.type === 'page' ? (
        <PublicPageKind
          format={view.content.format}
          source={view.content.source}
          title={publicTitle(view)}
          orgName={typeof view.orgName === 'string' ? view.orgName : null}
        />
      ) : view.content.type === 'unsupported' || view.content.type !== 'board' ? (
        <p className="text-muted-foreground" data-slot="public-unsupported">
          {t('public.unsupported')}
        </p>
      ) : Array.isArray(view.content.elements) && view.content.elements.length > 0 ? (
        <PublicBoard elements={view.content.elements} />
      ) : (
        <p className="text-muted-foreground">{t('public.emptyBoard')}</p>
      )}
    </article>
  )
}

/**
 * 見出しの題。題が null（固定の版で題を覚えていない）なら「共有された文書・ボード・スライド」（今の題では代えない）。
 * 題が空の文字（そのときの題が空だった）なら、ふだんの「無題の文書・ボード・スライド」。
 */
function publicTitle(view: PublicView): string {
  const kind =
    view.kind === 'board' || view.kind === 'slides' || view.kind === 'sheet' || view.kind === 'page' ? view.kind : 'doc'
  if (view.title === null) return t(`public.sharedTitle.${kind}`)
  return view.title.trim() || t(`frame.untitled.${kind}`)
}

function Message({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center text-center">
      <h1 className="text-h2">{title}</h1>
      <p className="mt-3 text-muted-foreground">{body}</p>
      {children}
    </div>
  )
}

// router.tsx は、このファイルの `Component` を、開いたときに読み込む。
export { PublicPage as Component }
