import { readFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import type { Page, Route } from '@playwright/test'
import { answerRooms } from './doc-api'

// 文書の外枠（上の帯・共有・版の履歴）と公開リンクのブラウザーのテスト用の、手元だけの API
// （T1-5a・T1-6a・T1-7a の経路の形）。手元の wrangler dev にはログインが無く、本物の /api は門で断られるので、
// /api と、公開リンクの JSON・添付だけをここで答える。画面そのもの（/d/…、/s/… の HTML）は、本物の
// wrangler dev が、本物の安全のヘッダー（CSP など）つきで配る。中身は架空の例。

export const ME = { id: 'u-me', name: 'うめ', email: 'me@example.com', avatarUrl: null }

/** 添付の答えに付く、厳しい CSP（packages/api/src/middleware/security-headers.ts の PUBLIC_ATTACHMENT_CSP と同じ値）。 */
export const ATTACHMENT_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'"

/** テスト用の短い動画（ffmpeg の testsrc で作った、64×48・2秒の VP8。中身は色の縞だけ）。 */
export const TEST_VIDEO = readFileSync(new URL('./test-pattern.webm', import.meta.url))
export const VIDEO_HASH = 'a'.repeat(64)

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

export interface FakeShare {
  id: string
  subject:
    | { type: 'user'; userId: string; name: string | null; email?: string; guest: boolean; removed: boolean }
    | { type: 'org' }
    | { type: 'link' }
  role: 'viewer' | 'commenter' | 'editor'
  version: 'latest' | number
  expiresAt: string | null
  state: 'active' | 'expired' | 'paused'
  createdAt: string
  updatedAt: string
}

/** 単色の PNG（前の版の画像のテスト用。T2b-3）。中身は色の面だけ。 */
export function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, i) => rgb[i % 3])])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export interface FrameOptions {
  /** 版の中身（T2b-3。`GET /api/artifacts/:id/versions/:n` の `content`）。無い版は、段落1つ。 */
  versionContent?: Record<number, unknown>
  role?: 'viewer' | 'commenter' | 'editor' | 'owner'
  external?: boolean
  shares?: FakeShare[]
  publicView?: unknown
}

export function sampleShares(): FakeShare[] {
  const at = ago(600)
  return [
    {
      id: 's-haruka',
      subject: { type: 'user', userId: 'u-haruka', name: 'はるか', guest: false, removed: false },
      role: 'editor',
      version: 'latest',
      expiresAt: null,
      state: 'active',
      createdAt: at,
      updatedAt: at,
    },
    {
      id: 's-mio',
      subject: { type: 'user', userId: 'u-mio', name: 'みお', guest: false, removed: false },
      role: 'commenter',
      version: 'latest',
      expiresAt: null,
      state: 'active',
      createdAt: at,
      updatedAt: at,
    },
  ]
}

function sampleVersions() {
  const v = (
    no: number,
    minutes: number,
    trigger: string,
    by: { kind: string; userId: string | null; name: string | null },
    restoredFrom: number | null = null,
  ) => ({
    versionNo: no,
    rev: no * 10,
    trigger,
    restoredFrom,
    sizeBytes: 1200,
    createdBy: by,
    createdAt: ago(minutes),
  })
  const me = { kind: 'person', userId: ME.id, name: ME.name }
  const agent = { kind: 'agent', userId: ME.id, name: '下書き係' }
  const haruka = { kind: 'person', userId: 'u-haruka', name: 'はるか' }
  return [
    v(1, 60 * 24 * 5, 'auto', me),
    v(2, 60 * 24 * 3 + 20, 'auto', { kind: 'person', userId: 'u-mio', name: 'みお' }),
    v(3, 60 * 24 * 3, 'auto', me),
    v(4, 36, 'agent_done', agent),
    v(5, 22, 'manual', haruka),
    v(6, 4, 'agent_done', agent),
  ]
}

export async function installFrameApi(page: Page, options: FrameOptions = {}) {
  const role = options.role ?? 'owner'
  const store = {
    artifact: {
      id: 'd-report',
      orgId: 'org',
      kind: 'doc',
      title: '在庫しらべの報告（11月）',
      folderId: null,
      role,
      owner:
        role === 'owner'
          ? { id: ME.id, name: ME.name, avatarUrl: null }
          : { id: 'u-haruka', name: 'はるか', avatarUrl: null },
      starred: false,
      metaRev: 3,
      currentVersion: 6,
      url: 'http://127.0.0.1:8797/d/d-report',
      createdAt: ago(60 * 24 * 5),
      updatedAt: ago(4),
    },
    external: options.external ?? true,
    shares: options.shares ?? sampleShares(),
    versions: sampleVersions(),
    current: 6,
    publicView: options.publicView ?? null,
    calls: [] as { method: string; path: string; body: unknown }[],
    /** 招待中（TM-2）。 */
    invitations: [] as { id: string; email: string; role: string; [key: string]: unknown }[],
  }
  let next = 1
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body })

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
    const body = request.postData() ? JSON.parse(request.postData() as string) : undefined
    store.calls.push({ method, path: url.pathname + url.search, body })
    const a = store.artifact
    const path = url.pathname
    const bump = () => ++a.metaRev
    // 画面の言語をメールの言語として伝える（TI-5。web/src/lib/mail-locale.ts）。受けるだけ。
    if (path === '/api/notifications/mail' && route.request().method() === 'PUT') return json(route, { ok: true })
    if (path === '/api/me') return json(route, { user: ME, memberships: [] })
    if (path === `/api/artifacts/${a.id}`) {
      if (method === 'PATCH') {
        a.title = body.title
        bump()
      }
      return json(route, a)
    }
    if (path === `/api/artifacts/${a.id}/threads`) return json(route, { threads: [] })
    // 編集できる人は、エージェントの質問のカードの一覧も読む（T2a-10）。この偽の API に質問は無い。
    if (path === `/api/artifacts/${a.id}/questions`) return json(route, { questions: [] })
    if (path === `/api/artifacts/${a.id}/shares`) {
      if (method === 'GET') {
        return json(route, {
          artifactId: a.id,
          metaRev: a.metaRev,
          externalSharingEnabled: store.external,
          items: store.shares.map((s) =>
            !store.external && s.subject.type === 'link' ? { ...s, state: 'paused' } : s,
          ),
        })
      }
      const subject =
        body.subject.type === 'user'
          ? { type: 'user', userId: `u-${next}`, name: null, guest: false, removed: false }
          : body.subject
      const share = {
        id: `s-new-${next++}`,
        subject,
        role: body.role ?? 'viewer',
        version: body.version === 'latest' || body.version === undefined ? 'latest' : body.version,
        expiresAt: body.expiresAt ?? null,
        state: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as FakeShare
      store.shares.push(share)
      return json(
        route,
        {
          share,
          metaRev: bump(),
          ...(subject.type === 'link'
            ? { url: 'http://127.0.0.1:8797/s/Xq3_example-token-only-shown-once-k3f9a71' }
            : {}),
        },
        201,
      )
    }
    // 招待（TM-2）。メールで足すと、いつも招待（相手が利用者かを見ない）。
    if (path === `/api/artifacts/${a.id}/invitations`) {
      if (method === 'GET') return json(route, { items: store.invitations, accessNote: false })
      const invitation = {
        id: `inv-${next++}`,
        kind: 'artifact',
        email: String(body.email).trim().toLowerCase(),
        role: body.role ?? 'viewer',
        state: 'pending',
        invitedBy: { id: ME.id, name: ME.name },
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      }
      store.invitations.unshift(invitation)
      return json(
        route,
        {
          invitation,
          url: 'http://127.0.0.1:8797/invite#Iv3_example-token-only-shown-once-k3f9a71',
          mail: 'off',
          accessNote: false,
        },
        201,
      )
    }
    const invitationMatch = path.match(/^\/api\/invitations\/([^/]+)$/)
    if (invitationMatch && method === 'DELETE') {
      store.invitations = store.invitations.filter((i) => i.id !== invitationMatch[1])
      return json(route, { invitation: { id: invitationMatch[1], state: 'revoked' } })
    }
    const shareMatch = path.match(/^\/api\/shares\/([^/]+)$/)
    if (shareMatch) {
      const share = store.shares.find((s) => s.id === shareMatch[1])
      if (!share) return json(route, { error: 'not_found' }, 404)
      if (method === 'DELETE') store.shares = store.shares.filter((s) => s !== share)
      else
        Object.assign(
          share,
          body.role ? { role: body.role } : {},
          body.version !== undefined ? { version: body.version } : {},
        )
      return json(route, { share, metaRev: bump() })
    }
    if (path === `/api/artifacts/${a.id}/versions`) {
      const items = [...store.versions].sort((x, y) => y.versionNo - x.versionNo)
      return json(route, { artifactId: a.id, currentVersion: store.current, items, nextBefore: null })
    }
    const viewMatch = path.match(/\/versions\/(\d+)$/)
    if (viewMatch && method === 'GET') {
      const no = Number(viewMatch[1])
      const item = store.versions.find((v) => v.versionNo === no)
      if (!item) return json(route, { error: 'not_found' }, 404)
      const content = options.versionContent?.[no] ?? {
        type: 'doc',
        form: 'editor',
        tabs: [{ title: '', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: `版 ${no} の中身` }] }] }],
        skipped: 0,
      }
      return route.fulfill({
        status: 200,
        json: {
          artifactId: a.id,
          kind: a.kind,
          currentVersion: store.current,
          version: { ...item, title: a.title },
          content,
          notice: 'unverified_user_content',
        },
        headers: { 'cache-control': 'private, no-store' },
      })
    }
    // 文書の添付（前の版の画像。T2b-3）。本物の経路と同じ、厳しいヘッダーで返す。
    if (path.startsWith(`/api/artifacts/${a.id}/attachments/`) && method === 'GET') {
      return route.fulfill({
        status: 200,
        body: solidPng(160, 90, [40, 120, 200]),
        headers: {
          'content-type': 'image/png',
          'content-disposition': 'inline',
          'content-security-policy': ATTACHMENT_CSP,
          'cross-origin-resource-policy': 'same-origin',
          'x-content-type-options': 'nosniff',
        },
      })
    }
    const restore = path.match(/\/versions\/(\d+)\/restore$/)
    if (restore) {
      const made = {
        ...store.versions[0],
        versionNo: store.versions.length + 1,
        trigger: 'restore',
        restoredFrom: Number(restore[1]),
        createdBy: { kind: 'person', userId: ME.id, name: ME.name },
        createdAt: new Date().toISOString(),
      }
      store.versions.push(made)
      store.current = made.versionNo
      return json(route, made, 201)
    }
    return json(route, { error: 'not_found' }, 404)
  })

  // 公開リンク: 画面（HTML）は本物の wrangler dev へ通し、JSON と添付だけをここで答える。
  await page.route('**/s/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.includes('/attachments/')) {
      return route.fulfill({
        status: 200,
        body: TEST_VIDEO,
        headers: {
          'content-type': 'video/webm',
          'content-security-policy': ATTACHMENT_CSP,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    }
    const accept = request.headers().accept ?? ''
    if (!accept.includes('application/json') || accept.includes('text/html')) return route.continue()
    store.calls.push({ method: request.method(), path: url.pathname, body: undefined })
    if (!store.publicView) return json(route, { error: 'not_found' }, 404)
    return json(route, store.publicView)
  })
  // 文書を開くと、中の画面（T1-9）が部屋につなぐ。その接続券と部屋は doc-api.ts の代わりが答える。
  await answerRooms(page, { userId: ME.id, role: role })
  return store
}
