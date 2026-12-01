// 手元だけの「作り物の Access のログイン」（T1-11）。**本物の入口ではない。配る束には入らない**
// （test/bundle.test.ts が `/__local` を見張る）。wrangler.local-login.jsonc だけが使う。
//
// 本物の Worker（src/index.ts）をそのまま包み、Cloudflare Access の代わりをする:
// - `GET /__local/login?as=<メール>&name=<表示名>&to=<道>`: その人として入る（Cookie を置き、`to` へ戻す）。
// - `GET /__local/logout`: 出る。
// - ほかの要求: Cookie があれば、この Worker が起動のたびに作る鍵で、Access と同じ形の JWT に署名して
//   `Cf-Access-Jwt-Assertion` に付ける。本体は、いつもどおり公開鍵（作り物の発行元の certs）で確かめる。
//   本体の確かめ（発行元・aud・期限・署名）は、何も変えずに通る。
// - `POST /__local/agent-board-edit/<ボードの ID>`（T3a-6）: 入っている人が頼んだエージェント（鍵の券のまね）として、ボードに
//   書く。本体の board_edit（T3a-4）が呼ぶのと同じ、部屋の `/internal/edit` に、体（`create` か `ops`）をそのまま渡す。部屋は、
//   頼んだ人の今の役割を自分で聞き直してから書く（編集・持ち主だけ）。画面の「書いています」と「完了」（W18）の確かめに使う。
// 鍵は、この実行の中だけにある（ファイルにも記録にも出さない）。
import { eq } from 'drizzle-orm'
import worker, { ArtifactRoom } from '../../../src/index.ts'
import { primaryDb } from '../../../src/db/client'
import { users } from '../../../src/db/schema'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../../../src/room/wire'

export { ArtifactRoom }

const COOKIE = 'local_login'
const KID = 'local-login'
let keyPair
let publicJwk

async function ensureKeys() {
  if (keyPair) return
  keyPair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )
  publicJwk = { ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' }
}

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input)
  if (/^https:\/\/local-login\.cloudflareaccess\.com\/cdn-cgi\/access\/certs$/.test(url)) {
    await ensureKeys()
    return Response.json({ keys: [publicJwk] })
  }
  return realFetch(input, init)
}

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
const b64urlText = (text) => b64url(new TextEncoder().encode(text))

async function sign(env, who) {
  await ensureKeys()
  const now = Math.floor(Date.now() / 1000)
  const header = b64urlText(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: KID }))
  const claims = b64urlText(
    JSON.stringify({
      iss: `https://${env.ACCESS_TEAM_DOMAIN}`,
      aud: [env.ACCESS_AUD],
      sub: `local:${who.email}`,
      email: who.email,
      ...(who.name ? { name: who.name } : {}),
      iat: now,
      nbf: now - 5,
      exp: now + 300,
    }),
  )
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    keyPair.privateKey,
    new TextEncoder().encode(`${header}.${claims}`),
  )
  return `${header}.${claims}.${b64url(signature)}`
}

function readCookie(request) {
  const raw = request.headers.get('cookie') ?? ''
  for (const part of raw.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name !== COOKIE) continue
    try {
      const who = JSON.parse(decodeURIComponent(rest.join('=')))
      if (typeof who.email === 'string' && who.email.includes('@')) return who
    } catch {
      return null
    }
  }
  return null
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === '/__local/login') {
      const email = (url.searchParams.get('as') ?? '').trim().toLowerCase()
      if (!email.includes('@')) return new Response('as=<email> is required', { status: 400 })
      const name = (url.searchParams.get('name') ?? '').trim().slice(0, 100)
      const to = url.searchParams.get('to') ?? '/'
      const value = encodeURIComponent(JSON.stringify({ email, name }))
      return new Response(null, {
        status: 303,
        headers: {
          location: to.startsWith('/') && !to.startsWith('//') ? to : '/',
          'set-cookie': `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax`,
        },
      })
    }
    if (url.pathname === '/__local/logout') {
      return new Response(null, {
        status: 303,
        headers: { location: '/', 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` },
      })
    }
    const agentEdit = /^\/__local\/agent-board-edit\/([A-Za-z0-9-]{1,64})$/.exec(url.pathname)
    if (agentEdit && request.method === 'POST') {
      const who = readCookie(request)
      if (!who) return new Response('sign in first', { status: 401 })
      const [row] = await primaryDb(env.DB)
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, who.email))
        .limit(1)
      if (!row) return new Response('unknown user', { status: 401 })
      const id = agentEdit[1]
      const body = await request.json()
      const actor = { actorVia: 'api_key', actorUserId: row.id, actorCredentialId: 'local-agent', requestedBy: row.id }
      const res = await roomStub(env, id).fetch(
        roomRequest(id, ROOM_PATH.edit, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [ROOM_HEADER.user]: row.id, [ROOM_HEADER.kind]: 'board' },
          body: JSON.stringify({ ...body, actor }),
        }),
      )
      return new Response(res.body, res)
    }
    const headers = new Headers(request.headers)
    // 外から来た Access のヘッダーは、いつも捨てる（作り物の Cookie だけが、人を決める）。
    headers.delete('cf-access-jwt-assertion')
    const who = readCookie(request)
    if (who) headers.set('cf-access-jwt-assertion', await sign(env, who))
    return worker.fetch(new Request(request, { headers }), env, ctx)
  },
  scheduled: worker.scheduled,
}
