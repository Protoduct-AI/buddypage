// 文書・ボードを包む外枠（上の帯）。T1-6b。SPEC 4.1、見本 U-C_04・U-C_05。
// router.tsx が、`/d/:id` と `/b/:id` をこの `ArtifactLayout` で包む。中の画面（T1-9）は <Outlet /> に出る。
//
// 帯の並び（左から）: 一覧に戻る、種類の絵、題と ▾（題のメニュー）、状態の言葉 ｜（右へ）開いている人、
// コメント、編集中 ▾、共有（オーナーだけ）、「…」（版の履歴、リンクをコピー）。
// 右の横の欄には、コメント（comments/ の CommentsPanel）か版の履歴（shell/history/）の、どちらか1つを出す。
//
// 中の画面とは `useArtifactFrame()`（frame.tsx）で、状態（保存済み・再接続中…）、開いている人、題の変更を
// やり取りする。この外枠は部屋につながない（部屋は中の画面が持つ）。
import { canRole, PAGE_WIDTHS, type PageWidth, pageWidthOf } from '@app/shared'
import {
  ALargeSmall,
  ArrowLeft,
  Copy,
  Ellipsis,
  FileDown,
  FileText,
  FileUp,
  History,
  MessageSquare,
  Printer,
  Star,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { Skeleton } from '@/components/ui/skeleton'
import { CommentsPanel } from '@/comments'
import { startExport, useExportReady } from '@/doc/export'
import { useSheetCsv } from '@/sheet/csv'
import { startSlidesExport, useSlidesExportHtmlOnly, useSlidesExportReady } from '@/slides/export'
import { commentStore } from '@/comments/store'
import { t } from '@/i18n'
import { ApiError } from '@/lib/api'
import { kindOfPath, kindUi } from '@/lib/kinds'
import { duplicateTarget, seedCurrentOrg } from '@/lib/current-org'
import { FORMAT_BAR_ID, setFormatBarOpen, useFormatBarAvailable, useFormatBarOpen } from '@/lib/format-bar'
import { useNarrowScreen } from '@/lib/narrow-screen'
import { preferencesTicket, seedPreferences } from '@/lib/preferences'
import { cn } from '@/lib/utils'
import { HistoryPanel } from '@/shell/history'
import { VersionViewer } from '@/shell/history/viewer'
import { failureReason } from '@/shell/list/api'
import { ShareButton } from '@/shell/share'
import { type ArtifactInfo, artifactPathOf, frameApi, type MeUser, noteOpened } from './api'
import {
  type ArtifactFrame,
  ArtifactFrameContext,
  type ConnectionStatus,
  type FrameMode,
  type PresencePerson,
} from './frame'
import { ModeControl, PeopleStack, StatusText } from './parts'
import { shownTitle, TitleMenu } from './title-menu'
import { tellMailLocale } from '@/lib/mail-locale'

export { type ArtifactFrame, type ConnectionStatus, type PresencePerson, useArtifactFrame } from './frame'

type Load =
  | { status: 'loading' }
  | { status: 'ready'; artifact: ArtifactInfo }
  | { status: 'missing' }
  | { status: 'error' }
type Panel = 'comments' | 'history' | null

export function ArtifactLayout() {
  const { id = '' } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const kind = kindOfPath(location.pathname)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [me, setMe] = useState<MeUser | null>(null)
  const [mode, setMode] = useState<FrameMode>('edit')
  const [status, setStatus] = useState<{ value: ConnectionStatus | null; retry?: () => void }>({ value: null })
  const [people, setPeople] = useState<PresencePerson[]>([])
  const [panel, setPanel] = useState<Panel>(null)
  // 紙に出している前の版（T2b-3。版の履歴の欄の「見る」）。出している間、中の画面は隠す（消さない。部屋はつないだまま）。
  const [viewing, setViewing] = useState<number | null>(null)
  const [historyRefresh, setHistoryRefresh] = useState(0)
  // 欄の側で戻した・保存したときは、出している版も読み直す（「今の版」の札と「この版に戻す」が古くならないように）。
  const [viewerRefresh, setViewerRefresh] = useState(0)
  const seq = useRef(0)
  const moreTrigger = useRef<HTMLButtonElement>(null)
  // メニューから版の履歴を開いたとき: メニューが閉じた後の焦点を欄の見出しへ、欄を閉じた後はメニューのボタンへ。
  const focusHistoryHeading = useRef(false)
  const [historyOpener, setHistoryOpener] = useState<HTMLElement | null>(null)
  const openHistoryFrom = (opener: HTMLElement | null) => {
    focusHistoryHeading.current = true
    setHistoryOpener(opener)
    setPanel('history')
  }
  const menuCloseFocus = (event: Event) => {
    if (!focusHistoryHeading.current) return
    focusHistoryHeading.current = false
    event.preventDefault()
    // メニューが閉じ終わる（閉じる動きの後）より先に、人が欄や前の版の画面へ焦点を移していたら、奪わない（T2b-3）。
    const heading = document.querySelector<HTMLElement>('[data-panel-heading="history"]')
    const active = document.activeElement
    const moved =
      active instanceof HTMLElement &&
      (heading?.closest('aside')?.contains(active) || active.closest('[data-slot="version-viewer"]') !== null)
    if (!moved) heading?.focus()
  }

  const reload = useCallback(() => {
    const mine = ++seq.current
    frameApi.artifact(id).then(
      (artifact) => {
        if (mine !== seq.current) return
        setLoad({ status: 'ready', artifact })
        // 開けたことを記録する（左のメニューの「最近使ったもの」。読み直しは api.ts の側で間引く）。
        noteOpened(artifact.id)
      },
      (error) => {
        if (mine !== seq.current) return
        const code = error instanceof ApiError ? error.status : 0
        // 無い・見られない（権限が外れた）は、どちらも同じ「見られません」（理由を分けない）。
        if (code === 401 || code === 403 || code === 404) setLoad({ status: 'missing' })
        else setLoad((prev) => (prev.status === 'ready' ? prev : { status: 'error' }))
      },
    )
  }, [id])

  // 開くもの（id）が変わったら、帯の様子を最初からにする。
  // biome-ignore lint/correctness/useExhaustiveDependencies: id が変わったときだけ
  useEffect(() => {
    setLoad({ status: 'loading' })
    setStatus({ value: null })
    setPeople([])
    setPanel(null)
    setViewing(null)
    setMode('edit')
    reload()
  }, [id])
  // 版の履歴の欄を閉じたら（コメントの欄に替えたときも）、前の版の表示も閉じる。
  useEffect(() => {
    if (panel !== 'history') setViewing(null)
  }, [panel])

  useEffect(() => {
    let live = true
    const ticket = preferencesTicket()
    frameApi.me().then(
      (value) => {
        // その人だけの画面の設定（道具の帯の名前など）も、ここで読む。
        seedPreferences(value.preferences, ticket)
        // 今の組織（TK-1b。複製の置き先に使う）。
        seedCurrentOrg(value)
        // 画面の言語を、メールの言語としてサーバーに伝える（その人の分が変わったときだけ。失敗は黙って次に。lib/mail-locale.ts）。
        void tellMailLocale({ me: async () => value.user?.id })
        if (live) setMe(value.user)
      },
      () => {
        /* 自分が分からなくても、帯は使える */
      },
    )
    return () => {
      live = false
    }
  }, [])

  const artifact = load.status === 'ready' ? load.artifact : null
  const role = artifact?.role ?? null
  // 書き出し（T2b-10）: 文書だけ。読める人（閲覧から。公開リンクの画面には、この帯が無い）。部屋を読み終えるまでは押せない。
  const exportReady = useExportReady(id)
  const canExport = artifact?.kind === 'doc' && canRole(artifact.role, 'artifact.export')
  // シートの CSV（TS-6）: 書き出しは読める人（閲覧から）。取り込みは、シートの画面が直せるとき（openImport がある）だけ。
  const sheetCsv = useSheetCsv(id)
  const canSheetExport = artifact?.kind === 'sheet' && canRole(artifact.role, 'artifact.export')
  // スライドの PDF（TQ-13）: 読める人（閲覧から。公開リンクの画面には、この帯が無い）。部屋を読み終えるまでは押せない。
  const slidesExportReady = useSlidesExportReady(id)
  // 全部が HTML のスライドなら、PDF に出せる物が無い（TG-5。M3〜M4 の間）。押せなくして、理由を横に出す。
  const slidesHtmlOnly = useSlidesExportHtmlOnly(id)
  const canSlidesExport = artifact?.kind === 'slides' && canRole(artifact.role, 'artifact.export')

  // 画面の題（タブの題）にも、開いているものの題を出す。
  useEffect(() => {
    if (artifact) document.title = shownTitle(artifact)
  }, [artifact])

  const frame = useMemo<ArtifactFrame>(
    () => ({
      artifact,
      me,
      role,
      mode,
      canEdit: role !== null && canRole(role, 'content.edit') && mode === 'edit',
      reportStatus: (value, retry) => setStatus({ value, retry }),
      reportPeople: (next) => setPeople(next),
      applyTitle: (title, metaRev) =>
        setLoad((prev) =>
          prev.status === 'ready'
            ? { status: 'ready', artifact: { ...prev.artifact, title, metaRev: metaRev ?? prev.artifact.metaRev } }
            : prev,
        ),
      reload,
    }),
    [artifact, me, role, mode, reload],
  )

  const fail = (error: unknown) => toast.error(t('toast.failed', { reason: failureReason(error) }))

  const rename = async (title: string) => {
    if (!artifact) return false
    try {
      const next = await frameApi.rename(artifact, title)
      setLoad({ status: 'ready', artifact: { ...artifact, ...next } })
      toast.success(t('frame.renamed', { title: shownTitle(next) }))
      return true
    } catch (error) {
      toast.error(t('frame.renameFailed', { reason: failureReason(error) }))
      reload()
      return false
    }
  }

  const copyLink = () => {
    if (!artifact) return
    const failed = () => toast.error(t('toast.copyFailed', { url: artifact.url }))
    try {
      navigator.clipboard.writeText(artifact.url).then(() => toast.success(t('toast.linkCopied')), failed)
    } catch {
      failed()
    }
  }

  const duplicate = () => {
    if (!artifact) return
    frameApi.duplicate(artifact.id, duplicateTarget(artifact.orgId)).then((copy) => {
      toast.success(t('toast.duplicated', { title: shownTitle(artifact) }), {
        action: { label: t('toast.openCopy'), onClick: () => navigate(artifactPathOf(copy)) },
      })
    }, fail)
  }

  // ページの幅（T2b-13）: 文書に付く。先に画面に出し、断られたら元に戻す（同じ文書を開いている間だけ）。
  const canSetWidth = artifact?.kind === 'doc' && canRole(artifact.role, 'content.edit') && mode === 'edit'
  const widthTicket = useRef(0)
  const setPageWidth = (next: PageWidth) => {
    if (!artifact) return
    const before = pageWidthOf(artifact.pageWidth)
    if (next === before) return
    const target = artifact.id
    const apply = (value: PageWidth) =>
      setLoad((prev) =>
        prev.status === 'ready' && prev.artifact.id === target
          ? { status: 'ready', artifact: { ...prev.artifact, pageWidth: value } }
          : prev,
      )
    const ticket = ++widthTicket.current
    apply(next)
    // 続けて変えたときは、最後に頼んだものの答えだけを当てる（前の頼みの失敗で、後の値を戻さない）。
    frameApi.setPageWidth(target, next).then(
      (answer) => {
        if (ticket === widthTicket.current) apply(answer.pageWidth)
      },
      (error) => {
        if (ticket === widthTicket.current) apply(before)
        toast.error(t('frame.pageWidthFailed', { reason: failureReason(error) }))
      },
    )
  }

  // スター（SPEC_projects T1。前の名前はピン留め。自分だけの印）。題のメニューと、題の横の星のボタンから。
  // 答えが来るまでは次を送らない（続けて2回押すと、付ける頼みが2回飛んで外れない）。
  // disabled にはしない（焦点のあるボタンを disabled にすると、焦点が body へ落ちる）。
  // 印は ref でも持つ（同じ描画のうちに2回押されても、2回目を止める）。
  const [starBusy, setStarBusy] = useState(false)
  const starSending = useRef(false)
  const toggleStar = () => {
    if (!artifact || starSending.current) return
    const next = !artifact.starred
    starSending.current = true
    setStarBusy(true)
    frameApi
      .star(artifact.id, next)
      .then(() => {
        // 読み直しの答えを待たずに印を替える（その間に押しても、同じ向きを送り直さない）。
        setLoad((prev) =>
          prev.status === 'ready' && prev.artifact.id === artifact.id
            ? { ...prev, artifact: { ...prev.artifact, starred: next } }
            : prev,
        )
        toast.success(t(next ? 'toast.starred' : 'toast.unstarred'))
        reload()
      }, fail)
      .finally(() => {
        starSending.current = false
        setStarBusy(false)
      })
  }

  const trash = () => {
    if (!artifact) return
    const title = shownTitle(artifact)
    frameApi.trash(artifact.id).then(() => {
      navigate('/')
      toast.success(t('frame.trashed', { title }), {
        action: {
          label: t('toast.undo'),
          onClick: () => {
            frameApi.restore(artifact.id).then(() => {
              toast.success(t('toast.restored', { title }))
              navigate(artifactPathOf(artifact))
            }, fail)
          },
        },
      })
    }, fail)
  }

  // 選んだ文字へのコメント・本文の印から、コメントの欄を開く頼み（T2a-8。comments/store.ts）。欄を閉じたら、
  // 選んでいたスレッドと下書きを外す。
  const commentsFor =
    artifact && me?.id && canRole(artifact.role, 'comment.read') ? commentStore(artifact.id, me.id) : null
  useEffect(() => commentsFor?.onPanelRequest(() => setPanel('comments')), [commentsFor])
  useEffect(() => {
    if (panel === 'comments' || !commentsFor) return
    commentsFor.setActive(null)
    commentsFor.clearDraft()
  }, [panel, commentsFor])

  const togglePanel = (next: Exclude<Panel, null>) => setPanel((prev) => (prev === next ? null : next))
  const closePanel = useCallback(() => setPanel(null), [])
  const canComment = role !== null && canRole(role, 'comment.read')
  const readOnly = role !== null && (!canRole(role, 'content.edit') || mode === 'view')
  const KindGlyph = kindUi(artifact?.kind ?? kind).icon
  // 書式の道具の帯の開け閉め（2026-12-06）。中の画面が帯を出せる間（打てる間）だけボタンを出す。
  const formatBarAvailable = useFormatBarAvailable()
  const formatBarOpen = useFormatBarOpen()
  // 狭い画面（640px 未満）では、「書式の道具」と「コメント」を「…」のメニューに移し、題に幅を残す（2026-12-11。
  // iPhone の幅で題が3字しか見えなかった）。題のメニューの頭に、題の全文を出す。
  const narrow = useNarrowScreen()
  const formatInBar = formatBarAvailable && !narrow
  const commentsInBar = canComment && !narrow
  const moveToMenu = narrow && (formatBarAvailable || canComment)

  return (
    <ArtifactFrameContext.Provider value={frame}>
      <div className="flex min-h-dvh flex-col bg-background text-foreground">
        <a
          href="#artifact-main"
          className="sr-only rounded-(--radius-btn) bg-(--color-ai) px-4 py-2 text-(--color-text-on-dark) focus:not-sr-only focus:absolute focus:start-2 focus:top-2 focus:z-50"
        >
          {t('ui.skipToMain')}
        </a>
        <header className="sticky top-0 z-30 flex h-15 flex-none items-center gap-1 bg-background px-2 sm:gap-3 sm:px-4">
          <IconButton label={t('frame.back')} asChild>
            <Link to="/">
              <ArrowLeft aria-hidden="true" />
            </Link>
          </IconButton>
          <span
            role="img"
            aria-label={t(kindUi(artifact?.kind ?? kind).label)}
            className={cn('hidden flex-none sm:inline-grid', kindUi(artifact?.kind ?? kind).tone.icon)}
          >
            <KindGlyph className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {artifact ? (
              <TitleMenu
                artifact={artifact}
                onRename={rename}
                onHistory={openHistoryFrom}
                onMenuCloseFocus={menuCloseFocus}
                onDuplicate={duplicate}
                onToggleStar={toggleStar}
                onTrash={trash}
                showFullTitle={narrow}
              />
            ) : load.status === 'loading' ? (
              <Skeleton className="h-5 w-48 rounded-(--radius-chip)" />
            ) : null}
            {/* 星のボタン（SPEC_projects 4.4・4.5）。名前は「スター」のまま、入り切りは aria-pressed で伝える。
                入りは塗った星、切りは線だけの星（色だけで分けない）。狭い画面では題のメニューにだけ置く。 */}
            {artifact && !narrow && canRole(artifact.role, 'artifact.star') ? (
              <IconButton
                label={t('frame.star')}
                size="icon-sm"
                aria-pressed={artifact.starred}
                data-testid="star-toggle"
                aria-busy={starBusy || undefined}
                aria-disabled={starBusy || undefined}
                className="flex-none"
                onClick={toggleStar}
              >
                <Star aria-hidden="true" fill={artifact.starred ? 'currentColor' : 'none'} />
              </IconButton>
            ) : null}
            {artifact ? <StatusText status={status.value} readOnly={readOnly} /> : null}
          </div>
          {artifact ? (
            <div className="flex flex-none items-center gap-0.5 sm:gap-2">
              <div className="max-md:hidden">
                <PeopleStack people={people} />
              </div>
              {formatInBar ? (
                <IconButton
                  label={t('frame.formatBar')}
                  aria-expanded={formatBarOpen}
                  aria-controls={formatBarOpen ? FORMAT_BAR_ID : undefined}
                  data-testid="format-bar-toggle"
                  className="aria-expanded:bg-accent aria-expanded:text-(--color-text)"
                  onClick={() => setFormatBarOpen(!formatBarOpen)}
                >
                  <ALargeSmall aria-hidden="true" />
                </IconButton>
              ) : null}
              {commentsInBar ? (
                <Button
                  type="button"
                  variant="quiet"
                  aria-pressed={panel === 'comments'}
                  aria-label={t(panel === 'comments' ? 'frame.commentsHide' : 'frame.commentsShow')}
                  title={t(panel === 'comments' ? 'frame.commentsHide' : 'frame.commentsShow')}
                  onClick={() => togglePanel('comments')}
                >
                  <MessageSquare aria-hidden="true" />
                  <span className="max-lg:sr-only">{t('frame.comments')}</span>
                </Button>
              ) : null}
              <ModeControl role={role} mode={mode} onMode={setMode} />
              {canRole(artifact.role, 'share.view') ? (
                <ShareButton artifact={artifact} me={me} onChanged={reload} />
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton ref={moreTrigger} label={t('frame.more')}>
                    <Ellipsis aria-hidden="true" />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-52 p-1.5" onCloseAutoFocus={menuCloseFocus}>
                  {moveToMenu ? (
                    <>
                      {formatBarAvailable ? (
                        <DropdownMenuCheckboxItem
                          checked={formatBarOpen}
                          data-testid="format-bar-toggle-menu"
                          onSelect={() => setFormatBarOpen(!formatBarOpen)}
                        >
                          {t('frame.formatBar')}
                        </DropdownMenuCheckboxItem>
                      ) : null}
                      {canComment ? (
                        <DropdownMenuCheckboxItem
                          checked={panel === 'comments'}
                          onSelect={() => togglePanel('comments')}
                        >
                          {t('frame.comments')}
                        </DropdownMenuCheckboxItem>
                      ) : null}
                      <DropdownMenuSeparator />
                    </>
                  ) : null}
                  <DropdownMenuItem onSelect={() => openHistoryFrom(moreTrigger.current)}>
                    <History aria-hidden="true" />
                    {t('frame.history')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={copyLink}>
                    <Copy aria-hidden="true" />
                    {t('frame.copyLink')}
                  </DropdownMenuItem>
                  {canSetWidth ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className="text-caption text-(--color-text-muted)">
                        {t('frame.pageWidth')}
                      </DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        aria-label={t('frame.pageWidth')}
                        value={pageWidthOf(artifact.pageWidth)}
                        onValueChange={(value) => setPageWidth(pageWidthOf(value))}
                      >
                        {PAGE_WIDTHS.map((width) => (
                          <DropdownMenuRadioItem key={width} value={width}>
                            {t(`frame.pageWidth.${width}`)}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  ) : null}
                  {canExport ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel aria-hidden="true" className="text-caption text-(--color-text-muted)">
                        {t('export.menu')}
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        disabled={!exportReady}
                        onSelect={() => void startExport(artifact.id, 'markdown')}
                      >
                        <FileDown aria-hidden="true" />
                        {t('export.markdown')}
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={!exportReady} onSelect={() => void startExport(artifact.id, 'docx')}>
                        <FileText aria-hidden="true" />
                        {t('export.word')}
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={!exportReady} onSelect={() => void startExport(artifact.id, 'pdf')}>
                        <Printer aria-hidden="true" />
                        {t('export.pdf')}
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  {canSlidesExport ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel aria-hidden="true" className="text-caption text-(--color-text-muted)">
                        {t('export.menu')}
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        data-testid="slides-export-pdf"
                        disabled={!slidesExportReady || slidesHtmlOnly}
                        aria-describedby={slidesHtmlOnly ? 'slides-export-html-only' : undefined}
                        onSelect={() => void startSlidesExport(artifact.id, 'pdf')}
                      >
                        <Printer aria-hidden="true" />
                        {t('export.pdf')}
                      </DropdownMenuItem>
                      {slidesHtmlOnly ? (
                        <p
                          id="slides-export-html-only"
                          data-testid="slides-export-html-only"
                          className="max-w-64 px-2 pb-1 text-caption text-(--color-text-sub)"
                        >
                          {t('slides.export.htmlOnly')}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  {canSheetExport ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel aria-hidden="true" className="text-caption text-(--color-text-muted)">
                        CSV
                      </DropdownMenuLabel>
                      <DropdownMenuItem
                        data-testid="sheet-csv-export"
                        disabled={!sheetCsv}
                        onSelect={() => void sheetCsv?.exportCsv()}
                      >
                        <FileDown aria-hidden="true" />
                        {t('sheet.csv.export')}
                      </DropdownMenuItem>
                      {sheetCsv?.openImport ? (
                        <DropdownMenuItem
                          data-testid="sheet-csv-import"
                          onSelect={() => sheetCsv.openImport?.(moreTrigger.current)}
                        >
                          <FileUp aria-hidden="true" />
                          {t('sheet.csv.import')}
                        </DropdownMenuItem>
                      ) : null}
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : null}
        </header>

        {status.value === 'offline' ? (
          <div
            role="alert"
            className="mx-4 flex flex-wrap items-center gap-3 rounded-(--radius-box) bg-(--color-danger-wash) px-4 py-2 text-small"
          >
            <span className="text-destructive">{t('frame.offline.body')}</span>
            {status.retry ? (
              <Button type="button" variant="secondary" size="sm" onClick={status.retry}>
                {t('frame.offline.retry')}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <main id="artifact-main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
            {load.status === 'ready' ? (
              <>
                {artifact && viewing !== null ? (
                  <VersionViewer
                    key={`${viewing}:${viewerRefresh}`}
                    artifact={artifact}
                    versionNo={viewing}
                    onClose={() => setViewing(null)}
                    onRestored={() => {
                      setViewing(null)
                      reload()
                      setHistoryRefresh((n) => n + 1)
                    }}
                  />
                ) : null}
                <div className={viewing !== null ? 'hidden' : 'contents'}>
                  <Outlet />
                </div>
              </>
            ) : load.status === 'loading' ? (
              <div className="mx-auto grid max-w-3xl gap-4 px-6 py-12" aria-busy="true">
                <p role="status" className="sr-only">
                  {t('frame.loading')}
                </p>
                <Skeleton className="h-10 w-2/3 rounded-(--radius-chip)" />
                <Skeleton className="h-4 w-full rounded-(--radius-chip)" />
                <Skeleton className="h-4 w-5/6 rounded-(--radius-chip)" />
              </div>
            ) : load.status === 'missing' ? (
              <Notice title={t('frame.missing.title')} body={t('frame.missing.body')}>
                <Button asChild>
                  <Link to="/">{t('frame.back')}</Link>
                </Button>
              </Notice>
            ) : (
              <Notice title={t('frame.error.title')} body={t('frame.error.body')}>
                <Button onClick={reload}>{t('frame.retry')}</Button>
              </Notice>
            )}
          </main>
          {artifact && panel !== null ? (
            <div
              className={cn(
                'flex min-h-0 flex-none py-2 pe-2',
                // 狭い画面では、欄が紙に重なる。前の版を見ている間は、欄を隠す（版の画面の「閉じる」で戻る）。
                viewing !== null ? 'max-lg:hidden' : '',
                'max-lg:fixed max-lg:inset-y-0 max-lg:end-0 max-lg:z-40 max-lg:w-80 max-lg:max-w-full max-lg:bg-background max-lg:shadow-(--shadow-float) max-lg:ps-2',
              )}
            >
              {panel === 'comments' ? (
                <CommentsPanel
                  artifactId={artifact.id}
                  artifactRole={artifact.role}
                  viewerId={me?.id ?? null}
                  open
                  onClose={closePanel}
                  artifactKind={artifact.kind}
                />
              ) : (
                <HistoryPanel
                  artifact={artifact}
                  onClose={closePanel}
                  onChanged={() => {
                    reload()
                    setViewerRefresh((n) => n + 1)
                  }}
                  returnFocusTo={historyOpener}
                  viewing={viewing}
                  onView={setViewing}
                  refreshKey={historyRefresh}
                />
              )}
            </div>
          ) : null}
        </div>
      </div>
    </ArtifactFrameContext.Provider>
  )
}

function Notice({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <h1 className="text-h2">{title}</h1>
      <p className="mt-3 max-w-md text-muted-foreground">{body}</p>
      <div className="mt-6">{children}</div>
    </div>
  )
}
