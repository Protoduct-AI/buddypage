// **テストだけが読み込む。本体からは読み込まない**（入口 src/index.ts からは届かない）。
//
// 部屋のクラス（room.ts）を、bun の上で、偽の実行環境（fake-runtime.ts）に載せて動かす土台。
//   - `loadRoomClass(mock.module)`  workerd にしか無い部品を偽物に差し替えてから、room.ts を読み込む。
//   - `makeRoomHarness(...)`        部屋1つと、その接続（画面の代わり）を作る。失敗を起こす入口つき。
//   - `FakeClient`                  y-websocket と同じやり取りをする、画面の代わり。
// 権限は、本物の関数（authz の `roomAccess`）に、テスト用のデータベース（src/test/harness.ts の `makeDb()`）を
// 渡して聞く。「誰か」は、本体が確かめた後の値（部屋へのヘッダー）として渡す。
//
// 元にしたもの: 段0 試作A の test/harness.ts（`YClient`）。

import { listTabs, tabBody } from '@app/editor'
import { SHEET_RULES_TARGET } from '@app/sheet'
import {
  BOARD_RULES_TARGET,
  SLIDES_RULES_TARGET,
  PAGE_RULES_TARGET,
  DOC_RULES,
  DOC_TEXT_FIELD,
  ROOM_RULES_VERSION,
  type RoomMessage,
  parseRoomMessage,
} from '@app/shared'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { type RoomAccess, roomAccess } from '../authz'
import { nodesToPlainText } from '../doc/convert/plain'
import { readDocContent } from '../doc/read/tabs'
import type { Bindings } from '../types'
import {
  FakeDurableState,
  type FakeSocket,
  fakeCloudflareWorkers,
  installWorkerGlobals,
  withUpgradeResponse,
} from './fake-runtime'
import type { RoomNotice } from './notify'
import { MESSAGE_AWARENESS, MESSAGE_QUERY_AWARENESS, MESSAGE_SYNC } from './protocol'
import type { ArtifactRoom, RoomInspection, RoomTuning } from './room'
import { hasPending, pendingBytes } from './pending'
import type { RoomUpdateResult } from './snapshot'
import type { ContentRules } from './validate'
import { ROOM_HEADER, ROOM_PATH } from './wire'

type RoomClass = typeof ArtifactRoom

/** `mock.module`（bun:test）。テストのファイルから渡す（このファイルは bun:test を読み込まない）。 */
type MockModule = (specifier: string, factory: () => unknown) => unknown

/** workerd にしか無い部品を偽物に差し替えてから、部屋のクラスを読み込む。 */
export async function loadRoomClass(mockModule: MockModule): Promise<RoomClass> {
  mockModule('cloudflare:workers', fakeCloudflareWorkers)
  installWorkerGlobals()
  return (await import('./room')).ArtifactRoom
}

// ---- 画面の代わり -------------------------------------------------------------------------------

export class FakeClient {
  doc: Y.Doc
  awareness: awarenessProtocol.Awareness
  /** 部屋からの知らせ（hello、write-rejected、title、bye）。 */
  readonly notices: RoomMessage[] = []
  /** 部屋から届いた同期のメッセージの種類。届いた順。 */
  readonly order: ('step1' | 'step2' | 'update')[] = []
  /** 部屋から届いた本文の更新の数（sync step 2 と update）。 */
  docMessages = 0
  synced = false
  /** 部屋が閉じたときのコード。閉じていなければ null。 */
  closeCode: number | null = null
  /** まだ部屋に渡していない、画面からのメッセージ。`harness.settle()` が渡す。 */
  readonly outbox: Uint8Array[] = []
  /** 画面の側から切った。 */
  gone = false
  /**
   * つないだときの部屋の行き先の形（T2a-12）。'editor' は本体の既定（エディターの形）、'plain' は段1の素の文字
   * （`connectRaw` が、部屋の行き先と種類から決める）。名乗る決まりの版の既定に使う。`text` が見るのは、行き先でなく
   * 文書の中身の形（上限を越えて変えられなかった段1の文書は、行き先がエディターの形でも素の文字のまま）。
   */
  form: 'plain' | 'editor' = 'plain'

  constructor(
    readonly ws: FakeSocket,
    readonly userId: string,
    doc?: Y.Doc,
  ) {
    // 手元で書きためた文書を持ち込める（つながっていない間の編集のまね）。
    this.doc = doc ?? new Y.Doc()
    this.awareness = new awarenessProtocol.Awareness(this.doc)
    // 画面の provider と同じく、カーソルの定期の送り直し（15秒ごと）を止める。
    clearInterval((this.awareness as unknown as { _checkInterval: ReturnType<typeof setInterval> })._checkInterval)
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this) return
      this.sendUpdate(update)
    })
    this.awareness.on(
      'update',
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        if (origin === this) return
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...added, ...updated, ...removed]),
        )
        this.#push(encoding.toUint8Array(encoder))
      },
    )
  }

  get open(): boolean {
    return this.closeCode === null && !this.gone
  }

  #push(message: Uint8Array): boolean {
    if (!this.open) return false
    this.outbox.push(message)
    return true
  }

  /** つないだ直後の、画面からの最初の1通（sync step 1）。 */
  start(): void {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    syncProtocol.writeSyncStep1(encoder, this.doc)
    this.#push(encoding.toUint8Array(encoder))
  }

  /** 部屋が送ったものを受け取る。 */
  receive(data: string | Uint8Array): void {
    if (typeof data === 'string') {
      if (data.startsWith('__YPS:')) {
        const notice = parseRoomMessage(data.slice(6))
        if (notice) this.notices.push(notice)
      }
      return
    }
    const decoder = decoding.createDecoder(data)
    const type = decoding.readVarUint(decoder)
    if (type === MESSAGE_SYNC) {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, MESSAGE_SYNC)
      const sub = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this)
      this.order.push(
        sub === syncProtocol.messageYjsSyncStep1
          ? 'step1'
          : sub === syncProtocol.messageYjsSyncStep2
            ? 'step2'
            : 'update',
      )
      if (sub !== syncProtocol.messageYjsSyncStep1) this.docMessages++
      if (sub === syncProtocol.messageYjsSyncStep2) this.synced = true
      if (encoding.length(encoder) > 1) this.#push(encoding.toUint8Array(encoder))
    } else if (type === MESSAGE_QUERY_AWARENESS) {
      // 部屋が「今のカーソルを教えて」と聞いてきた（画面の provider と同じ返事をする）。
      if (this.awareness.getLocalState() !== null) {
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...this.awareness.getStates().keys()]),
        )
        this.#push(encoding.toUint8Array(encoder))
      }
    } else if (type === MESSAGE_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this)
    }
  }

  /**
   * 本文の文字の欄。文書がエディターの形（タブがある）なら、最初のタブの最初の段落の文字（Y.XmlText は Y.Text の
   * 仲間なので、insert・delete・toString がそのまま使える。段落に文字がまだ無ければ、最初の insert で作る）。
   * タブが無ければ、段1の素の文字の欄。テストを、文書の形に依らずに書くための口（T2a-12）。
   * ただし、エディターの形の部屋につないだ画面で、タブも段1の字も無い（同期の前など）ときは、段1の欄に黙って
   * 落とさない: 読むと空、書くと例外（`editorParagraphText`）。上限を越えて変えられなかった段1の文書（段1の字が
   * 届いている）だけが、エディターの部屋でも段1の欄を使う（レビューの気づき 2）。
   */
  get text(): Y.Text {
    if (listTabs(this.doc).length > 0) return editorParagraphText(this.doc)
    const legacy = this.doc.getText(DOC_TEXT_FIELD)
    if (this.form === 'editor' && legacy.length === 0) return editorParagraphText(this.doc)
    return legacy
  }

  /** Yjs の更新を、そのまま部屋へ送る（行儀の悪い画面のまねにも使う）。 */
  sendUpdate(update: Uint8Array): boolean {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    syncProtocol.writeUpdate(encoder, update)
    return this.#push(encoding.toUint8Array(encoder))
  }

  /** 同じ更新を「sync step 2」の形で送る（本文を変えられる、もう1つの道）。 */
  sendAsSyncStep2(update: Uint8Array): boolean {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_SYNC)
    encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2)
    encoding.writeVarUint8Array(encoder, update)
    return this.#push(encoding.toUint8Array(encoder))
  }

  /** 生のバイト列を送る。 */
  sendRaw(bytes: Uint8Array): boolean {
    return this.#push(bytes)
  }

  /** カーソル（awareness）の生のメッセージを送る。ほかの人の ID を名乗るまねに使う。 */
  sendRawAwareness(entries: { clientID: number; clock: number; state: unknown }[]): boolean {
    const inner = encoding.createEncoder()
    encoding.writeVarUint(inner, entries.length)
    for (const e of entries) {
      encoding.writeVarUint(inner, e.clientID)
      encoding.writeVarUint(inner, e.clock)
      encoding.writeVarString(inner, JSON.stringify(e.state))
    }
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
    encoding.writeVarUint8Array(encoder, encoding.toUint8Array(inner))
    return this.#push(encoding.toUint8Array(encoder))
  }

  noticeTypes(): string[] {
    return this.notices.map((n) => n.type)
  }

  rejections(): Extract<RoomMessage, { type: 'write-rejected' }>[] {
    return this.notices.filter(
      (n): n is Extract<RoomMessage, { type: 'write-rejected' }> => n.type === 'write-rejected',
    )
  }

  hello(): Extract<RoomMessage, { type: 'hello' }> | undefined {
    return this.notices.find((n): n is Extract<RoomMessage, { type: 'hello' }> => n.type === 'hello')
  }
}

/**
 * エディターの形の文書の、最初のタブの最初の段落の文字。段落に文字がまだ無いときは、最初の `insert` で、文字の欄を
 * 作って入れる（1つの取引。部屋の改訂番号は、素の文字の形と同じく1つだけ進む）。読むだけなら何も作らない。
 * タブがまだ無いとき（同期の前など）は、読むと空で、書くと例外。
 */
export function editorParagraphText(doc: Y.Doc): Y.Text {
  const tab = listTabs(doc)[0]
  const first = tab ? tabBody(doc, tab.id).get(0) : null
  if (first !== null && !(first instanceof Y.XmlElement)) throw new Error('the first block is not an element')
  const existing = first?.toArray().find((n): n is Y.XmlText => n instanceof Y.XmlText)
  if (existing) return existing
  const empty = {
    insert(index: number, text: string, attributes?: Record<string, unknown>) {
      // タブも段落も無い（同期の前、書き込み止めで部屋が中身を入れなかった）なら、書く所が無い。
      if (!first) throw new Error('the document has no paragraph yet (not synced, or the room did not seed it)')
      if (index !== 0) throw new Error('the paragraph is empty; insert at 0')
      doc.transact(() => {
        const created = new Y.XmlText()
        created.insert(0, text, attributes)
        first.insert(0, [created])
      })
    },
    delete(_index: number, length: number) {
      if (length > 0) throw new Error('the paragraph is empty')
    },
    insertEmbed() {
      throw new Error('the editor form has no embeds in the text')
    },
    get length() {
      return 0
    },
    toString() {
      return ''
    },
  }
  return empty as unknown as Y.Text
}

/** 文書の見える文字（エディターの形なら、最初のタブの段落を改行でつないだもの。段1の形なら素の文字）。 */
export function visibleText(doc: Y.Doc): string {
  if (listTabs(doc).length === 0) return doc.getText(DOC_TEXT_FIELD).toString()
  return nodesToPlainText(readDocContent(doc).tabs[0]?.nodes ?? [])
}

// ---- 部屋の土台 ---------------------------------------------------------------------------------

/** テストの部屋の既定の、回数の上限（外す。TY-2）。 */
const NO_WRITE_RATE = { windowMs: 10_000, batched: Number.MAX_SAFE_INTEGER, single: Number.MAX_SAFE_INTEGER }

export interface HarnessOptions {
  /** 文書・ボードの ID（＝ 部屋の名前）。 */
  artifactId: string
  /** テスト用のデータベース（`makeDb()`）。権限の関数が読む。 */
  db: DrizzleD1Database
  tuning?: Partial<RoomTuning>
  env?: Partial<Bindings>
}

export interface ConnectOptions {
  /** 手元の文書を持ち込む。 */
  doc?: Y.Doc
  /** 種類（本体が券に入れる値）。既定は doc。 */
  kind?: string
  /** 画面が名乗る、決まりの版。既定は、部屋と同じ。null は「名乗らない」。 */
  rules?: number | null
  /** 接続券の番号。既定は、毎回新しい。 */
  jti?: string
  /** 接続券の期限。既定は、今から60秒。 */
  ticketExp?: number
  /** 足すヘッダー（なりすましのまね）。 */
  headers?: Record<string, string>
  /** WebSocket にしない（握手のヘッダーを付けない）。 */
  noUpgrade?: boolean
}

/** 失敗を起こす・時刻を止める・検査を差し替える、つまみ。 */
export interface HarnessControl {
  /** 止めた時刻。null なら、本物の時計（に `skew` を足したもの）。 */
  now: number | null
  /**
   * 本物の時計に足す分（ミリ秒）。`alarm()` が、かけた時刻まで時計を進めるのに使う（本物のアラームは、かけた時刻に
   * 鳴る。TF-10 のレビュー）。時刻を止めているとき（`now` が数）は使わない。
   */
  skew: number
  /** 次の n 回の「権限を聞く」を失敗させる。 */
  failAccess: number
  /** 次の n 回の「当てる」を失敗させる。 */
  failApply: number
  failAfterApply: number
  /** 次の n 回の「写しで試す」を失敗させる。 */
  failProbe: number
  /** 「写しで試す」のたびに、止めた時刻をこれだけ進める（確かめに時間がかかる書き込みのまね。TF-7）。 */
  probeMs: number
  /** 試しの写しに当てた直後の、当たらない待ちの一番大きかった中身（v1 のバイト数。TC-10 の測り。断った更新の分も入る）。 */
  maxPendingBytes: number
  /** 置くと、権限を聞くたびに、これを待つ（聞いている最中を、テストで作る）。 */
  accessGate: Promise<void> | null
  /**
   * 置くと、権限を聞くたびに、D1 を読む前（`before`）と、読んだ後・部屋が答えを受け取る前（`after`）に呼んで待つ
   * （問い合わせの往復の間を、テストで作る。TX-1b）。
   */
  accessWait: ((stage: 'before' | 'after') => Promise<void>) | null
  /** 修復で退避した記録（R2 の代わり）。 */
  quarantined: { key: string; bytes: number; meta: Record<string, string> }[]
  /** 次の退避を失敗させる。 */
  failQuarantine: boolean
  /** 次の n 回の「管理者への知らせ」を失敗させる。 */
  failReport: number
  /** 次の n 回の「最後に直した人」の書き込みを失敗させる（T2a-11）。 */
  failLastEdit: number
  /** 次の n 回の「一覧の下見」の書き込みを失敗させる（TH-2）。 */
  failPreview: number
  /** 一覧の下見の書き込みを頼んだ回数（TH-2）。 */
  previewWrites: number
  /** 差し替える検査（差し込み口の確かめ用）。 */
  rules: ContentRules | null
  /** 権限を聞いた回ごとの、聞いた人の並び。 */
  accessCalls: string[][]
  /** 置くと、部屋の `pause`（流す書き込みの間、ボードのエージェントの印を残す時間）が、これを待つ（T3a-6）。 */
  pauseGate: Promise<void> | null
  /** 部屋が `pause` に渡した時間（ミリ秒）の並び。 */
  pauses: number[]
}

export function makeRoomHarness(Base: RoomClass, o: HarnessOptions) {
  const state = new FakeDurableState(o.artifactId)
  const control: HarnessControl = {
    now: null,
    skew: 0,
    failAccess: 0,
    failApply: 0,
    failAfterApply: 0,
    failProbe: 0,
    probeMs: 0,
    maxPendingBytes: 0,
    accessGate: null,
    accessWait: null,
    quarantined: [],
    failQuarantine: false,
    failReport: 0,
    failLastEdit: 0,
    failPreview: 0,
    previewWrites: 0,
    rules: null,
    accessCalls: [],
    pauseGate: null,
    pauses: [],
  }
  const env = { WRITE_FREEZE: '0', ...o.env } as Bindings

  /** 部屋の時計（止めた時刻か、本物の時計に `skew` を足したもの）。 */
  const clock = () => control.now ?? Date.now() + control.skew

  class TestRoom extends Base {
    protected override tuning(): RoomTuning {
      // 既定は本体と同じ（T2a-12: 前は段1の素の文字に固定していた）。段1の形を見るテストだけが、
      // `tuning.docRulesTarget` で 1 にする（そのテストのファイルに理由を書く）。
      // 回数の上限（TY-2）は、既定で外す: 時刻を止めたテストは、たくさんの書き込みを同じ時刻に送るので、本物の上限に当たる
      // （本物の人の速さではない）。上限を見るテスト（room-write-rate.test.ts）は、`tuning.writeRate` で置く。
      return { ...super.tuning(), writeRate: NO_WRITE_RATE, ...o.tuning }
    }
    protected override now(): number {
      return clock()
    }
    protected override pause(ms: number): Promise<void> {
      control.pauses.push(ms)
      return control.pauseGate ?? super.pause(ms)
    }
    // 本物は `roomAccess(primaryDb(env.DB), …)`。ここでは、同じ関数に、テスト用のデータベースを渡す。
    protected override async queryAccess(userIds: readonly string[]): Promise<Map<string, RoomAccess>> {
      control.accessCalls.push([...userIds])
      if (control.accessGate) await control.accessGate
      if (control.accessWait) await control.accessWait('before')
      if (control.failAccess > 0) {
        control.failAccess--
        throw new Error('injected access failure')
      }
      const read = await roomAccess(o.db, o.artifactId, userIds, this.now())
      if (control.accessWait) await control.accessWait('after')
      return read
    }
    protected override contentRules(kind: Parameters<ArtifactRoom['contentRules']>[0]): ContentRules {
      return control.rules ?? super.contentRules(kind)
    }
    protected override applyToDocument(update: Uint8Array, origin: unknown): void {
      if (control.failApply > 0) {
        control.failApply--
        throw new Error('injected apply failure')
      }
      super.applyToDocument(update, origin)
      if (control.failAfterApply > 0) {
        control.failAfterApply--
        throw new Error('injected failure after the document changed')
      }
    }
    protected override probeUpdate(update: Uint8Array): ReturnType<ArtifactRoom['probeUpdate']> {
      if (control.failProbe > 0) {
        control.failProbe--
        throw new Error('injected probe failure')
      }
      if (control.probeMs > 0 && control.now !== null) control.now += control.probeMs
      const out = super.probeUpdate(update)
      if (hasPending(out.after)) control.maxPendingBytes = Math.max(control.maxPendingBytes, pendingBytes(out.after))
      return out
    }
    protected override versionDb(): DrizzleD1Database {
      return o.db
    }
    protected override lastEditDb(): DrizzleD1Database {
      if (control.failLastEdit > 0) {
        control.failLastEdit--
        throw new Error('injected D1 failure')
      }
      return o.db
    }
    protected override previewDb(): DrizzleD1Database {
      control.previewWrites++
      if (control.failPreview > 0) {
        control.failPreview--
        throw new Error('injected D1 failure')
      }
      return o.db
    }
    protected override adminDb(): DrizzleD1Database {
      if (control.failReport > 0) {
        control.failReport--
        throw new Error('injected D1 failure')
      }
      return o.db
    }
    protected override quarantineBucket(): Pick<R2Bucket, 'put'> {
      return {
        put: async (key: string, value: unknown, options?: { customMetadata?: Record<string, string> }) => {
          if (control.failQuarantine) throw new Error('injected R2 failure')
          control.quarantined.push({
            key,
            bytes: (value as Uint8Array).byteLength,
            meta: options?.customMetadata ?? {},
          })
          return null
        },
      } as unknown as Pick<R2Bucket, 'put'>
    }
    look(): Promise<RoomInspection> {
      return this.inspect()
    }
    roomUpdate(update: Uint8Array): RoomUpdateResult {
      return this.commitRoomUpdate(update)
    }
    /** 部屋が持っている本文の見える文字（形に依らない。`visibleText`）。 */
    text(): string {
      return visibleText(this.document)
    }
    /** 今の行き先の形で、この部屋の本文がエディターの形か。 */
    editorForm(kind: string): boolean {
      return kind === 'doc' && this.tuning().docRulesTarget === DOC_RULES.editor
    }
    /** エディターの形の文書の決まりの版（TE-0。部屋の数字 `docEditorRules`）。 */
    editorRules(): number {
      return this.tuning().docEditorRules
    }
  }

  let room = new TestRoom(state as unknown as DurableObjectState, env)
  const clients: FakeClient[] = []
  /** 閉じた合図（本物は、接続が閉じると `webSocketClose` を呼ぶ）。`settle()` が渡す。 */
  const closeEvents: { ws: FakeSocket; code: number; reason: string }[] = []
  let ticketSeq = 0

  async function settle(): Promise<void> {
    for (let round = 0; round < 10_000; round++) {
      let moved = false
      for (const client of clients) {
        while (client.outbox.length > 0) {
          moved = true
          const message = client.outbox.shift() as Uint8Array
          if (client.ws.readyState !== 1) continue
          await state.event(() => room.webSocketMessage(client.ws as unknown as WebSocket, message), { reply: false })
        }
      }
      while (closeEvents.length > 0) {
        moved = true
        const e = closeEvents.shift() as (typeof closeEvents)[number]
        await state.event(() => room.webSocketClose(e.ws as unknown as WebSocket, e.code, e.reason, true), {
          reply: false,
        })
      }
      if (state.waited.length > 0) {
        moved = true
        await Promise.all(state.waited.splice(0))
      }
      if (!moved) return
    }
    throw new Error('the room did not settle')
  }

  /** 部屋の入口（/connect）をたたく。本体（routes/room.ts）が、券とセッションの人を確かめた後の要求のまね。 */
  async function connectRaw(
    userId: string,
    opts: ConnectOptions = {},
  ): Promise<{ res: Response; client: FakeClient | null }> {
    const headers = new Headers(opts.headers)
    if (!opts.noUpgrade) headers.set('Upgrade', 'websocket')
    headers.set(ROOM_HEADER.user, userId)
    headers.set(ROOM_HEADER.jti, opts.jti ?? `jti-${++ticketSeq}`)
    headers.set(ROOM_HEADER.ticketExp, String(opts.ticketExp ?? clock() + 60_000))
    const kind = opts.kind ?? 'doc'
    headers.set(ROOM_HEADER.kind, kind)
    const editorForm = room.editorForm(kind)
    // 既定は、本体の画面と同じ版を名乗る（文書の画面はエディターの形なら、エディターの決まりの版 `docEditorRules`。TE-0。ボードは段3a の版 `BOARD_RULES_TARGET`。T3a-2）。
    const rules =
      opts.rules === undefined
        ? kind === 'board'
          ? BOARD_RULES_TARGET
          : kind === 'slides'
            ? // 部屋の版（M2: HTML を開けるテストは tuning で版 4 にする。画面も同じ版を名乗る）。
              (o.tuning?.slidesRules ?? SLIDES_RULES_TARGET)
            : kind === 'page'
              ? PAGE_RULES_TARGET
              : kind === 'sheet'
                ? SHEET_RULES_TARGET
                : editorForm
                  ? room.editorRules()
                  : ROOM_RULES_VERSION
        : opts.rules
    headers.set(ROOM_HEADER.rules, rules === null ? '' : String(rules))
    headers.set(ROOM_HEADER.name, o.artifactId)
    const before = state.accepted.length
    const res = await state.event(
      () => withUpgradeResponse(() => room.fetch(new Request(`http://room${ROOM_PATH.connect}`, { headers }))),
      { reply: true },
    )
    if (res.status !== 101 || state.accepted.length === before) return { res, client: null }
    const ws = state.accepted[state.accepted.length - 1].ws
    const client = new FakeClient(ws, userId, opts.doc)
    client.form = editorForm ? 'editor' : 'plain'
    clients.push(client)
    ws.onClose = (code, reason) => {
      if (client.closeCode === null) client.closeCode = code ?? 1005
      closeEvents.push({ ws, code: code ?? 1005, reason: reason ?? '' })
    }
    // つないだときに部屋が閉じた（TE-0 の門。世代が古い）: 閉じたコードを、先に写す。
    const early = ws.closed[0]
    if (early) client.closeCode = early.code ?? 1005
    // つないだときに部屋が送った分（hello、sync step 1、カーソル）を、先に受け取る。
    for (const message of ws.sent) client.receive(message)
    ws.onSend = (data) => client.receive(data)
    client.start()
    return { res, client }
  }

  return {
    state,
    control,
    env,
    clients,
    /** 今の部屋のインスタンス。 */
    get room() {
      return room
    },
    settle,
    connectRaw,

    /** つないで、同期が落ち着くまで待つ。断られたら例外。 */
    async connect(userId: string, opts: ConnectOptions = {}): Promise<FakeClient> {
      const { res, client } = await connectRaw(userId, opts)
      if (!client) throw new Error(`the room refused the connection: ${res.status} ${await res.text()}`)
      await settle()
      return client
    },

    /**
     * 休眠から起きたまね: 同じ状態（接続・添付・保存）の上に、新しいインスタンスを作る。
     * メモリーの中身（文書、数えていた数）は失われる。
     */
    wake(): void {
      room = new TestRoom(state as unknown as DurableObjectState, env)
    },

    /** 画面の側から閉じる（カーソルを消す知らせを送ってから）。 */
    async close(client: FakeClient): Promise<void> {
      client.awareness.destroy()
      await settle()
      await this.drop(client)
    },

    /** 何も言わずに切れる（タブが落ちた、回線が切れた、のまね）。カーソルを消す知らせを送らない。 */
    async drop(client: FakeClient): Promise<void> {
      if (!client.open) return
      client.gone = true
      client.ws.onClose = null
      client.ws.readyState = 3
      await state.event(() => room.webSocketClose(client.ws as unknown as WebSocket, 1006, '', false), {
        reply: false,
      })
      await settle()
    },

    /**
     * 本体からの知らせ（notify.ts が送る要求と同じ形）。部屋が答えより先に落ちたら、例外（本物の呼ぶ側と同じ。
     * notify.ts は、それを「届かなかった」とする）。
     */
    async notify(notice: RoomNotice | Record<string, unknown>): Promise<Response> {
      const res = await state.event(
        () =>
          room.fetch(
            new Request(`http://room${ROOM_PATH.notice}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: o.artifactId },
              body: JSON.stringify(notice),
            }),
          ),
        { reply: true },
      )
      await settle()
      return res
    },

    /** 点検と修復（routes/admin.ts が送る要求と同じ形）。部屋が答えより先に落ちたら、例外。 */
    async repair(body: unknown): Promise<Response> {
      const res = await state.event(
        () =>
          room.fetch(
            new Request(`http://room${ROOM_PATH.repair}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: o.artifactId },
              body: JSON.stringify(body),
            }),
          ),
        { reply: true },
      )
      await settle()
      return res
    },

    /**
     * アラームを鳴らす（1つの出来事）。部屋がアラームの中で落ち、やり直しを断ったら（`retryAlarm: false`）、
     * アラームは消える。やり直すなら残る（本物は、落ちた後の新しい実体で、もう一度鳴らす）。
     * かけた時刻がまだ先なら、時計をその時刻まで進めてから鳴らす（本物のアラームは、かけた時刻より前には鳴らない。
     * 落とすアラームは今の答えが出た後の時刻にかかる。TF-10）。`early` なら、時計を進めずに今鳴らす（1つのアラームを
     * 分け合うので、ほかの用で早く鳴ったまね）。
     */
    async alarm(options: { early?: boolean } = {}): Promise<void> {
      const at = state.storage.alarm
      const now = clock()
      if (!options.early && at !== null && at > now) {
        if (control.now !== null) control.now = at
        else control.skew += at - now
      }
      const aborts = state.aborts
      await state.event(() => room.alarm(), { reply: false })
      if (state.aborts !== aborts && state.abortRetriesAlarm === false && state.storage.alarm === at) {
        state.storage.alarm = null
      }
      await settle()
    },

    /** 新しい接続でつないで、部屋が持っている本文を読む。 */
    async readText(userId: string): Promise<string> {
      const client = await this.connect(userId)
      const text = client.text.toString()
      await this.close(client)
      return text
    },
  }
}

export type RoomHarness = ReturnType<typeof makeRoomHarness>
