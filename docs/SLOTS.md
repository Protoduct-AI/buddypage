# 差し込み口の一覧（あとの作業の人向け）

T1-1 が用意した「空の場所」の一覧。**自分の行のファイルを埋めれば、`src/index.ts`、`src/app.ts`、`wrangler.jsonc`、`router.tsx`、`tokens/` を触らずに済む。** 足りないものがあったら、自分で足さずに、止めて仕様設計に言う（SPEC 10.2「触るものに無いファイルは触らない」）。

道の名前・知らせの種類・時刻・頻度の数字は、T1-1 が置いた案を、仕様設計が認めたもの（SPEC v02 の 14章「T1-1 の報告を受けて」）。**この文書が正。** 変えたいときは、仕様設計に言う。

## 0. どの作業にも当てはまること（SPEC 10.2 の冒頭）

- **テストの型の検査**: 段1では、`src/` の中のテスト（`*.test.ts`、`src/test/`）は、型の検査の対象外（Glance と同じ）。workerd（`packages/api/test/`）・ブラウザー（`e2e/`）・スクリプト（`scripts/`）のテストは検査する。型で守りたい決まりは、テストではないファイルに書く（見本: `packages/api/src/types.typecheck.ts`）。
- **既定の見た目 C は、本人の選択が出るまでの仮。** 書体のファイル、仮の印とアイコン（favicon）、幕の色（窓の後ろを暗くする色）は T1-12。それまで、書体は端末のもので出る。幕の色は、3か所だけ理由つきで直書きを許してある（`components/ui/` の `dialog`・`alert-dialog`・`sheet`）。

## 1. T1-1 だけが触るファイル

| ファイル                                                                            | 中身                                                                                                                                            |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api/wrangler.jsonc`                                                       | 束ね（下の 2章）                                                                                                                                |
| `packages/api/src/index.ts`                                                         | Worker の入口。Durable Object のクラスを出す。OAuth の層で包む。定期実行を振り分けに渡す                                                        |
| `packages/api/src/app.ts`                                                           | 経路の差し込み口（下の 3章）。安全のヘッダー、書き込み止め、CSRF、D1、ログインの門の順番。**ログインの門そのもの**（`requirePerson`。下の 3.1） |
| `packages/api/src/types.ts`、`types.typecheck.ts`                                   | 束ねと設定の型（`Bindings`）。**「誰か」の型**（`Person`、`PersonResult`。下の 3.1）と、その型の確かめ                                          |
| `packages/web/src/router.tsx`                                                       | 画面の差し込み口（下の 5章）                                                                                                                    |
| `packages/web/src/tokens/`                                                          | デザイントークンと、見た目の切り替え                                                                                                            |
| `packages/web/src/tailwind.css`                                                     | 部品の名前（`bg-background` など）とトークンの割り当て                                                                                          |
| `packages/web/src/components/ui/`                                                   | 共通の部品（shadcn/ui）。トークンを引く形に直してある。**T1-1 の後は、持ち主を順に渡す**（下の 5章）                                            |
| `packages/web/vite.config.ts`、`index.html`                                         | 名前と見た目を1か所の設定から入れる。`_headers` を作る                                                                                          |
| `packages/shared/src/product.ts`、`security-headers.ts`                             | 製品の名前、安全のヘッダー                                                                                                                      |
| `scripts/`、`playwright.config.ts`、`biome.json`（T1-4a が決まりを1つ足す所を除く） | 検査とテストの起動                                                                                                                              |

## 2. 束ね（`wrangler.jsonc` と `src/types.ts` の `Bindings`）

| 名前                                                                                                           | 種類                               | 使う作業                                     |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------- |
| `DB`                                                                                                           | D1                                 | T1-3 から全部                                |
| `FILES`                                                                                                        | R2                                 | T1-5a（`lib/storage.ts`）、T1-7a（版の写し） |
| `SESSIONS`                                                                                                     | KV                                 | T1-2a、T3b（毎時の cron の続きの印 `cron:projects-sharing:cursor`。消すときは `cron:` の鍵を残す）|
| `OAUTH_KV`                                                                                                     | KV                                 | T1-8a1（ライブラリの保存。正本にしない）     |
| `ROOM` → `ArtifactRoom`                                                                                        | Durable Object（SQLite つき）      | T1-4a、T1-4b                                 |
| `ASSETS`                                                                                                       | 画面の静的ファイル                 | —                                            |
| `RL_REGISTER`（1分10回）、`RL_TOKEN`（60回）、`RL_AUTHORIZE`（30回）                                           | Rate Limiting                      | T1-8a1（数字は試作D）                        |
| `RL_MCP`（120回。**仮の値**）                                                                                  | Rate Limiting                      | T1-8a2                                       |
| `RL_MCP_WAIT`（30回。**仮の値**。人ごと、`get_events` で実際に待ちに入る呼び出しだけ）                       | Rate Limiting                      | TC-6a                                        |
| `RL_ROOM_TICKET`（60回。**仮の値**）                                                                           | Rate Limiting                      | T1-4a                                        |
| `RL_WRITE`（120回。**仮の値**）、`RL_PUBLIC`（120回。**仮の値**）                                              | Rate Limiting                      | T1-5a ほか、T1-6a                            |
| `RL_UPLOAD`（10回。**仮の値**。Glance の数字）、`RL_EXPORT`（10回。**仮の値**）                                | Rate Limiting                      | 段2a、段2b                                   |
| 定期実行 `* * * * *`、`17 * * * *`、`0 3 * * *`                                                                | Cron                               | 下の 4章                                     |
| `PUBLIC_ORIGIN`、`LOGIN_PROVIDER`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`BOOTSTRAP_OWNER_EMAIL`、`WRITE_FREEZE` | 設定（`wrangler.jsonc` の `vars`） | T1-2a ほか                                   |
| `SESSION_SECRET`、`ROOM_TICKET_SECRET`（クラウド版のログインの秘密は、本体に無い。8章）                         | 秘密（`.dev.vars`）                | T1-2a、T1-4a、TO-1a                          |

Rate Limiting は「束ねが無ければ、その入口を断る」（SPEC 7.3）。型では `?` を付けてあるので、呼ぶ側が必ず「無いとき」を書く。

**仮の値**と書いた7つの数字は、根拠が無い。使う作業は、足りるか・きつすぎるかを報告に書く。T1-11 で、見直しが要るかをまとめて報告する。

**`BOOTSTRAP_OWNER_EMAIL`**（セルフホストだけ。SPEC 9.1）: 組織の owner になる人のメール。Access が確かめたメールと比べる（「最初に入った人が owner」は、やめた）。**設定が無い・置き換え前の値（`REPLACE_WITH_…`）のまま・メールの形でないとき、セルフホスト（`LOGIN_PROVIDER` が `access`）では、誰も入れずに 503 で断る。** 読むのは **T1-2a**（`currentPerson` が `ensureUser` に渡す）。値の確かめの関数は **T1-3** が `db/` に置く（T1-2a は、それを呼ぶ）。差し込んだログインの配置では使わない。手元で試すときは、`packages/api/.dev.vars` に書ける（見本は `.dev.vars.example`。本物のメールは、見本にもリポジトリにも書かない）。いまは、ログインの門が全部 503 なので、この設定はまだ読まれていない。

## 3. API（`packages/api/src/`）

`app.ts` が、下のファイルの Hono のアプリを付けてある。**経路は、ファイルの中で足す。前の部分は `app.ts` が固定している**: `/api` の下のファイルは `/api` を除いた道を書く（例: `artifacts.get('/artifacts', …)`）。`routes/public.ts` は `/s` を除いた道、`oauth/consent.ts` は `/oauth` を除いた道を書く。

| ファイル（出しているもの）                                              | 作業                               | 経路（SPEC 6.3）                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth/person.ts`（`currentPerson`）                                     | T1-2a                              | 「今ログインしているのは誰か」（セッションの道）。いまは「確かめられない」を返す。返す型は変えない（3.1） **条件 → 7章の 2**                                                                                                                                                                                                                    |
| `lib/api-key.ts`（`looksLikeApiKey`、`verifyApiKey`、`checkApiKey`、`API_KEY_PREFIX`） | T1-8a3（実装済み） | API キーの確かめ。無効なキーは 401、データベースで確かめられない場合は 503。Hono の外からは `checkApiKey` を使う。接頭辞 `appk_` は製品名によらず固定（SPEC 7.3） |
| `auth/csp.ts`（`loginCspExtras`）                                       | T1-2a（形）、TO-1a（差し込み口へ） | ログインの提供元のために CSP に足す先。本体（Access）は何も足さない。足すのは差し込んだログイン（8章）だけ |
| `middleware/csrf.ts`、`write-freeze.ts`、`security-headers.ts`          | T1-2a（`middleware/` の持ち主）    | CSRF の守りは T1-1 で生かしてある（Glance のものを切り出した）。断るときの本文は、いまは `{ "error": "csrf" }`。`{ error, message, fix }` に揃えるのは T1-2a **条件（レビュー1回目）→ 7章の 1**                                                                                                                                                 |
| `routes/auth.ts`（`auth`）                                              | T1-2a                              | `GET /api/me`                                                                                                                                                                                                                                                                                                                                   |
| `authz/`（`index.ts`、`access.ts`、`resolve.ts`）                       | T1-3（できている）                 | 権限の判定。**読み込むのは入口の `authz/index.ts` だけ**（`authorize`、`authorizeMany`、`roomAccess`、`authorizeLink`、`visibleArtifacts`、`denyResponse` ほか）。**手引きは `packages/api/src/authz/README.md`**（入口の一覧、操作の言葉、答えの形、一覧・部屋・テストの書き方）。断るときは、必ず `denyResponse` を通す（**条件 → 7章の 8**） |
| `db/schema.ts`、`drizzle/`                                              | T1-3（できている）                 | 表（24個）と移行。**表や列が足りないと分かったら、自分で足さない。止めて知らせる**（移行を作り直すのは T1-3 のスレッド。**条件 → 7章の 8**）                                                                                                                                                                                                    |
| `db/client.ts`                                                          | T1-3（できている）                 | D1 のつなぎ。**主だけを読む。D1 の Sessions API（`withSession`）を呼ばない**（読み取りの複製をコードでも止めた。SPEC 5.1）。経路の中では `c.get('db')`。**Hono の外（部屋、OAuth の層、定期実行）で D1 を使うときは `primaryDb(env.DB)`。`drizzle(env.DB)` と書くと、テストが落ちる**                                                           |
| `db/ensure-user.ts`（`ensureUser`）                                     | T1-3（できている）。呼ぶのは T1-2a | 確かめた人を `users` と組織に入れる。人は「ログインの出どころ＋その中の ID」で決まる（メールでは決めない）。セルフホストの owner は `BOOTSTRAP_OWNER_EMAIL` の人（2章）                                                                                                                                                                         |
| `db/repo.ts`                                                            | T1-3（できている）                 | 利用者と所属を読む（`getUserById`、`getUserByIdentity`、`listMemberships`。`GET /api/me` 用）                                                                                                                                                                                                                                                   |
| `db/actor.ts`（`actorOf`）                                              | T1-3（できている）                 | 「だれがしたか」の4つの列を、`c.get('person')` から作る（**条件 → 7章の 8**）                                                                                                                                                                                                                                                                   |
| `db/hash.ts`（`sha256Hex`）                                             | T1-3（できている）                 | 秘密の値（API キー、OAuth の券、公開リンクの印）のハッシュ。D1 には、これだけを置く                                                                                                                                                                                                                                                             |
| `db/seed.ts`                                                            | T1-3（できている）                 | テスト用の種まき（`seedUser`、`seedOrg`、`seedArtifact` ほか）。**テストだけが読み込む。本体からは読み込まない**                                                                                                                                                                                                                                |
| `lib/hmac.ts`                                                           | T1-2a か T1-4a（先に使うほう）     | 署名の部品（Glance のまま）。**条件 → 7章の 5**                                                                                                                                                                                                                                                                                                 |
| `routes/artifacts.ts`（`artifacts`）                                    | T1-5a                              | `/api/artifacts…`、`/api/trash`                                                                                                                                                                                                                                                                                                                 |
| `routes/folders.ts`（`folders`）                                        | T1-5a                              | `/api/folders`                                                                                                                                                                                                                                                                                                                                  |
| `routes/shares.ts`（`shares`）                                          | T1-6a                              | `/api/artifacts/:id/shares`、`/api/shares/:id`。**条件 → 7章の 9**                                                                                                                                                                                                                                                                              |
| `routes/public.ts`（`publicLinks`）                                     | T1-6a                              | **`/s` の下に固定**（`/api` の外。ログインの門を通らない）。ファイルの中では `/s` を除いた道を書く: `/:token`、`/:token/attachments/:hash`                                                                                                                                                                                                      |
| `routes/room.ts`（`room`）                                              | T1-4a                              | `POST …/room-ticket`、`GET …/room`（WebSocket）、`POST …/compact`（TC-2）                                                                                                                                                                                                                                                                                                 |
| `room/room.ts`（`ArtifactRoom`）                                        | T1-4a                              | 部屋。クラスの名前は変えない。いまは 503                                                                                                                                                                                                                                                                                                        |
| `room/notify.ts`（`notifyRoom`）                                        | T1-4a（中身）、T1-4b（やり直し）   | 部屋への知らせ。いまは何もしない。**T1-5a・T1-6a は、いまから呼んでよい**                                                                                                                                                                                                                                                                       |
| `room/snapshot.ts`                                                      | T1-4a（呼び出し口）、T1-7a（中身） | 空                                                                                                                                                                                                                                                                                                                                              |
| `routes/versions.ts`（`versions`）                                      | T1-7a                              | `/api/artifacts/:id/versions…`                                                                                                                                                                                                                                                                                                                  |
| `routes/comments.ts`（`comments`）                                      | T1-7b                              | `/api/artifacts/:id/threads`、`/api/threads/:id…` **条件 → 7章の 6・10**                                                                                                                                                                                                                                                                        |
| `routes/events.ts`（`events`）                                          | T1-7b                              | `/api/artifacts/:id/events`。**条件 → 7章の 10**                                                                                                                                                                                                                                                                                                |
| `routes/api-keys.ts`（`apiKeys`）                                       | T1-8a3                             | `/api/api-keys`                                                                                                                                                                                                                                                                                                                                 |
| `oauth/provider.ts`（`withOAuth`）                                      | T1-8a1                             | Worker の入口を包む。いまは「そのまま返す」 **条件 → 7章の 3**                                                                                                                                                                                                                                                                                  |
| `oauth/consent.ts`（`oauthPages`）                                      | T1-8a1                             | **`/oauth` の下に固定**（`/api` の外）。ファイルの中では `/oauth` を除いた道を書く: `/authorize`。機械用の3つ（`/oauth/token`・`register`・`revoke`）は、ここに足しても届かない                                                                                                                                                                 |
| `oauth/grants.ts`（`oauthGrants`）                                      | T1-8a1                             | `/api/oauth-grants`。**条件 → 7章の 13**                                                                                                                                                                                                                                                                                                        |
| `mcp/server.ts`（`mcpHandler`）、`mcp/tools/`                           | T1-8a2                             | `/mcp`。**OAuth の層（`withOAuth`）からだけ呼ばれる。** `app.ts` は呼ばない。**API キーで来た `/mcp` の要求も、OAuth の層が形（`looksLikeApiKey`）を見分けて通す**（T1-8a1・T1-8a2 の仕事。`app.ts` の門は `/api/*` だけ） **条件 → 7章の 3・11**                                                                                               |
| `routes/org.ts`（`org`）                                                | T1-10                              | `/api/org`、`/api/org/members`。**条件 → 7章の 12**                                                                                                                                                                                                                                                                                             |
| `routes/approvals.ts`（`approvals`）                                    | T1-8b                              | `/api/approvals/:id…`                                                                                                                                                                                                                                                                                                                           |
| `routes/admin.ts`（`admin`）                                            | T1-4b                              | `POST /api/admin/artifacts/:id/room/repair`                                                                                                                                                                                                                                                                                                     |
| `doc/`、`board/`                                                        | 段2a、段3a                         | 空                                                                                                                                                                                                                                                                                                                                              |

### 3.1 「誰か」の型と、ログインの門（T1-1 が置いた。あとの作業は変えない）

**型の置き場は `packages/api/src/types.ts` の1か所**（`Person`、`PersonResult`、`LoginProvider`、`PersonSource`）。`packages/shared` には置かない（画面は使わない）。

| 道（`via`）                 | 持つ項目                                                                              | 持てない項目（型で書けない）                                       |
| --------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `session`（画面から来た人） | `userId`、`loginProvider`（`access` か、差し込んだログインの値）                                        | `scopes`（範囲は無い＝人としての全部）、`credentialId`、`clientId` |
| `api_key`                   | `userId`（キーの持ち主）、`scopes`（範囲の並び）、`credentialId`（API キーの ID）     | `loginProvider`、`clientId`                                        |
| `oauth`                     | `userId`（許可を出した人）、`scopes`、`credentialId`（OAuth の許可の ID）、`clientId` | `loginProvider`                                                    |

- 組織は入れない（権限の関数が、所属から引く）。
- `scopes` は、権限の言葉の並び。**言葉と型は `@app/shared` の `scopes.ts`**（下の 6章）。API キーは `readonly ApiKeyScope[]`（`offline_access` は書けない）、OAuth は `readonly OAuthScope[]`（`artifacts:delete` は書けない）。知らない言葉は、型で書けない。保存してあった文字や、要求で受け取った文字は、`isApiKeyScope`・`isOAuthScope` で確かめてから入れる（確かめずに `as` で通さない）。
- あり得ない組み合わせが書けないことは、`src/types.typecheck.ts` が `bun run typecheck` で見張る。

**ログインの門**（`app.ts` の `requirePerson`）: `/api/*` の差し込み口の前に、1回だけ通す。確かめる順:

1. `Authorization: Bearer <印>` の印が **API キーの形**（`lib/api-key.ts` の `looksLikeApiKey`。接頭辞 `appk_`。製品の名前が決まっても変えない、技術用の印）なら、`verifyApiKey` を呼び、**その答えで終わる**。「通さない」が返っても、2 には落ちない（Cookie が一緒に付いていても）。
2. それ以外は、`auth/person.ts` の `currentPerson`。

結果は、通す → `c.set('person', …)`、印が無い・正しくない（`anonymous`）→ 401、確かめられない（`unavailable`）→ 503。T1-2a は `auth/person.ts` の中身、T1-8a3 は `lib/api-key.ts` の中身を書く。**門（`app.ts`）と型（`types.ts`）は、どちらも触らない。**

経路のファイルは、自分ではログインを確かめず、`c.get('person')` を読む。テストでは、経路の前に `c.set('person', { via: 'session', userId: 'u-1', loginProvider: 'access' })` をする小さなミドルウェアを入れる（`src/app.test.ts` に見本）。門の順を確かめたいテストは、`createLoginGate` に差し替えた確かめを渡す（同じファイルに見本）。`/s/*` と `/oauth/*` は門の外なので、中で自分で確かめる。

### 3.2 `c.get`・`c.set` の変数を足すとき（`types.ts` は書き換えない）

`types.ts` の `Variables` は `interface` にしてある。変数を足す作業は、**自分のファイルの中で、型を足す**（宣言の合成）。`types.ts` は触らない。

```ts
// 例: packages/api/src/room/ticket.ts（T1-4a）
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types'

declare module '../types' {
  interface Variables {
    'room.ticket'?: string
  }
}

export const readRoomTicket = createMiddleware<AppEnv>(async (c, next) => {
  c.set('room.ticket', c.req.query('ticket'))
  await next()
})
```

- `declare module` の道は、**そのファイルから見た `types.ts` への道**（`routes/` や `lib/` や `room/` の中なら `'../types'`）。
- **決まり: 名前の頭に、作業の印を付ける**（例: `room.ticket`、`idempotency.key`、`oauth.grant`）。足した変数は、足したファイルを読み込んでいなくても、型の上ではプログラム全体で見える。2つの作業が**同じ名前を違う型で**足すと、型の検査が落ちる（TS2717）ので気づける。**同じ名前を同じ型で**足すと、型の検査は通ってしまい、互いの値を上書きしても気づけない。頭に印を付けておけば、名前が重ならない。
- 必ず入るとは限らない変数は `?` を付ける。
- T1-1 が置いてある変数は `db` と `person` の2つ。この2つの型は変えない。
- 束ねと設定（`Bindings`）は、この足し方をしない（`wrangler.jsonc` と一緒に T1-1 が持つ）。

**Worker が先に受ける道**（`wrangler.jsonc` の `run_worker_first`）: `/api/*`、`/oauth/*`、`/s/*`、`/mcp`、`/mcp/*`、`/.well-known/*`。`/s/*` と `/oauth/authorize` で、差し込み口が答えなかったものは、画面に渡る。

**ログインの門より前に置いてよい道は、決まっている**（`src/app.test.ts` が、アプリに付いた経路を全部なめて見張る）: 守りのミドルウェア、`GET /api/health`、`GET /api/config`、`/s/…`、`/oauth/…` だけ。`/api/…` の経路は、この2つを除いて、全部が門の後ろ。`routes/public.ts` や `oauth/consent.ts` の中に `/api/…` と書いても、`/s/api/…`・`/oauth/api/…` になるだけで API の道にはならず、テストが「書き間違い」として落とす。`/s` と `/oauth` の下にも、書き込み止め・CSRF の守り・D1・安全のヘッダーは掛かっている。

**ログインの前に要る `/api` の道が出たとき**（例: 外のログインの提供元からの webhook）: `/api` の下は、`GET /api/health` と `GET /api/config` を除いて、全部が門の後ろ。**その作業は、自分で足さない。** 止めて知らせる。仕様設計が認めたら、T1-1 が `app.ts` の `OPEN_API_PATHS` に足し、門より前に付ける（その道は、中で自分の確かめ方をする。例: 署名の検証）。

**テスト**: 単体は `src/` の中に `*.test.ts`（`bun test`）。データベースが要るテストは `src/test/harness.ts` の `makeDb()`（`drizzle/` の移行を当てた、手元の SQLite）。workerd の上のテストは `test/workerd/<名前>.test.ts`（道具は `test/workerd/dev-server.ts`）。

## 4. 定期実行（`packages/api/src/cron/`）

| ファイル                | 時刻           | 作業                              |
| ----------------------- | -------------- | --------------------------------- |
| `room-outbox-retry.ts`  | 毎分           | T1-4b（部屋への知らせのやり直し） |
| `oauth-ledger-sweep.ts` | 毎時17分       | T1-8a1（OAuth の台帳の掃除）      |
| `trash-purge.ts`        | 毎日 03:00 UTC | T1-5a（ごみ箱の30日後の削除）     |

自分のファイルの `run` を書く。処理を増やすときは、ファイルを1つ足して `cron/index.ts` の `JOBS` に1行足す。時刻（`cron/types.ts` の `CRON` と `wrangler.jsonc`）は変えない。

## 5. 画面（`packages/web/src/`）

`router.tsx` が、下のファイルを付けてある。各ファイルは `Component`（外枠は `AppLayout`・`ArtifactLayout`）を出す。

| ファイル                                     | 道                                       | 作業                            |
| -------------------------------------------- | ---------------------------------------- | ------------------------------- |
| `shell/nav/index.tsx`（`AppLayout`）         | 一覧・ごみ箱・設定の外枠（左のメニュー） | T1-5b                           |
| `shell/list/index.tsx`                       | `/`                                      | T1-5b                           |
| `shell/trash/index.tsx`                      | `/trash`                                 | T1-5b                           |
| `shell/topbar/index.tsx`（`ArtifactLayout`） | 文書・ボードの外枠（上の帯）             | T1-6b                           |
| `shell/share/`、`shell/history/`             | 道は無い（上の帯から開く）               | T1-6b                           |
| `shell/public/index.tsx`                     | `/s/:token`                              | T1-6b                           |
| `shell/settings/index.tsx`                   | `/settings`                              | T1-10                           |
| `shell/approval/index.tsx`                   | `/approvals/:id`                         | T1-8b                           |
| `shell/consent/index.tsx`                    | `/consent`、`/oauth/authorize`           | T1-8a1                          |
| `doc/index.tsx`                              | `/d/:id`                                 | T1-9。**条件 → 7章の 6**        |
| `board/index.tsx`                            | `/b/:id`                                 | T1-9                            |
| `comments/`                                  | 道は無い                                 | T1-7b                           |
| `lib/room-provider.ts`                       | 部屋への、ただ1つの入口                  | T1-4a（まだ無い。T1-4a が作る） |
| `i18n/ja.ts`、`en.ts`                        | 画面の言葉                               | 画面の作業が、キーを足す        |

**共通の部品（`components/ui/`）の持ち主は、順に渡す**: 組4は **T1-5b**（最初に、見た目の見本と1つずつ突き合わせる）、組6は **T1-6b**、組7は **T1-9**。ほかの画面の作業（T1-7b、T1-8a1、T1-8b、T1-10）は、使うだけで直さない。足りない部品は、自分のフォルダの中に作る。

**見た目の決まり**（`bun run lint:tokens`）: 色・丸み・影・書体・文字の大きさは、トークンから引く。余白と位置は、Tailwind の決まった刻み（`p-4`、`top-1/2`）かトークン。**角かっこの任意の値（`p-[13px]`、`top-[7px]`）は止める。** くわしくは `src/tokens/README.md`。

**ブラウザーのテスト**: `e2e/<名前>.spec.ts`（例: `room-tabs.spec.ts`、`empty-doc.spec.ts`、`empty-board.spec.ts`）。`bun run test:browser -- <名前>`。

## 6. 共有の定義（`packages/shared/src/`）

| ファイル              | 中身                                                                                                                                                                                                                                                                                  | 足す作業                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `product.ts`          | 製品の名前、Cookie・ヘッダーの名前                                                                                                                                                                                                                                                    | T1-1 だけ                                             |
| `roles.ts`            | 役割の名前（閲覧・コメント・編集・オーナー）                                                                                                                                                                                                                                          | T1-3（できる・できない）                              |
| `scopes.ts`           | 権限の言葉（SPEC 7.3）。`SCOPES`（5つの言葉）、`Scope`、`ApiKeyScope`・`API_KEY_SCOPES`、`OAuthScope`・`OAUTH_SCOPES`、`DEFAULT_API_KEY_SCOPES`（読むと書く）、`isScope`・`isApiKeyScope`・`isOAuthScope`。使うときは `import { type ApiKeyScope, isApiKeyScope } from '@app/shared'` | T1-1 だけ（言葉を足す・変えるときは、仕様設計に言う） |
| `errors.ts`           | エラーの形 `{ error, message, fix }` と状態コード                                                                                                                                                                                                                                     | —                                                     |
| `close-codes.ts`      | 部屋の閉じるコード（SPEC の値）                                                                                                                                                                                                                                                       | T1-4a                                                 |
| `limits.ts`           | 上限（SPEC の案）                                                                                                                                                                                                                                                                     | T1-4c                                                 |
| `security-headers.ts` | 安全のヘッダー                                                                                                                                                                                                                                                                        | T1-1 だけ                                             |

## 7. あとの作業に渡す条件（コードレビューと、T1-3 の結果を受けた仕様設計の決め。T1-1 ではコードを直していない）

| #   | 作業                                            | 条件                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | T1-2a                                           | **CSRF の守りが、自前のセッションの Cookie があるときしか働かない**（`middleware/csrf.ts` の `cookieAuthed`）。Access の `CF_Authorization` や、差し込んだログインのセッションの Cookie だけのときは、素通りする。**Bearer の無い書き換え（POST・PUT・PATCH・DELETE）は、全部 Origin を確かめる**形にする。Access や差し込んだログインの Cookie だけを持つ、よそのオリジンからの POST が 403 になるテストを書く。断りの本文は `apiError` の `{ error, message, fix }`                                                |
| 2   | T1-2a・T1-2b                                    | `ACCESS_TEAM_DOMAIN`・`ACCESS_AUD`・**`BOOTSTRAP_OWNER_EMAIL`** が `REPLACE_WITH_…` のまま（`BOOTSTRAP_OWNER_EMAIL` は、無い・メールの形でないときも）、または `SESSION_SECRET` などが空・短いときは、**503 で断り、記録に理由を出す**（秘密の値とメールは出さない）。テストを書く。`BOOTSTRAP_OWNER_EMAIL` の値の確かめは、T1-3 が `db/` に置く関数を呼ぶ（2章）                                                                                                                   |
| 3   | T1-8a1・T1-8a2                                  | **`WRITE_FREEZE` が、`/mcp` と OAuth の機械用の道に効かない**（`index.ts` の `withOAuth` が、本体のアプリより先に答えるため）。OAuth の層と、MCP の書き換えの道具でも `WRITE_FREEZE` を見る                                                                                                                                                                                                                                                                                         |
| 4   | T1-2a                                           | **CSP に足す先の出どころが2つある**（実行のときの `loginCspExtras(env)` と、ビルドのときの `CSP_EXTRAS`）。1つの定義から両方を作るか、2つが同じになることを確かめるテストを書く                                                                                                                                                                                                                                                                                                     |
| 5   | T1-2a か T1-4a（先に `lib/hmac.ts` を使うほう） | `lib/hmac.ts` のコメントが、無いファイル（`lib/token.ts`、`data-token.ts`）と Slack を指している。`hmacSignHex` は使い道が無い。整理する（**済み**: `hmacSignHex` と古いコメントは T1-2a で外し、直し H で使う所をコメントに書いた）                                                                                                                                                                                                                                                                                                                                            |
| 6   | T1-7b（5本）、T1-9（`viewer.test.tsx` の12本）  | 元のソースでも落ちていたテストは、**通すか、理由つきで書き直す**（止め置きの説明）                                                                                                                                                                                                                                                                                                                                                                                              |
| 7   | T1-8a1                                          | **人が開く OAuth の道は `/oauth/authorize` だけ**（`oauth/consent.ts` に足す道）。付いている道の一覧を、テストで確かめる（`/oauth` の下に、ほかの道を足さない）。**本物の OAuth の層（`withOAuth`）を入れた後の `/oauth/*` の答え方**（どの道をライブラリが答え、どの道が本体のアプリに来るか。機械用の3つが、本体の「無い」ではなくライブラリの答えになること）を確かめて、報告に書く                                                                                              |
| 8   | 表を使う作業の全部（T1-3 の結果）               | **表や列が足りないときは、自分で足さずに知らせる**（移行を作り直すのは T1-3 のスレッド）。**時刻は、全部、整数のミリ秒**（`Date.now()`。文字や秒で入れない）。**断り方は 404 に寄せる**（役割が無い人には、無いものと同じ答え。存在を漏らさない。403 は、役割がある人だけ。`authz` の `denyResponse` を通せば、そうなる）。**「だれがしたか」は4列**（`db/actor.ts` の `actorOf(c.get('person'))` で作る。自分で列を組み立てない）。Hono の外で D1 を使うときは `primaryDb(env.DB)` |
| 9   | T1-6a                                           | **組織の外の利用者を指名で共有するとき、相手がその組織に所属していなければ、ゲストとして足す**（足された人には、指名したものだけが見える）。**利用者あて・組織あての共有に、固定の版を指定したら断る（422）**（固定の版は、公開リンクだけ）。外部共有の停止で、公開リンクだけでなく、ゲストへの共有も止まる                                                                                                                                                                         |
| 10  | T1-7b                                           | **閲覧の人は、コメントを見られず、書けない**（SPEC 9.1。段1の決まり）。公開リンクの人にも見えない。**`get_events` の「全部」（id を指さない読み方）の読み方の案を出す**（どの文書・ボードの出来事を、どの順で返すか。権限の無いものの出来事が混ざらない形）。報告に書いて、仕様設計に見せる                                                                                                                                                                                         |
| 11  | T1-8a2                                          | 上の 10 と同じ（MCP の道具から見ても、閲覧の役割ではコメントが見えない。`get_events` の「全部」は、T1-7b の案に合わせる）                                                                                                                                                                                                                                                                                                                                                           |
| 12  | T1-10                                           | **管理者が、設定の画面で、メンバーをゲストに替えられる**（その逆も。外すこともできる。owner は外せない）。ゲストには、メンバーの一覧が見えない                                                                                                                                                                                                                                                                                                                                      |
| 13  | T1-8a1                                          | **時刻は、整数のミリ秒。** OAuth のライブラリは秒なので、**台帳に入れるときに 1000 を掛ける**（読んでライブラリに渡すときは、1000 で割る）                                                                                                                                                                                                                                                                                                                                          |
| 14  | T1-8a2                                          | **`/mcp` の「誰か」は `mcpCaller(ctx)` で読む**（T1-8a1 が置いた。OAuth の許可か API キーかを見分けた後の `Person`）。**`/mcp` は範囲 `artifacts:read` が必須**（持たない券は OAuth の層が断る）。許可は人に結びつき組織には結びつかない（`oauth_grants.org_id` は空。SPEC 7.3）ので、道具は T1-3 の判定（`authorize`・`visibleArtifacts`）で、その人に見える文書だけを返す。取り消しの入口は `/oauth/revoke`（`/oauth/token` での取り消しも同じ台帳の扱い）。同じ認可コードの同時の交換は許可ごと止まる（分かっている動き。本物のクライアントで起きないかを T1-8a2 で見る） |
| 15  | 全部の書き換え（T1-8a3・T1-6a ほか）            | **`WRITE_FREEZE` の間は、データベースに何も書かない。例外を作らない**（SPEC 6.1）。取り消し（API キー、共有、OAuth の許可）も 503 で、本文は `{ error, message, fix }`（「解除の後にやり直す」）。API キーと共有の取り消しがそうなっているかを、T1-11 までに確かめる |
| 16  | T1-8b ほか MCP の道具を足す作業                 | **道具の足し方**: `packages/api/src/mcp/tools/` に1道具1ファイルで `defineTool`（`mcp/tool.ts`）を使って書き、`tools/index.ts` の一覧に足す。`kind` は `'read'` か `'write'`、`scope` は必要な範囲（`artifacts:write`・`sharing:write` など）。入口の `gateToolCall` が、呼ぶたびに範囲と、**`kind: 'write'` の道具だけ書き込み止め（`WRITE_FREEZE`）**を確かめる（T1-8b の `set_sharing` は `kind: 'write'` にすれば止まる）。文書の権限は道具の中で毎回 T1-3 の判定（`authorize`・`visibleArtifacts`）を通す。人が書いた文字（題・本文・コメント・名前）は `untrusted.ts` の `framed` で枠に入れて返し、断りは `{ error, message, fix, status }`。無い・見せられないは同じ `not_found`。表示名でメールを出さない（SPEC 6.1）。テストは `src/test/mcp-kit.ts` の道具を使う |

## 8. 本体と、ほかの入口の差し込み口（TO-1a・TO-1b。SPEC v08 の 8.1、2a 章の X1・X2）

**本体（`packages/api`・`packages/web`・`packages/shared` ほか）は OSS 版で、ログインは Cloudflare Access だけを知っている。** ほかのログイン（外の ID の提供元）や、ほかの配置だけの機能は、**別のパッケージの入口**が、起動のときに1回だけ本体へ差し込む。本体は、そのパッケージを読まない。入口は2つずつ:

| 入口 | 本体（OSS 版） | 差し込む入口 |
| --- | --- | --- |
| Worker | `packages/api/src/index.ts`（差し込みなし。設定は `packages/api/wrangler.jsonc`、`LOGIN_PROVIDER: "access"`） | そのパッケージの入口が `installSlots(…)` を呼んでから、`@app/api/worker` をそのまま出す |
| 画面 | `packages/web/index.html` → `src/main.tsx`（差し込みなし） | そのパッケージの画面の入口が `installWebSlots(…)` を呼んでから、`@app/web/main` を読む。組むときは、本体の `vite.config.ts` のまま、`index.html` の入口だけを替える |

```mermaid
flowchart LR
  subgraph ext[差し込む入口（別のパッケージ）]
    EW[Worker の入口] -->|installSlots 1回| ES[LoginSlot ほか]
    EV[画面の入口] -->|installWebSlots 1回| EL[WebLoginSlot]
  end
  subgraph core[本体（OSS 版）]
    KIT[packages/api/src/slot-kit.ts<br>exports ./slots] --> SLOTS[packages/api/src/slots.ts]
    W[packages/api/src/index.ts<br>exports ./worker]
    WS[packages/web/src/slots.ts<br>exports ./slots] --> LG[packages/web/src/lib/login.ts]
    WM[packages/web/src/main.tsx<br>exports ./main]
  end
  EW --> KIT
  EW --> W
  EV --> WS
  EV --> WM
```

### 8.1 決まり（`packages/api/src/slots.ts`・`packages/web/src/slots.ts` の頭と同じ）

1. **本体は、差し込む側のパッケージを読まない**（コードからも、`package.json`・`tsconfig` などの設定からも）。差し込む側のコード（テストでないもの）は、本体を `@app/api/slots`（`src/slot-kit.ts`）・`@app/api/worker`（`src/index.ts`）・`@app/web/slots`（`src/slots.ts`）・`@app/web/main`（`src/main.tsx`）からだけ読む。共有の部品のパッケージ（`@app/shared` など）は、パッケージの名前で読んでよい（道では読まない）。`packages/api`・`packages/web` の `package.json` の `exports` は、この2つずつだけ。
2. **渡せるのは、モジュールを読み込む間に1回だけ。** 最初に、だれかが差し込み口を読んだら閉じる（後から渡すと投げる）。2回渡すのも投げる。
3. **`'access'` は本体のもの。置き換えられない。** 差し込むログインの `provider` は、表の CHECK が受ける値（`src/login-providers.ts`）のうち `'access'` でないものだけ（画面の差し込みは、`/api/config` の `loginProvider` と同じ値）。
4. **差し込み口が無い配置（本体の入口）で `LOGIN_PROVIDER` が `access` でなければ、誰も通さない**（503。`config:LOGIN_PROVIDER:unknown`）。CSP にも `/api/config` にも何も足さない。`get_guide` の画像の文はセルフホストのもの。
5. **画面で、`/api/config` の `loginProvider` に合う差し込みが無い・その部品を読めないときは、「ログインの準備ができませんでした」を出し、一覧の殻を描かない**（SPEC v08 の G2 (c)。`lib/startup.ts`）。Access と公開リンク（`/s/…`）は、差し込みを使わない。

### 8.2 差し込み口の項目

Worker（`LoginSlot`。`packages/api/src/slots.ts`）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| ログインの出どころ `provider`・`readConfig`・`identify` | 設定を読んで確かめる（本体が先に `PUBLIC_ORIGIN`・`SESSION_SECRET` を確かめる）。要求の印を確かめて、確かめた人（`Identity`）を返す。**出どころの名前は、本体が `provider` で上書きする**（差し込んだ側に、ほかの出どころの人を名乗らせない） | `auth/config.ts`（`loginConfig`）、`auth/person.ts`（`currentPerson`） |
| 確かめ済みのメール `readVerifiedEmail`（無くてよい） | 印にメールが無いログインで、その人の確かめ済みのメールを、ログインの提供元に聞く（TM-4）。確かめ済みでなければ `email: null`（行のメールを空にする）、聞けなければ `ok: false`（変えない）。投げない。メールを記録に出さない。**本体が呼ぶ時を決める**: いつもの要求では前に聞いてから 10 分（仮）を過ぎたとき（初めては待ち、2回目からは `waitUntil` で後で）、招待を開く・受ける・自分あての一覧の前は必ず（聞けなければ 503 `invite_email_check_unavailable`）、通知メールを送る前は行が 10 分より古ければ（聞けなければ次の回へ）。いつもの要求は、聞けなかった後 1 分は聞かない。ほかの要求の問い合わせを待たない。**答えに名前と絵（`profile`）を付けてよい**（K12）: 付ければ同じ書き込みで行の名前と絵を替える（null は空にする。絵は差し込む側が受ける先を確かめた https の URL だけ）。付けなければ変えない | `auth/verified-email.ts`（`syncVerifiedEmail`）← `auth/person.ts`、`routes/invitations.ts`、`mail/deliver.ts` |
| 提供元の利用者を消す `deleteUser`（無くてよい。TK-5） | 退会の完全削除で、ログインの提供元の側の利用者を消す。もう居なければ `ok: true`（何回呼んでも同じ）。消せなければ `ok: false`（本体は次の回にやり直し、消し終えるまで利用者の行の外の ID を消さない）。投げない。外の ID・答えの本文を記録に出さない。無ければ、本体は提供元の側を消さずに進め、定期実行の報告に数を残す | `cron/account-purge.ts`（`runAccountPurge`）→ `lib/account-deletion.ts`（`purgeAccount` の段 5） |
| CSP に足す項目 `cspExtras` | 殻の CSP に足す先（`buildCsp` が https の出どころと決まった値だけを受ける。ホストの `*` は頭の `*.` で後ろに名前が3つ以上。ポートの `*` は connect-src だけ）。画面の束の `_headers` にも、同じ関数から作った値を、組むときの環境変数 `CSP_EXTRAS` で渡す | `auth/csp.ts`（`loginCspExtras`）→ `middleware/security-headers.ts`、`packages/web/vite.config.ts` |
| 組織の作り方 | **差し込みの側では選べない。** 差し込んだログインの人は、いつも人ごとの組織（`personal`）。本体の `db/ensure-user.ts` の `orgModeFor` が、出どころの値から決める（Access → `single`）。同意の画面の組織の引き方（`oauth/consent.ts`）も同じ関数 | `auth/person.ts`、`oauth/consent.ts`、`routes/org.ts` |
| 画面のログイン `publicConfig` | `GET /api/config` に足す、画面がログインの部品を読むための値（秘密を入れない。`product`・`loginProvider`・`contentOrigin` は上書きできない）。クラウド版は、設定の画面の外へのリンク `community`（公式 LINE・Discord。画面の差し込み口 `links` が読む）もここで足す。ほかの口のための値が増えるなら、Worker の側に専用の口を作る | `app.ts` |
| エージェントの手引き `apiKeysOverHttp` | `get_guide` の画像の文: API キーで HTTP の経路から大きい画像を上げられるか | `mcp/tools/get-guide.ts`（`imagesRule`） |

上限（`LimitsSlot`。`packages/api/src/slots.ts` の `limits`。TC-4。クラウド版のプランが答える＝TK-2）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `forOrg({ env, db, orgId })` | その組織の上限を返す（形は `@app/shared` の `OrgLimits`: 数は null で上限なし、`kinds` は種類ごとの `create`・`publicLink`、`source: 'plan'`、`plan` は画面に出すプランの名前。TD-1 から `fileMaxBytes`（1つのファイル＝動画・PDF・そのほかの大きさの上限のバイト数。null で上限なし、そのときも技術の上限 95 MiB は当たる。画像は画像の上限のまま）と `publicLinkFiles`（公開リンクで「そのほか」のファイルを配れるか。`true` と答えたときだけ配る。無い・形の違う値は配らない側）。OSS 版の既定は null と true。クラウド版は TD-7 からプランの表 `packages/cloud/src/plans/table.ts` の `fileMb`・`publicLinkFiles` で答える: 無料 25 MiB・配らない、個人とチーム 95 MiB・配る。設定 `PLAN_LIMITS` で変えられる。`newAccountLinks: { max, until }`（無くてもよい。TU-5）は、`until`（ミリ秒）まで新しい公開リンクを全部で `max` 本までにする。今あるリンクは止めない。クラウド版は、設定 `NEW_ACCOUNT_LIMITS` があるとき、登録したての無料の人に付ける。`GET /api/org/limits` は `fileMaxBytes` を返す。技術の上限 95 MiB を越える数は 95 MiB にして返し、null は null のまま。LP の表も 95 MB までを出す）。**本体が形を確かめ直す**（読めない値は閉じる側＝0・不可、`problems` に名前）。投げる・答えないと、作る道は 503 `limits_unavailable`（読む・書き出す・消す道は、上限を読まない）。差し込むと、配置の設定 `LIMIT_*` は読まない | `lib/limits/index.ts`（`orgLimits`。経路と道具は `checkLimits` と、書く文の条件 `*RoomSql`） |
| （公開リンクの止め。TK-2） | `source: 'plan'` の答えのときだけ、本体が**プランを下げて越えた公開リンクを新しいものから止める**（組織の取り消していない公開リンクを作った順に並べ、上限より後ろ。その種類の `publicLink` が不可なら全部）。消さない（上限が戻れば開く）。公開リンクの中身と添付は「このリンクは使えません」、持ち主の共有の一覧は `state: 'paused'`・`pausedBy: 'plan'`。`forOrg` が答えないときは止めない（読む道）。`source` が `config`・`none`（OSS 版）では止めない。運営の止め（`ModerationSlot`。TK-4）と重なるときは、運営の止めを先に見る（公開の答えは運営のもの。一覧の理由は `ops` の1つだけで、運営がアーティファクトごと止めているときはプランの札を重ねない）。運営の確認の印で開くときは、どちらも見ない | `lib/limits/index.ts`（`planPausedLinks`）← `routes/public.ts`、`routes/shares.ts`（一覧） |

差し込む側（テストでないコード）は、型を `@app/api/slots` の `LimitsSlot` から読む。

運営の止めと通報（`ModerationSlot`。`packages/api/src/slots.ts` の `moderation`。TK-4。クラウド版の通報と運営の画面が答える）。本体で読むのは `lib/moderation.ts` だけ。**権限の判定（authz）は読まない**。無ければ（OSS 版）何も読まず、通報の口も無い（404）。投げたら閉じる側（公開リンクは 503、広げる変更は 503 `moderation_unavailable`）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `linkHold({ env, db, shareId })` | その公開リンクを運営が止めているか（リンク・アーティファクト・組織・持ち主のどれかの止め）。止めていれば `{ reason, appeal }` | `routes/public.ts`（中身と添付の要求のたび。答えは 404 `link_held`）、`routes/shares.ts`（一覧の `pausedBy: 'ops'`・`linkHold`） |
| `sharingHold({ env, db, artifactId })` | 共有と公開を広げる変更を止めているか（凍らせた・組織や持ち主を止めた） | `routes/shares.ts`（足す・広げる変更は 403 `sharing_held`、一覧の `hold`）、`routes/invitations.ts`（文書への招待と、その受け取り）、`routes/artifacts.ts`（複製。止めを複製で外させない） |
| `orgHold({ env, db, orgId })` | その組織を運営が止めているか（組織の止めだけ）。組織に人を増やす変更を断る | `routes/invitations.ts`（組織への招待の作成と受け取り）、`routes/org.ts`（メンバー以上へ上げる・戻す。下げるのは通す） |
| `reportReasons`・`receiveReport(…)` | 通報の理由の言葉と、受ける所。判定の通った公開リンクの分だけが来る。**通報は公開を止めない** | `routes/public.ts`（`POST /s/~/report`。印はヘッダー。答えの `reporting`） |
| `openReviewGrant(env, grant, now)` | 運営の確認の印（`r.` で始まる、短い期限の署名）を開いて、共有の ID を返す。確認の印で開いた公開リンクは、運営の止めだけを見ない（ほかの判定は効く） | `routes/public.ts`（`/s/~/content` のヘッダー、添付は `/s/~/rf/<印>/<ID>`） |
| `alert({ env, db, now, mail, send, invites })`（**無くてもよい**。SPEC_open_abuse_v01 の TU-1・TU-3） | 運営に、通報が入ったことをメールで知らせる。知らせる・知らせない、文、二重に送らない決まりは差し込む側が持つ。`mail` は本体のメールの様子（`ready`・`off`・`unavailable`・`paused`。1日の上限で待っている間は `ready`）。`send` は1通を送る関数（`ready` のときだけ。送り元は本体の `MAIL_FROM`、宛先の形が悪いと `bad_recipient`、断られると `E_…` の印）。`invites` は過去 24 時間の招待メールの数と全体の上限（運営の画面に出す。数えられなかった回は無い）。無い配置では呼ばない | `cron/moderation-alert.ts`（毎分。書き込み止めの間は呼ばない。失敗しても、ほかの定期の処理とメールの送信は止まらない） |
| `accountHold({ env, db, userId })`（**無くてもよい**。SPEC_open_abuse_v01 の TU-2） | その利用者を運営が無効にしているか（段 `disable` の利用者の止め）。止めていれば理由の言葉と申し立ての宛先。投げたら本体は 503（入れない側）。無い配置では呼ばない | `auth/person.ts`（無効の人（`is_active = 0`）のセッションの要求でだけ。止めていれば 403 `account_suspended`。API キーと OAuth の答えは変えない） |

申し込みの門（`SignupGateSlot`。`packages/api/src/slots.ts` の `signup`。TK-7。クラウド版の招待制が答える）。本体で読むのは `auth/person.ts` だけ。**差し込んだログインで、まだ利用者の行が無い人のときだけ**呼ぶ（もう居る人・Access の人には呼ばない）。無ければ（OSS 版）、だれでも入れる:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `admit({ env, db, email, client, person, now })` | その人を利用者として入れてよいか（true／false／`'limited'`）。`client` は接続元（`CF-Connecting-IP`）、`person` は本人の印で、そのまま保存・記録しない。`'limited'`（クラウド版の登録の、接続元ごとの上限。TU-6）なら、何も作らずに 429 `signup_limited`（`Retry-After` つき。待てば入れる）。`email()` は確かめ済みのメール（小文字。無ければ null）を返す関数で、要るときだけ呼ぶ（提供元に聞けなければ投げる）。**ほかの利用者の有無を答えに使わない**。false なら、本体は利用者の行も組織も作らずに 403 `signup_closed`（理由で分けない）。投げたら 503（入れない側）。書き込み止めの間は呼ばない（`maintenance`） | `auth/person.ts`（`ensureUser` の `admitNew`）。同意の画面は 403 の `signup_closed`。画面は、ログイン済みの起動のときに `GET /api/me` を1回読み、403 `signup_closed` なら「いまは招待制です」を出して殻を描かない（`lib/login.ts`・`lib/startup.ts`）。429 `signup_limited` も同じ道で、待つ目安の画面を出す |
| `sweep({ env, db, now })`（**無くてもよい**。TU-6） | 門が自分の表の古い行を消す | `cron/signup-sweep.ts`（毎時。書き込み止めの間は呼ばない） |

課金（`BillingSlot`。`packages/api/src/slots.ts` の `billing`。TK-3。クラウド版の課金が答える）。本体で読むのは `routes/billing.ts` と `cron/billing-sync.ts` だけ。**本体はプランを決めない**（プランは上限の差し込み口が答える）。無ければ（OSS 版）、口は全部 404、定期実行は何もしない、画面の「プランと支払い」も出ない:

| 項目 | 何をするか | 本体の呼ぶ所 | 差し込みが無いとき | 投げたとき | 本体が形を確かめ直すか |
| --- | --- | --- | --- | --- | --- |
| `summary({ env, db, orgId })` | 組織の契約の要約（`configured`・`plan`・`status`・`cancelAtPeriodEnd`・`periodEnd`・`hasAccount`・`plans`・`assigned`）。外の ID・秘密は入れない。`assigned`（省いてよい。無ければ false）は運営がプランを割り当てた組織（クラウド版では `PLAN_ASSIGNMENTS` にその組織の ID と無料でない読めるプランがある。`PLAN_DEFAULT` だけ・`free`・読めない設定は false）。true なら `plans` は空で、画面は申し込みのボタンを出さず「運営が割り当てたプラン（お支払いは要りません）」と出す。前からの契約は、そのまま要約に出し、請求の画面（解約など）も開ける | `GET /api/org/billing`（管理者の人だけ。`canManage` は owner のときだけ true） | 404 | 閉じる: 503 `billing_unavailable`（中身は出さない） | する（`cleanSummary`。知らない項目は落とし、形の違う値は null・false。形が読めなければ 503） |
| `checkout({ env, db, orgId, plan, seats, locale?, now })`・`portal({ env, db, orgId, locale?, now })` | 申し込みの画面・請求の画面の URL を返す。断るときは決まった印（`not_configured`・`unavailable`・`invalid_plan`・`already_subscribed`・`plan_assigned`・`no_account`）。`plan_assigned` は運営がプランを割り当てた組織の申し込み（409。差し込みの側は外の支払いの仕組みを呼ばずに断る。二重に払わせない）。**本体は、その組織の owner の人（セッション）だけに呼ぶ**。要求から受け取るのは組織とプランの名前と画面の言語だけ（本文に余分な項目があれば 422。外の ID・帰り道の URL を渡さない）。`locale` は画面の言語（`packages/shared/src/locales.ts` の 10 個のどれか。本体が確かめ、知らない言語は渡さない。文字列でなければ 422）で、差し込みの側が外の支払いの画面と領収書の言語に使う。`seats` は組織のメンバー以上の人の数（本体が数える）。帰り道は差し込みの側が配置の `PUBLIC_ORIGIN` から作る | `POST /api/org/billing/checkout`・`/portal` | 404 | 閉じる: 503 `billing_unavailable`（外の画面へ送らない） | する（URL は https で資格情報の無いものだけ。ほかは 503。断りの印は決まった一覧の状態に直し、知らない印は 503） |
| `receive({ env, db, body, signature, now })`・`signatureHeader` | 外からの知らせ（webhook）。生の本文と、`signatureHeader` の名前のヘッダーを渡す。署名を確かめ、外の今の状態を読み直して写す | `POST /billing/webhook`（`/api` の外。ログインの門も CSRF の守りも通らない。書き込み止めの間は 503。本文は 256 KiB まで） | 404 | 閉じる: 503（何も写さない。送り元がやり直す） | する（答えの状態は 200・400・500・503 だけ。ほかは 500。本文は返さない。`signatureHeader` は小文字の名前だけを `installSlots` が受ける） |
| `blocksOrgDeletion({ env, db, orgId, now })` | その組織を消してよいか（`true` なら止める。契約が生きている、または申し込みの画面を開いたばかり）。外の今の状態を読み直して答える | `routes/orgs.ts`（`DELETE /api/orgs/:orgId`。owner の確かめの後、消す文の前） | 聞かない（TK-1a のまま消せる） | 閉じる: 503 `billing_unavailable`（消さない） | する（`false` のときだけ消す。ほかの値は 409 `subscription_active`） |
| `reconcile({ env, db, now })` | 定期の突き合わせ（外を正として写しを直す） | `cron/billing-sync.ts`（毎時。書き込み止めの間は呼ばない） | 何もしない | 定期実行の失敗として記録する（ほかの処理は続ける。写した分は残る） | しない（答えを返さない） |

画面の「プランと支払い」（`shell/settings/billing.tsx`）は、使用量の区切りの中。`/api/org/limits` の `source` が `plan` のときだけ `GET /api/org/billing` を聞き、404・403 なら出さない。送り先の URL はサーバーの答えだけ。帰り道の `?billing=done` は知らせを出すだけ（プランを変えない）。

チームの組織を作れる人（`TeamOrgSlot`。`packages/api/src/slots.ts` の `teams`。TK-1a。クラウド版の設定 `TEAM_ORG_CREATORS` が答える）。本体で読むのは `routes/orgs.ts` だけ。**人ごとの組織の配置（配置の設定 `LOGIN_PROVIDER` が Access でない）で、人（セッション）が `POST /api/orgs` を呼んだときだけ**聞く。1人が owner のチームの組織の上限（10。仮）は、本体が作る文の中で守る（差し込みでは変えない）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `mayCreate({ env, db, userId, email, now })` | その人がチームの組織を作ってよいか。`email()` は、ログインの提供元に聞き直した確かめ済みのメール（小文字。無ければ null）を返す関数で、要るときだけ呼ぶ（聞けなければ投げる） | `routes/orgs.ts`（`POST /api/orgs`。断りは 403 `team_org_not_allowed`） |

退会を断る理由（`AccountDeletionSlot`。`packages/api/src/slots.ts` の `accountDeletion`。TK-5。クラウド版の課金（TK-3）が答える）。本体で読むのは `routes/account.ts` だけ。**人ごとの組織の配置で、人（セッション）が退会の下見を読む・申し込むときだけ**聞く。セルフホスト（Access）には退会の道そのものが無い（3つとも 404）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `blockers({ env, db, userId, orgIds, now })` | 退会を断る理由の短い印の並び（例 `subscription_active`: 契約の残っている組織の owner）。空なら断らない。`orgIds` は、その人が owner の組織（人ごと・チーム）。**本体が形を確かめ直す**（文字の並び、各々 `^[a-z][a-z0-9_]{0,47}$`、10 個まで。ほかは「確かめられない」） | `routes/account.ts`（`GET /api/account/deletion` の `blockers`、`POST` の 409 `account_deletion_blocked`） |

規約などへの同意（`TermsSlot`。`packages/api/src/slots.ts` の `terms`。TK-6。クラウド版の `packages/cloud/src/legal/` が答える）。本体で読むのは `app.ts` の門（`routes/terms.ts` の `requireTerms`。ログインの門の後ろ、経路の前）、`routes/terms.ts`（`GET /api/terms`・`POST /api/terms/accept`）、`oauth/consent.ts`（同意の画面）だけ。**画面のセッションの人で、差し込んだログイン（Access でない）の人にだけ**聞く（API キー・OAuth の券・Access の人には呼ばない。版が上がっても、エージェントを止めない）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `pending({ env, db, userId })` | その人がまだ同意していない、今の版の文の並び（同意済みなら空）。1つずつ `kind`（小文字の短い名前）・`title`（文字だけ）・`version`（日付 `YYYY-MM-DD`）・`url`（同じオリジンの `/legal/<名前>` だけ。F15）・`changes`（版が上がったときの短いまとめ。無ければ null）・`state`（`first`＝一度も同意していない、`updated`＝前の版にだけ同意した）。`first` が1つでもあれば、`/api/*` は `GET /api/terms`・`POST /api/terms/accept` のほかを 403 `terms_required`。`updated` だけなら API は止めない（画面が起動のときに `GET /api/terms` を読み、同意の画面を出す）。同意の画面（OAuth）は、どちらでも新しい許可を出さず `terms_required` | `routes/terms.ts`（門と `GET /api/terms`）、`oauth/consent.ts`。画面は `lib/login.ts`（`ensureSignedIn` が招待制の門の後に聞く）→ `lib/startup.ts` → `lib/terms-gate.ts`（殻を描かずに同意の画面。同意したら同じ道のまま殻を描く） |
| `accept({ env, db, userId, accepted, now })` | 同意を記録する。`accepted` は `[{ kind, version }]`（本体が本文の形を確かめた後）。送られた版が全部、今の版と同じときだけ記録して `'ok'`、違えば `'outdated'`（本体は 409 `terms_outdated`。何も記録しない）。記録は足すだけ・IP を残さない（クラウド版の決まり） | `routes/terms.ts`（`POST /api/terms/accept`。書き込み止めの間は本体の `writeFreeze` が先に断る） |

差し込み口ごとの3つ（F3 の決まり。足すたびに書く）:

| 差し込み口 | 無い配置での動き | 投げた・答えないとき | 本体が答えの形を確かめ直すか |
| --- | --- | --- | --- |
| `teams`（`TeamOrgSlot`） | 人ごとの組織の配置では、**だれも作れない**（403 `team_org_not_allowed`）。セルフホスト（Access）では、作る道そのものが無い（`/api/orgs` は全部 404。呼ばない） | **閉じる側**（503 `team_org_check_unavailable`。何も書かない） | **する**（`=== true` のときだけ作る。ほかの値は断る） |
| `billing`（`BillingSlot`） | 口は全部 404（`/api/org/billing*`・`/billing/webhook`）、毎時の `billing-sync` は何もしない、画面の「プランと支払い」は出ない、組織を消すときは聞かない | 閉じる: 画面の口は 503 `billing_unavailable`、知らせの口は 503（何も写さない）、組織を消す道は 503（消さない）、突き合わせは定期実行の失敗として記録 | する（要約は `cleanSummary`、URL は https だけ、断りの印は決まった一覧だけ、知らせの答えは 200・400・500・503 だけ。項目ごとは上の課金の表） |
| `accountDeletion`（`AccountDeletionSlot`） | 断る理由は無い（退会は申し込める）。セルフホスト（Access）では、退会の道そのものが無い（`/api/account/deletion` は 404。呼ばない） | **閉じる側**（503 `account_deletion_check_unavailable`。申し込みも下見も受けない。何も書かない） | **する**（印の並びの形でなければ 503） |
| `login.deleteUser`（`LoginSlot` の項目。TK-5） | 提供元の側を消さずに、本体の側を消し終える（報告の `externalUnsupported` に数える）。セルフホスト（Access）では退会が無いので呼ばない | **閉じる側**（投げる・`ok: false` は「まだ消していない」。本体は利用者の行の外の ID を消さずに次の回にやり直す。答えないときは印の期限で次の回へ） | **する**（`ok === true` のときだけ消せたとする） |
| `terms`（`TermsSlot`） | **何も聞かない**（門は通すだけ。`GET /api/terms`・`POST /api/terms/accept` は 404。OAuth の同意の画面も聞かない） | **閉じる側**（503 `terms_unavailable`。同意の画面（OAuth）は `unavailable`。何も記録しない）。下書きを出せない配置で印の残る文があるときも、クラウド版は投げる（同意させる文を見せられないため） | **する**（`pending` は1つずつ形を確かめ、1つでも読めなければ 503。リンクは同じオリジンの `/legal/<名前>` だけ（F15）。`accept` は `'ok'`・`'outdated'` のほかは 503） |

画面（`WebLoginSlot`。`packages/web/src/slots.ts`。TO-1b）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `provider` | `/api/config` の `loginProvider` の値（小文字の短い名前。`'access'` は置けない） | `lib/login.ts` |
| `load(config)` | `/api/config` の答えを受けて、ログインの部品を読む（本体が1回だけ呼び、失敗したら覚えずに次でまた呼ぶ）。読めなければ投げる → 画面は「ログインの準備ができませんでした」 | `lib/login.ts`（`ensureSignedIn`・`signIn`・`signOut`） |
| 読んだ部品の `isSignedIn`・`signIn(returnTo)`・`signOut(home)` | ログインの状態、ログインの画面へ送る、ログアウト。**戻り先は、本体が同じオリジンの道に直してから渡す**（差し込んだ側は直さない） | `lib/login.ts` |
| 読んだ部品の `signUp(returnTo)`（無くてよい。TV-1） | 新しく登録する画面へ送る。招待のリンク（`/invite#<印>`）を未ログインで開いた人に、本体が「初めて（登録）」と「ログイン」を選ばせるときだけ使う。無ければ、選ばせずに `signIn` へ送る。戻り先は `signIn` と同じく本体が直して渡す | `lib/login.ts`・`lib/startup.ts` |
| 同意の画面 | 本体の同意の画面は、`login.signIn()` を使うだけ（差し込みの項目は無い） | `shell/consent/ConsentScreen.tsx` |

画面（`WebUsageSlot`。`packages/web/src/slots.ts` の `usage`。TK-2。無くてよい）:

| 項目 | 何をするか | 本体の呼ぶ所 |
| --- | --- | --- |
| `planName(plan, locale)` | 使用量の画面に出すプランの名前（`free` → 「無料」）。`locale` は画面の言語（`Locale`。`packages/shared/src/locales.ts` の 10 個のどれか）。知らないプランは null（本体は ID をそのまま出す） | `shell/settings/usage.tsx` |
| `planNote(plan, locale)`（無くてよい） | プランの短い説明（1〜2文）。`locale` は `planName` と同じ。文字だけを返す（本体が React の文字として出す。HTML にしない）。数は書かない（数は本体が `GET /api/org/limits` の答えから出す） | `shell/settings/usage.tsx` |
| `limitNote(limit, locale)`（無くてよい。T7） | 上限が 0 で、プロジェクトを作れない（`topFolders`）・メンバーと使えない（`sharedProjects`）ときの案内に足す1文。無ければ、本体は使えないことと「使用量」への道だけを出す | `lib/limit-text.ts`（作る窓・「メンバーと使う」の窓・止まっているプロジェクトの帯） |
| `downgradeNote({ sharedProjects }, locale)`（無くてよい。T7） | プランを下げる前に知っておくこと。契約のある組織の owner に、「プランと支払い」の中で出す。言うことが無ければ null | `shell/settings/usage.tsx`・`billing.tsx` |

画面（`WebLinksSlot`。`packages/web/src/slots.ts` の `links`。無くてよい）:

| 項目 | 中身 | 本体の使い先 |
| --- | --- | --- |
| `settings(config, locale)` | 設定の画面の「配置の外へのリンク」の区切り（見出し、説明、読み上げ用の「新しいタブで開きます」、リンクの並び）。`config` は `GET /api/config` の答え。出すものが無ければ null。文字は本体が React の文字として出す。href は本体が `https:`（利用者名・パスワードなし）だけ通し、新しいタブ（`rel="noopener noreferrer"`）で開く。クラウド版は公式 LINE・Discord の入口（`packages/cloud/src/web/links.ts`。URL は設定 `COMMUNITY_LINE_URL`・`COMMUNITY_DISCORD_URL` を Worker が許すホストで確かめ、`/api/config` の `community` に足す） | `shell/settings/links.tsx` |

本体（OSS 版）は、自分ではどこへのリンクも持たない（差し込みが無ければ区切りを出さない）。

使用量の画面（設定の「使用量」）は、本体の `shell/settings/usage.tsx`。`GET /api/org/limits` の `source` が `none`（OSS 版の既定）のときは出さない。1つのファイルの大きさの上限（答えの `fileMaxBytes`。TD-7）は、項目を増やさず、一覧の下の文の1行で出す（null・無いときは出さない。使った量は「添付の合計」に入る）。

### 8.3 データの値（X1）

当てた移行の CHECK と表の列の値に、差し込むログインの出どころの名前が、値として入っている（移行は変えない）。本体に残すのは、その**値**だけ: `src/login-providers.ts`（値の並び。`LoginProvider` の型もここから）、`db/schema.ts`（CHECK）、移行、それを使うテスト。

