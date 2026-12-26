// 外枠（上の帯・共有・版の履歴）が使う API の小さな入口。形は API の答えのうち、画面が使う所だけを書く。
// 本当の判定は、いつもサーバー（ここで権限を決めない。ボタンを出す・出さないは役割の目安）。
import type { ArtifactKind, ArtifactRole, PageWidth } from '@app/shared'
import { ApiError } from '@/lib/api'
import { artifactPathFor } from '@/lib/kinds'
import { settleRoom } from '@/lib/room-settle'
import { memoGuard } from '@/lib/memo'

/** `GET /api/artifacts/:id` の答え（packages/api/API.md）。 */
export interface ArtifactInfo {
  id: string
  orgId: string
  kind: ArtifactKind | 'page'
  title: string
  folderId: string | null
  role: ArtifactRole
  owner: { id: string; name: string | null; avatarUrl: string | null }
  /** 自分がスターを付けたか（SPEC_projects T1。前の名前は `pinned`）。 */
  starred: boolean
  metaRev: number
  currentVersion?: number
  url: string
  createdAt: string
  updatedAt: string
  /** 文書のページの幅（T2b-13。文書だけ。古い答え・文書でないものには無い＝ふつう）。 */
  pageWidth?: PageWidth
}

export interface MeUser {
  id: string
  name: string | null
  email: string | null
  avatarUrl: string | null
}

/**
 * 要求を送る。書き換え（GET 以外）には、重複を防ぐ鍵（`Idempotency-Key`）を付ける。
 * 断られたら `ApiError`（`message` は答えの `error` の言葉。例: `external_sharing_off`）。
 */
export async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; accept?: string } = {},
): Promise<T> {
  const method = init.method ?? 'GET'
  const headers: Record<string, string> = {}
  if (method !== 'GET') headers['idempotency-key'] = crypto.randomUUID()
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.accept) headers.accept = init.accept
  const res = await memoGuard(path, method, () =>
    fetch(path, {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  )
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

export const frameApi = {
  artifact: (artifactId: string) => request<ArtifactInfo>(`/api/artifacts/${id(artifactId)}`),
  me: () => request<{ user: MeUser; preferences?: unknown; orgs?: unknown; currentOrgId?: unknown }>('/api/me'),
  rename: (artifact: Pick<ArtifactInfo, 'id' | 'metaRev'>, title: string) =>
    request<ArtifactInfo>(`/api/artifacts/${id(artifact.id)}`, {
      method: 'PATCH',
      body: { metaRev: artifact.metaRev, title },
    }),
  /** 文書のページの幅を変える（T2b-13。文書に付く。本文を直せる人）。 */
  setPageWidth: (artifactId: string, pageWidth: PageWidth) =>
    request<{ id: string; pageWidth: PageWidth }>(`/api/artifacts/${id(artifactId)}/page-width`, {
      method: 'PUT',
      body: { pageWidth },
    }),
  /** 複製。`orgId` は置き先（TK-1b。ほかの組織のものを、今の組織に置くとき。無ければ元の組織＝サーバーの既定）。 */
  duplicate: (artifactId: string, orgId?: string | null) =>
    // TY-1 の S4: 複製は今の中身を写す。送り切って、部屋が受け取るのを待ってから（上限 3 秒）。
    settleRoom(artifactId).then(() =>
      request<ArtifactInfo>(`/api/artifacts/${id(artifactId)}/duplicate`, {
        method: 'POST',
        body: orgId ? { orgId } : {},
      }),
    ),
  /** スターを付ける／外す（SPEC_projects T1。前の `/pin` と同じ行を書く）。 */
  star: (artifactId: string, starred: boolean) =>
    request<{ id: string; starred: boolean }>(`/api/artifacts/${id(artifactId)}/star`, {
      method: starred ? 'PUT' : 'DELETE',
    }),
  trash: (artifactId: string) => request<unknown>(`/api/artifacts/${id(artifactId)}`, { method: 'DELETE' }),
  restore: (artifactId: string) =>
    request<ArtifactInfo>(`/api/artifacts/${id(artifactId)}/restore`, { method: 'POST', body: {} }),
}

/** 同じものを続けて開いたとき、記録を送り直さない間（ミリ秒）。サーバーも 10 秒は時刻を進めない。 */
export const OPENED_RESEND_MS = 60_000
let lastOpened: { id: string; at: number } | null = null

/**
 * 開いたことを記録する（左のメニューの「最近使ったもの」。`PUT /api/artifacts/:id/opened`）。
 * 中身を開けたときに外枠が呼ぶ。同じものの読み直しは `OPENED_RESEND_MS` の間は送らない。答えは待たず、失敗は黙って捨てる
 * （記録できなくても、開くことには関係しない）。重複を防ぐ鍵は付けない（何度送っても同じ結果）。
 */
export function noteOpened(artifactId: string, now = Date.now()): void {
  if (lastOpened?.id === artifactId && now - lastOpened.at < OPENED_RESEND_MS) return
  lastOpened = { id: artifactId, at: now }
  try {
    void Promise.resolve(
      fetch(`/api/artifacts/${id(artifactId)}/opened`, { method: 'PUT', credentials: 'include', keepalive: true }),
    ).catch(() => {})
  } catch {
    /* 送れなくても、開くことには関係しない */
  }
}

/** 試験用: 送った記録を忘れる。 */
export function resetNoteOpened(): void {
  lastOpened = null
}

/** 画面の中の道（`/d/:id`、`/b/:id`。router.tsx と同じ）。 */
export function artifactPathOf(artifact: Pick<ArtifactInfo, 'id' | 'kind'>): string {
  return artifactPathFor(artifact.kind, artifact.id)
}
