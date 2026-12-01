// T1-8a1 の workerd テスト用の入口。本物の Worker の入口（src/index.ts の `withOAuth(本体のアプリ)`）をそのまま
// 使う。足しているのは、(1) Access の公開鍵の答え（手元の鍵。外へは取りに行かない）と、(2) 台帳の行の数を読む
// 道（`/__t1_8a1/ledger`）だけ。本番の入口ではない。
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
    if (new URL(request.url).pathname === '/__t1_8a1/ledger') {
      return Response.json(await env.DB.prepare(COUNTS).first())
    }
    return worker.fetch(request, env, ctx)
  },
}
