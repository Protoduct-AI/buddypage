// 外枠（上の帯・共有・版の履歴）が使う API の小さな入口。形は API の答えのうち、画面が使う所だけを書く。
// 本当の判定は、いつもサーバー（ここで権限を決めない。ボタンを出す・出さないは役割の目安）。
import type { ArtifactKind, ArtifactRole, PageWidth } from '@app/shared'
import { ApiError } from '@/lib/api'
import { artifactPathFor } from '@/lib/kinds'

/** `GET /api/artifacts/:id` の答え（packages/api/API.md）。 */
export interface ArtifactInfo {
  id: string
  orgId: string
  kind: ArtifactKind | 'page'
  title: string
  folderId: string | null
  role: ArtifactRole
  owner: { id: string; name: string | null; avatarUrl: string | null }
  pinned: boolean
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
  const res = await fetch(path, {
    method,
    credentials: 'include',
    cache: 'no-store',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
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
    request<ArtifactInfo>(`/api/artifacts/${id(artifactId)}/duplicate`, {
      method: 'POST',
      body: orgId ? { orgId } : {},
    }),
  pin: (artifactId: string, pinned: boolean) =>
    request<{ id: string; pinned: boolean }>(`/api/artifacts/${id(artifactId)}/pin`, {
      method: pinned ? 'PUT' : 'DELETE',
    }),
  trash: (artifactId: string) => request<unknown>(`/api/artifacts/${id(artifactId)}`, { method: 'DELETE' }),
  restore: (artifactId: string) =>
    request<ArtifactInfo>(`/api/artifacts/${id(artifactId)}/restore`, { method: 'POST', body: {} }),
}

/** 画面の中の道（`/d/:id`、`/b/:id`。router.tsx と同じ）。 */
export function artifactPathOf(artifact: Pick<ArtifactInfo, 'id' | 'kind'>): string {
  return artifactPathFor(artifact.kind, artifact.id)
}
