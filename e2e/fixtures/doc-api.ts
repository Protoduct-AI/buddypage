import { type BrowserContext, expect, type Page, type Route, type WebSocketRoute } from '@playwright/test'
import { storageKey } from '../../packages/shared/src/product'
import { createRoomRelay, type RelayOptions, type RoomRelay } from '../../packages/web/src/doc/room-relay'

// 空の文書・空のボードのブラウザーのテスト（T1-9）用の、手元だけの API と部屋。
// 手元の wrangler dev にはログインが無く、本物の /api と部屋は門で断られるので、/api（自分、開いているもの、
// 共有の一覧、接続券）と、部屋の WebSocket だけをここで答える。部屋は、テストの中の1つの「部屋の代わり」
// （packages/web/src/doc/room-relay.ts）に、2人ぶんのブラウザーをつなぐ。画面そのもの（/d/…、/b/… の HTML と束）は、
// 本物の wrangler dev が、本物の安全のヘッダー（CSP など）つきで配る。中身は架空の例。

export interface Person {
  id: string
  name: string
}

export const OWNER: Person = { id: 'u-ume', name: 'うめ' }
export const HARUKA: Person = { id: 'u-haruka', name: 'はるか' }
export const MIO: Person = { id: 'u-mio', name: 'みお' }

type Role = 'owner' | 'editor' | 'commenter' | 'viewer'

export interface SharedArtifact {
  relay: RoomRelay
  artifact: {
    id: string
    orgId: string
    kind: 'doc' | 'board'
    title: string
    folderId: null
    owner: { id: string; name: string; avatarUrl: null }
    starred: boolean
    metaRev: number
    currentVersion: number
    url: string
    createdAt: string
    updatedAt: string
  }
  members: { person: Person; role: Exclude<Role, 'owner'> }[]
  /** 接続券の答えを一時的に変える（401 などを試す）。null なら、ふつうに出す。 */
  ticketStatus: Map<string, number>
  /** 今つながっている部屋の WebSocket（テストが切る: つなぎ直しの試し）。 */
  sockets: Set<WebSocketRoute>
  /** コメントの API の代わり（T2a-8。e2e/doc-comments）。書けたら、本体と同じく部屋に合図を送る。 */
  comments: CommentServer
}

/** コメントの API の代わり（本物の決まりは packages/api の routes/comments.ts とそのテスト）。 */
export interface FakeThread {
  id: string
  anchor: unknown
  tabId: string | null
  blockId: string | null
  quote: string | null
  status: 'open' | 'resolved'
  comments: {
    id: string
    authorId: string
    author: string | null
    authorKind: 'person'
    body: string | null
    deleted: boolean
    createdAt: number
    editedAt: null
    reactions: []
  }[]
}
export interface CommentServer {
  threads: FakeThread[]
  /** 一覧を読んだ人（読めない人が読みに来ていないかを見る）。 */
  reads: string[]
  /** 部屋に送った合図の数。 */
  signals: number
}

/** 部屋の WebSocket を全部切る（画面は、手元の編集を持ったまま、つなぎ直す）。 */
export async function dropRoomConnections(shared: SharedArtifact, code = 1006) {
  for (const socket of [...shared.sockets]) {
    shared.sockets.delete(socket)
    await socket.close({ code: code === 1006 ? 4000 : code, reason: 'test' }).catch(() => {})
  }
}

export function sharedArtifact(
  kind: 'doc' | 'board',
  members: SharedArtifact['members'],
  relay: RelayOptions = {},
): SharedArtifact {
  const id = kind === 'doc' ? 'd-empty' : 'b-empty'
  const now = new Date().toISOString()
  return {
    relay: createRoomRelay(kind, relay),
    artifact: {
      id,
      orgId: 'org',
      kind,
      title: '',
      folderId: null,
      owner: { id: OWNER.id, name: OWNER.name, avatarUrl: null },
      starred: false,
      metaRev: 1,
      currentVersion: 1,
      url: `http://127.0.0.1:8797/${kind === 'doc' ? 'd' : 'b'}/${id}`,
      createdAt: now,
      updatedAt: now,
    },
    members,
    ticketStatus: new Map(),
    sockets: new Set(),
    comments: { threads: [], reads: [], signals: 0 },
  }
}

/** コメントの経路の代わり。閲覧の人は 404。書けたら部屋に合図（本物の routes/comments.ts と同じ順）。 */
async function answerComments(
  route: Route,
  shared: SharedArtifact,
  person: Person,
  role: Role,
  path: string,
  method: string,
): Promise<boolean> {
  const a = shared.artifact
  const store = shared.comments
  const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
  const isList = path === `/api/artifacts/${a.id}/threads`
  const threadMatch = /^\/api\/threads\/([^/]+)(\/replies|\/comments\/([^/]+))?$/.exec(path)
  if (!isList && !threadMatch) return false
  if (role === 'viewer') {
    await json({ error: 'not_found', message: '', fix: '' }, 404)
    return true
  }
  const body = JSON.parse(route.request().postData() ?? '{}')
  const now = Date.now()
  const note = (text: string) => ({
    id: `c${store.threads.length}-${now}-${Math.random().toString(36).slice(2, 6)}`,
    authorId: person.id,
    author: person.name,
    authorKind: 'person' as const,
    body: text,
    deleted: false,
    createdAt: now,
    editedAt: null,
    reactions: [] as [],
  })
  const signal = () => {
    store.signals++
    shared.relay.comments()
  }
  if (isList && method === 'GET') {
    store.reads.push(person.id)
    await json({ threads: store.threads, eventSeq: null })
    return true
  }
  if (isList && method === 'POST') {
    const first = note(String(body.body))
    const thread: FakeThread = {
      id: `t${store.threads.length + 1}`,
      anchor: body.anchor ?? null,
      tabId: body.tabId ?? null,
      blockId: body.blockId ?? null,
      quote: body.quote ?? null,
      status: 'open',
      comments: [first],
    }
    store.threads = [...store.threads, thread]
    await json({ threadId: thread.id, openingCommentId: first.id, thread }, 201)
    signal()
    return true
  }
  const thread = store.threads.find((t) => t.id === threadMatch?.[1])
  if (!thread) {
    await json({ error: 'not_found', message: '', fix: '' }, 404)
    return true
  }
  if (threadMatch?.[2] === '/replies' && method === 'POST') {
    thread.comments = [...thread.comments, note(String(body.body))]
    await json({ ok: true }, 201)
    signal()
    return true
  }
  if (!threadMatch?.[2] && method === 'PATCH') {
    thread.status = body.status
    await json({ ok: true })
    signal()
    return true
  }
  const commentId = threadMatch?.[3]
  const comment = thread.comments.find((c) => c.id === commentId)
  if (comment && method === 'DELETE') {
    const mine = comment.authorId === person.id
    if (!mine && role !== 'owner') {
      await json({ error: 'not_author', message: '', fix: '' }, 403)
      return true
    }
    thread.comments = thread.comments.filter((c) => c !== comment)
    if (thread.comments.length === 0) store.threads = store.threads.filter((t) => t !== thread)
    await json({ ok: true, removed: 'comment', ...(mine ? {} : { byOwner: true }) })
    signal()
    return true
  }
  await json({ error: 'not_found', message: '', fix: '' }, 404)
  return true
}

/** 1人ぶんのブラウザーのページに、その人として API と部屋をつなぐ。 */
export async function openAs(page: Page, shared: SharedArtifact, person: Person) {
  const role: Role =
    person.id === OWNER.id ? 'owner' : (shared.members.find((m) => m.person.id === person.id)?.role ?? 'viewer')
  const a = shared.artifact
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })
  let tickets = 0

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    // 画面が描く前に読む設定（ログインの提供元。web/src/lib/login.ts）は、本物の Worker に聞く（直し H）。
    if (url.pathname === '/api/config') return route.continue()
    // 開いた印（左のメニューの「最近使ったもの」）。本物は 204（routes/artifacts.ts）。
    if (route.request().method() === 'PUT' && /^\/api\/artifacts\/[^/]+\/opened$/.test(url.pathname)) {
      return route.fulfill({ status: 204 })
    }
    const method = request.method()
    const path = url.pathname
    // 画面の言語をメールの言語として伝える（TI-5。web/src/lib/mail-locale.ts）。受けるだけ。
    if (path === '/api/notifications/mail' && route.request().method() === 'PUT') return json(route, { ok: true })
    if (path === '/api/me') {
      return json(route, {
        user: { id: person.id, name: person.name, email: `${person.id}@example.com`, avatarUrl: null },
        memberships: [],
      })
    }
    if (path === `/api/artifacts/${a.id}`) {
      if (method === 'PATCH') {
        if (role !== 'owner') return json(route, { error: 'forbidden', message: 'forbidden', fix: '' }, 403)
        const body = JSON.parse(request.postData() ?? '{}')
        if (body.metaRev !== a.metaRev) return json(route, { error: 'meta_rev_conflict', message: '', fix: '' }, 409)
        a.title = body.title
        a.metaRev += 1
        // 本体は、題を変えたら部屋に知らせ、部屋が全員に配る。
        shared.relay.title(a.title, a.metaRev)
      }
      return json(route, { ...a, role, ...(role === 'owner' ? { sharing: 'private' } : {}) })
    }
    if (await answerComments(route, shared, person, role, path, method)) return
    // 編集できる人は、エージェントの質問のカードの一覧も読む（T2a-10）。質問を出す試しは fixtures/questions-api.ts。
    if (path === `/api/artifacts/${a.id}/questions` && method === 'GET') {
      if (role === 'owner' || role === 'editor') return json(route, { questions: [] })
      return json(route, { error: 'not_found', message: '', fix: '' }, 404)
    }
    if (path === `/api/artifacts/${a.id}/shares`) {
      if (role !== 'owner') return json(route, { error: 'not_found', message: '', fix: '' }, 404)
      return json(route, {
        artifactId: a.id,
        metaRev: a.metaRev,
        externalSharingEnabled: true,
        items: shared.members.map((m) => ({
          id: `s-${m.person.id}`,
          subject: { type: 'user', userId: m.person.id, name: m.person.name, guest: false, removed: false },
          role: m.role,
          version: 'latest',
          expiresAt: null,
          state: 'active',
          createdAt: a.createdAt,
          updatedAt: a.createdAt,
        })),
      })
    }
    if (path === `/api/artifacts/${a.id}/room-ticket` && method === 'POST') {
      const status = shared.ticketStatus.get(person.id)
      if (status) return json(route, { error: 'refused', message: 'refused', fix: '' }, status)
      return json(route, { ticket: `${person.id}-ticket-${++tickets}`, role, rulesVersion: 1 })
    }
    return json(route, { error: 'not_found', message: 'not found', fix: '' }, 404)
  })

  await page.routeWebSocket(`**/api/artifacts/${a.id}/room?*`, (socket) => {
    shared.sockets.add(socket)
    const link = shared.relay.attach({ userId: person.id, role, name: person.name }, (data) =>
      socket.send(typeof data === 'string' ? data : Buffer.from(data)),
    )
    socket.onMessage((message) => link.receive(typeof message === 'string' ? message : new Uint8Array(message)))
    socket.onClose(() => {
      shared.sockets.delete(socket)
      link.close()
    })
  })
  return { role }
}

/** コンソールのエラーと、画面の中の例外を集める。 */
export function watchErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(msg.text())
  })
  page.on('pageerror', (err) => problems.push(String(err)))
  return problems
}

/**
 * ほかの画面のブラウザーのテスト（一覧・外枠）で、文書・ボードを開いたときの部屋の代わり。
 * どの文書の接続券にも答え、文書ごとに1つの部屋の代わりにつなぐ（無いと、券の発行が 404 になり、
 * 文書の画面が「この文書は、もう開けません」に進む）。券の要求は、その画面のテストの記録（store.calls）に入らない。
 */
export async function answerRooms(page: Page, member: { userId: string; role: Role; name?: string | null }) {
  const relays = new Map<string, RoomRelay>()
  const relayOf = (id: string) => {
    let relay = relays.get(id)
    if (!relay) {
      relay = createRoomRelay(id.startsWith('b') ? 'board' : 'doc')
      relays.set(id, relay)
    }
    return relay
  }
  let tickets = 0
  await page.route('**/api/artifacts/*/room-ticket', (route) =>
    route.fulfill({ json: { ticket: `${member.userId}-ticket-${++tickets}`, role: member.role, rulesVersion: 1 } }),
  )
  await page.routeWebSocket('**/api/artifacts/*/room?*', (socket) => {
    const id = decodeURIComponent(new URL(socket.url()).pathname.split('/')[3] ?? '')
    const link = relayOf(id).attach(member, (data) => socket.send(typeof data === 'string' ? data : Buffer.from(data)))
    socket.onMessage((message) => link.receive(typeof message === 'string' ? message : new Uint8Array(message)))
    socket.onClose(() => link.close())
  })
  return relays
}

/** エディターの本文の文字（相手のカーソルの名前の札は除く。段落は改行でつなぐ）。 */
export function editorText(page: Page): Promise<string> {
  return page.getByRole('textbox', { name: '本文' }).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    for (const c of copy.querySelectorAll('.doc-caret')) c.remove()
    const blocks = Array.from(copy.children)
    return blocks.length > 0 ? blocks.map((b) => b.textContent ?? '').join('\n') : (copy.textContent ?? '')
  })
}

/**
 * 文書の書式の帯（上）は既定で閉じる（2026-12-06。web/src/lib/format-bar.ts）。帯の中のボタンを試す画面は、
 * 開いた形から始める（この端末で開いたことにする）。既定で閉じることと開け閉めは e2e/doc-format-bar.spec.ts。
 */
export async function keepFormatBarOpen(target: BrowserContext | Page) {
  await target.addInitScript((key) => {
    try {
      localStorage.setItem(key, 'open')
    } catch {
      /* 保存が使えない画面（about:blank など）では何もしない */
    }
  }, storageKey('format-bar'))
}

/** 上の帯の「書式の道具」のボタンで、閉じた書式の帯を開く（人の操作と同じ）。 */
export async function openFormatBar(page: Page) {
  const button = page.getByRole('button', { name: '書式の道具' })
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  await expect(page.getByRole('toolbar', { name: '文書の道具' })).toBeVisible()
}
