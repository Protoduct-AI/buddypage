import type { ApiKeyScope, OAuthScope } from '@app/shared'
import type { DrizzleD1Database } from 'drizzle-orm/d1'

/** Worker bindings + secrets/vars. Secrets come from `.dev.vars` locally and `wrangler secret put`
 *  when deployed; plain vars live in wrangler.jsonc `vars`. Everything here is declared in
 *  wrangler.jsonc (T1-1 owns both files — later tasks do not edit them). */
export interface Bindings {
  // --- storage (SPEC 5.1) ---
  /** D1: users, orgs, artifacts, shares, comments, versions, OAuth ledger, approvals, audit log. */
  DB: D1Database
  /** R2: version snapshots, images, exports. Keys are content hashes. */
  FILES: R2Bucket
  /** KV: browser sessions. */
  SESSIONS: KVNamespace
  /** KV: storage for the OAuth provider library. Never the source of truth (the D1 ledger is). */
  OAUTH_KV: KVNamespace
  /** Durable Object: one room per document or board. */
  ROOM: DurableObjectNamespace
  /** Static assets (the web app). */
  ASSETS: Fetcher
  /** 計算だけの Worker（TS-2b。packages/calc）へのサービスの束ね（RPC）。置かないときは無い（シートの計算の結果を返さない。
   *  src/sheet/calc.ts）。 */
  CALC?: import('@app/calc/wire').CalcService

  // --- rate limits (SPEC 5.1, 7.3). Typed optional so that a missing binding is a runtime fact the
  // caller must handle: an entrance whose limiter is not bound refuses the request. ---
  RL_REGISTER?: RateLimit
  RL_TOKEN?: RateLimit
  RL_AUTHORIZE?: RateLimit
  RL_MCP?: RateLimit
  /** `get_events` の待つ読み方（TC-6a）。実際に待ちに入る呼び出しだけを、人ごとに数える。 */
  RL_MCP_WAIT?: RateLimit
  RL_ROOM_TICKET?: RateLimit
  RL_WRITE?: RateLimit
  RL_PUBLIC?: RateLimit
  RL_UPLOAD?: RateLimit
  RL_EXPORT?: RateLimit

  // --- vars ---
  /** The app's own origin, e.g. "https://app.example.com". Never derived from the Host header. */
  PUBLIC_ORIGIN: string
  /** Who signs people in for this deployment: "access" (self-host, built in). Another value works only when the
   *  deployment's entry installs a login slot for it (src/slots.ts). One only. */
  LOGIN_PROVIDER: string
  /** Cloudflare Access (self-host). */
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  /** セルフホストの組織の owner になる人のメール（SPEC 9.1）。Access が確かめたメールと比べる。
   *  無い・置き換え前の値（REPLACE_WITH_…）・メールの形でないとき、セルフホストでは誰も入れずに 503。
   *  読むのは T1-2a（currentPerson が ensureUser に渡す）。クラウド版では使わない。 */
  BOOTSTRAP_OWNER_EMAIL?: string
  /** "1" → writes answer 503 + Retry-After (maintenance). */
  WRITE_FREEZE?: string
  /**
   * プロジェクトの切り替え（SPEC_projects 10章。`on` のときだけ入る。無い・ほかの値は `off`）。`off` の間は、新しい動き
   * （中のフォルダを消したときの行き先が1つ上、上限 `topFolders` の確かめ、プロジェクトの口）を止める。フォルダの口の
   * 判定は、切り替えではなく、そのフォルダのプロジェクトの形で選ぶ（lib/projects.ts）。
   */
  PROJECTS_MODE?: string
  /**
   * 中身の Worker（packages/content）のオリジン（SPEC v07 4.2、v08 の T2b-12）。文書の図を描く枠の出どころ。
   * あるときだけ、殻の CSP の `frame-src` がこれ1つになり、画面が図を描く。無い・形が違う・本体と同じなら、図は文のまま。
   * 画面の静的ファイルの `_headers` にも、ビルドのときに同じ値を渡す（packages/web の vite の設定の CONTENT_ORIGIN）。
   */
  CONTENT_ORIGIN?: string
  /** メールの送る所（TM-1。mail/config.ts）: "none"（既定。無い・空も none）か "cloudflare"。 */
  MAIL_PROVIDER?: string
  /** 送り元の住所（cloudflare のときだけ。配置の設定の1つだけ。Cloudflare に載せた送り元のドメインの住所）。 */
  MAIL_FROM?: string
  /** Cloudflare のメール送信の束ね（`"send_email": [{ "name": "MAIL" }]`。cloudflare のときだけ）。 */
  MAIL?: SendEmail
  /** 招待メールの全体の上限と、登録したての人の枠（SPEC_open_abuse_v01 の TU-3。JSON。mail/config.ts の readMailCaps）。 */
  MAIL_CAPS?: string | Record<string, unknown>

  // --- secrets (SPEC 9.3) ---
  // The cloud login's own settings are not declared here; its slot reads them (docs/SLOTS.md 8).
  /** HMAC key for signed session cookies. */
  SESSION_SECRET?: string
  /** HMAC key for room connection tickets. Distinct from SESSION_SECRET. */
  ROOM_TICKET_SECRET?: string
  /** 公開リンクの印を閉じる鍵と、公開の添付の署名の道の鍵（T2b-8。lib/link-secret.ts）。ほかの秘密とは別の値。 */
  LINK_TOKEN_KEY?: string
  /** 鍵を替える間だけ置く、前の `LINK_TOKEN_KEY`（読むだけに使う。docs/self-host.md の「鍵を替える」）。 */
  LINK_TOKEN_KEY_PREVIOUS?: string
}

// ---------------------------------------------------------------------------------------------
// 「誰か」（SPEC 10.2 の冒頭）。型は T1-1 が置き、あとの作業は変えない。
//
// 確かめた道（via）ごとに、持つ項目が決まる。あり得ない組み合わせは、型で書けない
// （例: セッションに範囲を付ける、API キーにログインの提供元を付ける。src/types.typecheck.ts が見張る）。
// 組織は入れない: 権限の関数（authz）が、所属から引く。
// ---------------------------------------------------------------------------------------------

/** どの道で確かめたか。 */
export type PersonSource = 'session' | 'api_key' | 'oauth'

/** ログインの提供元（データの値）。値の並びは login-providers.ts。 */
import type { LoginProvider } from './login-providers'
export type { LoginProvider }

/** 画面から来た人（セッション）。範囲は無い＝人としての全部。 */
export interface SessionPerson {
  via: 'session'
  /** `users.id` */
  userId: string
  loginProvider: LoginProvider
  /**
   * ログインの提供元が、この要求で名前を渡したか（TV-2）。渡す人の名前は、要求のたびに提供元の名前で上書きされる
   * （db/ensure-user.ts）ので、画面から変えさせない（`PUT /api/me/name` は 409）。無い（undefined）は渡していない。
   */
  nameFromLogin?: boolean
  scopes?: never
  credentialId?: never
  clientId?: never
}

/** API キーで来た呼び出し。`userId` は、キーの持ち主。 */
export interface ApiKeyPerson {
  via: 'api_key'
  userId: string
  /** キーの範囲（読む／書く／共有／削除）。言葉は @app/shared の scopes.ts。`offline_access` は書けない。 */
  scopes: readonly ApiKeyScope[]
  /** API キーの ID（`api_keys.id`）。秘密そのものではない。 */
  credentialId: string
  loginProvider?: never
  clientId?: never
}

/** OAuth（MCP）で来たエージェント。`userId` は、許可を出した人。 */
export interface OAuthPerson {
  via: 'oauth'
  userId: string
  /** 同意した権限の言葉。言葉は @app/shared の scopes.ts。`artifacts:delete` は書けない（SPEC 7.3）。 */
  scopes: readonly OAuthScope[]
  /** OAuth の許可の ID（`oauth_grants.id`）。 */
  credentialId: string
  /** クライアントの ID。 */
  clientId: string
  loginProvider?: never
}

export type Person = SessionPerson | ApiKeyPerson | OAuthPerson

/** 「誰か」を確かめた結果。ログインの門（app.ts）が、これを状態コードに直す。 */
export type PersonResult =
  | { ok: true; person: Person }
  /** 印（Cookie、トークン、キー）が無い、または正しくない → 401。 */
  | { ok: false; reason: 'anonymous' }
  /** 確かめられない（鍵を取れない、D1 に聞けない、設定が無い、まだ作っていない）→ 503。`detail` は記録用の短い印
   *  （トークン・キー・メールを入れない）。 */
  | { ok: false; reason: 'unavailable'; detail: string }
  /** 書き込み止め（WRITE_FREEZE）の間に、初めての人が入ろうとした（利用者の行を作れない）→ 503 と保守の本文。 */
  | { ok: false; reason: 'maintenance' }
  /** 申し込みの門（クラウド版の招待制。TK-7）が、まだ利用者でない人を入れなかった → 403 `signup_closed`。
   *  利用者の行は作っていない。答えは、どの理由でも同じ（招待・許したメール・ほかの利用者の有無を教えない）。 */
  | { ok: false; reason: 'not_admitted' }
  /** 短い間に、同じ接続元からの新しい登録が多すぎて、まだ利用者でない人を今は入れなかった（クラウド版。TU-6）→ 429
   *  `signup_limited`。利用者の行は作っていない。待てば入れる。もう居る人には起きない。 */
  | { ok: false; reason: 'signup_limited' }
  /** 退会の猶予の間の人（TK-5。クラウド版）→ 403 `account_deletion_pending`。取り消しと状態を読む道
   *  （routes/account.ts の `ACCOUNT_PENDING_PATHS`）だけは通す（門が `account.pending` に入れる）。 */
  | { ok: false; reason: 'deletion_pending'; userId: string; requestedAt: number; purgeAt: number }
  /** 運営が無効にした人（SPEC_open_abuse_v01 の TU-2。クラウド版）→ 403 `account_suspended`。`hold` は理由の言葉と
   *  申し立ての宛先だけ。どの道も通さない（退会の取り消しの道も）。API キーと OAuth の答えは変えない（401・invalid_token）。 */
  | { ok: false; reason: 'account_suspended'; hold: { reason: string; appeal: string | null } }

/** Hono context variables set by middleware (`c.get(…)` / `c.set(…)`).
 *
 *  あとの作業が変数を足すときは、**このファイルを書き換えず、自分のファイルで型を足す**
 *  （interface の宣言の合成。だから、ここは `type` ではなく `interface` にしてある）:
 *
 *      // 例: packages/api/src/room/ticket.ts
 *      declare module '../types' {
 *        interface Variables {
 *          'room.ticket'?: string
 *        }
 *      }
 *
 *  足した変数は、プログラム全体の `c.get('room.ticket')` に型が付く。**名前の頭に、作業の印を付ける**
 *  （`room.`、`idempotency.` など。同じ名前を同じ型で2つの作業が足すと、型の検査では気づけないため）。
 *  くわしくは docs/SLOTS.md の 3.2。 */
export interface Variables {
  db: DrizzleD1Database
  /** Who is signed in. Set by the login gate (requirePerson in app.ts) for every /api/* route behind
   *  it. Route modules read it and never authenticate on their own; tests inject it with a tiny
   *  middleware. */
  person: Person
}

export type AppEnv = { Bindings: Bindings; Variables: Variables }
