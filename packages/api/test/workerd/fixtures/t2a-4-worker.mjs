// T2a-4 の workerd テスト（test/workerd/mcp-doc.test.ts）だけが立てる Worker。本番の入口ではない。
// 本物の Worker の入口（src/index.ts の `withOAuth(本体のアプリ)`。`/mcp` の doc_* と `/api/docs` の経路を含む）を
// そのまま使い、足すのは次だけ:
//   - 部屋のクラス: 行き先の形（`docRulesTarget`）を、部屋の SQLite の `fixture_target` で切り替えられる（既定 2 =
//     エディターの形。T2a-5 から本体の既定も 2）。段1の形に固定した部屋で、切り替え前の配置の断り方を見る。
//   - Access の公開鍵の答え（手元の鍵）と、種まきの道（`/__t2a4/*`: 文書・ボード（T3a-4 の mcp-board.test.ts）、API キー、
//     公開リンク、行き先の形）。
import worker, { ArtifactRoom } from '../../../src/index.ts'
import { apiKeyDisplayPrefix, generateApiKey, hashApiKey } from '../../../src/lib/api-key.ts'

export class DocToolsRoomFixture extends ArtifactRoom {
  tuning() {
    let target = 2
    try {
      const row = this.ctx.storage.sql.exec('SELECT v FROM fixture_target').toArray()[0]
      if (row) target = Number(row.v)
    } catch {
      // 表が無い: 既定
    }
    return { ...super.tuning(), docRulesTarget: target }
  }

  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/fixture/target') {
      const v = Number(url.searchParams.get('v'))
      if (v !== 1 && v !== 2) return Response.json({}, { status: 400 })
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS fixture_target (v INTEGER NOT NULL)')
      this.ctx.storage.sql.exec('DELETE FROM fixture_target')
      this.ctx.storage.sql.exec('INSERT INTO fixture_target VALUES (?)', v)
      return Response.json({ ok: true })
    }
    return super.fetch(request)
  }
}

const certsUrl = 'https://fixture.cloudflareaccess.com/cdn-cgi/access/certs'
let publicKeys

globalThis.fetch = async (resource) => {
  if (String(resource) === certsUrl) return Response.json(publicKeys)
  throw new Error('Unexpected outbound request in the T2a-4 fixture')
}

async function seedDoc(env, { email, artifactId, title, link, kind }) {
  const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()
  const org = await env.DB.prepare("SELECT id FROM orgs WHERE kind = 'instance'").first()
  if (!user || !org) return Response.json({ error: 'no user or org yet' }, { status: 409 })
  const now = Date.now()
  const statements = [
    env.DB.prepare(
      'INSERT INTO artifacts (id, org_id, owner_id, kind, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(artifactId, org.id, user.id, kind === 'board' ? 'board' : 'doc', title, now, now),
  ]
  if (link) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`token-${artifactId}`))
    const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    statements.push(
      env.DB.prepare(
        "INSERT INTO shares (id, artifact_id, subject_type, role, link_token_hash, created_by, created_at, updated_at) VALUES (?, ?, 'link', 'viewer', ?, ?, ?, ?)",
      ).bind(`link-${artifactId}`, artifactId, hash, user.id, now, now),
    )
  }
  await env.DB.batch(statements)
  return Response.json({ userId: user.id, orgId: org.id })
}

async function mintKey(env, { userId, scopes }) {
  const now = Date.now()
  const secret = generateApiKey()
  await env.DB.prepare(
    'INSERT INTO api_keys (id, user_id, name, prefix, hash, scopes, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      `key-${crypto.randomUUID()}`,
      userId,
      'fixture',
      apiKeyDisplayPrefix(secret),
      await hashApiKey(secret),
      JSON.stringify(scopes),
      now + 86_400_000,
      now,
    )
    .run()
  return Response.json({ secret })
}

export default {
  async fetch(request, env, ctx) {
    publicKeys ??= JSON.parse(env.FIXTURE_JWKS ?? '{"keys":[]}')
    const { pathname, searchParams } = new URL(request.url)
    if (pathname === '/__t2a4/seed' && request.method === 'POST') return seedDoc(env, await request.json())
    if (pathname === '/__t2a4/key' && request.method === 'POST') return mintKey(env, await request.json())
    if (pathname === '/__t2a4/target' && request.method === 'POST') {
      const id = searchParams.get('artifact') ?? ''
      return env.ROOM.get(env.ROOM.idFromName(id)).fetch(`http://room/fixture/target?v=${searchParams.get('v')}`)
    }
    return worker.fetch(request, env, ctx)
  },
}
