// T1-8a2 の workerd テスト用の入口。本物の Worker の入口（src/index.ts の `withOAuth(本体のアプリ)`）をそのまま
// 使う。足しているのは、(1) Access の公開鍵の答え（手元の鍵。外へは取りに行かない）と、(2) 種まきの道
// （`/__t1_8a2/seed`: 文書と出来事を入れる。`/__t1_8a2/event`: 出来事を1つ足す（TC-6a）。`/__t1_8a2/key`: 書き込み止めの配置でも、D1 にじかに人と API キーを
// 入れる）だけ。本番の入口ではない。
import worker from '../../../src/index.ts'
import { apiKeyDisplayPrefix, generateApiKey, hashApiKey } from '../../../src/lib/api-key.ts'

export { ArtifactRoom } from '../../../src/index.ts'

const certsUrl = 'https://fixture.cloudflareaccess.com/cdn-cgi/access/certs'
let publicKeys

globalThis.fetch = async (resource) => {
  if (String(resource) === certsUrl) return Response.json(publicKeys)
  throw new Error('Unexpected outbound request in the MCP fixture')
}

async function seed(env, { email, artifactId, title, events }) {
  const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()
  const org = await env.DB.prepare("SELECT id FROM orgs WHERE kind = 'instance'").first()
  if (!user || !org) return Response.json({ error: 'no user or org yet' }, { status: 409 })
  const now = Date.now()
  const statements = [
    env.DB.prepare(
      "INSERT INTO artifacts (id, org_id, owner_id, kind, title, created_at, updated_at) VALUES (?, ?, ?, 'doc', ?, ?, ?)",
    ).bind(artifactId, org.id, user.id, title, now, now),
  ]
  for (let i = 0; i < events; i++) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO events (artifact_id, seq, type, payload, actor_via, actor_user_id, created_at) VALUES (?, ?, 'note.added', ?, 'session', ?, ?)",
      ).bind(artifactId, i + 1, JSON.stringify({ n: i + 1 }), user.id, now),
    )
  }
  await env.DB.batch(statements)
  return Response.json({ userId: user.id })
}

// TC-6a: 今ある文書に、出来事を1つ足す（待つ読み方の確かめ）。
async function addEvent(env, { artifactId }) {
  const last = await env.DB.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE artifact_id = ?')
    .bind(artifactId)
    .first()
  const owner = await env.DB.prepare('SELECT owner_id FROM artifacts WHERE id = ?').bind(artifactId).first()
  await env.DB.prepare(
    "INSERT INTO events (artifact_id, seq, type, payload, actor_via, actor_user_id, created_at) VALUES (?, ?, 'note.added', ?, 'session', ?, ?)",
  )
    .bind(artifactId, last.seq + 1, JSON.stringify({ n: last.seq + 1 }), owner.owner_id, Date.now())
    .run()
  return Response.json({ seq: last.seq + 1 })
}

async function mintKey(env, { userId, scopes }) {
  const now = Date.now()
  const secret = generateApiKey()
  await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO users (id, login_provider, external_id, name, created_at, updated_at) VALUES (?, 'access', ?, 'Frozen Reader', ?, ?)",
    ).bind(userId, `ext-${userId}`, now, now),
    env.DB.prepare(
      "INSERT OR IGNORE INTO orgs (id, kind, name, created_at, updated_at) VALUES ('org-frozen', 'team', 'frozen', ?, ?)",
    ).bind(now, now),
    env.DB.prepare(
      "INSERT OR IGNORE INTO org_members (org_id, user_id, role, created_at) VALUES ('org-frozen', ?, 'member', ?)",
    ).bind(userId, now),
    env.DB.prepare(
      "INSERT OR IGNORE INTO artifacts (id, org_id, owner_id, kind, title, created_at, updated_at) VALUES (?, 'org-frozen', ?, 'doc', 'Frozen doc', ?, ?)",
    ).bind(`doc-${userId}`, userId, now, now),
    env.DB.prepare(
      'INSERT INTO api_keys (id, user_id, name, prefix, hash, scopes, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      `key-${now}`,
      userId,
      'fixture',
      apiKeyDisplayPrefix(secret),
      await hashApiKey(secret),
      JSON.stringify(scopes),
      now + 86_400_000,
      now,
    ),
  ])
  return Response.json({ secret })
}

export default {
  async fetch(request, env, ctx) {
    publicKeys ??= JSON.parse(env.FIXTURE_JWKS ?? '{"keys":[]}')
    if (new URL(request.url).pathname === '/__t1_8a2/seed' && request.method === 'POST') {
      return seed(env, await request.json())
    }
    if (new URL(request.url).pathname === '/__t1_8a2/event' && request.method === 'POST') {
      return addEvent(env, await request.json())
    }
    if (new URL(request.url).pathname === '/__t1_8a2/key' && request.method === 'POST') {
      return mintKey(env, await request.json())
    }
    return worker.fetch(request, env, ctx)
  },
}
