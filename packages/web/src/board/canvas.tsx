// ボードの描く部品（Excalidraw 0.18.1）と、部屋のつなぎ（binding.ts）。ボードを開いたときだけ読み込む（index.tsx の lazy）。
//
// 決まり（SPEC v06 2.4）:
// - Excalidraw の部品に合わせる。パッチは当てない。自前の帯は T3a-6。ここでは、公開の設定で消せるもの（書き出し、
//   読み込み、画像、背景の色、全部消す、見た目の切り替え）を消す。
// - 埋め込み（外のページを枠で出す要素）は、設定（validateEmbeddable・renderEmbeddable）・つなぎ（binding.ts が
//   checkElement で送らない）・部屋（T3a-2）の3か所で切る。
// - 既定は手書き風なし（roughness 0）、書体は見た目 C の書体（Helvetica の名前に結びつけた Inter と Noto Sans JP。fonts.ts）。
// - 閲覧・コメントの人と、部屋が書くのを止めている間は、読むだけ（viewModeEnabled）。つなぎも書かない。
// - 名前つきカーソル: 自分の位置（場面の座標）は awareness の `pointer` で送る（名前は入れない。部屋が入れる）。相手の名前は
//   部屋が入れた `user.name` だけ（doc/presence.ts の readPeers）。
// - 下の浮く道具の帯（T3a-6。toolbar/）。Excalidraw の自前の帯・メニュー・ヘルプ・ライブラリ・参加者の丸は board.css で隠す
//   （公開の設定で消せないため。パッチは当てない）。帯から道具を選ぶのは `api.setActiveTool`。付箋は Excalidraw の自前の道具で、
//   押した所（キーボードなら画面の真ん中）に置き、Enter で中の文字を打ち始める。読むだけの人には帯を出さない。
// - 空のボードの案内、エージェントが書いている間の札と、書き終えたときの「完了」（W18）。
// 最初に: Excalidraw の書体を外へ取りに行かせない・unload を付けさせない（guards.ts）。Excalidraw の読み込みより先。
import './guards-install'
import '@excalidraw/excalidraw/index.css'
import './board.css'
import { LOCALE_INFO } from '@app/shared'
import { FONT_FAMILY_BODY } from '@app/board'
import { CaptureUpdateAction, Excalidraw, convertToExcalidrawElements } from '@excalidraw/excalidraw'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { getLocale, t } from '@/i18n'
import type { Peer } from '@/doc/presence'
import { AGENT_TONE, toneOf } from '@/doc/tones'
import { BoardBinding, type BoardNotice } from './binding'
import { BoardComments } from './comments/board-comments'
import { SceneFeed } from './comments/scene-feed'
import { preloadBoardFonts } from './fonts'
import { excalidrawScene } from './scene'
import { AgentStatus, useAgentActivity } from './toolbar/agent-status'
import { BoardToolbar } from './toolbar/board-toolbar'
import { EmptyHint } from './toolbar/empty-hint'
import {
  type BoardShape,
  type BoardTool,
  NOTE_TOOL,
  excalidrawToolFor,
  noteSkeleton,
  shapeOf,
  toolOf,
  viewportCenter,
} from './toolbar/tools'

type ExProps = React.ComponentProps<typeof Excalidraw>
type Collaborators = Parameters<ExcalidrawImperativeAPI['updateScene']>[0]['collaborators']

export interface BoardCanvasProps {
  doc: Y.Doc | null
  awareness: Awareness | null
  peers: Peer[]
  /** 描いてよいか（編集の役割で、部屋が書いてよいと言っている）。 */
  canEdit: boolean
  /** 今の文書が部屋とそろっているか（つながっている）。そろったら、つなぎが場面を文書の中身にする。 */
  synced: boolean
  /**
   * コメント（T3b-1）。コメントを読める人（`comment.read`）にだけ渡す。閲覧の人・公開リンクには渡さない（ピンも一覧も無い）。
   */
  comments?: { artifactId: string; viewerId: string; canWrite: boolean } | null
  /**
   * 画面を作り直す目安（doc/use-room.ts の `docKey`）。文書が替わって、これが同じなら、部屋の世代替え（TC-2）で当て直した文書:
   * 前のつなぎの待っている書き込みを書いてから捨て、新しいつなぎは場面の描きかけを残す。
   */
  docKey?: number
}

const NOTICE_KEY = {
  unsupported: 'board.notice.unsupported',
  invalid: 'board.notice.invalid',
  'link-removed': 'board.notice.linkRemoved',
} as const satisfies Record<BoardNotice, string>

/** トークンの色の値（Excalidraw のカーソルは canvas に描くので、CSS 変数ではなく値が要る）。 */
function tokenColor(className: string): string {
  const name = /\((--[a-z0-9-]+)\)/.exec(className)?.[1]
  const value = name ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() : ''
  return value || getComputedStyle(document.body).color
}

/** 暗い画面か（`<html data-theme>` が `-dark` で終わる）。 */
function useDarkTheme(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const observer = new MutationObserver(notify)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
      return () => observer.disconnect()
    },
    () => (document.documentElement.dataset.theme ?? '').endsWith('-dark'),
    () => false,
  )
}

const UI_OPTIONS: ExProps['UIOptions'] = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    saveAsImage: false,
    toggleTheme: null,
  },
  tools: { image: false },
}

const INITIAL: ExProps['initialData'] = {
  appState: {
    currentItemFontFamily: FONT_FAMILY_BODY as 2,
    currentItemRoughness: 0,
    currentItemRoundness: 'round',
    // 地は描かない（画面の地 --color-canvas が見える。暗い画面でも反転しない）。
    viewBackgroundColor: 'transparent',
  },
}

/** 複製・貼り付けた要素から、意味の単位の印を外す（人が作った要素として扱う。エージェントの配置が動かさない）。 */
const stripSemOnDuplicate: ExProps['onDuplicate'] = (next, prev) => {
  const before = new Set(prev.map((e) => e.id))
  let changed = false
  const out = next.map((e) => {
    if (before.has(e.id) || !e.customData) return e
    changed = true
    const { customData: _drop, ...rest } = e
    return rest as typeof e
  })
  return changed ? out : undefined
}

export default function BoardCanvas({
  doc,
  awareness,
  peers,
  canEdit,
  synced,
  comments = null,
  docKey = 0,
}: BoardCanvasProps) {
  const docKeyRef = useRef(docKey)
  docKeyRef.current = docKey
  /** 次の `attach` で、場面の描きかけを残すか（世代替えで替わった文書）。 */
  const carryNext = useRef(false)
  // 場面の今を、コメントのピンにだけ渡す（T3b-1。onChange のたびに画面全体を描き直さない）。
  const [feed] = useState(() => new SceneFeed())
  useEffect(() => () => feed.destroy(), [feed])
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const binding = useRef<BoardBinding | null>(null)
  const canEditRef = useRef(canEdit)
  canEditRef.current = canEdit
  const dark = useDarkTheme()
  const fitted = useRef(false)
  // Excalidraw が自分の場面を用意し終えたか（appState.isLoading が false になった）。用意し終える前に場面を入れると、
  // Excalidraw の始めの読み込み（initialData）が後から場面を空に置き換える（中身のあるボードを開くと何も出なかった。T3a-5）。
  const [sceneReady, setSceneReady] = useState(false)
  // 帯（T3a-6）: Excalidraw の今の道具（帯で押されている道具）、図形のボタンの形、場面に生きた要素があるか、部屋とそろったか。
  // onChange は描くたびに呼ばれるので、値が変わったときだけ描き直す（文字や真偽の値で持つ）。
  const [toolKey, setToolKey] = useState('selection')
  const [shape, setShape] = useState<BoardShape>('rectangle')
  const [hasContent, setHasContent] = useState(true)
  const [attached, setAttached] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const activity = useAgentActivity(peers)

  useEffect(() => {
    void preloadBoardFonts()
  }, [])

  // つなぎを作る（文書が替わったら、作り直す。部屋に断られて手元の文書を捨てたときも）。
  useEffect(() => {
    if (!api || !doc) return
    const notice = (kind: BoardNotice) => toast.message(t(NOTICE_KEY[kind]), { id: `board-${kind}` })
    const next = new BoardBinding(doc, excalidrawScene(api, notice), { canWrite: () => canEditRef.current })
    binding.current = next
    const keyAtStart = docKeyRef.current
    return () => {
      // 文書が替わったのに目安が同じ: 世代替え（描き直しの前に、新しい目安が `docKeyRef` に入っている）。
      const rebased = docKeyRef.current === keyAtStart
      carryNext.current = rebased
      next.destroy({ flush: rebased })
      if (binding.current === next) binding.current = null
    }
  }, [api, doc])

  // 部屋とそろったら、場面を文書の中身にする（最初と、手元の文書を捨ててつなぎ直したとき）。
  useEffect(() => {
    const b = binding.current
    if (!synced || !sceneReady || !api || !b || b.attached || b.doc !== doc) return
    b.attach({ carry: carryNext.current })
    carryNext.current = false
    setAttached(true)
    if (!fitted.current && api.getSceneElements().length > 0) {
      fitted.current = true
      api.scrollToContent(api.getSceneElements(), { fitToContent: false, animate: false })
    }
  }, [synced, sceneReady, api, doc])

  // 相手のカーソル（名前は部屋が入れたものだけ）。
  useEffect(() => {
    if (!api) return
    const map: NonNullable<Collaborators> = new Map()
    for (const peer of peers) {
      if (!peer.pointer) continue
      const tone = peer.kind === 'agent' ? AGENT_TONE : toneOf(peer.userId)
      const color = tokenColor(tone.bg)
      const name = peer.name ?? t('doc.someone')
      map.set(String(peer.clientId) as never, {
        id: peer.userId,
        username: peer.kind === 'agent' ? t('doc.agentName', { name }) : name,
        color: { background: color, stroke: color },
        pointer: { x: peer.pointer.x, y: peer.pointer.y, tool: 'pointer' },
        button: 'up',
      })
    }
    api.updateScene({ collaborators: map })
  }, [api, peers])

  // 自分のカーソル（場面の座標）。1こまに1回だけ送る。
  const pending = useRef<{ x: number; y: number } | null>(null)
  const frame = useRef<number | null>(null)
  const flushPointer = () => {
    frame.current = null
    if (awareness && awareness.getLocalState() !== null) awareness.setLocalStateField('pointer', pending.current)
  }
  const onPointerUpdate: ExProps['onPointerUpdate'] = ({ pointer }) => {
    pending.current = { x: Math.round(pointer.x), y: Math.round(pointer.y) }
    if (frame.current === null) frame.current = requestAnimationFrame(flushPointer)
  }
  const onPointerLeave = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    pending.current = null
    flushPointer()
  }
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
      if (awareness && awareness.getLocalState() !== null) awareness.setLocalStateField('pointer', null)
    },
    [awareness],
  )

  const langCode = useMemo(() => LOCALE_INFO[getLocale()].excalidraw, [])

  /** Excalidraw の場面の入れ物（キーを受け取る所）。 */
  const container = useCallback(() => rootRef.current?.querySelector<HTMLElement>('.excalidraw') ?? null, [])

  /**
   * 付箋を置く（T3a-6）。中心に色つきの四角を置き、選んで、Enter で中の文字を打ち始める（Excalidraw が、選んだ四角の中に文字を
   * 作る。公開の口に「文字を打ち始める」が無いので、場面の入れ物にキーを渡す）。枠（セクション）の中に置いたら、その枠に入れる。
   */
  const placeNote = useCallback(
    (center: { x: number; y: number }) => {
      if (!api || !canEditRef.current) return
      const [rect] = convertToExcalidrawElements([noteSkeleton(center)])
      if (!rect) return
      const frame = api
        .getSceneElements()
        .find(
          (e) =>
            e.type === 'frame' &&
            center.x >= e.x &&
            center.x <= e.x + e.width &&
            center.y >= e.y &&
            center.y <= e.y + e.height,
        )
      const note = frame ? { ...rect, frameId: frame.id } : rect
      api.setActiveTool({ type: 'selection' })
      api.updateScene({
        elements: [...api.getSceneElementsIncludingDeleted(), note],
        appState: { selectedElementIds: { [note.id]: true } },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      })
      const box = rootRef.current?.querySelector<HTMLElement>('.excalidraw')
      if (!box) return
      box.focus()
      requestAnimationFrame(() => {
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
    },
    [api],
  )

  // 付箋の道具で場面を押した（離した）所に、付箋を置く。
  useEffect(() => {
    if (!api) return
    return api.onPointerUp((tool, state) => {
      if (tool.type !== 'custom' || tool.customType !== NOTE_TOOL) return
      placeNote(state.origin)
    })
  }, [api, placeNote])

  const chooseTool = (tool: BoardTool, how: { byKeyboard: boolean }) => {
    if (!api) return
    if (tool === 'note' && how.byKeyboard) {
      // キーボードだけの人は場面を押せないので、画面の真ん中にすぐ置く。
      placeNote(viewportCenter(api.getAppState()))
      return
    }
    api.setActiveTool(excalidrawToolFor(tool, shape))
  }
  const chooseShape = (next: BoardShape) => {
    setShape(next)
    api?.setActiveTool({ type: next })
  }
  const activeTool = toolOf(
    toolKey.startsWith('custom:') ? { type: 'custom', customType: toolKey.slice(7) } : { type: toolKey },
  )
  const showToolbar = canEdit && api !== null

  return (
    <div
      ref={rootRef}
      className="board-canvas absolute inset-0"
      onPointerLeave={onPointerLeave}
      data-board-ready={api ? '' : undefined}
      data-board-toolbar={showToolbar ? '' : undefined}
    >
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={INITIAL}
        onChange={(elements, appState) => {
          if (!sceneReady && !appState.isLoading) setSceneReady(true)
          binding.current?.localChanged()
          const active = appState.activeTool
          setToolKey(active.type === 'custom' ? `custom:${active.customType ?? ''}` : active.type)
          const nowShape = shapeOf(active)
          if (nowShape) setShape(nowShape)
          setHasContent(elements.some((e) => !e.isDeleted))
          if (comments) {
            feed.push({
              elements: elements as never,
              view: { scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom },
              width: appState.width,
              height: appState.height,
              selected: Object.keys(appState.selectedElementIds ?? {}),
            })
          }
        }}
        onPointerUpdate={onPointerUpdate}
        onDuplicate={stripSemOnDuplicate}
        viewModeEnabled={!canEdit}
        gridModeEnabled
        theme={dark ? 'dark' : 'light'}
        langCode={langCode}
        UIOptions={UI_OPTIONS}
        validateEmbeddable={() => false}
        renderEmbeddable={() => null}
        aiEnabled={false}
        handleKeyboardGlobally={false}
        autoFocus={false}
        isCollaborating
      />
      {canEdit && attached && synced && !hasContent ? <EmptyHint /> : null}
      {api && comments && attached ? (
        <BoardComments
          api={api}
          feed={feed}
          artifactId={comments.artifactId}
          viewerId={comments.viewerId}
          canWrite={comments.canWrite}
          container={container}
        />
      ) : null}
      <AgentStatus activity={activity} raised={showToolbar} />
      {showToolbar ? (
        <BoardToolbar
          active={activeTool}
          shape={shape}
          onChoose={chooseTool}
          onShape={chooseShape}
          onEscape={() => container()?.focus()}
        />
      ) : null}
    </div>
  )
}
