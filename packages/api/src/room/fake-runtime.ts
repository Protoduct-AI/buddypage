// **テストだけが読み込む。本体からは読み込まない**（db/seed.ts と同じ扱い。入口 src/index.ts からは届かない）。
//
// bun は workerd ではない: Durable Object の実行環境も、休眠も、`WebSocketPair` も、部屋の SQLite も無い。
// このファイルは、その代わり（偽物）を置く。部屋のクラス（room.ts）を、**そのまま** bun の上で動かして、
// 決まり（どの API で接続を受けるか、接続ごとの状態をどこに置くか、だれに配るか、何を保存するか）を確かめる。
// 本物の休眠・追い出し・料金・保存の確かさは、ここでは何も証明しない（workerd の上のテストで見る:
// packages/api/test/workerd/room.test.ts）。
//
// 元にしたもの: Glance の src/test/harness.ts の `makeDurableObjectState`・`makeWebSocket`（MIT。NOTICE の 1.1）。
// 足したのは、部屋の SQLite（bun:sqlite）、取引、アラーム、失敗を起こす入口。

// ---- 部屋の SQLite ------------------------------------------------------------------------------

interface BunStatement {
  all(...bindings: unknown[]): Record<string, unknown>[]
}
interface BunDatabase {
  exec(sql: string): void
  query(sql: string): BunStatement
  transaction<T>(fn: () => T): () => T
}

// 型の検査は workerd の型で回るので、bun の部品は、名前を組み立てて読み込む（型は上の最小限の形）。
const { Database } = (await import(['bun', 'sqlite'].join(':'))) as { Database: new (path: string) => BunDatabase }

class FakeCursor<T> {
  constructor(private rows: T[]) {}
  toArray(): T[] {
    return this.rows
  }
  one(): T {
    if (this.rows.length !== 1)
      throw new Error(`Expected exactly one result from SQL query, but got ${this.rows.length}`)
    return this.rows[0]
  }
  [Symbol.iterator](): Iterator<T> {
    return this.rows[Symbol.iterator]()
  }
}

export class FakeSql {
  #db: BunDatabase
  /** 実行した文（テストが、何を書いたかを見る）。 */
  readonly log: string[] = []
  #fail: { pattern: RegExp; left: number; error: Error }[] = []

  constructor(db: BunDatabase) {
    this.#db = db
  }

  /** 次の `times` 回、`pattern` に合う文を失敗させる（保存の障害のまね）。 */
  failNext(pattern: RegExp, times = 1, error = new Error('injected storage failure')): void {
    this.#fail.push({ pattern, left: times, error })
  }

  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): FakeCursor<T> {
    for (const f of this.#fail) {
      if (f.left > 0 && f.pattern.test(query)) {
        f.left--
        throw f.error
      }
    }
    this.log.push(query)
    if (bindings.length === 0 && /;\s*\S/.test(query)) {
      this.#db.exec(query)
      return new FakeCursor<T>([])
    }
    const bound = bindings.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b))
    const rows = this.#db.query(query).all(...bound)
    for (const row of rows) {
      for (const [key, value] of Object.entries(row)) {
        // 本物は、BLOB を ArrayBuffer で返す。
        if (value instanceof Uint8Array) {
          row[key] = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
        }
      }
    }
    return new FakeCursor<T>(rows as T[])
  }
}

export class FakeStorage {
  readonly sql: FakeSql
  #db: BunDatabase
  #kv = new Map<string, unknown>()
  alarm: number | null = null
  /** `sync()` が呼ばれた回数。 */
  syncs = 0

  constructor() {
    this.#db = new Database(':memory:')
    this.sql = new FakeSql(this.#db)
  }

  transactionSync<T>(fn: () => T): T {
    return this.#db.transaction(fn)()
  }

  async get(key: string): Promise<unknown> {
    return this.#kv.get(key)
  }
  async put(key: string, value: unknown): Promise<void> {
    this.#kv.set(key, value)
  }
  async setAlarm(at: number): Promise<void> {
    this.alarm = at
  }
  async getAlarm(): Promise<number | null> {
    return this.alarm
  }
  async deleteAlarm(): Promise<void> {
    this.alarm = null
  }
  /** `deleteAll()` が呼ばれた回数。 */
  deletes = 0
  /** 置くと、`deleteAll()` がこれを待つ（消す最中を、テストで作る）。 */
  deleteGate: Promise<void> | null = null
  /** 次の `deleteAll()` を失敗させる。 */
  failDelete = false

  /** 本物（SQLite の部屋）と同じく、表も値も全部消す。アラームは、本物に合わせて `deleteAlarm()` で消す。 */
  async deleteAll(): Promise<void> {
    this.deletes++
    if (this.deleteGate) await this.deleteGate
    if (this.failDelete) {
      this.failDelete = false
      throw new Error('injected deleteAll failure')
    }
    const tables = this.#db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
    for (const { name } of tables) this.#db.exec(`DROP TABLE IF EXISTS "${name}"`)
    this.#kv.clear()
  }

  /** 置くと、`sync()` がこれを待つ（立て直しの最中を、テストで作る）。 */
  syncGate: Promise<void> | null = null
  /** 次の `sync()` を失敗させる。 */
  failSync = false

  async sync(): Promise<void> {
    this.syncs++
    if (this.syncGate) await this.syncGate
    if (this.failSync) {
      this.failSync = false
      throw new Error('injected sync failure')
    }
  }
}

// ---- 接続 ---------------------------------------------------------------------------------------

const OPEN = 1
const CLOSED = 3

// 接続の添付。本物と同じく、構造ごと写して持つ（参照を共有しない）。
const attachments = new WeakMap<object, unknown>()

export class FakeSocket {
  readyState = OPEN
  /** `accept()` が呼ばれた回数。休眠できる受け方（`ctx.acceptWebSocket`）なら 0 のまま。 */
  accepts = 0
  /** 部屋が送ったもの。 */
  readonly sent: (string | Uint8Array)[] = []
  readonly closed: { code?: number; reason?: string }[] = []
  /** 部屋が送ったときに呼ばれる（画面の代わりが受け取る）。 */
  onSend: ((data: string | Uint8Array) => void) | null = null
  /** 部屋が閉じたときに呼ばれる。 */
  onClose: ((code?: number, reason?: string) => void) | null = null
  /**
   * 相手へ出す所。部屋が受けた接続（`acceptWebSocket`）では、Durable Object の状態が、出来事が終わるまで預かる
   * （`FakeDurableState.event`）。本物でも、部屋が同じ出来事の中で落ちると（`abort`）、まだ出ていない分は届かない。
   */
  outbound: ((deliver: () => void) => void) | null = null
  #sendError: unknown = null
  #peerClosed = false

  accept(): void {
    this.accepts++
  }
  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.#sendError != null) {
      const err = this.#sendError
      this.#sendError = null
      throw err
    }
    if (this.readyState !== OPEN) return
    const copy =
      typeof data === 'string'
        ? data
        : data instanceof ArrayBuffer
          ? new Uint8Array(data.slice(0))
          : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
    this.sent.push(copy)
    this.#out(() => this.onSend?.(copy))
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === CLOSED) return
    this.readyState = CLOSED
    this.closed.push({ code, reason })
    this.#out(() => this.#tellPeerClosed(code, reason))
  }
  /** 部屋が落ちた（`abort`）。相手には、まだ届いていない閉じ方の代わりに、1006（通信が切れた）が見える。 */
  lose(): void {
    this.readyState = CLOSED
    this.#tellPeerClosed(1006, 'aborted')
  }
  #tellPeerClosed(code?: number, reason?: string): void {
    if (this.#peerClosed) return
    this.#peerClosed = true
    this.onClose?.(code, reason)
  }
  #out(deliver: () => void): void {
    if (this.outbound) this.outbound(deliver)
    else deliver()
  }
  serializeAttachment(value: unknown): void {
    attachments.set(this, structuredClone(value))
  }
  deserializeAttachment(): unknown {
    const value = attachments.get(this)
    return value === undefined ? null : structuredClone(value)
  }
  failNextSend(err: unknown): void {
    this.#sendError = err
  }
  /** 添付の大きさ（バイト。JSON にした長さで見積もる）。本物の上限は 16,384。 */
  attachmentBytes(): number {
    return new TextEncoder().encode(JSON.stringify(attachments.get(this) ?? null)).byteLength
  }
}

class FakeWebSocketPair {
  0: FakeSocket
  1: FakeSocket
  constructor() {
    this[0] = new FakeSocket()
    this[1] = new FakeSocket()
  }
}

class FakeWebSocketRequestResponsePair {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
}

// ---- Durable Object の状態 ----------------------------------------------------------------------

/**
 * `DurableObjectState` の代わり。受けた接続と保存は、本物と同じく、部屋のインスタンスの**外**に持つ。
 * だから、同じ状態の上に、部屋をもう1つ作れる（＝ 休眠から起きた、新しいインスタンス）。
 */
export class FakeDurableState {
  readonly id: { name: string | undefined; toString(): string }
  readonly storage = new FakeStorage()
  readonly accepted: { ws: FakeSocket; tags: string[] }[] = []
  /** `waitUntil` に渡された仕事。 */
  readonly waited: Promise<unknown>[] = []
  /** `abort()` が呼ばれたときの理由。 */
  aborted: string | null = null
  #autoResponse: { request: string; response: string } | null = null

  constructor(name?: string) {
    this.id = { name, toString: () => name ?? '' }
  }

  acceptWebSocket(ws: FakeSocket, tags: string[] = []): void {
    ws.outbound = (deliver) => {
      if (this.#events > 0) this.#held.push(deliver)
      else deliver()
    }
    this.accepted.push({ ws, tags })
  }
  /** 本物と同じく、閉じた接続は返さない。 */
  getWebSockets(tag?: string): FakeSocket[] {
    return this.accepted
      .filter((s) => s.ws.readyState !== CLOSED && (tag === undefined || s.tags.includes(tag)))
      .map((s) => s.ws)
  }
  getTags(ws: FakeSocket): string[] {
    return this.accepted.find((s) => s.ws === ws)?.tags ?? []
  }
  setWebSocketAutoResponse(pair: { request: string; response: string } | null): void {
    this.#autoResponse = pair
  }
  getWebSocketAutoResponse(): { request: string; response: string } | null {
    return this.#autoResponse
  }
  /** 置くと、`blockConcurrencyWhile`（部屋の起動）がこれを待つ（起動の途中を、テストで作る）。 */
  initGate: Promise<void> | null = null
  async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
    if (this.initGate) await this.initGate
    return fn()
  }
  waitUntil(promise: Promise<unknown>): void {
    const settled = promise.catch(() => {})
    this.waited.push(settled)
    this.#waitedLog.push(settled)
  }
  /** `waitUntil` に渡された仕事の全部（`waited` と違い、テストが取り出しても残る。`event` が読む）。 */
  #waitedLog: Promise<unknown>[] = []
  /** `abort()` が呼ばれた回数。 */
  aborts = 0
  /** 最後の `abort()` の、アラームをやり直すか（既定はやり直す）。 */
  abortRetriesAlarm: boolean | null = null
  /**
   * 本物は、部屋をその場で落とす（https://developers.cloudflare.com/durable-objects/api/state/）。まだ相手へ出て
   * いない答えと WebSocket の送信・閉じる知らせは捨てられ、開いている接続は 1006 で切れる。ここでは、理由を覚え、
   * 預かっている送信を捨て、接続を切る（答えが捨てられるのは `event`）。部屋のインスタンスは作り直さない
   * （テストが `wake()` を呼ぶ）。
   */
  abort(reason?: string, options?: { retryAlarm?: boolean }): void {
    this.aborted = reason ?? ''
    this.aborts++
    this.abortRetriesAlarm = options?.retryAlarm !== false
    this.#held.length = 0
    for (const { ws } of this.accepted) ws.lose()
  }

  /** 進行中の出来事（要求・メッセージ・アラーム）の数。0 より大きい間、相手へ出す分を預かる。 */
  #events = 0
  #held: (() => void)[] = []

  /**
   * 部屋の出来事を1つ回す（要求、WebSocket のメッセージ、アラーム）。本物と同じく、相手へ出す分（答え、送信、
   * 閉じる知らせ）は出来事が終わってから出る。答えの前に、この出来事の間に待たされた仕事（`waitUntil`）を待つ（本物の出力の門は、
   * 保存が確かになるまで答えを出さない。そのまねとして、ここでは、その間の仕事を全部待つ）。**出来事の途中で `abort()` が
   * 呼ばれたら、答えは届かない**（`reply` なら例外。本物の呼ぶ側には、部屋が落ちたという例外が届く）。
   * 出来事が重なったときは、全部が終わるまで預かる（本物の出力の門も、部屋ごとに1つ）。
   */
  async event<T>(fn: () => Promise<T>, options: { reply: boolean }): Promise<T> {
    const before = this.aborts
    const mark = this.#waitedLog.length
    this.#events++
    let value: T
    try {
      value = await fn()
      if (options.reply) await Promise.all(this.#waitedLog.slice(mark))
    } finally {
      this.#events--
    }
    if (this.#events === 0) for (const deliver of this.#held.splice(0)) deliver()
    if (options.reply && this.aborts !== before) {
      throw new Error(`the Durable Object was reset before the reply was sent: ${this.aborted}`)
    }
    return value
  }
}

// ---- 取り付け -----------------------------------------------------------------------------------

/** `mock.module('cloudflare:workers', fakeCloudflareWorkers)` に渡す（partyserver が、ここから基底のクラスを読む）。 */
export function fakeCloudflareWorkers() {
  return {
    DurableObject: class {
      ctx: unknown
      env: unknown
      constructor(ctx: unknown, env: unknown) {
        this.ctx = ctx
        this.env = env
      }
    },
    env: {},
  }
}

/**
 * workerd にしか無い大域の名前を置く。**足すだけで、あるものは置き換えない**（何度呼んでも同じ）。
 *   - `WebSocketPair`、`WebSocketRequestResponsePair`
 *   - `WebSocket.READY_STATE_*`（partyserver が、開いている接続を選ぶのに読む）
 *   - `WebSocket.prototype.serializeAttachment`・`deserializeAttachment`（partyserver が、接続の添付を読むのに呼ぶ）
 */
export function installWorkerGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>
  g.WebSocketPair ??= FakeWebSocketPair
  g.WebSocketRequestResponsePair ??= FakeWebSocketRequestResponsePair
  const ws = WebSocket as unknown as Record<string, unknown>
  ws.READY_STATE_CONNECTING ??= 0
  ws.READY_STATE_OPEN ??= OPEN
  ws.READY_STATE_CLOSING ??= 2
  ws.READY_STATE_CLOSED ??= CLOSED
  const proto = WebSocket.prototype as unknown as Record<string, unknown>
  proto.serializeAttachment ??= function (this: object, value: unknown) {
    attachments.set(this, structuredClone(value))
  }
  proto.deserializeAttachment ??= function (this: object) {
    const value = attachments.get(this)
    return value === undefined ? null : structuredClone(value)
  }
}

/**
 * 状態コード 101 の `Response` を作れるようにして、`fn` を回す（終わったら、元に戻す）。
 * bun は、仕様どおり 200〜599 しか作らせない。workerd は、WebSocket つきの 101 を作れる（partyserver が、
 * 接続を受けた答えとして作る）。大域の `Response` を差し替えるのは、部屋の入口を呼ぶ間だけにする。
 */
export async function withUpgradeResponse<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { Response: typeof Response }
  const Real = g.Response
  class UpgradeResponse extends Real {
    // 差し替えている間も、本物の `Response` は `instanceof Response` のまま。
    static [Symbol.hasInstance](value: unknown): boolean {
      return Function.prototype[Symbol.hasInstance].call(Real, value)
    }
    constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
      if (init?.status === 101) {
        super(null, { ...init, status: 200 })
        Object.defineProperty(this, 'status', { value: 101 })
        Object.defineProperty(this, 'webSocket', { value: init.webSocket ?? null })
      } else {
        super(body, init)
      }
    }
  }
  g.Response = UpgradeResponse
  try {
    return await fn()
  } finally {
    g.Response = Real
  }
}
