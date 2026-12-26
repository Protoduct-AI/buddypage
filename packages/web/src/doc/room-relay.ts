// ブラウザーのテスト（e2e/empty-doc・empty-board）用の、手元だけの「部屋の代わり」。本体からは読み込まない。
//
// 手元の wrangler dev にはログインが無く、本物の部屋（packages/api/src/room/）の接続券は出ないので、テストの中で
// 部屋の決まりのうち画面に見える所だけをまねる（本物の部屋の確かめは T1-4a の test:workerd と room-tabs）:
// - つないだら、最初に hello（役割と、書いてよいか）、続けて同期の1歩目と、今いる人のカーソルを送る。
// - 本文の更新は、編集の役割の文書だけ当てて配る。閲覧・コメントの人と、ボードへの書き込みは、当てずに
//   write-rejected で断る（部屋の stage1DocRules・stage1BoardRules と同じ答え）。
// - カーソル（awareness）は、接続の本人のものだけを通し、`user` を部屋の値（`id` と、権限の確かめで読んだ名前）で
//   丸ごと置き換える（画面が自分で書いた user は捨てる。protocol.ts の guardAwareness と同じ）。接続が閉じたら、
//   その人のカーソルを消す。
// - 題が変わったら、全員に title を配る。
// T2a-5 から:
// - 文書は、本物の部屋が新しい文書を始めるときと同じ、エディターの形（タブ1つ、空の段落1つ）で始める。決まりの版は
//   エディターの形の決まりの版（DOC_EDITOR_RULES。TE-0）を言う。`legacy: true` なら段1の素の文字の形（版 1）。
// - 当てた本文の更新は、**送った人にも**配り返す（本物の部屋の #broadcastUpdate と同じ。画面は、自分の更新が
//   配り返されたことで、部屋が受け取ったと知る）。
// - テストは `roomEdit` で、部屋が作った更新（エージェントの書き込みの代わり）を直に作って流せる（T2a-0 と同じやり方）。
//   `hold` を真にすると、配るのを止めてためる（届くのを遅らせる）。`drop` を真にすると、画面からの本文の更新を捨てる。
// 同期の形は y-protocols（messageSync = 0、messageAwareness = 1）。依存を増やさないため、数の書き方（varuint）だけを
// ここに書いた。
import { addTab, assignIds, docModel, parseMarkdown, tabBody, textOf } from '@app/editor'
import { type ArtifactKind, type ArtifactRole, DOC_EDITOR_RULES, DOC_RULES, ROOM_RULES_VERSION } from '@app/shared'
import * as Y from 'yjs'

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1
const STEP1 = 0
const STEP2 = 1
const UPDATE = 2

class Writer {
  private bytes: number[] = []
  uint(value: number) {
    let n = value
    while (n > 0x7f) {
      this.bytes.push((n & 0x7f) | 0x80)
      n = Math.floor(n / 128)
    }
    this.bytes.push(n)
    return this
  }
  data(value: Uint8Array) {
    this.uint(value.byteLength)
    for (const b of value) this.bytes.push(b)
    return this
  }
  string(value: string) {
    return this.data(new TextEncoder().encode(value))
  }
  done() {
    return Uint8Array.from(this.bytes)
  }
}

class Reader {
  private at = 0
  constructor(private readonly bytes: Uint8Array) {}
  uint() {
    let result = 0
    let mult = 1
    for (;;) {
      const b = this.bytes[this.at++]
      if (b === undefined) throw new Error('truncated')
      result += (b & 0x7f) * mult
      if (b < 0x80) return result
      mult *= 128
    }
  }
  data() {
    const length = this.uint()
    const out = this.bytes.slice(this.at, this.at + length)
    this.at += length
    return out
  }
  string() {
    return new TextDecoder().decode(this.data())
  }
}

export interface RelayMember {
  userId: string
  role: ArtifactRole
  /** 部屋が入れる表示名（本物は D1 の users.name）。`@` を含む名前・空は入れない。 */
  name?: string | null
}

const roomName = (name: string | null | undefined) => {
  const trimmed = name?.trim()
  return trimmed && !trimmed.includes('@') ? trimmed : null
}

/** テストが、画面を通さずに部屋へカーソルを送るための形（偽の名前を送る試しなど）。 */
export function awarenessMessage(entries: { clientId: number; clock: number; state: unknown }[]): Uint8Array {
  const inner = new Writer().uint(entries.length)
  for (const e of entries) inner.uint(e.clientId).uint(e.clock).string(JSON.stringify(e.state))
  return new Writer().uint(MESSAGE_AWARENESS).data(inner.done()).done()
}

interface Connection {
  member: RelayMember
  send(data: Uint8Array | string): void
  clients: Set<number>
}

const custom = (message: unknown) => `__YPS:${JSON.stringify(message)}`
const canWrite = (role: ArtifactRole) => role === 'owner' || role === 'editor'

function isEmptyUpdate(update: Uint8Array): boolean {
  const decoded = Y.decodeUpdate(update)
  return decoded.structs.length === 0 && decoded.ds.clients.size === 0
}

export interface RelayOptions {
  /** 段1の素の文字の形で始める（変えられずに止めてある文書のまね）。 */
  legacy?: boolean
  /** 始めの本文（Markdown）。 */
  markdown?: string
}

export function createRoomRelay(kind: ArtifactKind, options: RelayOptions = {}) {
  const doc = new Y.Doc()
  const rulesVersion = kind !== 'doc' ? ROOM_RULES_VERSION : options.legacy ? DOC_RULES.plainText : DOC_EDITOR_RULES
  let tabId = ''
  if (kind === 'doc' && !options.legacy) {
    doc.transact(() => {
      tabId = addTab(doc, '本文')
      const nodes = options.markdown ? parseMarkdown(options.markdown) : [{ type: 'paragraph' }]
      docModel.insert(tabBody(doc, tabId), 0, assignIds(nodes))
    })
  }
  /** 始めの中身（画面から届いた更新だけを足して、画面が何を書いたかを見るため）。 */
  const initial = Y.encodeStateAsUpdate(doc)
  const connections = new Set<Connection>()
  /** 画面から受け取った本文の更新（そのまま）。 */
  const received: Uint8Array[] = []
  let holding = false
  let heldOut: Uint8Array[] = []
  let dropping = false
  let refusing: string | null = null
  const states = new Map<number, { clock: number; json: string }>()

  const awarenessMessage = (entries: [number, { clock: number; json: string }][]) => {
    const inner = new Writer().uint(entries.length)
    for (const [clientId, { clock, json }] of entries) inner.uint(clientId).uint(clock).string(json)
    return new Writer().uint(MESSAGE_AWARENESS).data(inner.done()).done()
  }
  const toOthers = (from: Connection | null, data: Uint8Array | string) => {
    for (const conn of connections) if (conn !== from) conn.send(data)
  }
  const writable = (conn: Connection) => kind === 'doc' && canWrite(conn.member.role)

  function onAwareness(conn: Connection, payload: Uint8Array) {
    const reader = new Reader(payload)
    const count = reader.uint()
    const kept: [number, { clock: number; json: string }][] = []
    for (let i = 0; i < count; i++) {
      const clientId = reader.uint()
      const clock = reader.uint()
      const value: unknown = JSON.parse(reader.string())
      const owned = conn.clients.has(clientId)
      const ownedByOther = !owned && [...connections].some((c) => c !== conn && c.clients.has(clientId))
      if (ownedByOther) continue
      if (!owned) conn.clients.add(clientId)
      let json = 'null'
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const obj = value as Record<string, unknown>
        const name = roomName(conn.member.name)
        obj.user = name ? { id: conn.member.userId, name } : { id: conn.member.userId }
        json = JSON.stringify(obj)
      }
      const entry = { clock, json }
      states.set(clientId, entry)
      kept.push([clientId, entry])
    }
    if (kept.length > 0) toOthers(conn, awarenessMessage(kept))
  }

  function onSync(conn: Connection, reader: Reader) {
    const step = reader.uint()
    if (step === STEP1) {
      const vector = reader.data()
      conn.send(new Writer().uint(MESSAGE_SYNC).uint(STEP2).data(Y.encodeStateAsUpdate(doc, vector)).done())
      return
    }
    if (step !== STEP2 && step !== UPDATE) return
    const update = reader.data()
    if (isEmptyUpdate(update)) return
    if (!writable(conn)) {
      conn.send(custom({ type: 'write-rejected', reason: kind === 'doc' ? 'read-only' : 'content' }))
      return
    }
    if (dropping) return
    if (refusing) {
      conn.send(custom({ type: 'write-rejected', reason: refusing }))
      return
    }
    received.push(update)
    Y.applyUpdate(doc, update, conn)
    broadcast(update)
  }

  /** 当てた更新を、送った人を含む全員に配る（`hold` の間はためる）。 */
  function broadcast(update: Uint8Array) {
    if (holding) {
      heldOut.push(update)
      return
    }
    toOthers(null, new Writer().uint(MESSAGE_SYNC).uint(UPDATE).data(update).done())
  }

  const body = () => tabBody(doc, tabId)
  const blocks = () => docModel.blocks(body())

  return {
    doc,
    get tabId() {
      return tabId
    },
    /** 本文の文字（段1の形は素の文字。エディターの形は、段落ごとに改行）。 */
    get text() {
      if (!tabId) return doc.getText('body').toString()
      return blocks()
        .map((b) => textOf(docModel.toNode(b)))
        .join('\n')
    },
    /** 文書の今の状態（Yjs の更新の形）。テストが、ほかの部屋へ同じ中身を送るときに使う。 */
    get state(): Uint8Array {
      return Y.encodeStateAsUpdate(doc)
    },
    /** 文書の大きさ（Yjs の状態のバイト数）。 */
    get bytes() {
      return Y.encodeStateAsUpdate(doc).byteLength
    },
    /** 本文の Markdown（見出しの印などを見るため）。 */
    get markdown() {
      return docModel.serializeMarkdown(blocks().map((b) => docModel.toNode(b)))
    },
    /** 画面から受け取った本文の更新（そのまま）。 */
    received,
    /**
     * 始めの中身に、画面から届いた更新だけを当てた本文（部屋が作った更新は入れない）。部屋が段落を消した後に、その段落へ
     * 打たれた文字も、ここでは見える（本物の部屋は、それを救う。T2a-3）。
     */
    personView(): string {
      const replay = new Y.Doc()
      Y.applyUpdate(replay, initial)
      for (const u of received) Y.applyUpdate(replay, u)
      return docModel
        .blocks(tabBody(replay, tabId))
        .map((b) => textOf(docModel.toNode(b)))
        .join('\n')
    },
    /** 画面から受け取った更新の中の文字（消えた段落の中に入った文字も、そのまま見える）。 */
    receivedStrings(): string[] {
      return received.flatMap((u) =>
        Y.decodeUpdate(u).structs.flatMap((st) =>
          st instanceof Y.Item && st.content instanceof Y.ContentString ? [st.content.str] : [],
        ),
      )
    },
    /** 段落（n 番目のブロック）の offset の位置を、カーソルの形（Y.RelativePosition の JSON）で返す。 */
    position(block: number, offset = 0) {
      if (!tabId) return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(doc.getText('body'), block))
      const el = blocks()[block]
      const text = el ? docModel.textOf(el, false) : null
      return Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text ?? el ?? body(), text ? offset : 0))
    },
    /**
     * 部屋が作った更新（エージェントの書き込みの代わり）を、部屋の文書に当てて全員に配る。`edit` は部屋の文書と本文の
     * 根を受け取る。返り値は配った更新。
     */
    roomEdit(edit: (ctx: { doc: Y.Doc; body: Y.XmlFragment; blocks: Y.XmlElement[] }) => void): Uint8Array {
      const before = Y.encodeStateVector(doc)
      doc.transact(() => edit({ doc, body: body(), blocks: blocks() }), 'room')
      const update = Y.encodeStateAsUpdate(doc, before)
      broadcast(update)
      return update
    },
    /** 真の間、配るのを止めてためる。偽にすると、ためた分を順に配る。 */
    set hold(value: boolean) {
      holding = value
      if (!value) {
        const list = heldOut
        heldOut = []
        for (const u of list) toOthers(null, new Writer().uint(MESSAGE_SYNC).uint(UPDATE).data(u).done())
      }
    },
    /**
     * 部屋が自分で入れるカーソル（エージェントの書き込みの間、部屋が user.kind = 'agent' と名前を入れる。T2a-3・T2a-4 の
     * 形の案）を、全員に配る。state が null なら消す。
     */
    roomPresence(clientId: number, state: Record<string, unknown> | null) {
      const prev = states.get(clientId)
      const entry = { clock: (prev?.clock ?? 0) + 1, json: state === null ? 'null' : JSON.stringify(state) }
      states.set(clientId, entry)
      toOthers(null, awarenessMessage([[clientId, entry]]))
    },
    /** 置いている間、画面からの本文の更新を、この理由で断る（write-rejected。'content' なら画面は手元を捨てる）。 */
    set refuse(reason: string | null) {
      refusing = reason
    },
    /** 真の間、画面からの本文の更新を受け取らずに捨てる（届く前に切れた、のまね）。 */
    set drop(value: boolean) {
      dropping = value
    },
    /** 今つながっている接続の数。 */
    get connections() {
      return connections.size
    },
    /** 1つの接続をつなぐ。`send` は画面へ送る口。返り値の `receive` に、画面から届いたものを渡す。 */
    attach(member: RelayMember, send: (data: Uint8Array | string) => void) {
      const conn: Connection = { member, send, clients: new Set() }
      connections.add(conn)
      send(
        custom({
          type: 'hello',
          role: member.role,
          canEdit: writable(conn),
          kind,
          rulesVersion,
          rulesOk: true,
          frozen: false,
          rev: 0,
        }),
      )
      send(new Writer().uint(MESSAGE_SYNC).uint(STEP1).data(Y.encodeStateVector(doc)).done())
      const present = [...states.entries()].filter(([, s]) => s.json !== 'null')
      if (present.length > 0) send(awarenessMessage(present))
      return {
        receive(data: Uint8Array | string) {
          if (typeof data === 'string') return
          const reader = new Reader(data)
          const type = reader.uint()
          if (type === MESSAGE_SYNC) onSync(conn, reader)
          else if (type === MESSAGE_AWARENESS) onAwareness(conn, reader.data())
        },
        close() {
          if (!connections.delete(conn)) return
          const gone: [number, { clock: number; json: string }][] = []
          for (const clientId of conn.clients) {
            const entry = { clock: (states.get(clientId)?.clock ?? 0) + 1, json: 'null' }
            states.set(clientId, entry)
            gone.push([clientId, entry])
          }
          if (gone.length > 0) toOthers(null, awarenessMessage(gone))
        },
      }
    },
    /** 題が変わった（本体が部屋に知らせた）。 */
    title(title: string, metaRev: number) {
      toOthers(null, custom({ type: 'title', title, metaRev }))
    },
    /**
     * コメントが変わった（本体が部屋に知らせた。T2a-8）。本物の部屋と同じく、コメントを読める役割（コメント以上）の
     * 接続にだけ、中身の無い合図を送る。送った数を返す。
     */
    comments(): number {
      let sent = 0
      for (const conn of connections) {
        if (conn.member.role === 'viewer') continue
        conn.send(custom({ type: 'comments' }))
        sent++
      }
      return sent
    },
    /**
     * 質問のカードが変わった（本体が部屋に知らせた。T2a-10）。本物の部屋と同じく、文書を編集できる役割（持ち主・編集）の
     * 接続にだけ、中身の無い合図を送る。送った数を返す。
     */
    questions(): number {
      let sent = 0
      for (const conn of connections) {
        if (!canWrite(conn.member.role)) continue
        conn.send(custom({ type: 'questions' }))
        sent++
      }
      return sent
    },
  }
}

export type RoomRelay = ReturnType<typeof createRoomRelay>
