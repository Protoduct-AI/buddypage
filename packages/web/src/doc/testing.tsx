// 文書・ボードの画面のテスト用の道具（テストだけが使う。本体からは読み込まない）。
// - 偽の部屋（RoomFactoryContext に差す）。部屋の様子・役割・題・相手のカーソル・相手の編集を、テストから起こす。
// - 本物の外枠（shell/topbar の ArtifactLayout）と本物の文書・ボードの画面を、道つきで描く。API は外枠のテストの
//   手元の答え（shell/topbar/testing.tsx の frameServer）を使う。
import { addTab, assignIds, docModel, parseMarkdown, tabBody, textOf } from '@app/editor'
import type { DocEditor } from '@app/editor/browser'
import { type ArtifactRole, DOC_EDITOR_RULES } from '@app/shared'
import { act, render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { toast } from 'sonner'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { Toaster } from '@/components/ui/sonner'
import type { DiscardedText, RoomConnectionState, RoomProviderOptions } from '@/lib/room-provider'
import { ArtifactLayout } from '@/shell/topbar'
import type { frameServer } from '@/shell/topbar/testing'
import { Component as BoardPage } from '../board'
import { EditorProbeContext } from './editor'
import { Component as DocPage } from './index'
import { type RoomFactory, RoomFactoryContext, type RoomHandle } from './use-room'

const canWrite = (role: ArtifactRole) => role === 'owner' || role === 'editor'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 画面の中の待ち（エディターは描いた後に作る。カーソルの飾りは次の時間の区切りで描き直す）。 */
export async function settle(ms = 15) {
  await act(async () => {
    await sleep(ms)
  })
}

/**
 * 偽の部屋。文書は、部屋が新しい文書を始めるときと同じ、エディターの形（タブ1つ、空の段落1つ）で始める。
 * `legacy: true` なら段1の素の文字の形（`body`）。
 */
export class FakeRoom implements RoomHandle {
  doc = new Y.Doc()
  awareness = new Awareness(this.doc)
  state: RoomConnectionState = { status: 'connecting', canEdit: false }
  destroyed = false
  reconnects = 0
  tabId: string
  private remotes = new Map<number, Awareness>()

  constructor(readonly options: RoomProviderOptions) {
    this.tabId = this.seed(this.doc)
    options.onDocument?.(this.doc, this.awareness)
  }

  private seed(doc: Y.Doc): string {
    let id = ''
    doc.transact(() => {
      id = addTab(doc, '本文')
      docModel.insert(tabBody(doc, id), 0, assignIds([{ type: 'paragraph' }]))
    }, 'remote')
    return id
  }

  get artifactId() {
    return this.options.artifactId
  }

  get body() {
    return tabBody(this.doc, this.tabId)
  }

  /** 文書の文字（段落ごとに改行）。 */
  get text(): string {
    return docModel
      .blocks(this.body)
      .map((b) => textOf(docModel.toNode(b)))
      .join('\n')
  }

  async setState(state: RoomConnectionState) {
    await act(async () => {
      this.state = state
      this.options.onState?.(state)
    })
    await settle()
  }

  /** 部屋が「つながった」と言う（役割は部屋が聞いた結果）。 */
  connect(role: ArtifactRole = 'owner', canEdit = canWrite(role), rulesVersion: number = DOC_EDITOR_RULES) {
    return this.setState({ status: 'connected', role, canEdit, rulesVersion })
  }

  /** 部屋が題の変更を配る。 */
  async title(title: string, metaRev: number) {
    await act(async () => {
      this.options.onTitle?.(title, metaRev)
    })
  }

  /** 部屋がコメントの合図を配る（T2a-8。本物の部屋は、コメントを読める接続にだけ送る）。 */
  async comments() {
    await act(async () => {
      this.options.onComments?.()
    })
  }

  /** 相手が本文を Markdown で置き換える（部屋から届いた更新）。 */
  async remoteMarkdown(markdown: string) {
    await act(async () => {
      this.doc.transact(() => {
        const body = this.body
        docModel.remove(body, 0, body.length)
        docModel.insert(body, 0, assignIds(parseMarkdown(markdown)))
      }, 'remote')
    })
    await settle()
  }

  /** 相手が、n 番目の段落の offset の所に打つ（部屋から届いた更新）。 */
  async remoteType(block: number, offset: number, text: string) {
    await act(async () => {
      this.doc.transact(() => {
        const el = docModel.blocks(this.body)[block]
        if (!el) throw new Error(`no block ${block}`)
        docModel.textOf(el, true)?.insert(offset, text)
      }, 'remote')
    })
    await settle()
  }

  /** n 番目の段落の offset の位置を、カーソルの形（Y.RelativePosition の JSON）で表す。 */
  position(block = 0, offset = 0) {
    const el = docModel.blocks(this.body)[block]
    const text = el ? docModel.textOf(el, false) : null
    const at = text ?? el ?? this.body
    return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(at, text ? offset : 0))
  }

  /** 相手のカーソル（awareness の状態）が届く。`state` は相手が送ったまま（部屋が user.id を入れた後の形）。 */
  async peer(clientId: number, state: Record<string, unknown> | null) {
    await act(async () => {
      let remote = this.remotes.get(clientId)
      if (!remote) {
        const doc = new Y.Doc()
        doc.clientID = clientId
        remote = new Awareness(doc)
        this.remotes.set(clientId, remote)
      }
      remote.setLocalState(state)
      applyAwarenessUpdate(this.awareness, encodeAwarenessUpdate(remote, [clientId]), 'remote')
    })
    await settle()
  }

  /** 部屋が手元の文書を捨てさせた（4401 など）。新しい文書と awareness に替わる。 */
  async replaceDocument(lost?: DiscardedText) {
    await act(async () => {
      if (lost) this.options.onDiscard?.(lost)
      this.doc = new Y.Doc()
      this.tabId = this.seed(this.doc)
      this.awareness = new Awareness(this.doc)
      this.options.onDocument?.(this.doc, this.awareness)
    })
    await settle()
  }

  reconnect() {
    this.reconnects++
  }

  destroy() {
    this.destroyed = true
    this.state = { status: 'closed', canEdit: false }
    this.options.onState?.(this.state)
  }
}

export function fakeRooms() {
  const rooms: FakeRoom[] = []
  const factory: RoomFactory = (options) => {
    const room = new FakeRoom(options)
    rooms.push(room)
    return room
  }
  return {
    rooms,
    factory,
    get last(): FakeRoom {
      const room = rooms.at(-1)
      if (!room) throw new Error('no room was opened')
      return room
    },
  }
}

/** 本物の外枠と、本物の文書・ボードの画面を描く。 */
/** 画面のエディター（テストが打つため）。いちばん新しくできたもの。 */
export const editors: { current: DocEditor | null } = { current: null }

export async function renderArtifact(server: ReturnType<typeof frameServer>, factory: RoomFactory, path = '/d/d1') {
  globalThis.fetch = server.fetcher
  toast.dismiss()
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>list page</p> },
      {
        id: 'artifact',
        Component: ArtifactLayout,
        children: [
          { path: '/d/:id', Component: DocPage },
          { path: '/b/:id', Component: BoardPage },
        ],
      },
    ],
    { initialEntries: [path] },
  )
  let view: ReturnType<typeof render> | undefined
  await act(async () => {
    view = render(
      <EditorProbeContext.Provider value={(editor) => (editors.current = editor)}>
        <RoomFactoryContext.Provider value={factory}>
          <RouterProvider router={router} />
          <Toaster />
        </RoomFactoryContext.Provider>
      </EditorProbeContext.Provider>,
    )
  })
  // 外枠が開いているもの・自分・共有の一覧を読み終えるまで待つ（手元の答えなので、すぐ返る）。
  await act(async () => {})
  await settle()
  return { view: view as ReturnType<typeof render>, router }
}

/** 本文の欄（エディターの編集する欄）。 */
export const bodyField = () => document.querySelector<HTMLElement>('[role="textbox"][aria-label="本文"]')

/** 本文の欄が、打てる欄か。 */
export const isEditable = () => bodyField()?.getAttribute('contenteditable') === 'true'

/** 画面のエディターに打つ（打鍵と同じ取引）。打てなければ false。 */
export async function typeText(text: string, where: 'end' | 'keep' = 'end') {
  const editor = editors.current
  if (!editor) throw new Error('no editor')
  let ok = false
  await act(async () => {
    if (where === 'end') editor.focus()
    ok = editor.run({ type: 'insertText', text })
  })
  await settle()
  return ok
}
