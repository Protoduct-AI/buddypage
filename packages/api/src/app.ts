import { API_STATUS, IMMUTABLE_CACHE_CONTROL, PRODUCT, apiError } from '@app/shared'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { currentPerson } from './auth/person'
import { onError, withDb } from './db/client'
import { looksLikeApiKey, verifyApiKey } from './lib/api-key'
import { requireSameOrigin } from './middleware/csrf'
import { contentOriginOf, securityHeaders } from './middleware/security-headers'
import { loginSlotFor } from './slots'
import { readMailConfig } from './mail/config'
import { mailAdmin, mailPages } from './routes/mail'
import { writeFreeze } from './middleware/write-freeze'
import { oauthPages } from './oauth/consent'
import { oauthGrants } from './oauth/grants'
import { admin } from './routes/admin'
import { apiKeys } from './routes/api-keys'
import { approvals } from './routes/approvals'
import { artifacts } from './routes/artifacts'
import { attachmentRoutes } from './routes/attachments'
import { fileRoutes } from './routes/files'
import { auth } from './routes/auth'
import { billing, billingNotices } from './routes/billing'
import { comments } from './routes/comments'
import { docs } from './routes/docs'
import { boards } from './routes/boards'
import { sheets } from './routes/sheets'
import { slides } from './routes/slides'
import { pages } from './routes/pages'
import { events } from './routes/events'
import { folders } from './routes/folders'
import { projectRoutes } from './routes/projects'
import { org } from './routes/org'
import { orgsRoutes } from './routes/orgs'
import { accountRoutes, isAccountPendingRequest } from './routes/account'
import { publicLinks } from './routes/public'
import { mentionRoutes } from './routes/mentions'
import { artifactPreviewRoutes } from './routes/artifact-previews'
import { notificationRoutes } from './routes/notifications'
import { questionRoutes } from './routes/questions'
import { room } from './routes/room'
import { shares } from './routes/shares'
import { invitationRoutes } from './routes/invitations'
import { versions } from './routes/versions'
import { requireTerms, termsRoutes } from './routes/terms'
import type { AppEnv, PersonResult } from './types'

// 本体のアプリ（Hono）。経路の差し込み口は、全部ここで付ける（SPEC 8.4、10.2 の T1-1）。
// **このファイルと index.ts と types.ts と wrangler.jsonc は T1-1 だけが触る。** あとの作業は、付けてある
// ファイル（routes/*.ts など）の中身を埋める。ログインの門も、このファイルにある。
//
// Worker が先に受ける道は wrangler.jsonc の `run_worker_first`:
//   /api/*、/oauth/*、/s/*、/mcp、/.well-known/*、/fonts/*（書体。下の 9a）
// それ以外は、画面の静的ファイル（packages/web/dist）がそのまま返る。**静的ファイルに無い道**も Worker に来る
// （`not_found_handling` が "none"。画面の道には下の 10 が殻を返し、無い `/assets/…` には 9a が 404 を返す）。
//
// bun のテストは、index.ts ではなくこのファイルを読み込む（index.ts は Durable Object を連れてくる）。

// ---------------------------------------------------------------------------------------------
// ログインの門（SPEC 10.2 の冒頭）。`/api/*` の差し込み口の前に、1回だけ通す。
//
// 確かめる順:
//   (1) `Authorization: Bearer <印>` の印が API キーの形なら、lib/api-key.ts の `verifyApiKey`（T1-8a3）。
//       **その答えで終わる。**「通さない」が返っても (2) には落ちない（Cookie が一緒に付いていても）。
//   (2) それ以外は、auth/person.ts の `currentPerson`（T1-2a）。
// 結果は、通す → `c.set('person', …)`、印が無い・正しくない → 401、確かめられない → 503。
//
// 経路のファイル（routes/*.ts）は、自分ではログインを確かめず、`c.get('person')` を読む。テストでは、
// 経路の前に `c.set('person', …)` をする小さなミドルウェアを入れる。
// ---------------------------------------------------------------------------------------------

/** `Authorization: Bearer <印>` の印。無ければ null。 */
export function bearerToken(c: Context<AppEnv>): string | null {
  const match = /^Bearer[ ]+(\S+)$/i.exec(c.req.header('Authorization') ?? '')
  return match ? match[1] : null
}

/** 門が呼ぶ、2つの確かめ。テストが差し替えられるように、引数で渡す。 */
export interface LoginChecks {
  looksLikeApiKey(token: string): boolean
  verifyApiKey(c: Context<AppEnv>, token: string): Promise<PersonResult>
  currentPerson(c: Context<AppEnv>): Promise<PersonResult>
}

export function createLoginGate(checks: LoginChecks): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = bearerToken(c)
    const result =
      token !== null && checks.looksLikeApiKey(token)
        ? await checks.verifyApiKey(c, token)
        : await checks.currentPerson(c)
    if (result.ok) {
      c.set('person', result.person)
      return next()
    }
    if (result.reason === 'maintenance') {
      return c.json(
        apiError('maintenance', 'Changes are paused for maintenance.', 'Sign in again after the maintenance.'),
        API_STATUS.unavailable,
        { 'Retry-After': '300' },
      )
    }
    if (result.reason === 'not_admitted') {
      // 申し込みの門（クラウド版の招待制。TK-7）。理由は分けない（招待・許したメール・ほかの利用者の有無を教えない）。
      return c.json(
        apiError(
          'signup_closed',
          'Sign-ups are by invitation only right now.',
          'Sign in with the email address that was invited, or ask the person who uses this service to invite you.',
        ),
        API_STATUS.forbidden,
      )
    }
    if (result.reason === 'signup_limited') {
      // 登録の、接続元ごとの上限（クラウド版。TU-6）。数は言わない。
      return c.json(
        apiError(
          'signup_limited',
          'Too many new accounts were created from your network in a short time.',
          'Wait about an hour, then try again. If it still fails, try again the next day.',
        ),
        429,
        { 'Retry-After': '3600' },
      )
    }
    if (result.reason === 'deletion_pending') {
      // 退会の猶予の間（TK-5）。取り消しと状態を読む道だけを通す（経路は `account.pending` を読む。`person` は無い）。
      if (isAccountPendingRequest(c)) {
        c.set('account.pending', { userId: result.userId, requestedAt: result.requestedAt, purgeAt: result.purgeAt })
        return next()
      }
      return c.json(
        {
          ...apiError(
            'account_deletion_pending',
            'This account is scheduled for deletion.',
            'Cancel the deletion in the app before the date to keep using it.',
          ),
          purgeAt: result.purgeAt,
        },
        API_STATUS.forbidden,
        { 'Cache-Control': 'no-store' },
      )
    }
    if (result.reason === 'account_suspended') {
      // 運営が無効にした人（TU-2）。どの道も通さない。理由の言葉と申し立ての宛先だけを返す（運営の人の名前・なぜ、は出さない）。
      return c.json(
        {
          ...apiError(
            'account_suspended',
            'This account has been suspended by the service operators.',
            'Contact the operators to appeal.',
          ),
          hold: { reason: result.hold.reason, appeal: result.hold.appeal },
        },
        API_STATUS.forbidden,
        { 'Cache-Control': 'no-store' },
      )
    }
    if (result.reason === 'anonymous') {
      return c.json(
        apiError('unauthorized', 'Sign in to continue.', 'Sign in, then try again.'),
        API_STATUS.unauthorized,
      )
    }
    // 断った理由を記録する（トークンとメールは記録しない。SPEC 6.1）。
    console.warn('login check unavailable:', result.detail)
    return c.json(
      apiError('login_unavailable', 'We could not check who is signed in.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
}

/** 本体が使う門。 */
export const requirePerson = createLoginGate({ looksLikeApiKey, verifyApiKey, currentPerson })

/** 「無い」の答え（JSON の 404）。画面には渡さない。 */
const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

/** ログインの門より前に置いてよい、`/api` の下の道（ログインも D1 も要らないもの）。これだけ。 */
export const OPEN_API_PATHS = ['/api/health', '/api/config'] as const

/** Worker が自分で答える道（CSRF の守りと D1 を付ける範囲）。 */
const GUARDED = ['/api/*', '/oauth/*', '/s/*'] as const

/** ログインの門より前に付ける差し込み口。テストが、別のものに差し替えられるように引数にしてある。 */
export interface OpenSlots {
  /** `/s` の下。公開リンク（T1-6a）。 */
  publicLinks: Hono<AppEnv>
  /** `/oauth` の下。OAuth の、人が開く道（T1-8a1）。 */
  oauthPages: Hono<AppEnv>
}

export function createApp(open: OpenSlots = { publicLinks, oauthPages }): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  app.onError(onError)

  // 1. 安全のヘッダー。どの応答にも付く。
  app.use('*', securityHeaders)

  for (const path of GUARDED) {
    // 2. 保守のための書き込み止め。
    app.use(path, writeFreeze)
    // 3. CSRF の守り（Cookie つきの書き換えは、同じオリジンからだけ）。
    app.use(path, requireSameOrigin)
  }

  // 4. ログインも D1 も要らない道（OPEN_API_PATHS）。
  // メールの設定が使えない（cloudflare なのに束ねが無いなど。TM-1）ときは 503 と、どの設定か（値は出さない）。
  // Workers には起動の時の差し込み口が無いので、配置の直後の確かめ（ここ）と毎分の定期実行で分かるようにした。
  app.get('/api/health', (c) => {
    const mail = readMailConfig(c.env)
    if (!mail.ok)
      return c.json({ status: 'misconfigured', setting: mail.problem.setting, reason: mail.problem.reason }, 503, {
        'Cache-Control': 'no-store',
      })
    return c.json({ status: 'ok' })
  })
  // 画面が最初に読む設定。秘密は入れない。
  // 差し込んだログイン（クラウド版）の配置だけ、画面がログインの部品を読むための値を、その側が足す
  // （ログインとログアウトの導線。docs/SLOTS.md の 8章）。秘密は入れない決まり（差し込んだ側のテストが見張る）。
  app.get('/api/config', (c) => {
    const body: Record<string, unknown> = {
      product: PRODUCT.name,
      loginProvider: c.env.LOGIN_PROVIDER,
    }
    // 文書の図を描く枠の出どころ（T2b-12）。殻の CSP の frame-src と同じ値（設定が無い・だめなら出さない）。
    const contentOrigin = contentOriginOf(c.env)
    if (contentOrigin) body.contentOrigin = contentOrigin
    const extra =
      c.env.LOGIN_PROVIDER === 'access'
        ? null
        : loginSlotFor(c.env.LOGIN_PROVIDER)?.publicConfig(c.env as unknown as Readonly<Record<string, unknown>>)
    if (extra) {
      for (const [key, value] of Object.entries(extra)) {
        // 本体の項目は、上書きさせない。
        if (key !== 'product' && key !== 'loginProvider' && key !== 'contentOrigin') body[key] = value
      }
    }
    return c.json(body)
  })

  // 5. D1。
  for (const path of GUARDED) app.use(path, withDb)

  // 6. `/api` の外で、ログインの門を通らない道（中で自分で確かめる）。
  //    **前の部分（`/s`、`/oauth`）は、ここで固定する。** 差し込み口の側は、その下の道だけを書く。
  //    こうしておくと、差し込み口のファイルに何を足しても、`/api/…` の道は作れない
  //    （門より前に `/api/…` があると、ログインなしで通る道になる。src/app.test.ts が見張る）。
  //    OAuth の機械用の道は、OAuth の層（oauth/provider.ts）が先に答える。ここまで来たら「無い」。
  //    差し込み口より先に置いて、人が開く道の差し込み口からは答えられないようにする。
  app.all('/oauth/token', notFound)
  app.all('/oauth/register', notFound)
  app.all('/oauth/revoke', notFound)
  app.route('/oauth', open.oauthPages) // T1-8a1
  app.route('/s', open.publicLinks) // T1-6a
  // メールの止めるリンク（TM-1。ログインなし。印で確かめる）。`/api` の外なので、ログインの門も CSRF の守りも
  // 通らない（メールの仕組みのワンクリックは、別のオリジンから Cookie なしで来る）。D1 だけ付ける。
  app.use('/mail/*', withDb)
  app.route('/mail', mailPages)
  // 課金の外からの知らせ（TK-3。差し込みが無ければ 404）。`/api` の外なので、ログインの門も CSRF の守りも通らない
  // （外の仕組みが、別のオリジンから Cookie なしで送る。署名は差し込みの側が確かめる）。書き込み止めの間は 503
  // （送り元がやり直す）。D1 だけ付ける。
  app.use('/billing/*', writeFreeze)
  app.use('/billing/*', withDb)
  app.route('/billing', billingNotices)

  // 7. ログインの門。ここから下の `/api/*` は、`c.get('person')` がある。
  app.use('/api/*', requirePerson)
  // 7a. 規約などへの同意の門（TK-6。差し込み口 `terms` があるときだけ。画面のセッションの人だけ。routes/terms.ts）。
  app.use('/api/*', requireTerms)

  // 8. API の差し込み口（SPEC 6.3）。順番は SPEC の表の順。
  app.route('/api', auth) // T1-2a
  app.route('/api', termsRoutes) // TK-6（規約などへの同意。差し込み口があるときだけ）
  app.route('/api', artifacts) // T1-5a
  app.route('/api', artifactPreviewRoutes) // TH-4（一覧のカードの下見。一覧と同じ権限の条件）
  app.route('/api', attachmentRoutes) // T2a-7（文書の画像を上げる・読む）
  app.route('/api', fileRoutes) // TD-1（文書にファイルを上げる。SPEC_files_v02 の 6.1）
  app.route('/api', docs) // T2a-4（文書の中身を読む・直す・作る。MCP の doc_* と同じ中身）
  app.route('/api', boards) // T3a-4（ボードの中身を読む・直す・作る。MCP の board_* と同じ中身）
  app.route('/api', slides) // TL-3（スライドの中身を読む・直す・作る。MCP の slides_* と同じ中身）
  app.route('/api', sheets) // TS-3（シートの中身を読む・直す・作る。MCP の sheet_* と同じ中身）
  app.route('/api', pages) // TP-3（ページの中身を読む・直す・作る。MCP の page_* と同じ中身）
  app.route('/api', folders) // T1-5a
  app.route('/api', projectRoutes) // T3b
  app.route('/api', shares) // T1-6a
  app.route('/api', invitationRoutes) // TM-2（招待）
  app.route('/api', room) // T1-4a
  app.route('/api', versions) // T1-7a
  app.route('/api', comments) // T1-7b
  app.route('/api', events) // T1-7b
  app.route('/api', apiKeys) // T1-8a3
  app.route('/api', oauthGrants) // T1-8a1
  app.route('/api', org) // T1-10
  app.route('/api', orgsRoutes) // TK-1a（チームの組織を作る・一覧。クラウド版だけ）
  app.route('/api', accountRoutes) // TK-5（退会の申し込み・取り消し・下見。クラウド版だけ）
  app.route('/api', approvals) // T1-8b
  app.route('/api', questionRoutes) // T2a-10（エージェントの質問のカード。人が見る・答える）
  app.route('/api', notificationRoutes) // T2b-1（アプリの中の知らせ。人だけ）
  app.route('/api', mentionRoutes) // T2b-7（メンションの候補・名前・知らせ。人だけ）
  app.route('/api', admin) // T1-4b
  app.route('/api', mailAdmin) // TM-1（メールの状態と、止めたのを戻す。組織の管理者）
  app.route('/api', billing) // TK-3（課金。差し込み口が無ければ 404）

  // 9. どこにも当たらなかった道。
  app.all('/api/*', notFound)
  // `/mcp` と `/.well-known/*` も、OAuth の層（oauth/provider.ts）が先に答える。ここまで来たら「無い」。
  // 確かめていない要求を MCP の道具に渡さないため、ここから mcp/server.ts は呼ばない。
  app.all('/mcp', notFound)
  app.all('/mcp/*', notFound)
  app.all('/.well-known/*', notFound)

  // 9a. 書体（直しの一覧の 63）と、画面の束ね（/assets。SPEC v04 10.2a の表の2）。静的ファイルから取り、
  //     本物のファイル（HTML でない 200）だけを長いキャッシュで返す。無い道は、画面の殻（SPA の index.html）を
  //     返さず、キャッシュなしの 404 にする（どちらの道も `_headers` で immutable を付けているので、殻を返すと、
  //     その道に殻が1年覚えられる）。条件つきの要求（If-None-Match など）は外して聞く（無い道の 304 を、
  //     そのまま通さないため）。
  //     - /fonts/* は run_worker_first で、いつもここを通る。
  //     - /assets/* は run_worker_first に入れない（有るファイルは、Worker を動かさずに静的ファイルが返す。
  //       Cloudflare の数える要求にならない）。`not_found_handling` を "none" にしたので、**無い**ファイルだけが
  //       Worker まで来る（wrangler.jsonc）。
  const hashedStatic = async (c: Context<AppEnv>) => {
    const headers = new Headers(c.req.raw.headers)
    for (const name of ['If-None-Match', 'If-Modified-Since', 'If-Match', 'If-Unmodified-Since', 'If-Range', 'Range'])
      headers.delete(name)
    const asset = await c.env.ASSETS.fetch(new Request(c.req.raw.url, { method: c.req.method, headers }))
    const type = asset.headers.get('Content-Type') ?? ''
    if (asset.status === 200 && !type.toLowerCase().startsWith('text/html')) {
      const res = new Response(asset.body, asset)
      res.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL)
      return res
    }
    await asset.body?.cancel()
    return c.text('Not found', 404, { 'Cache-Control': 'no-store' })
  }
  app.on(['GET', 'HEAD'], '/fonts/*', hashedStatic)
  app.all('/fonts/*', notFound)
  app.on(['GET', 'HEAD'], '/assets/*', hashedStatic)
  app.all('/assets/*', notFound)

  // 10. 残り（`/s/…` や `/oauth/authorize` で上が答えなかったもの、`/d/…`・`/trash` のような画面の道）は、
  //     画面の殻を返す。`not_found_handling` が "none" なので、静的ファイルの層は殻を返さない。ここで `/`（殻）を
  //     取る（`/index.html` は `/` への転送になるため）。GET・HEAD のほかは、今までどおり静的ファイルに渡す。
  //     静的ファイルの応答は、ヘッダーを書き換えられない。安全のヘッダーを付けられるように、写しを返す。
  app.notFound(async (c) => {
    const method = c.req.method
    const request =
      method === 'GET' || method === 'HEAD'
        ? new Request(new URL('/', c.req.raw.url), { method, headers: c.req.raw.headers })
        : c.req.raw
    const asset = await c.env.ASSETS.fetch(request)
    return new Response(asset.body, asset)
  })

  return app
}

export const app = createApp()
