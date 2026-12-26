// ページの画面（段P。TP-4）。道は /p/:id（router.tsx。種類の表 lib/kinds.ts）。
//
//   上: 道具の帯（形・見方・描き直す。本人の決め「帯は上」）
//   中: 見る（page-view.tsx。中身のオリジンの枠）とソース（source-editor.tsx。素の欄と Yjs の文字）の、どちらか一方。
//       はじめはだれでも「見る」。並べる形は無い（2026-12-06 本人の指示）。ソースで直して「見る」に戻ると、自動なら
//       待たずに今の中身を描く。応答しないで捨てた絵は、戻っても走らせ直さない（「描き直す」を押せば描く）。
//
// - 部屋への入口は文書・ボード・スライドと共通（doc/use-room.ts）。ページの決まりの版 `PAGE_RULES_TARGET` を名乗る。
// - 持ち方（TP-2）: 根 `source`（Y.Text）と根 `page`（Y.Map の `format`。無ければ html）。
// - 描き直し: ソースか形が変わってから 800 ms（仮の値。v07 4.1）静かになったら。「自動で描き直す」を切ると、ボタンで。
//   枠が応答しなかったときは、自動の描き直しを止める（Chrome は、読み直すまで次の枠が描けないため）。
// - 読むだけの人・部屋が書くのを止めているとき: ソースは読める（readOnly）。形は変えられない。
import type { PageFormat } from '@app/content/protocol'
import {
  PAGE_DEFAULT_FORMAT,
  PAGE_FORMAT_FIELD,
  PAGE_META_KEY,
  PAGE_RULES_TARGET,
  PAGE_SOURCE_KEY,
  isPageFormat,
} from '@app/shared'
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import { usePreferences } from '@/lib/preferences'
import { contentOrigin as loadContentOrigin } from '@/doc/diagram/render'
import { RoomHint, RoomStopped } from '@/doc/room-notice'
import { UnsentText } from '@/doc/unsent'
import { isStopped, type RoomFactory, RoomFactoryContext, type RoomView, useArtifactRoom } from '@/doc/use-room'
import { useArtifactFrame } from '@/shell/topbar'
import { shownTitle } from '@/shell/topbar/title-menu'
import { PageView, type PageViewFailure } from './page-view'
import { SourceEditor } from './source-editor'
import { type PageMode, PageToolbar } from './toolbar'

/** 描き直すまでの静かな時間（v07 4.1。仮の値）。 */
export const REDRAW_QUIET_MS = 800

export function Component() {
  const { id = '' } = useParams()
  return (
    <PageRules>
      <PageScreen artifactId={id} />
    </PageRules>
  )
}

/** 部屋の入口に、ページの決まりの版を名乗らせる（入口の作りは文書・ボード・スライドと共通のまま）。 */
export function PageRules({ children }: { children: ReactNode }) {
  const parent = useContext(RoomFactoryContext)
  const factory = useMemo<RoomFactory>(
    () => (options) => parent({ ...options, rulesVersion: PAGE_RULES_TARGET }),
    [parent],
  )
  return <RoomFactoryContext.Provider value={factory}>{children}</RoomFactoryContext.Provider>
}

/** 中身のオリジン（`/api/config`）。読み終えるまで undefined。 */
export function useContentOrigin(): string | null | undefined {
  const [origin, setOrigin] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    loadContentOrigin().then((value) => live && setOrigin(value))
    return () => {
      live = false
    }
  }, [])
  return origin
}

export function PageScreen({ artifactId }: { artifactId: string }) {
  const frame = useArtifactFrame()
  const room = useArtifactRoom(artifactId)
  const title = frame.artifact ? shownTitle(frame.artifact) : t('frame.untitled.page')
  const stopped = isStopped(room.state.status) ? room.state.status : null

  return (
    <section
      aria-label={t('page.label')}
      className="page-screen relative flex h-[calc(100dvh-3.75rem)] min-h-96 flex-col"
    >
      <h1 className="sr-only">{title}</h1>
      <div className="grid gap-2 px-4 empty:hidden">
        {stopped ? <RoomStopped status={stopped} onReconnect={room.reconnect} /> : null}
        {room.discarded.map((lost, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 捨てた順に積む。閉じたら詰める
          <UnsentText key={i} text={lost.text} onDismiss={() => room.dismissDiscarded(i)} />
        ))}
        {room.frozen ? <RoomHint text={t('doc.room.frozen')} /> : null}
        {room.state.status === 'retrying' && room.loaded ? <RoomHint text={t('doc.room.retrying')} /> : null}
      </div>
      {stopped ? null : room.loaded && room.doc ? (
        <PageBody key={room.doc.guid} doc={room.doc} room={room} canType={room.canType && !stopped} title={title} />
      ) : (
        <div aria-busy="true" className="grid flex-1 place-items-center">
          <p role="status" className="text-small text-muted-foreground">
            {t('page.loading')}
          </p>
        </div>
      )}
    </section>
  )
}

/** ページの形（部屋の値。読めない値は html。TP-2 の readFormat と同じ）。 */
export function readFormat(doc: Y.Doc): PageFormat {
  const value = doc.getMap(PAGE_META_KEY).get(PAGE_FORMAT_FIELD)
  return isPageFormat(value) ? value : PAGE_DEFAULT_FORMAT
}

/** ソースと形を読み、変わるたびに描き直す。 */
function usePageContent(doc: Y.Doc): { source: string; format: PageFormat } {
  const read = useCallback(() => ({ source: doc.getText(PAGE_SOURCE_KEY).toString(), format: readFormat(doc) }), [doc])
  const [content, setContent] = useState(read)
  useEffect(() => {
    const update = () =>
      setContent((prev) => {
        const next = read()
        return next.source === prev.source && next.format === prev.format ? prev : next
      })
    update()
    doc.on('afterTransaction', update)
    return () => doc.off('afterTransaction', update)
  }, [doc, read])
  return content
}

interface PageBodyProps {
  doc: Y.Doc
  room: RoomView
  canType: boolean
  title: string
}

function PageBody({ doc, room, canType, title }: PageBodyProps) {
  const content = usePageContent(doc)
  const origin = useContentOrigin()
  const { toolbarLabels } = usePreferences()
  // はじめはだれでも「見る」（2026-12-06 本人の指示。直す人も、ソースは帯の「ソース」で開く）。
  const [mode, setMode] = useState<PageMode>('view')
  const [auto, setAuto] = useState(true)
  // 今の絵が、応答しないで捨てられたまま（「見る」に戻ったとき、同じ絵を走らせ直さない）。
  const [stuck, setStuck] = useState(false)
  const [token, setToken] = useState(0)
  // 枠に渡している中身（自動なら、静かになってから今の中身に追いつく）。
  const [drawn, setDrawn] = useState(content)
  const sourceRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!auto || (drawn.source === content.source && drawn.format === content.format)) return
    const timer = setTimeout(() => setDrawn(content), REDRAW_QUIET_MS)
    return () => clearTimeout(timer)
  }, [auto, content, drawn])

  const redraw = () => {
    setStuck(false)
    setDrawn(content)
    setToken((n) => n + 1)
  }

  const onFailure = useCallback((failure: PageViewFailure | null) => {
    setStuck(failure === 'unresponsive')
    if (failure === 'unresponsive') setAuto(false)
  }, [])

  const setFormat = (format: PageFormat) => {
    if (!canType || format === readFormat(doc)) return
    doc.transact(() => doc.getMap(PAGE_META_KEY).set(PAGE_FORMAT_FIELD, format))
  }

  const stale = drawn.source !== content.source || drawn.format !== content.format
  const showView = mode === 'view'
  const showSource = mode === 'source'

  return (
    <>
      <div className="sticky top-15 z-20 px-4 pb-2">
        <PageToolbar
          format={content.format}
          canType={canType}
          onFormat={setFormat}
          mode={mode}
          onMode={(next) => {
            setMode(next)
            // ソースを直してから「見る」に戻ったら、静かになるのを待たずに今の中身を描く（自動のときだけ）。
            if (next === 'view' && auto && stale) redraw()
          }}
          auto={auto}
          onAuto={(next) => {
            setAuto(next)
            if (next) redraw()
          }}
          onRedraw={redraw}
          stale={!auto && stale}
          showLabels={toolbarLabels}
          onEscape={() => sourceRef.current?.querySelector('textarea')?.focus()}
        />
      </div>
      <div className="page-panes grid min-h-0 flex-1 grid-cols-1 gap-4 px-4 pb-4" data-mode={mode}>
        {showSource ? (
          <div ref={sourceRef} className="flex min-h-0 flex-col">
            <SourceEditor
              doc={doc}
              awareness={room.awareness}
              canType={canType}
              peers={room.peers}
              gate={room.gate}
              className="flex-1"
            />
          </div>
        ) : null}
        {showView ? (
          <PageView
            className="min-h-0"
            contentOrigin={origin}
            format={drawn.format}
            source={drawn.source}
            renderToken={token}
            title={title}
            onFailure={onFailure}
            heldFailure={stuck ? 'unresponsive' : undefined}
          />
        ) : null}
      </div>
    </>
  )
}
