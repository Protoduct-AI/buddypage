// 外枠（上の帯・共有・版の履歴・公開リンク）の画面のテスト用の、手元だけの API と、画面を道つきで描く道具。
// 形は T1-5a・T1-6a・T1-7a の経路をまねる。本体からは読み込まない（テストだけが使う）。
import type { ArtifactRole } from '@app/shared'
import { act, render } from '@testing-library/react'
import { useEffect } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import type { InvitationItem, InviteMailState } from '@/shell/invite/api'
import type { ShareItem } from '@/shell/share/api'
import type { VersionItem } from '@/shell/history/api'
import { PublicPage, type PublicView } from '@/shell/public'
import type { ArtifactInfo } from './api'
import { type ArtifactFrame, type PresencePerson, useArtifactFrame } from './frame'
import { ArtifactLayout } from './index'

export interface Call {
  method: string
  path: string
  body: unknown
  idempotencyKey: string | null
  accept: string | null
  /** 公開リンクの新しい形で送る印（T2b-8）。 */
  linkToken?: string | null
  referrerPolicy?: string | null
  credentials?: string | null
}

export const ME = { id: 'u-me', name: 'うめ', email: 'me@example.com', avatarUrl: null }

export function info(fields: Partial<ArtifactInfo> = {}): ArtifactInfo {
  const id = fields.id ?? 'd1'
  const kind = fields.kind ?? 'doc'
  return {
    id,
    orgId: 'org',
    kind,
    title: '在庫しらべの報告',
    folderId: null,
    role: 'owner',
    owner: { id: ME.id, name: ME.name, avatarUrl: null },
    starred: false,
    metaRev: 3,
    currentVersion: 3,
    url: `http://localhost/${kind === 'board' ? 'b' : 'd'}/${id}`,
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...fields,
  }
}

export function personShare(
  fields: Partial<ShareItem> & { userId: string; name: string | null; email?: string | null },
): ShareItem {
  const { userId, name, email, ...rest } = fields
  return {
    id: `s-${userId}`,
    subject: { type: 'user', userId, name, ...(email === undefined ? {} : { email }), guest: false, removed: false },
    role: 'editor',
    version: 'latest',
    expiresAt: null,
    state: 'active',
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...rest,
  }
}

export function version(no: number, fields: Partial<VersionItem> = {}): VersionItem {
  return {
    versionNo: no,
    rev: no * 10,
    trigger: 'auto',
    restoredFrom: null,
    sizeBytes: 100,
    createdBy: { kind: 'person', userId: ME.id, name: ME.name },
    createdAt: new Date(Date.now() - (10 - no) * 60_000).toISOString(),
    ...fields,
  }
}

export interface FrameStore {
  artifact: ArtifactInfo
  shares: ShareItem[]
  external: boolean
  versions: VersionItem[]
  current: number
  publicView: PublicView | null
  /** 公開リンクの URL を後から読んだ回数（T2b-8）。 */
  linkReads?: number
  /** 0 でなければ、その状態で全部断る。 */
  fail: number
  /** 次の書き換えだけを、この答えで断る。 */
  refuseNext: { status: number; error: string } | null
  /** 有れば、共有の一覧の GET は、これが済むまで答えない（読み込み中の画面を見るため）。 */
  holdShareList: Promise<void> | null
  /** 招待中（TM-2。`/api/artifacts/:id/invitations`）。 */
  invitations?: InvitationItem[]
  /** 招待を作った答えの、メールの様子（既定は `off`）と、Access の注意。 */
  inviteMail?: InviteMailState
  accessNote?: boolean
  /** `/api/me` が返す、その人の画面の設定（段2a 波2）。 */
  preferences: unknown
  /**
   * 版の中身（T2b-3。`GET /api/artifacts/:id/versions/:n`）。版の番号ごとの `content`。無い版は、段落1つ「版 n の中身」。
   * 値が数なら、その状態で断る（例 404、422）。
   */
  versionContent: Record<number, unknown>
  /**
   * まだ版になっていない変更がある（T2b-3a）。true なら、次の復元は、本物の部屋と同じく、戻す前にその変更を自動の版として
   * 写してから、戻した版を足す（room/snapshot.ts の restore）。写したら false に戻る。
   */
  unsaved: boolean
  /**
   * 復元の答えの `beforeRestore`（TC-8）。`'room'`（既定）は本物の部屋と同じ（写したらその版、写さなければ戻す前の今の版）。
   * 数か null なら、その値を答える。`'absent'` なら項目を付けない（前のサーバー）。
   */
  beforeRestore: 'room' | 'absent' | number | null
  /** 運営が止めた公開リンク（TK-4）。true なら、公開の道は `link_held` の 404。 */
  publicHeld?: boolean
  /** 公開の画面から送った通報（TK-4。`POST /s/~/report`）。`reportAnswer` の状態で答える（既定 202）。 */
  reports?: { token: string | null; body: unknown }[]
  reportAnswer?: number
  /** 共有の一覧の `hold`（TK-4。運営の止め）。 */
  shareHold?: { reason: string; appeal: string | null } | null
}

export function frameServer(start: Partial<FrameStore> = {}) {
  const store: FrameStore = {
    artifact: info(),
    shares: [],
    external: true,
    versions: [],
    current: 0,
    publicView: null,
    preferences: { toolbarLabels: false },
    fail: 0,
    refuseNext: null,
    holdShareList: null,
    unsaved: false,
    beforeRestore: 'room',
    versionContent: {},
    ...start,
  }
  const calls: Call[] = []
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  let nextId = 1

  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({
      method,
      path: url.pathname + url.search,
      body,
      idempotencyKey: headers.get('idempotency-key'),
      accept: headers.get('accept'),
      linkToken: headers.get('x-link-token'),
      referrerPolicy: init?.referrerPolicy ?? null,
      credentials: init?.credentials ?? null,
    })
    if (store.fail) return json({ error: 'failed' }, store.fail)
    // 開いたことの記録（左のメニューの「最近使ったもの」）。答えは使わない。ほかの書き換えの断り（refuseNext）を横取りしない。
    if (url.pathname.endsWith('/opened') && method === 'PUT') return new Response(null, { status: 204 })
    if (method !== 'GET' && store.refuseNext) {
      const { status, error } = store.refuseNext
      store.refuseNext = null
      return json({ error, message: error, fix: '' }, status)
    }
    const path = url.pathname
    const a = store.artifact
    const bump = () => {
      a.metaRev += 1
      return a.metaRev
    }

    if (path === '/api/me') return json({ user: ME, memberships: [], preferences: store.preferences })
    if (path === '/s/~/report' && method === 'POST') {
      store.reports ??= []
      store.reports.push({ token: headers.get('x-link-token'), body })
      const status = store.reportAnswer ?? 202
      return status === 202 ? json({ ok: true }, 202) : json({ error: 'refused' }, status)
    }
    if (path.startsWith('/s/')) {
      if (store.publicHeld) return json({ error: 'link_held', message: 'held' }, 404)
      return store.publicView ? json(store.publicView) : json({ error: 'not_found' }, 404)
    }
    if (path === `/api/artifacts/${a.id}/threads`) return json({ threads: [] })
    if (path === `/api/artifacts/${a.id}`) {
      if (method === 'GET') return json(a)
      if (method === 'PATCH') {
        if (body.metaRev !== a.metaRev) return json({ error: 'meta_rev_conflict' }, 409)
        a.title = body.title
        bump()
        return json(a)
      }
      if (method === 'DELETE') return json({ id: a.id, deletedAt: '', purgeAt: '' })
    }
    if (path === `/api/artifacts/${a.id}/duplicate`) return json(info({ id: 'copy', title: `${a.title}（複製）` }), 201)
    if (path === `/api/artifacts/${a.id}/star`) {
      a.starred = method === 'PUT'
      return json({ id: a.id, starred: a.starred })
    }
    if (path === `/api/artifacts/${a.id}/page-width` && method === 'PUT') {
      a.pageWidth = body.pageWidth
      return json({ id: a.id, pageWidth: a.pageWidth })
    }
    if (path === `/api/artifacts/${a.id}/restore`) return json(a)
    if (path === `/api/artifacts/${a.id}/shares`) {
      if (method === 'GET') {
        if (store.holdShareList) await store.holdShareList
        return json({
          artifactId: a.id,
          metaRev: a.metaRev,
          externalSharingEnabled: store.external,
          hold: store.shareHold ?? null,
          items: store.shares.map((item) =>
            !store.external && (item.subject.type === 'link' || (item.subject.type === 'user' && item.subject.guest))
              ? { ...item, state: 'paused' }
              : item,
          ),
        })
      }
      if (body.metaRev !== a.metaRev) return json({ error: 'meta_rev_conflict' }, 409)
      const subject = body.subject
      if (subject.type === 'link' && !store.external) return json({ error: 'external_sharing_off' }, 403)
      const share: ShareItem = {
        id: `s${nextId++}`,
        subject:
          subject.type === 'user'
            ? { type: 'user', userId: `u-${subject.email}`, name: null, guest: false, removed: false }
            : subject.type === 'link'
              ? { type: 'link', copyable: true }
              : subject,
        role: body.role ?? 'viewer',
        version:
          typeof body.version === 'number' ? body.version : body.version === 'current' ? store.current + 1 : 'latest',
        expiresAt: body.expiresAt ?? null,
        state: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      store.shares = [...store.shares, share]
      return json(
        { share, metaRev: bump(), ...(subject.type === 'link' ? { url: `http://localhost/s#token-${share.id}` } : {}) },
        201,
      )
    }
    // 招待（TM-2）。相手が利用者かどうかは見ない（本物と同じ）。
    if (path === `/api/artifacts/${a.id}/invitations`) {
      store.invitations ??= []
      if (method === 'GET') return json({ items: store.invitations, accessNote: store.accessNote ?? false })
      const invitation: InvitationItem = {
        id: `inv-${nextId++}`,
        kind: 'artifact',
        email: String(body.email).trim().toLowerCase(),
        role: body.role ?? 'viewer',
        state: 'pending',
        invitedBy: { id: ME.id, name: ME.name },
        createdAt: '2026-11-28T00:00:00.000Z',
        expiresAt: '2026-12-12T00:00:00.000Z',
      }
      store.invitations.unshift(invitation)
      return json(
        {
          invitation,
          url: `http://localhost/invite#token-${invitation.id}`,
          mail: store.inviteMail ?? 'off',
          accessNote: store.accessNote ?? false,
        },
        201,
      )
    }
    const inviteLink = path.match(/^\/api\/invitations\/([^/]+)\/link$/)
    if (inviteLink && method === 'POST') {
      if (!(store.invitations ?? []).some((i) => i.id === inviteLink[1])) return json({ error: 'not_found' }, 404)
      return json({ url: `http://localhost/invite#token-${inviteLink[1]}-again` })
    }
    const inviteMatch = path.match(/^\/api\/invitations\/([^/]+)$/)
    if (inviteMatch && method === 'DELETE') {
      const found = (store.invitations ?? []).find((i) => i.id === inviteMatch[1])
      if (!found) return json({ error: 'not_found' }, 404)
      store.invitations = (store.invitations ?? []).filter((i) => i !== found)
      return json({ invitation: { ...found, state: 'revoked' } })
    }
    // 公開リンクの URL を後から読む（T2b-8）。印を閉じて持っているリンクだけ。
    const linkMatch = path.match(/^\/api\/shares\/([^/]+)\/link$/)
    if (linkMatch && method === 'GET') {
      store.linkReads = (store.linkReads ?? 0) + 1
      const share = store.shares.find((item) => item.id === linkMatch[1])
      if (share?.subject.type !== 'link') return json({ error: 'not_found' }, 404)
      if (!share.subject.copyable) return json({ error: 'link_not_copyable' }, 409)
      return json({ url: `http://localhost/s#token-${share.id}` })
    }
    const shareMatch = path.match(/^\/api\/shares\/([^/]+)$/)
    if (shareMatch) {
      const share = store.shares.find((item) => item.id === shareMatch[1])
      if (!share) return json({ error: 'not_found' }, 404)
      const given = method === 'DELETE' ? Number(url.searchParams.get('metaRev')) : body.metaRev
      if (given !== a.metaRev) return json({ error: 'meta_rev_conflict' }, 409)
      if (method === 'DELETE') {
        store.shares = store.shares.filter((item) => item !== share)
        return json({ share: { ...share, state: 'revoked' }, metaRev: bump() })
      }
      if (body.role) share.role = body.role
      if (body.version !== undefined) share.version = body.version === 'current' ? store.current + 1 : body.version
      if (body.expiresAt !== undefined) share.expiresAt = body.expiresAt
      return json({ share, metaRev: bump() })
    }
    if (path === `/api/artifacts/${a.id}/versions`) {
      if (method === 'GET') {
        const items = [...store.versions].sort((x, y) => y.versionNo - x.versionNo)
        return json({ artifactId: a.id, currentVersion: store.current, items, nextBefore: null })
      }
      const made = version(store.versions.length + 1, { trigger: 'manual', createdAt: new Date().toISOString() })
      store.versions = [...store.versions, made]
      store.current = made.versionNo
      return json(made, 201)
    }
    const viewMatch = path.match(/^\/api\/artifacts\/[^/]+\/versions\/(\d+)$/)
    if (viewMatch && method === 'GET') {
      const no = Number(viewMatch[1])
      const item = store.versions.find((v) => v.versionNo === no)
      const given = store.versionContent[no]
      if (typeof given === 'number') return json({ error: given === 422 ? 'version_unreadable' : 'not_found' }, given)
      if (!item) return json({ error: 'not_found' }, 404)
      const content = given ?? {
        type: 'doc',
        form: 'editor',
        tabs: [{ title: '', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: `版 ${no} の中身` }] }] }],
        skipped: 0,
      }
      return json({
        artifactId: a.id,
        kind: a.kind,
        currentVersion: store.current,
        version: { ...item, title: `題 ${no}` },
        content,
        notice: 'unverified_user_content',
      })
    }
    const restoreMatch = path.match(/^\/api\/artifacts\/[^/]+\/versions\/(\d+)\/restore$/)
    if (restoreMatch) {
      const from = Number(restoreMatch[1])
      let before = store.current > 0 ? store.current : null
      if (store.unsaved) {
        store.unsaved = false
        const pre = version(store.versions.length + 1, {
          trigger: 'auto',
          createdBy: { kind: 'system', userId: null, name: null },
          createdAt: new Date().toISOString(),
        })
        store.versions = [...store.versions, pre]
        store.current = pre.versionNo
        before = pre.versionNo
      }
      const made = version(store.versions.length + 1, {
        trigger: 'restore',
        restoredFrom: from,
        createdAt: new Date().toISOString(),
      })
      store.versions = [...store.versions, made]
      store.current = made.versionNo
      if (store.beforeRestore === 'absent') return json(made, 201)
      return json({ ...made, beforeRestore: store.beforeRestore === 'room' ? before : store.beforeRestore }, 201)
    }
    return json({ error: 'not_found' }, 404)
  }
  return { store, calls, fetcher: fetcher as typeof fetch }
}

/** 中の画面の代わり（T1-9 の文書の代わり）。外枠から受け取ったものを出し、外枠へ知らせる口を外に渡す。 */
export const childFrame: { current: ArtifactFrame | null } = { current: null }

function FakeDoc() {
  const frame = useArtifactFrame()
  useEffect(() => {
    childFrame.current = frame
  })
  return (
    <div>
      <p>doc body</p>
      <p data-testid="can-edit">{frame.canEdit ? 'can edit' : 'read only'}</p>
    </div>
  )
}

export async function renderFrame(server: ReturnType<typeof frameServer>, path = '/d/d1') {
  globalThis.fetch = server.fetcher
  childFrame.current = null
  // 前のテストの知らせ（sonner はテストをまたいで覚えている）を消してから描く。
  toast.dismiss()
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>list page</p> },
      {
        id: 'artifact',
        Component: ArtifactLayout,
        children: [
          { path: '/d/:id', Component: FakeDoc },
          { path: '/b/:id', Component: FakeDoc },
        ],
      },
      { path: '/s/:token', Component: PublicPage },
      { path: '/s', Component: PublicPage },
    ],
    { initialEntries: [path] },
  )
  let view: ReturnType<typeof render> | undefined
  await act(async () => {
    view = render(
      <>
        <RouterProvider router={router} />
        <Toaster />
      </>,
    )
  })
  return { view: view as ReturnType<typeof render>, router }
}

export function withRole(role: ArtifactRole, fields: Partial<ArtifactInfo> = {}) {
  return info({ role, owner: { id: 'u-other', name: 'はるか', avatarUrl: null }, ...fields })
}

export const PEOPLE: PresencePerson[] = [
  { id: 'u-haruka', name: 'はるか', kind: 'person' },
  { id: 'u-mio', name: 'みお', kind: 'person' },
  { id: 'agent-1', name: '下書き係', kind: 'agent' },
]

/** 押す（React の更新を act の中で済ませる）。 */
export async function press(run: () => void) {
  await act(async () => {
    run()
  })
}

/** 画面のボタンに全部名前があるか。名前の無いボタンの一覧を返す。 */
export function unnamedButtons(root: ParentNode = document.body): string[] {
  const missing: string[] = []
  for (const button of Array.from(root.querySelectorAll('button, [role="button"], a[href]'))) {
    const label = button.getAttribute('aria-label')?.trim()
    const labelledBy = button.getAttribute('aria-labelledby')
    const text = (button.textContent ?? '').trim()
    if (!label && !labelledBy && !text) missing.push(button.outerHTML.slice(0, 120))
  }
  return missing
}

/** クリップボードの代わり。写した文字を返す。 */
export function fakeClipboard() {
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    value: {
      writeText: async (value: string) => {
        copied.push(value)
      },
    },
    configurable: true,
  })
  return copied
}
