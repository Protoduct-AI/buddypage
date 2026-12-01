// 文書の画面（T2a-5 からエディター）。道は /d/:id（router.tsx。触らない）。
// router.tsx は、このファイルの `Component` を、開いたときに読み込む。外枠（shell/topbar の ArtifactLayout）が
// 開いているものを読めたときだけ、この画面を描く。
//
// タブの欄（T2b-9）: 広い画面では本文の左に縦に、狭い画面では題の上に横に並べる（doc/tabs/）。読むだけの人には、
// タブが2つ以上のときだけ出す。
// 見本 C（U-C_04・U-C_05）から、まだ無いもの（「AI に頼む」、取り込み・下書きのボタン）を
// 除いた形（SPEC 4.2 の決まり5: まだ無いボタンは出さない）。題は上の帯から直す（ここは見出しとして出すだけ）。
// 道具の帯（T2a-6。doc/toolbar）は、上の帯のすぐ下に貼り付く場所（toolbarSlot）に、打てる人にだけ出る。
// 段1の形のまま変えられなかった文書（部屋が段1の版を言う）は、素の文字を読むだけで出す。
//
// ページの幅とコメントの出方（T2b-13。D22・D10）: 幅は文書に付く（外枠が読んだ `artifact.pageWidth`。変えるのは
// 上の帯の「…」）。画面の中の幅を測って、紙の置き方と、本文の横のコメント（カードかアイコン）を決める（page-layout.ts）。
import { canRole, DOC_RULES, pageWidthOf } from '@app/shared'
import { useLayoutEffect, useState } from 'react'
import { CapacityNotice } from '@/board/toolbar/capacity-notice'
import { useParams } from 'react-router'
import { t } from '@/i18n'
import { useArtifactFrame } from '@/shell/topbar'
import { shownTitle } from '@/shell/topbar/title-menu'
import { DocBody } from './editor'
import { usePublishExportSource } from './export'
import { TabRail, shownTabTitle } from './tabs/TabRail'
import { useDocTabs, usePublishTabs } from './tabs/store'
import { LegacyText } from './legacy-text'
import { useMarginThreadCount } from './margin-count'
import { pageLayout } from './page-layout'
import { QuestionCards } from './questions/QuestionCards'
import { useQuestions } from './questions/use-questions'
import { RoomHint, RoomLoading, RoomStopped } from './room-notice'
import { UnsentText } from './unsent'
import { isStopped, useArtifactRoom } from './use-room'

export function Component() {
  const { id = '' } = useParams()
  return <DocScreen artifactId={id} />
}

export function DocScreen({ artifactId }: { artifactId: string }) {
  const frame = useArtifactFrame()
  const room = useArtifactRoom(artifactId)
  const title = frame.artifact ? shownTitle(frame.artifact) : t('frame.untitled.doc')
  const stopped = isStopped(room.state.status) ? room.state.status : null
  const legacy = room.rulesVersion === DOC_RULES.plainText
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null)
  // 選んだ文字へのコメント（T2a-8）: コメントを読める人だけ（閲覧の人には、コメントを見せない）。
  const viewerId = frame.me?.id ?? null
  const comments =
    viewerId && canRole(frame.role, 'comment.read')
      ? { artifactId, viewerId, canWrite: canRole(frame.role, 'comment.write'), loaded: room.loaded }
      : null
  // エージェントの質問のカード（T2a-10）: 文書を編集できる人だけ（閲覧・コメントの人には、読みにも行かない）。
  const questions = useQuestions(artifactId, viewerId !== null && canRole(frame.role, 'content.edit'))
  // タブ（T2b-9）: 部屋の文書の一覧を載せ、選んだタブを本文に渡す。
  const editorForm = room.loaded && !!room.doc && !legacy
  usePublishTabs(artifactId, editorForm ? room.doc : null)
  // 書き出し（T2b-10）: 上の帯の「…」から、この部屋の文書を書き出せるようにする（読み終えてから）。
  usePublishExportSource(artifactId, editorForm ? room.doc : null, title)
  const { tabs, current } = useDocTabs(artifactId)
  const canEditTabs = editorForm && room.canType && !stopped && canRole(frame.role, 'content.edit')
  const showTabs = editorForm && tabs.length > 0 && (canEditTabs || tabs.length > 1)
  const currentIndex = tabs.findIndex((tab) => tab.id === current)
  const currentTitle = currentIndex >= 0 && tabs.length > 1 ? shownTabTitle(tabs[currentIndex]!, currentIndex) : null
  // 構造の数の知らせ（T2b-17。SPEC v08 2f 章 F14）: 8 割から、または書き込みが「いっぱい」で断られたら、編集の人にだけ
  // （閲覧・コメントの人には出さない）。閉じた段は、段が変わるまで出さない（ボードと同じ）。
  const [dismissedLevel, setDismissedLevel] = useState<string | null>(null)
  const capacityLevel = room.refusedFull ? 'full' : room.capacity === 'ok' ? null : room.capacity
  const canWriteRole = frame.role === 'owner' || frame.role === 'editor'
  const capacityShown =
    capacityLevel !== null && canWriteRole && dismissedLevel !== capacityLevel ? capacityLevel : null
  // 紙の置き方（T2b-13）。測る前（0）は、ふつうの真ん中の置き方。
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const containerWidth = useElementWidth(container)
  const marks = useMarginThreadCount(comments, current)
  const layout = pageLayout({
    container: containerWidth,
    width: pageWidthOf(frame.artifact?.pageWidth),
    tabs: showTabs,
    comments: comments !== null && editorForm,
    hasMarks: marks > 0,
  })
  const articleStyle: React.CSSProperties =
    containerWidth > 0
      ? {
          maxWidth:
            layout.articleLeft !== null
              ? Math.min(layout.articleMax ?? Number.POSITIVE_INFINITY, containerWidth - layout.articleLeft)
              : (layout.articleMax ?? undefined),
          marginInlineStart: layout.articleLeft ?? undefined,
          paddingInlineEnd: layout.padEnd,
        }
      : {}
  const rail = (layout: 'side' | 'strip') => (
    <TabRail artifactId={artifactId} tabs={tabs} current={current} canEdit={canEditTabs} layout={layout} />
  )

  return (
    <div ref={setContainer} className="@container" data-page-width={pageWidthOf(frame.artifact?.pageWidth)}>
      <div ref={setToolbarSlot} className="sticky top-15 z-20" />
      <div className="relative">
        {showTabs ? (
          // 広い画面: 本文の左。本文の位置（真ん中）は変えない。上の帯の下に貼り付く。
          <aside className="absolute inset-y-0 left-0 hidden w-56 px-3 pt-12 @6xl:block">
            <div className="sticky top-32 max-h-[calc(100vh-10rem)] overflow-y-auto pb-6">{rail('side')}</div>
          </aside>
        ) : null}
        <article
          className={
            layout.articleLeft === null
              ? 'mx-auto w-full max-w-(--size-doc) px-6 pt-10 pb-24 sm:pt-12'
              : 'w-full px-6 pt-10 pb-24 sm:pt-12'
          }
          style={articleStyle}
          data-testid="doc-page"
          data-comment-placement={layout.placement}
        >
          {showTabs ? <div className="mb-6 @6xl:hidden">{rail('strip')}</div> : null}
          <h1 className="mb-6 break-words text-display font-display">{title}</h1>
          <div className="grid gap-4">
            {stopped ? <RoomStopped status={stopped} onReconnect={room.reconnect} /> : null}
            {capacityShown ? (
              <CapacityNotice
                kind="doc"
                artifactId={artifactId}
                level={capacityShown}
                role={frame.role}
                onDismiss={() => setDismissedLevel(capacityShown)}
              />
            ) : null}
            {room.discarded.map((lost, i) => (
              <UnsentText
                // 捨てた順に積む。閉じたものは消える（同じ文字が2つあっても、番号で分ける）。
                // biome-ignore lint/suspicious/noArrayIndexKey: 並びは足すだけで、閉じたら詰める
                key={i}
                text={lost.text}
                onDismiss={() => room.dismissDiscarded(i)}
              />
            ))}
            {room.frozen && !legacy ? <RoomHint text={t('doc.room.frozen')} /> : null}
            {room.state.status === 'retrying' && room.loaded ? <RoomHint text={t('doc.room.retrying')} /> : null}
            <QuestionCards cards={questions.cards} onAnswer={questions.answer} />
            {room.loaded && room.doc && room.awareness ? (
              legacy ? (
                <LegacyText doc={room.doc} />
              ) : (
                <DocBody
                  artifactId={artifactId}
                  doc={room.doc}
                  awareness={room.awareness}
                  canType={room.canType && !stopped}
                  room={room.gate}
                  toolbarSlot={toolbarSlot}
                  comments={comments}
                  commentKey={!canRole(frame.role, 'content.edit')}
                  tabId={current}
                  tabLabel={currentTitle}
                  commentPlacement={layout.placement}
                />
              )
            ) : stopped ? null : (
              <RoomLoading variant="doc" />
            )}
          </div>
        </article>
      </div>
    </div>
  )
}

/** 箱の幅（px）。大きさが変わるたびに読み直す。箱が無ければ 0。 */
function useElementWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!el) return
    setWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  return width
}
