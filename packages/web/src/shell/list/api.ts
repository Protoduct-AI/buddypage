// 一覧・ごみ箱・左のメニューが使う API（T1-5a の経路。packages/api/API.md）。
// 形は API の答えのうち、画面が使う所だけを書く。本当の判定は、いつもサーバー（ここで権限を決めない）。
import type { ArtifactKind, ArtifactRole } from '@app/shared'
import { limitText } from '@/lib/limit-text'
import { type MessageKey, t } from '@/i18n'
import { ApiError, api } from '@/lib/api'
import { artifactPathFor } from '@/lib/kinds'
import { settleRoom } from '@/lib/room-settle'
import { memoGuard } from '@/lib/memo'
import { webSlidesHtmlOnly } from '@/slides/web-rules'

/** 一覧の絞り込み（ホームのタブ）。`starred` はスター（SPEC_projects T1。前の名前はピン）。 */
export type ListFilter = 'all' | 'mine' | 'shared' | 'starred'
/** `starred` はスターのタブだけ（スターを付けた順。口は、並びを言わなければこの順にする）。 */
export type ListSort = 'updated' | 'created' | 'title' | 'starred'
export type KindFilter = 'all' | ArtifactKind

export interface ArtifactItem {
  id: string
  orgId: string
  kind: ArtifactKind | 'page'
  title: string
  folderId: string | null
  role: ArtifactRole
  owner: { id: string; name: string | null; avatarUrl: string | null }
  /** 自分がスターを付けたか（SPEC_projects T1。前の名前は `pinned`。API は次の版まで両方を返す）。 */
  starred: boolean
  /** 自分が最後に開いた時刻（`filter: 'recent'` の一覧だけ）。 */
  openedAt?: string
  metaRev: number
  /** 見られる人（持ち主にだけ API が返す。4値。`shared` は指名した人）。 */
  sharing?: 'private' | 'shared' | 'org' | 'link'
  copiedFrom?: { artifactId: string | null; version: number | null }
  url: string
  createdAt: string
  updatedAt: string
  /**
   * 最後に直した人（T2a-11）。エージェントのとき、`userId`・`name`・`avatarUrl` は頼んだ人、`agentName` はエージェントの
   * 名前。記録の無いもの（前からある文書）は null か無し（画面は持ち主を出す）。
   */
  lastEditedBy?: LastEditor | null
  lastEditedAt?: string | null
  /**
   * 入っているプロジェクト（SPEC_projects 6章。T3c）。直下のもの・置き場を見せない人には null。古いサーバーには無い。
   * 置き場（`folderId`）が分かっても、フォルダの一覧に無い（見えない）ことがある。画面は、一覧にある置き場だけを名前で出す。
   */
  project?: { id: string; name: string; shared: boolean } | null
}

export interface LastEditor {
  kind: 'person' | 'agent'
  userId: string
  name: string | null
  avatarUrl: string | null
  agentName?: string | null
}

export interface Page<T> {
  items: T[]
  nextCursor: string | null
}

/** 一覧の答えに付く、ページに出てくる組織（TK-1b。ほかの組織のものに名前を添える）。古いサーバーには無い。 */
export interface ListedOrg {
  id: string
  name: string
  kind: 'instance' | 'personal' | 'team'
}

export type ListPage = Page<ArtifactItem> & { orgs?: ListedOrg[] }

export interface Folder {
  id: string
  orgId: string
  name: string
  parentId: string | null
  /** いちばん上の先祖（プロジェクト）の ID。いちばん上なら自分。古いサーバーには無い。 */
  projectId?: string | null
  /** いちばん上の行（プロジェクト）にだけ付く（SPEC_projects 6章）。 */
  project?: ProjectSummary
  /** ゲストとして入っている、ほかの組織のプロジェクト（`guestOrgs` を頼んだときだけ。T4b）。 */
  org?: { id: string; name: string }
}

/** プロジェクトの形（`off` 整理だけ、`on` メンバーと使う、`paused` 共有が止まっている）。 */
export interface ProjectSummary {
  state: 'off' | 'on' | 'paused'
  role: string | null
  description: string | null
  memberCount: number
  hasGuests: boolean
  /** 管理の人が居ない（自分が決められる）。メンバーでない組織の管理者には、この行だけが届く（T4b）。 */
  needsManager: boolean
}

export interface TrashItem {
  id: string
  orgId: string
  kind: ArtifactKind | 'page'
  title: string
  deletedAt: string
  purgeAt: string
}

export interface Me {
  user: { id: string; name: string | null; email: string | null; avatarUrl: string | null }
  /** その人だけの画面の設定（lib/preferences.ts が読む）。 */
  preferences?: unknown
  /** 既定の組織でページを作れるか（TC-3 の設定。TP-4。古いサーバーには無い）。 */
  pagesEnabled?: boolean
}

export interface ListQuery {
  /** `recent` は自分が最近開いたもの（左のメニューの「最近使ったもの」。新しく開いた順）。 */
  filter: ListFilter | 'recent'
  sort?: ListSort
  kind?: KindFilter
  q?: string
  folderId?: string | null
  /** プロジェクトの全部の段（T3c。共有の確かめで数を出すときだけ）。 */
  projectId?: string | null
  cursor?: string | null
  limit?: number
  /** 今の組織（TK-1b）。画面は、組織が決まっていれば必ず送る（送らないと全部の組織が混ざる）。 */
  orgId?: string | null
  /** ゲストとしてだけ居る組織のものも足す（「共有されたもの」とスター。F6 の 3）。 */
  guestOrgs?: boolean
}

/** 一覧の問い合わせの文字（同じ条件なら同じ文字。読み直しの判定にも使う）。 */
export function listSearch(query: ListQuery): string {
  const params = new URLSearchParams()
  params.set('filter', query.filter)
  // スターの一覧は、並びを言わないと口が「スターを付けた順」にする。ほかの並びを選んだときは、「更新順」も送る。
  if (query.sort && query.sort !== 'starred' && (query.sort !== 'updated' || query.filter === 'starred')) {
    params.set('sort', query.sort)
  }
  if (query.kind && query.kind !== 'all') params.set('kind', query.kind)
  const q = query.q?.trim()
  if (q) params.set('q', q)
  if (query.folderId) params.set('folderId', query.folderId)
  if (query.projectId) params.set('projectId', query.projectId)
  if (query.orgId) {
    params.set('orgId', query.orgId)
    if (query.guestOrgs) params.set('guestOrgs', '1')
  }
  if (query.limit) params.set('limit', String(query.limit))
  if (query.cursor) params.set('cursor', query.cursor)
  return params.toString()
}

/** 画面の中の道（`/d/:id`、`/b/:id`、`/l/:id`。router.tsx と同じ。種類の表 lib/kinds.ts）。 */
export function artifactPath(item: Pick<ArtifactItem, 'id' | 'kind'>): string {
  return artifactPathFor(item.kind, item.id)
}

/** 書き換えの要求ごとに、重複を防ぐ鍵を付ける（API.md の Idempotency-Key）。 */
export function idempotent(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: {
      'idempotency-key': crypto.randomUUID(),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }
}

/** 送る（2xx でなければ ApiError。メッセージは答えの `error`）。プロジェクトの口（shell/projects/api.ts）も使う。 */
export async function send<T>(path: string, init: RequestInit): Promise<T> {
  const res = await memoGuard(path, init.method, () => fetch(path, { credentials: 'include', ...init }))
  if (!res.ok) {
    let message = res.statusText
    let body: unknown
    try {
      body = await res.json()
      const code = (body as { error?: unknown } | null)?.error
      if (typeof code === 'string' && code !== '') message = code
    } catch {
      /* 本文が JSON でない */
    }
    throw new ApiError(res.status, message, body)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

const id = encodeURIComponent

export const listApi = {
  list: (query: ListQuery) => api.get<ListPage>(`/api/artifacts?${listSearch(query)}`),
  /** 作る。`orgId` は今の組織（TK-1b。画面は必ず送る。無いのはゲストとしてだけ居る人など、組織が決まらないときだけ）。 */
  create: (
    kind: ArtifactKind,
    folderId?: string | null,
    orgId?: string | null,
  ): Promise<Pick<ArtifactItem, 'id' | 'kind'>> =>
    createIn(kind, { ...(folderId ? { folderId } : {}), ...(orgId ? { orgId } : {}) }),
  /** 複製。`orgId` は置き先（`lib/current-org` の `duplicateTarget`。無ければ元の組織＝サーバーの既定）。 */
  duplicate: (item: ArtifactItem, orgId?: string | null) =>
    // TY-1 の S4: 同じ文書の部屋を開いていれば、送り切ってから（上限 3 秒。開いていなければ待たない）。
    settleRoom(item.id).then(() =>
      send<ArtifactItem>(`/api/artifacts/${id(item.id)}/duplicate`, idempotent('POST', orgId ? { orgId } : {})),
    ),
  move: (item: ArtifactItem, folderId: string | null) =>
    send<ArtifactItem>(`/api/artifacts/${id(item.id)}`, idempotent('PATCH', { metaRev: item.metaRev, folderId })),
  /** スターを付ける／外す（SPEC_projects T1。前の `/pin` と同じ行を書く）。 */
  star: (itemId: string, starred: boolean) =>
    send<{ id: string; starred: boolean }>(`/api/artifacts/${id(itemId)}/star`, idempotent(starred ? 'PUT' : 'DELETE')),
  trash: (itemId: string) =>
    send<{ id: string; deletedAt: string; purgeAt: string }>(`/api/artifacts/${id(itemId)}`, idempotent('DELETE')),
  /** 完全に消す（持ち主だけ。202 で受け付け。消えるまで時間がかかることがある）。 */
  purge: (itemId: string) => send<{ id: string; accepted: true }>(`/api/trash/${id(itemId)}`, idempotent('DELETE')),
  restore: (itemId: string) => send<ArtifactItem>(`/api/artifacts/${id(itemId)}/restore`, idempotent('POST', {})),
  trashList: (cursor?: string | null, orgId?: string | null) => {
    const params = new URLSearchParams()
    if (cursor) params.set('cursor', cursor)
    if (orgId) params.set('orgId', orgId)
    const search = params.toString()
    return api.get<Page<TrashItem>>(`/api/trash${search ? `?${search}` : ''}`)
  },
  /**
   * フォルダの一覧。`projectsMode` は配置の切り替え（SPEC_projects v10 の 6章）。古いサーバーには無い（`off` と同じに扱う）。
   * `guestOrgs` なら、ゲストとして入っているほかの組織の共有のプロジェクトも後ろに足す（行に `org`。T4b。`off` の間は
   * 画面が除く: places.ts の `flatFoldersOf`）。
   */
  folders: (orgId?: string | null, guestOrgs = false) => {
    const params = new URLSearchParams()
    if (orgId) params.set('orgId', orgId)
    if (orgId && guestOrgs) params.set('guestOrgs', '1')
    const search = params.toString()
    return api.get<{ orgId: string; projectsMode?: string; items: Folder[] }>(
      `/api/folders${search ? `?${search}` : ''}`,
    )
  },
  /** 名前を替える（共有のプロジェクトのいちばん上なら、プロジェクトの名前。管理の人だけ）。 */
  renameFolder: (folderId: string, name: string) =>
    send<Folder>(`/api/folders/${id(folderId)}`, idempotent('PATCH', { name })),
  /** 作る。`parentId` が無ければ、いちばん上（プロジェクト）。 */
  createFolder: (name: string, orgId?: string | null, parentId?: string | null) =>
    send<Folder>(
      '/api/folders',
      idempotent('POST', { name, ...(orgId ? { orgId } : {}), ...(parentId ? { parentId } : {}) }),
    ),
  /** 消す（中にフォルダがあれば 409 `folder_not_empty`。中の項目の行き先はサーバーが決める）。 */
  deleteFolder: (folderId: string) =>
    send<{ id: string; deleted: true }>(`/api/folders/${id(folderId)}`, idempotent('DELETE')),
  me: () => api.get<Me>('/api/me'),
}

/** 新しいデッキの本文。版 4 までは型の表紙1枚。版 5 は見本（見本と土台の CSS は、その時だけ読む）。 */
async function newDeckBody(): Promise<Record<string, unknown>> {
  if (!webSlidesHtmlOnly()) return { slides: [{ layout: 'title' }] }
  return (await import('@/slides/html-only')).htmlOnlyNewDeckBody()
}

/** 種類ごとの作る経路（`extra` は folderId・orgId）。 */
function createIn(
  kind: ArtifactKind,
  extra: { folderId?: string; orgId?: string },
): Promise<Pick<ArtifactItem, 'id' | 'kind'>> {
  return kind === 'slides'
    ? // スライドは、スライドの経路で作る（1枚目に表紙を置く。TL-3 の slides_create と同じ中身。TL-4）。型をやめた後（版 5。
      // TJ-12）は、見本「題」と土台の CSS（slides/html-only.ts）。
      newDeckBody()
        .then((body) => send<{ id: string }>('/api/slides', idempotent('POST', { ...body, ...extra })))
        .then((made) => ({ id: made.id, kind: 'slides' as const }))
    : kind === 'sheet'
      ? // シートは、シートの経路で作る（1枚目のシート「Sheet1」を置く。TS-3 の sheet_create と同じ中身。TS-4）。
        send<{ id: string }>('/api/sheets', idempotent('POST', { sheets: [{ name: 'Sheet1' }], ...extra })).then(
          (made) => ({ id: made.id, kind: 'sheet' as const }),
        )
      : kind === 'page'
        ? // ページは、ページの経路で作る（空の HTML。TP-3 の page_create と同じ中身。TP-4）。
          send<{ id: string }>('/api/pages', idempotent('POST', { format: 'html', source: '', ...extra })).then(
            (made) => ({ id: made.id, kind: 'page' as const }),
          )
        : send<ArtifactItem>('/api/artifacts', idempotent('POST', { kind, ...extra }))
}

/** 失敗の理由を、利用者に見せる文にする（中の言葉や本文は見せない）。 */
export function failureReason(error: unknown): string {
  // 上限で断られた（TC-4）: どの上限か、今の数を出す。
  const limit = limitText(error)
  if (limit) return limit
  const status = error instanceof ApiError ? error.status : 0
  // 組織の管理者がページを切った（TC-3。開いた後に切られたとき）。
  if (error instanceof ApiError && error.status === 403 && error.message === 'pages_off') return t('page.create.off')
  // 共有が止まっているプロジェクトへ入れる・作る（SPEC_projects 5.5）。
  if (error instanceof ApiError && error.message === 'project_paused') return t('projectShare.error.project_paused')
  const key: MessageKey =
    status === 409
      ? 'error.conflict'
      : status === 403
        ? 'error.forbidden'
        : status === 404
          ? 'error.notFound'
          : status === 429
            ? 'error.rateLimited'
            : status === 503 || status === 0
              ? 'error.unavailable'
              : 'error.generic'
  return t(key)
}
