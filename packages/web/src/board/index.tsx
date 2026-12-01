// ホワイトボードの画面（段3a。T3a-5）。道は /b/:id（router.tsx。触らない）。router.tsx は、このファイルの `Component` を、
// 開いたときに読み込む。描く部品（Excalidraw）は、さらにボードがつながってから読み込む（canvas.tsx。束を分ける）。
//
// - 部屋への入口は文書と共通（doc/use-room.ts の useArtifactRoom）。ボードの画面は、ボードの決まりの版
//   `BOARD_RULES_TARGET` を名乗る（部屋の入口に渡す版を、ここで差し替える。文書の画面は変えない）。
// - 部屋に断られて手元の文書を捨てたら（つなぎ口が新しい文書をくれる）、つなぎ（binding.ts）が場面を部屋の中身に
//   置き換える。手元にしか無かった変更の数と文字を、ここで知らせる（SPEC v06 2.4、R4 の a）。
// - 閲覧・コメントの人、部屋が書くのを止めているときは、読むだけ。
// - 部屋の構造の数が 8 割を越えた・いっぱいで断られたら、編集できる人に「複製して続ける」を案内する（T3a-6。SPEC v06 R14 の (5)。
//   toolbar/capacity-notice.tsx）。下の浮く道具の帯・空のボードの案内・エージェントの「Done」は、描く部品の側（canvas.tsx）。
import { BOARD_RULES_TARGET, canRole } from '@app/shared'
import { Component as ReactComponent, type ReactNode, Suspense, lazy, useContext, useMemo, useState } from 'react'
import { useParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import type { DiscardedText } from '@/lib/room-provider'
import { useArtifactFrame } from '@/shell/topbar'
import { shownTitle } from '@/shell/topbar/title-menu'
import { RoomLoading, RoomStopped } from '@/doc/room-notice'
import { isStopped, type RoomFactory, RoomFactoryContext, useArtifactRoom } from '@/doc/use-room'
import { RebaseNotice } from '@/doc/compact'
import { boardRebase } from './rebase'
import { CapacityNotice } from './toolbar/capacity-notice'

const BoardCanvas = lazy(() => import('./canvas'))
const BOARD_ROOM = { rebase: boardRebase }

export function Component() {
  const { id = '' } = useParams()
  return (
    <BoardRules>
      <BoardScreen artifactId={id} />
    </BoardRules>
  )
}

/** 部屋の入口に、ボードの決まりの版を名乗らせる（文書の画面と入口の作りは共通のまま）。 */
export function BoardRules({ children }: { children: ReactNode }) {
  const parent = useContext(RoomFactoryContext)
  const factory = useMemo<RoomFactory>(
    () => (options) => parent({ ...options, rulesVersion: BOARD_RULES_TARGET }),
    [parent],
  )
  return <RoomFactoryContext.Provider value={factory}>{children}</RoomFactoryContext.Provider>
}

export function BoardScreen({ artifactId }: { artifactId: string }) {
  const frame = useArtifactFrame()
  // 「軽くする」（TC-2）で部屋の世代が替わったら、未送信の要素を当て直す。
  const room = useArtifactRoom(artifactId, BOARD_ROOM)
  const title = frame.artifact ? shownTitle(frame.artifact) : t('frame.untitled.board')
  const stopped = isStopped(room.state.status) ? room.state.status : null
  const [attempt, setAttempt] = useState(0)
  // 構造の数の案内（T3a-6）。閉じた段は、段が変わるまで出さない。
  const capacityLevel = room.refusedFull ? 'full' : room.capacity === 'ok' ? null : room.capacity
  const [dismissedLevel, setDismissedLevel] = useState<string | null>(null)
  const canWriteRole = frame.role === 'owner' || frame.role === 'editor'
  // コメント（T3b-1）: コメントを読める人だけ（閲覧の人には、ピンも一覧も出さない。文書と同じ権限）。
  const viewerId = frame.me?.id ?? null
  const comments =
    viewerId && frame.artifact && canRole(frame.role, 'comment.read')
      ? { artifactId: frame.artifact.id, viewerId, canWrite: canRole(frame.role, 'comment.write') }
      : null
  const capacityShown =
    capacityLevel !== null && canWriteRole && dismissedLevel !== capacityLevel ? capacityLevel : null

  return (
    <section
      aria-label={t('board.label')}
      // 高さ: 画面の高さから、上の帯（h-15）と、まわりの余白（m-2 の上下）を引く。overflow-clip: 描く部品の中の浮く欄（リンクの欄など）に
      // フォーカスが移っても、この枠を横に動かさない（overflow-hidden は、フォーカスで中が動いた。T3a-5 の写真で見つけた）。
      className="relative m-2 h-[calc(100dvh-4.75rem)] min-h-80 overflow-clip rounded-(--radius-section) bg-(--color-canvas)"
    >
      <h1 className="sr-only">{title}</h1>
      {stopped ? (
        <div className="grid h-full place-items-center px-4">
          <div className="w-full max-w-lg">
            <RoomStopped status={stopped} onReconnect={room.reconnect} />
          </div>
        </div>
      ) : !room.loaded ? (
        <RoomLoading variant="board" />
      ) : (
        <CanvasBoundary key={attempt} onRetry={() => setAttempt((n) => n + 1)}>
          <Suspense fallback={<CanvasLoading />}>
            <BoardCanvas
              doc={room.doc}
              docKey={room.docKey}
              awareness={room.awareness}
              peers={room.peers}
              canEdit={room.canType}
              synced={room.state.status === 'connected'}
              comments={comments}
            />
          </Suspense>
        </CanvasBoundary>
      )}
      {room.discarded.length > 0 || capacityShown || room.rebaseDropped > 0 ? (
        <div className="absolute inset-x-0 top-4 z-20 mx-auto grid w-full max-w-lg gap-2 px-4">
          {capacityShown ? (
            <CapacityNotice
              artifactId={artifactId}
              level={capacityShown}
              role={frame.role}
              onDismiss={() => setDismissedLevel(capacityShown)}
            />
          ) : null}
          {room.rebaseDropped > 0 ? <RebaseNotice count={room.rebaseDropped} onDismiss={room.dismissRebase} /> : null}
          {room.discarded.map((lost, index) => (
            <BoardUnsent
              // biome-ignore lint/suspicious/noArrayIndexKey: 知らせは足すだけで、順は変わらない
              key={index}
              lost={lost}
              onDismiss={() => room.dismissDiscarded(index)}
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function CanvasLoading() {
  return (
    <div aria-busy="true" className="grid h-full place-items-center">
      <p role="status" className="text-small text-muted-foreground">
        {t('board.canvas.loading')}
      </p>
    </div>
  )
}

/** 描く部品の束を読めなかった（通信が切れた、新しい版を配った後に古い束を開いていた）。読み直せる。 */
class CanvasBoundary extends ReactComponent<{ children: ReactNode; onRetry: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" className="grid h-full place-items-center px-4 text-center">
        <div className="grid gap-3">
          <p className="text-ui">{t('board.canvas.failed')}</p>
          <div>
            <Button type="button" onClick={this.props.onRetry}>
              {t('board.canvas.retry')}
            </Button>
          </div>
        </div>
      </div>
    )
  }
}

/** 部屋に断られて捨てた、手元にしか無かった変更の知らせ（数と、文字があればその文字）。 */
function BoardUnsent({ lost, onDismiss }: { lost: DiscardedText; onDismiss: () => void }) {
  return (
    <section
      role="alert"
      aria-label={t('board.unsent.title')}
      className="grid gap-3 rounded-(--radius-box) bg-(--color-warn-wash) px-5 py-4 shadow-(--shadow-float)"
    >
      <p className="text-ui font-semibold">{t('board.unsent.title')}</p>
      <p className="text-small text-(--color-text-sub)">{t('board.unsent.body', { count: lost.items ?? 0 })}</p>
      {lost.text ? (
        <textarea
          readOnly
          aria-label={t('board.unsent.label')}
          value={lost.text}
          rows={Math.min(6, Math.max(2, lost.text.split('\n').length))}
          className="w-full resize-y rounded-(--radius-input) border border-input bg-background px-3 py-2 font-sans text-small"
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : null}
      <div>
        <Button type="button" variant="secondary" onClick={onDismiss}>
          {t('board.unsent.dismiss')}
        </Button>
      </div>
    </section>
  )
}
