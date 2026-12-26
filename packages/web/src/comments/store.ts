// コメントの一覧の置き場（T2a-8）。右の欄（CommentsPanel）と、本文の印（doc/comment-marks.tsx）が、同じ一覧を使う。
//
// - 文書・ボードごとに1つ（同じ fetch を使う間）。使う画面が無くなったら止めて捨てる。
// - **その場の配信**: 部屋が「コメントが変わった」の合図（`{ type: 'comments' }`。中身なし）を、コメントを読める人の
//   接続にだけ送る（受け取る人ごとに権限を聞き直す。api の room.ts）。画面は合図を受けたら、一覧の経路で読み直す
//   （ここでも権限を確かめる）。つなぎ直した直後と、タブが見えるようになったときも読み直す。合図が欠けたときの
//   備えに、見えている間は 60 秒ごとに読み直す（段1の 10 秒ごとの読み直しを替えた）。
// - 権限が無くなった答え（401・403・404）を受けたら、一覧を捨てる（`denied`）。
// - 選んだ文字へのコメントの下書き（`draft`）、選んでいるスレッド（`active`）、本文に印が残っているスレッド（`live`）
//   と、欄を開く・本文の印を見せる頼みも、ここで受け渡す。
import type { BoardCommentAnchor } from '@app/board'
import type { CommentAnchor } from '@app/editor'
import { isRoomOpen, settleRoom } from '@/lib/room-settle'

export interface CommentItem {
  id: string
  authorId: string
  author: string | null
  /** 書いた人が退会して消し終えた（TK-5）。古い答えには無い。 */
  authorDeleted?: boolean
  authorKind: 'person' | 'agent'
  body: string | null
  deleted: boolean
  createdAt: number
  editedAt: number | null
  /** エージェントのコメントの、頼んだ人（T2a-9）。人のコメントでは null。古い答えには無い。 */
  requestedBy?: string | null
  requestedByName?: string | null
  /** エージェントの名前（サーバーが、見る人の決まりで絞ったもの。無ければ null）。 */
  agentName?: string | null
}

/** 「エージェントに送る」の状態（T2a-9）。 */
export interface SentToAgentItem {
  at: number
  /** 送った人の `users.id`。 */
  by: string
  byName: string | null
}

export interface CommentThreadItem {
  id: string
  /** 位置（ほかの人が送った値。画面は `isCommentAnchor` で形を確かめてから使う）。null は全体へのコメント。 */
  anchor: unknown
  tabId: string | null
  blockId: string | null
  /** 付けたときの文の写し。 */
  quote?: string | null
  status: 'open' | 'resolved'
  /** 人が「エージェントに送る」をしたか（T2a-9）。古い答えには無い。 */
  sentToAgent?: SentToAgentItem | null
  comments: CommentItem[]
}

export type Mutation = (path: string, method: 'POST' | 'PATCH' | 'DELETE', data?: object) => Promise<boolean>

/**
 * 書き込みの失敗。`rejected` は、サーバーが中身を断った（422・413。本文が長すぎる、絵文字が多すぎる など）。
 * `code` は API の `error`、`message` は API の `message`（英語。知らない `code` のときだけ画面に添える）。
 */
export type WriteProblem = { kind: 'failed' } | { kind: 'rejected'; code: string; message: string | null }

export type PanelState =
  | { status: 'loading' | 'load-error' | 'denied' }
  | {
      status: 'ready'
      threads: CommentThreadItem[]
      /** メンションの名前（T2b-7）: 今コメントを見られる人だけ。ここに無い人は「見られない人」と出す。 */
      people: ReadonlyMap<string, string | null>
    }

/**
 * 選んだ文字へのコメントの下書き（浮く帯の「コメント」から）。ボード（T3b-1）では、要素か、キャンバスの点
 * （`@app/board` の形）。写しは、要素の文字（無ければ空）。
 */
export interface CommentDraft {
  anchor: CommentAnchor | BoardCommentAnchor
  quote: string
  blockId: string | null
  tabId: string | null
}

export interface CommentsSnapshot {
  state: PanelState
  /** 一覧は出ているが、いちばん新しい読み直しに失敗した（「最新でないかも」の印）。 */
  stale: boolean
  busy: boolean
  writeError: WriteProblem | null
  draft: CommentDraft | null
  active: string | null
  /**
   * 本文に印が残っているスレッド。null は、本文がまだ答えていない（読み込み中）。ボード（T3b-1）では、ピンを出せる
   * スレッド（要素が今ある、または点）。
   */
  live: ReadonlySet<string> | null
}

/** 見えている間の、備えの読み直しの間（ミリ秒）。合図が届いていれば、これを待たない。 */
export const SAFETY_POLL_MS = 60_000
/** 合図が続けて来たときに、まとめて1回読む間（ミリ秒）。 */
export const NUDGE_DEBOUNCE_MS = 120
/**
 * 使う画面が全部いなくなってから、置き場を捨てるまでの間（ミリ秒）。すぐ捨てないのは、同じ文書を開き直したときと、
 * 外枠が置き場を作ってから聞き手を付けるまでの間に捨てないため（波2の小さな直し。T2a-8 のレビューの気づき2）。
 */
export const STORE_RELEASE_MS = 30_000
let releaseMs = STORE_RELEASE_MS
/** テストだけ: 捨てるまでの間を変える。 */
export function setStoreReleaseMsForTests(ms: number = STORE_RELEASE_MS): void {
  releaseMs = ms
}

const isDenied = (status: number) => status === 401 || status === 403 || status === 404
const isRejected = (status: number) => status === 422 || status === 413

async function readRejection(response: Response): Promise<WriteProblem> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // 形の無い答えでも、断られたことは伝える。
  }
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  return {
    kind: 'rejected',
    code: typeof fields.error === 'string' ? fields.error : 'unknown',
    message: typeof fields.message === 'string' ? fields.message.slice(0, 300) : null,
  }
}

export class CommentStore {
  readonly listPath: string
  #snapshot: CommentsSnapshot = {
    state: { status: 'loading' },
    stale: false,
    busy: false,
    writeError: null,
    draft: null,
    active: null,
    live: null,
  }
  #listeners = new Set<() => void>()
  #panelListeners = new Set<() => void>()
  #revealListeners = new Set<(id: string) => void>()
  #read: AbortController | null = null
  #write: AbortController | null = null
  #timer: ReturnType<typeof setInterval> | null = null
  #nudgeTimer: ReturnType<typeof setTimeout> | null = null
  /** 書いている間に合図が来た（書き終えたら読み直す）。 */
  #pending = false
  #idleTimer: ReturnType<typeof setTimeout> | null = null
  /** 使う画面が全部いなくなって、しばらくたった（置き場の一覧が、これを受けて捨てる）。 */
  onIdle: (() => void) | null = null
  #onVisible = () => {
    if (document.visibilityState === 'visible') this.nudge()
  }

  /** 呼ぶ fetch（ブラウザーの fetch は、ほかのものの関数として呼ぶと断られる。必ず素の関数として呼ぶ）。 */
  readonly #fetch: typeof fetch

  constructor(
    readonly artifactId: string,
    fetcher: typeof fetch,
  ) {
    this.#fetch = ((input: RequestInfo | URL, init?: RequestInit) => fetcher(input, init)) as typeof fetch
    this.listPath = `/api/artifacts/${encodeURIComponent(artifactId)}/threads`
  }

  // ---- React（useSyncExternalStore）から ----

  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn)
    this.#busyUse()
    if (this.#listeners.size === 1) this.#start()
    return () => {
      this.#listeners.delete(fn)
      if (this.#listeners.size === 0) this.#stop()
      this.checkIdle()
    }
  }

  /** 使う画面（一覧を見る部品、欄を開く頼み・本文で見せる頼みの聞き手）がいるか。 */
  get inUse(): boolean {
    return this.#listeners.size + this.#panelListeners.size + this.#revealListeners.size > 0
  }

  #busyUse() {
    if (this.#idleTimer !== null) clearTimeout(this.#idleTimer)
    this.#idleTimer = null
  }

  /** だれも使っていなければ、しばらく後に `onIdle` を呼ぶ（その間に使い始めたら呼ばない）。 */
  checkIdle(): void {
    if (this.inUse || this.#idleTimer !== null) return
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = null
      if (!this.inUse && this.#write === null) this.onIdle?.()
      else if (!this.inUse) this.checkIdle()
    }, releaseMs)
  }

  getSnapshot = (): CommentsSnapshot => this.#snapshot

  #set(patch: Partial<CommentsSnapshot>) {
    this.#snapshot = { ...this.#snapshot, ...patch }
    for (const fn of [...this.#listeners]) fn()
  }

  #start() {
    // 前に使ったときに権限が無かった（`denied`）なら、読み直すまでは「読み込み中」に戻す（開いた欄がすぐ閉じないため）。
    if (this.#snapshot.state.status !== 'ready') this.#set({ state: { status: 'loading' }, stale: false })
    void this.refresh()
    this.#timer = setInterval(() => {
      if (document.visibilityState === 'visible' && this.#write === null) void this.refresh()
    }, SAFETY_POLL_MS)
    document.addEventListener('visibilitychange', this.#onVisible)
  }

  #stop() {
    if (this.#timer !== null) clearInterval(this.#timer)
    if (this.#nudgeTimer !== null) clearTimeout(this.#nudgeTimer)
    this.#timer = null
    this.#nudgeTimer = null
    document.removeEventListener('visibilitychange', this.#onVisible)
    this.#read?.abort()
    this.#write?.abort()
    this.#write = null
  }

  // ---- 読む ----

  refresh = async (): Promise<void> => {
    this.#read?.abort()
    const request = new AbortController()
    this.#read = request
    try {
      const response = await this.#fetch(this.listPath, { signal: request.signal, cache: 'no-store' })
      if (request.signal.aborted) return
      if (isDenied(response.status)) {
        // 権限が無くなった: 出ていた一覧も、下書きも、印も捨てる。
        this.#set({ state: { status: 'denied' }, draft: null, active: null, stale: false })
        return
      }
      if (!response.ok) throw new Error('Comment list failed')
      const { threads, people } = (await response.json()) as {
        threads: CommentThreadItem[]
        people?: { id: string; name: string | null }[]
      }
      const names = new Map((Array.isArray(people) ? people : []).map((p) => [p.id, p.name ?? null] as const))
      if (!request.signal.aborted) this.#set({ stale: false, state: { status: 'ready', threads, people: names } })
    } catch {
      if (!request.signal.aborted) {
        const prev = this.#snapshot.state
        this.#set({
          stale: true,
          state: prev.status === 'ready' || prev.status === 'denied' ? prev : { status: 'load-error' },
        })
      }
    }
  }

  /** 部屋の合図・つなぎ直し・タブが見えた: 少し待ってから1回読む（書いている間なら、書き終えてから）。 */
  nudge = (): void => {
    if (this.#listeners.size === 0) return
    if (this.#write !== null) {
      this.#pending = true
      return
    }
    if (this.#nudgeTimer !== null) clearTimeout(this.#nudgeTimer)
    this.#nudgeTimer = setTimeout(() => {
      this.#nudgeTimer = null
      void this.refresh()
    }, NUDGE_DEBOUNCE_MS)
  }

  // ---- 書く ----

  mutate: Mutation = async (path, method, data) => {
    if (this.#write !== null) return false
    const request = new AbortController()
    this.#write = request
    this.#pending = false
    this.#set({ busy: true, writeError: null })
    this.#read?.abort()
    try {
      // TY-1 の S4: コメントは本文の位置と写し（quote）を持ち、エージェントに送るときは本文を読む。送り切って、部屋が受け取る
      // のを待ってから（上限 3 秒）。
      // 部屋が開いていなければ、待たずにそのまま頼む（間に1回ぶんの待ちも入れない）。
      if (isRoomOpen(this.artifactId)) {
        await settleRoom(this.artifactId)
        if (request.signal.aborted) return false
      }
      const response = await this.#fetch(path, {
        method,
        signal: request.signal,
        headers: data === undefined ? undefined : { 'content-type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data),
      })
      if (request.signal.aborted) return false
      if (isDenied(response.status)) await this.refresh()
      if (isRejected(response.status)) {
        const problem = await readRejection(response)
        if (!request.signal.aborted) this.#set({ writeError: problem })
        return false
      }
      if (!response.ok) throw new Error('Comment update failed')
      await this.refresh()
      return !request.signal.aborted
    } catch {
      if (!request.signal.aborted) this.#set({ writeError: { kind: 'failed' } })
      return false
    } finally {
      if (this.#write === request) {
        this.#write = null
        this.#set({ busy: false })
        if (this.#pending) {
          this.#pending = false
          this.nudge()
        }
      }
    }
  }

  // ---- 本文と欄の受け渡し ----

  /** 選んだ文字へのコメントを書き始める（欄を開く）。 */
  startDraft(draft: CommentDraft): void {
    this.#set({ draft, active: null })
    this.requestPanel()
  }

  clearDraft(): void {
    if (this.#snapshot.draft !== null) this.#set({ draft: null })
  }

  /** 本文の印を押した: そのスレッドを選んで、欄を開く。 */
  openThread(id: string): void {
    this.#set({ active: id })
    this.requestPanel()
  }

  setActive(id: string | null): void {
    if (this.#snapshot.active !== id) this.#set({ active: id })
  }

  /** 本文が、印の残っているスレッドを知らせる（null は「本文が無い・まだ答えられない」）。 */
  setLive(live: ReadonlySet<string> | null): void {
    const prev = this.#snapshot.live
    if (prev === live) return
    if (prev && live && prev.size === live.size && [...live].every((id) => prev.has(id))) return
    this.#set({ live })
  }

  /** 欄の「本文で見る」: 本文に、その印の文字を選んで見せるよう頼む。本文が無ければ false。 */
  reveal(id: string): boolean {
    this.setActive(id)
    if (this.#revealListeners.size === 0) return false
    for (const fn of [...this.#revealListeners]) fn(id)
    return true
  }

  onReveal(fn: (id: string) => void): () => void {
    this.#revealListeners.add(fn)
    this.#busyUse()
    return () => {
      this.#revealListeners.delete(fn)
      this.checkIdle()
    }
  }

  requestPanel(): void {
    for (const fn of [...this.#panelListeners]) fn()
  }

  onPanelRequest(fn: () => void): () => void {
    this.#panelListeners.add(fn)
    this.#busyUse()
    return () => {
      this.#panelListeners.delete(fn)
      this.checkIdle()
    }
  }
}

// ---- 文書・ボードと、見る人ごとに1つ ----

const registry = new WeakMap<typeof fetch, Map<string, CommentStore>>()

/** テストだけ: その fetch の置き場の数。 */
export function storeCountForTests(fetcher: typeof fetch = fetch): number {
  return registry.get(fetcher)?.size ?? 0
}
const keyOf = (artifactId: string, viewerId: string) => `${artifactId}\u0000${viewerId}`

/**
 * その文書・ボードの、その人の置き場（無ければ作る）。同じ fetch を使う画面どうし（欄と本文）で、同じものを返す。
 * 一覧を見る部品が無くなると、読み直しを止める。欄を開く頼みの聞き手も含めて、使う画面が全部いなくなってから
 * `STORE_RELEASE_MS` たつと、置き場を捨てる（多くの文書を開いても、一覧がメモリーに残り続けない）。
 */
export function commentStore(artifactId: string, viewerId: string, fetcher: typeof fetch = fetch): CommentStore {
  let byKey = registry.get(fetcher)
  if (!byKey) {
    byKey = new Map()
    registry.set(fetcher, byKey)
  }
  const key = keyOf(artifactId, viewerId)
  let store = byKey.get(key)
  if (!store) {
    const made = new CommentStore(artifactId, fetcher)
    const map = byKey
    made.onIdle = () => {
      if (map.get(key) === made) map.delete(key)
    }
    byKey.set(key, made)
    store = made
  }
  // 作っただけで、だれも使わなかったとき（下書きを渡しただけ など）も、しばらく後に捨てる。
  store.checkIdle()
  return store
}

/** 部屋の合図（`{ type: 'comments' }`）とつなぎ直しを、その文書・ボードの置き場に渡す（使っていなければ何もしない）。 */
export function signalComments(artifactId: string, fetcher: typeof fetch = fetch): void {
  for (const [key, store] of registry.get(fetcher) ?? []) {
    if (key.startsWith(`${artifactId}\u0000`)) store.nudge()
  }
}
