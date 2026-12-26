// T1-8a1 の workerd テスト用の入口。本物の Worker の入口（src/index.ts の `withOAuth(本体のアプリ)`）をそのまま
// 使う。足しているのは、(1) Access の公開鍵の答え（手元の鍵。外へは取りに行かない）と、(2) 台帳の行の数を読む
// 道（`/__t1_8a1/ledger`）と、許可の寿命（TA-4。SPEC v08 2g.10）を見るための道（`/__t1_8a1/grants`: 台帳と KV の
// 許可の期限を読む、`/__t1_8a1/age`: 台帳の期限だけを縮める、`/__t1_8a1/active`: 利用者を無効・有効にする）だけ。
// 本番の入口ではない。
import worker from '../../../src/index.ts'

export { ArtifactRoom } from '../../../src/index.ts'

const certsUrl = 'https://fixture.cloudflareaccess.com/cdn-cgi/access/certs'
let publicKeys

globalThis.fetch = async (resource) => {
  if (String(resource) === certsUrl) return Response.json(publicKeys)
  throw new Error('Unexpected outbound request in the OAuth fixture')
}

const COUNTS = `SELECT
  (SELECT count(*) FROM oauth_consents) AS consents,
  (SELECT count(*) FROM oauth_grants) AS grants,
  (SELECT count(*) FROM oauth_grants WHERE revoked_at IS NOT NULL) AS revoked,
  (SELECT count(*) FROM oauth_auth_codes) AS codes,
  (SELECT count(*) FROM oauth_auth_codes WHERE used_at IS NOT NULL) AS usedCodes,
  (SELECT count(*) FROM oauth_access_tokens) AS access,
  (SELECT count(*) FROM oauth_refresh_tokens) AS refresh`

export default {
  async fetch(request, env, ctx) {
    publicKeys ??= JSON.parse(env.FIXTURE_JWKS ?? '{"keys":[]}')
    const url = new URL(request.url)
    if (url.pathname === '/__t1_8a1/ledger') {
      return Response.json(await env.DB.prepare(COUNTS).first())
    }
    if (url.pathname === '/__t1_8a1/grants') {
      const { results } = await env.DB.prepare(
        'SELECT id, user_id, client_id, expires_at, revoked_at FROM oauth_grants ORDER BY created_at',
      ).all()
      const out = []
      for (const g of results) {
        const kv = await env.OAUTH_KV.get(`grant:${g.user_id}:${g.id}`, { type: 'json' })
        out.push({ ...g, kvExpiresAt: kv?.expiresAt === undefined ? null : kv.expiresAt * 1000 })
      }
      return Response.json(out)
    }
    if (url.pathname === '/__t1_8a1/age' && request.method === 'POST') {
      const ms = Number(url.searchParams.get('ms'))
      await env.DB.prepare('UPDATE oauth_grants SET expires_at = expires_at - ?1 WHERE revoked_at IS NULL').bind(ms).run()
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/__t1_8a1/active' && request.method === 'POST') {
      await env.DB.prepare('UPDATE users SET is_active = ?1').bind(url.searchParams.get('value') === '1' ? 1 : 0).run()
      return new Response(null, { status: 204 })
    }
    return worker.fetch(request, env, ctx)
  },
}
