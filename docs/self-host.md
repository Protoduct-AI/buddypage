# BuddyPage をセルフホストする

自分の Cloudflare のアカウントに BuddyPage を置き、Cloudflare Access でログインを守る形（セルフホスト版）の手引きです。
English: [`docs/en/self-host.md`](en/self-host.md)

- 命令は、断りが無ければ**リポジトリの根**で流します。`<名前>` は配置の名前（`bun run setup --name` に渡したもの）です。
- 本体の設定のファイルは `packages/api/wrangler.deploy.jsonc` です（`bun run setup` が作ります。アカウントの ID を含むので、
  git に入れません。`.gitignore` に入っています）。
- ほかの文書: 上げる・戻す [`upgrade.md`](upgrade.md)、バックアップと復元 [`backup.md`](backup.md)、
  エージェントのつなぎ方 [`agents.md`](agents.md)、できないこと（種類ごとの制限）[`limits.md`](limits.md)、
  弱い所の知らせ方 [`SECURITY.md`](SECURITY.md)。


## 最短の道

これだけで置けます。細かい所は、下の番号の節にあります。

**要るもの**（詳しくは 0）: Workers の有料プランの Cloudflare のアカウント、Cloudflare Zero Trust（無料の枠でよい）、
[Bun](https://bun.sh) 1.4.5、Node 20 以上。

**1. 置く**（詳しくは 1）

```sh
git clone https://github.com/Protoduct-AI/buddypage.git && cd buddypage
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run   # 作るものを出すだけ。何も触らない
bun run setup             # 聞かれた値を入れる。D1・R2・KV・Worker 3つ・秘密を作る
```

**2. Cloudflare Access のアプリを2つ作る**（詳しくは 3）。`bun run setup` が、値の入った手順を最後に出します。

- **守る**アプリ: ホスト名の全体。入れてよい人のメールだけ。HTTP Only をオン。
- **通す**アプリ（Bypass）: `/mcp`、`/.well-known`、`/s`、`/oauth/token`、`/oauth/register`、`/oauth/revoke`、`/assets`、`/fonts`、
  `/favicon.svg`、`/apple-touch-icon.png` だけ。`/api` と `/oauth/authorize` は入れません。

**3. 守るアプリの AUD を入れて、もう一度流す**

```sh
bun run setup --name <名前> --access-aud <AUD>
```

**4. 確かめる**（ログインなしで。全部の確かめは 3）

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/      # 302（Access へ）
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/mcp   # 401（Worker が答える）
```

**5. 最初に入る**（詳しくは 4）。`--owner-email` に入れたメールの人が URL を開いて入ると、owner になります。

**6. エージェントをつなぐ**: [`agents.md`](agents.md)。

新しく置いた配置では、プロジェクトが使えます（切り替えは `PROJECTS_MODE`。7e）。

## 0. 要るもの

- Cloudflare のアカウント（**Workers の有料プラン**。毎分の定期実行、計算の Worker の CPU 5 秒、D1 の Time Travel 30 日に使います）と、
  `wrangler` のログイン（`bunx wrangler login`）。
- Cloudflare Zero Trust（無料の枠でよい）。Access のチーム名（`<チーム>.cloudflareaccess.com`）。
- [Bun](https://bun.sh) 1.4.5 と Node 20 以上（組み立てと移行に使います）。依存は `bun install --frozen-lockfile` で入れます。
- 公開する URL。workers.dev のホスト名でも、自分のドメインでもかまいません（自分のドメインなら、そのゾーンが同じアカウントに要ります）。
- 任意: 中身の Worker（ページの枠と文書の図）を置くオリジン。本体と**別の登録ドメイン**を勧めます（2d）。

置くもの: Worker が3つ（本体、中身＝ページの枠、計算＝シート）、D1、R2、KV 2つ、Durable Objects、定期実行、頻度の制限、
Cloudflare Access のアプリ2つ。中身と計算は無くても動きます（無いときは、ページの種類と文書の図、シートのサーバー側の計算が使えません）。

## 1. スクリプトで置く（`bun run setup`。勧め）

```sh
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run   # 作るもの・入れる秘密の名前・書くファイルを出すだけ（Cloudflare に触らない。ログインも要らない）
bun run setup             # 本当に置く。聞かれた値を入れる
```

聞かれる値は、引数でも渡せます: `--name`（配置の名前。英小文字・数字・`-`）、`--public-origin`（本体の URL）、
`--access-team-domain`、`--owner-email`（最初の owner。4）、`--content-origin`（中身の Worker の URL）か `--no-content`、
`--no-calc`（計算の Worker を置かない）。
出力の言語は `--lang=ja` か `--lang=en` で選べます（`bun run upgrade` も同じ）。付けなければ、環境変数 `LC_ALL`・`LANG` が `ja` で始まるときは日本語、ほかは英語です。

```sh
bun run setup --dry-run --name pages --public-origin https://pages.example.com \
  --access-team-domain myteam.cloudflareaccess.com --owner-email owner@example.com \
  --content-origin https://pages-content.example.workers.dev
```

スクリプトがすること:

1. 置き場を作る: D1 `<名前>-db`、R2 `<名前>-files`、KV `<名前>-sessions`・`<名前>-oauth`（同じ名前があれば、それを使う）。
2. ひな形 `packages/{api,content,calc}/wrangler.example.jsonc` から `wrangler.deploy.jsonc` を作る。状態は `.setup/<名前>.json`
   （置き場の ID と、入れた値。秘密は入りません）。
3. D1 の移行を流す → 計算 `<名前>-calc` → 中身 `<名前>-content` → 本体 `<名前>` の順に置く。Durable Objects・定期実行・
   頻度の制限は、本体を置くときに Cloudflare が作ります。
4. 秘密 `SESSION_SECRET`・`ROOM_TICKET_SECRET`・`LINK_TOKEN_KEY` を、32 バイトの乱数で作って標準入力で入れる。値は画面にも
   ファイルにも出ません。**今ある秘密は作り直しません**（替えるときは 2c）。`LINK_TOKEN_KEY` の値を控えたいとき（鍵を替える・
   別の所へ戻すときに要ります）は、置いた直後、**まだ公開リンクを作る前に**、自分で作った値を自分の秘密の置き場に控え、
   `bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc`（値は聞かれたときに貼る）で入れ替えます
   （そのあと `bun run setup` を流し直しても、ある秘密は作り直しません）。
5. Cloudflare Access の設定の手順を、その配置の値を入れた形で出す（Access は手で設定します。3）。

そのあと:

```sh
# 3 で作る「守る」アプリの AUD を入れて、もう一度流す（それまで、ログインは 503 で断ります）
bun run setup --name <名前> --access-aud <AUD>
```

- 頻度の制限の `namespace_id` は、名前から 100000〜999990 の番号を決めて 10 個続けて使います。同じアカウントのほかの Worker と
  重なるときは `--ratelimit-base <数>` で替えてください（`--dry-run` で番号が見えます）。
- 途中で止まっても、もう一度流せば続きからです（ある置き場は使い、同じ版・同じ設定で置いた Worker は置き直しません）。
- 「Deploy to Cloudflare」のボタンは使えません（Worker が3つあり、1つのボタンは1つの Worker だけ、ワークスペースの依存を持つ道は
  置けないため）。
- メール（7a）はスクリプトでは聞きません（既定は「メールなし」）。
- 組織の上限（7d の `LIMIT_*`）は、`packages/api/wrangler.deploy.jsonc` の `vars` に足します。流し直しても、足した `LIMIT_*` は消えません。
- 新しく置く配置では、プロジェクト（7e の `PROJECTS_MODE`）が `on` で入ります（`--dry-run` にも出ます）。前の版で置いた配置は、流し直しても `off` のままです。`.setup/` を失くして、前からある D1 に流すときも `off` になります（`--dry-run` の計画には `on` と出ます）。

## 2. 手で置く（スクリプトを使わないとき）

スクリプトと同じものを、手で作ります。順は **置き場 → 設定 → 計算 → 中身 → 移行 → 本体 → 秘密 → Access** です。

```sh
bunx wrangler d1 create <名前>-db
bunx wrangler r2 bucket create <名前>-files
bunx wrangler kv namespace create <名前>-sessions
bunx wrangler kv namespace create <名前>-oauth
```

ひな形を写して、`REPLACE_WITH_…` を全部、自分の値にします（3つとも git に入りません）:

```sh
cp packages/api/wrangler.example.jsonc packages/api/wrangler.deploy.jsonc
cp packages/calc/wrangler.example.jsonc packages/calc/wrangler.deploy.jsonc
cp packages/content/wrangler.example.jsonc packages/content/wrangler.deploy.jsonc
```

本体（`packages/api/wrangler.deploy.jsonc`）で入れるもの:

| 所 | 中身 |
|---|---|
| `name` | 本体の Worker の名前（`<名前>`） |
| `PUBLIC_ORIGIN` | 利用者が開く URL と**同じ**にする（違うと `/mcp` や同意の画面が正しく答えません） |
| `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD` | Access のチームと、3 で作る「守る」アプリの AUD |
| `BOOTSTRAP_OWNER_EMAIL` | 最初の owner になる人のメール（4） |
| `CONTENT_ORIGIN` | 中身の Worker のオリジン（2d）。置かないなら、この行を消す |
| D1・R2・KV | 上で作った名前と ID |
| `services` の `CALC` | 計算の Worker の名前（2e）。置かないなら、`services` の行を消す |
| 頻度の制限の `namespace_id` | アカウントの中で、ほかの Worker と重ならない整数を 10 個（行ごとに違う数） |
| `workers_dev`・`routes` | workers.dev で出すなら `"workers_dev": true`。自分のドメインなら `routes` に `{ "pattern": "<ホスト>", "custom_domain": true }` |

`REPLACE_WITH_…` の値が1つでも残っていると、ログインと同意の画面は 503 で断ります（どの設定かを答えに書きます）。
中身と計算の設定は、2d・2e を見てください。

置く（計算 → 中身 → 移行 → 本体 → 秘密）:

```sh
bun packages/calc/scripts/deploy.ts --config packages/calc/wrangler.deploy.jsonc --main-config packages/api/wrangler.deploy.jsonc --dry-run
bun packages/calc/scripts/deploy.ts --config packages/calc/wrangler.deploy.jsonc --main-config packages/api/wrangler.deploy.jsonc
bun run --filter @app/content build
bunx wrangler deploy -c packages/content/wrangler.deploy.jsonc
bunx wrangler d1 migrations apply DB --remote -c packages/api/wrangler.deploy.jsonc
CONTENT_ORIGIN=https://<中身のホスト> PUBLIC_ORIGIN=https://<本体のホスト> bun run build:web   # 中身を置かないなら: bun run build:web
bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc
openssl rand -hex 32 | bunx wrangler secret put SESSION_SECRET -c packages/api/wrangler.deploy.jsonc
openssl rand -hex 32 | bunx wrangler secret put ROOM_TICKET_SECRET -c packages/api/wrangler.deploy.jsonc
openssl rand -hex 32 | bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc
```

- どの `wrangler deploy` も、先に `--dry-run` を付けて流すと、設定と束ねだけを確かめられます（アップロードしません）。
- 秘密の値は、表示したり、ファイルやチャットに書いたりしないでください（パイプで直接入れる）。`LINK_TOKEN_KEY` を控えたいときは、
  1 の 4 のとおり、自分で作って控えた値を、聞かれたときに貼って入れます。
- 秘密を入れるまでの間、ログインは 503 で断ります（閉じる側に倒れます）。
- `LINK_TOKEN_KEY` は公開リンクの鍵です（2c）。無いと、公開リンクを新しく作れません（503 `link_key_unavailable`）。
  今ある公開リンクは開けますが、画像は出ません（古い形のリンクは出ます）。

### 2a. 新しい版に上げるとき

[`upgrade.md`](upgrade.md) を見てください（`bun run upgrade`、手で上げる順、移行の決まり）。

### 2b. 戻すとき

[`upgrade.md`](upgrade.md) の「戻す」を見てください（`bun run upgrade --rollback`、コードだけを前の版に戻す、D1 の時点へ戻す）。
データの復元は [`backup.md`](backup.md) です。

### 2c. 公開リンクの鍵（`LINK_TOKEN_KEY`）

公開リンクの URL は `https://<ホスト>/s#<印>` の形です（`#` の後ろはサーバーに届かず、記録にも Referer にも残りません）。
この鍵は2つに使います:

- 持ち主が、後から URL をもう一度コピーできるように、印を**この鍵で閉じて** D1 に置きます（`shares.link_token_enc`）。
  鍵を替えるときに要るので、入れる値は自分の秘密の置き場（パスワードの管理など）にも控えてください。
  D1 だけが漏れても、印は読めません。編集の人やエージェントは、後からはコピーできません（作った時の答えだけ）。
- 公開の画面の画像は、10分で切れる**署名の道**（`/s/~/f/…`。印を含みません）で取ります。その署名もこの鍵で作ります。

前の形（`/s/<印>`）で作った公開リンクは、そのまま開けます。ただし、後からはコピーできません（作り直してください）。

#### 鍵を替える

鍵が漏れたと思ったとき、または定期に替えるとき。今ある公開リンクは、替えている間も、替えた後も開けます。

1. 今の鍵を `LINK_TOKEN_KEY_PREVIOUS` に入れる（Worker の秘密は後から読めないので、作ったときに自分の秘密の置き場に控えた値を使う）:
   `bunx wrangler secret put LINK_TOKEN_KEY_PREVIOUS -c packages/api/wrangler.deploy.jsonc`（値は聞かれたときに貼る）。
   控えが無いときは、この手順を飛ばします。その場合、2 の後も今ある公開リンクは開けますが、**後からのコピーはできなくなります**
   （`GET /api/shares/:id/link` は 503）。要るリンクは作り直してください。
2. 新しい鍵を入れる: `openssl rand -hex 32 | bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc`
   （控えるなら、先に作った値を自分の秘密の置き場に控えてから、同じ値を入れる）
3. 1時間ごとの定期の処理（`link-keys-reseal`）が、**前の鍵で閉じた行だけ**を、1回に 200 行ずつ、新しい鍵で閉じ直します。
   Worker の記録に `link-keys-reseal:` の行（閉じ直した数 `resealed`）が出ます。**この行が出なくなれば済み**です
   （閉じ直す行が残っていない）。`resealed` が 0 で `unreadable` だけが出続けるときは、その行が壊れています（そのリンクは後からコピーできません。要るなら作り直してから、前の鍵を消す）。鍵の名札ごとの数は、次で見られます（名札は秘密ではありません）:

   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "SELECT substr(link_token_enc, 1, 11) AS kid, count(*) AS n FROM shares WHERE link_token_enc IS NOT NULL GROUP BY kid"
   ```

   名札が3種類以上あるときの、今の鍵でも前の鍵でもない行は、前の前の鍵で閉じたもの（1 の控えが無いまま替えた、など）です。
   もう開けないので、閉じ直しの対象にはせず、数えなくてかまいません（そのリンクは開けますが、後からはコピーできません。要るなら作り直す）。
4. 済んだら、前の鍵を消す: `bunx wrangler secret delete LINK_TOKEN_KEY_PREVIOUS -c packages/api/wrangler.deploy.jsonc`

画像の署名の道は 10 分で切れ、画面が取り直すので、替えた後に残るものはありません。鍵の値は、ほかの秘密（`SESSION_SECRET` など）と
同じにしないでください。

### 2d. 文書の図とページを描く場所（中身の Worker、`CONTENT_ORIGIN`。任意）

文書の図（```mermaid の塊）とページ（HTML・React・SVG・Mermaid）は、本体とは別のオリジンの「中身の Worker」（`packages/content`）の
枠の中で描きます（本体のオリジンでは動かしません）。グラフ（```chart）は、設定が無くても描けます。

1. 中身の Worker を置く（`bun run setup` なら自動。手でなら、`packages/content/wrangler.deploy.jsonc` の `name`、`CONTENT_ORIGIN` に自分の
   オリジン、`APP_ORIGINS` に本体のオリジン）。**本体と別の登録ドメイン**が勧めです（本体が自分のドメインなら、中身は workers.dev の
   ホスト名で足ります。本体も workers.dev なら、同じアカウントの workers.dev どうしは同じ登録ドメインです。別にするには、本体を自分のドメインに置くか、中身を別のアカウントの workers.dev に置きます）。**Access の後ろに置かないでください**（置くと、枠が中身を読めません）。1つのホスト名だけで出します
   （workers.dev と自分のドメインの両方に出すと、片方は全部断られます）。
2. 本体の Worker の vars に `CONTENT_ORIGIN`（中身のオリジン。`https://ホスト` だけ。道・`*` は書けない。本体と同じオリジンは使えない）。
3. 画面を組むときにも同じ値と本体のオリジンを渡す: `CONTENT_ORIGIN=https://… PUBLIC_ORIGIN=https://… bun run build:web`
   （静的ファイルの `_headers` の CSP に入る）。形の違う値、本体と同じオリジン、`PUBLIC_ORIGIN` が無いときは、組むのが止まります。
   値は、そのまま書く（大文字や前後の空白は、直さずに断ります。中身の Worker も同じ）。**本体の Worker と画面の組み立てで、同じ値に**してください
   （違うと、殻を静的ファイルから開いたときと、Worker から開いたときで、`frame-src` が違います）。

設定すると、殻の CSP の `frame-src` が、中身のオリジン1つだけになります（`'self'` も外れる）。設定が無い・形が違う配置では、図は文のまま出て、
「図を描く場所が設定されていない」と知らせます。ページは作れません。

### 2e. シートの計算の Worker（`packages/calc`。任意）

シートの式の値を、だれも画面を開いていなくても計算する（エージェントの `sheet_read`）ための、計算だけの Worker です。
本体からサービスの束ね（`services` の `CALC`）でだけ呼ばれ、**外からの道を持ちません**（`workers_dev` も経路も無し。
D1・R2・KV・秘密も持ちません）。1回の呼び出しの CPU は 5 秒までです（`limits.cpu_ms`。Workers の有料プランの設定）。

1. 手で置くときは、`packages/calc/wrangler.deploy.jsonc` の `name` だけを変えます（アカウントの中で重ならない名前。例 `<名前>-calc`）。
   束ね・経路・`vars` を足さないでください（配置のスクリプトが止めます）。
2. 本体の設定の `services` の `service` を、1 の名前にします。
3. 計算の Worker を出します（本体より先に。2 の命令）。`--dry-run` は、設定を確かめて束ねるだけです（アップロードしません）。
   スクリプトは、道・束ね・保存場所・`vars` があるとき、CPU の上限が無いとき、本体の束ねの名前が違うときに、出さずに止まります。
4. そのあと本体を出します。
5. 確かめ: Cloudflare の画面で、計算の Worker の「Settings」→「Domains & Routes」に、何も無いこと（workers.dev も無効）。

**置かないとき**: 本体の設定から `services` の行を消します（`bun run setup --no-calc`）。シートは今までどおり使えます（画面の計算は、見る人のブラウザーの中）。
エージェントの `sheet_read` は、計算の結果を返さず、式と入力された値だけを返します（失敗にはしません）。式の検査は、
計算の Worker を使う2つ（IronCalc の読み取りと、入れて戻した式との比べ）を飛ばし、1つめだけになります。

**手元**: リポジトリの根の `bun run dev:api` が、本体とこの Worker を1つの `wrangler dev` で束ねて動かします
（`-c packages/api/wrangler.jsonc -c packages/calc/wrangler.jsonc` と同じ）。

**版を上げるとき**: 本体と計算の Worker は、同じ版を出してください（要求の形の版 `CALC_WIRE_VERSION` が違うと、計算の Worker は
断り、本体は「使えない」として扱います）。順は、計算の Worker が先です（`bun run upgrade` はこの順で置きます）。

## 3. Cloudflare Access のアプリを2つ作る

`bun run setup` は、この手順を配置の値を入れた形で出します。Zero Trust → Access → Applications で作ります。

1. **守る**アプリ: 宛先は BuddyPage のホスト名全体。ポリシーは、入れてよい人のメールだけ（例: ワンタイム PIN）。
   - Cookie の設定で **HTTP Only をオン**にしてください（オフだと、`CF_Authorization` を画面のスクリプトから読めます）。
   - この AUD（Application Audience (AUD) Tag）を `ACCESS_AUD` に入れます（`bun run setup --name <名前> --access-aud <AUD>`）。
2. **通す**アプリ（Bypass、全員）: 次の道だけ。
   - `/mcp`、`/.well-known`、`/s`（公開リンク）、`/oauth/token`、`/oauth/register`、`/oauth/revoke`
   - 公開リンクの画面が読む静的ファイル: `/assets`、`/fonts`、`/favicon.svg`、`/apple-touch-icon.png`（配る束のファイルで、秘密は入っていません。これが無いと、ログインしていない人が公開リンクを開いたとき、画面のスクリプトの代わりに Access のログインが返り、画面が出ません）
   - **`/oauth/authorize` は入れないでください。** エージェントに URL を足したときにブラウザーで開く、人の同意の画面なので、Access のログインを通します（`/oauth` をまるごと通すと、ログインしていない人が、Access のログインに回らずに止まります）。
   - **`/api` は入れないでください**（3a）。
3. 中身の Worker（2d）は、Access の後ろに置きません。

Access のログインの画面と、ワンタイム PIN のメールは Cloudflare のもので、当方では訳せません。

確かめ方（ログインなしで）:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/            # 302（Access へ）
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/oauth/authorize  # 302（Access へ）
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/mcp          # 401（Worker が答える）
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/.well-known/oauth-authorization-server  # 200
curl -s -o /dev/null -w '%{http_code}\n' -H 'Accept: text/html' https://<ホスト>/s/x   # 200（画面の殻）
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/favicon.svg                  # 200
curl -s -o /dev/null -w '%{http_code}\n' https://<ホスト>/fonts/v1/fonts.css            # 200
```

`/assets/` の下は、組むごとにファイル名が変わります。`/s/x` の HTML の中の `/assets/….js` を1つ選んで、200 になることも確かめてください。最後に、ログインしていないブラウザー（プライベートの窓）で公開リンクを開き、本文が出ることを確かめます。2d を設定したときは、ページ・HTML のスライド・図（```mermaid）の入った文書の公開リンクも1つずつ開き、絵が出ることを見てください。

**メールを確かめない IdP（ログインの提供元）を Access に付けないでください。** BuddyPage は Access が渡すメールで人を決めます。メールを確かめない提供元を付けると、他人のメールを名乗って入れます。

### 3a. エージェントの入口は MCP だけ（API キーの HTTP の API は使えない）

セルフホストでは、`/api/*` は全部「守る」アプリ（Access のログイン）の後ろにあります。API キーだけを付けた HTTP の要求（`GET /api/docs/:id`、`GET /api/boards/:id`、`POST /api/artifacts/:id/attachments` など）は、Worker に届く前に Access のログインへ送り返されます（302）。Access のサービストークンを一緒に付ければ通ります（下）。

- エージェントは **MCP（`/mcp`）** でつないでください（[`agents.md`](agents.md)）。`/mcp` は「通す」アプリに入っています。ふつうは、エージェントに URL を足して、ブラウザーで許可します（OAuth）。スクリプトやサーバーからは、API キーでも使えます。
- ボードも同じです。エージェントは MCP の `board_create`・`board_read`・`board_edit` でボードを作り・読み・直します。エージェントの手引き（`get_guide`）のボードの書き方は、HTTP の経路を案内しません。ボードの版の復元は、エージェントからはまだできません（人が画面から戻せます）。ボードのコメントは、文書と同じ `list_comments`・`reply_comment` で読み・答え、送られたスレッドの直しは `board_edit` に `thread_id` を付けます。
- MCP だけでつないだエージェントが上げられる画像は、MCP の `upload_image` の上限（5 MiB）までです。それより大きい画像は、人が画面から上げます。
- **`/api` を「通す」アプリに入れないでください。** 人の画面の要求も `/api` を使うので、Access のログインの守りが外れます。

#### Access のサービストークンで HTTP の API を使う

スクリプトやエージェントから HTTP の API（`/api/*`）を使いたいときだけの道です。ふだんは MCP を使ってください。

Cloudflare の決まり（公式の資料で確かめた分。出典は下）:

- サービストークンは Zero Trust の Access で作る。できるのは **Client ID** と **Client Secret**。**Client Secret は、作ったときに1回だけ表示される**（後から見られない。秘密の置き場にすぐ移す）。
- 期限は、作るときに duration で決める（例: `60m`、`8760h`）。延長も、猶予つきの入れ替え（ローテーション）もできる。
- 「守る」アプリに、アクションが **Service Auth** のポリシーを足し、対象にそのトークンを指定する。
- 要求には、ヘッダー `CF-Access-Client-Id: <Client ID>` と `CF-Access-Client-Secret: <Client Secret>` を付ける。
- Free の Zero Trust で使えるかは、資料に書かれていない（未確認）。

使い方: 上の2つのヘッダーと、**BuddyPage の API キー（`Authorization: Bearer <API キー>`）を一緒に付けて** `/api/*` を呼ぶ。サービストークンは Access を通るためだけのもので、だれとして何ができるかは API キーで決まる。

```sh
# 値は秘密の置き場から環境変数に読む。コマンドの履歴やファイルに書かない。
curl -s https://<ホスト>/api/docs/<文書の ID> \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H "Authorization: Bearer $BUDDYPAGE_API_KEY"
```

**守ること:**

- **トークンの期限は短くする**（例: 作業の間だけの `60m`）。**使い終わったら消す**（Zero Trust の画面で取り消す）。
- Client Secret は作ったときに1回だけ表示される。その場で秘密の置き場に移し、チャット・ファイル・コマンドの履歴に残さない。
- 1つの目的に1つのトークン。API キーも、要る範囲（`artifacts:read`／`artifacts:write`）だけにする。

**確かめた結果**（検証用の配置で）:

| 付けたもの | 要求 | 答え |
|---|---|---|
| トークン＋API キー | `GET /api/docs/:id` | **200** |
| トークン＋API キー | `POST /api/artifacts/:id/attachments`（画像） | **201** |
| API キーだけ（トークンなし） | `/api/*` | 302（Access のログインへ） |
| トークン＋偽の API キー | `/api/*` | **401**（本体が断る。Access を通っても、本体の確かめが残る＝二重の守り） |
| トークン＋API キー | `/api/me` | 403（人だけの道） |
| トークンだけ | `/`（画面） | 200（画面の殻だけ。中身は、本体の確かめが無いと読めない） |

まだ確かめていないこと:

- 取り消した・期限が切れたトークンの要求が、その場で 302 になるか。
- Free の Zero Trust で使えるか。

出典: https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/ 、https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/service_tokens/methods/create

## 4. 最初に入る人（owner）

- owner は `BOOTSTRAP_OWNER_EMAIL`（`bun run setup --owner-email`）に書いた人です。「最初に入った人」ではありません。
- **入れた人（このメールの人）が最初に入ってください。** 入ると、組織（Workspace）の owner になります。
- メールは前後の空白を取り、小文字にして比べます。

### owner が居なくなったとき

外された人・無効にされた人は、設定のメールでも owner に戻りません。誰も管理できなくなったら、入れた人が直します。

**まず、この方法を使ってください（データベースを手で変えません）:**

1. 管理を任せる人を1人決めます。その人は、組織のメンバー（member か admin）で、外されておらず、無効にされていない人です。
2. `BOOTSTRAP_OWNER_EMAIL` をその人のメールにして、置き直します（`bun run setup --name <名前> --owner-email <その人のメール>`。
   手で置いたなら、設定を直して `bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc`）。
3. その人に、BuddyPage を開いてもらいます。生きている owner が居ない組織では、設定のメールの人が次に入ったとき、owner に上がります。

**それができないときだけ**、データベースを手で直します。先に戻せる時点を控えてください（`bunx wrangler d1 time-travel info <名前>-db`。[`backup.md`](backup.md)）。

1. 組織と、残っているメンバーを見る:
   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "SELECT m.org_id, m.user_id, m.role, m.removed_at, u.is_active, u.email FROM org_members m JOIN users u ON u.id = m.user_id"
   ```
2. 任せる人を owner にする（条件を全部入れた1文で。条件に合わなければ、何も変わりません）:
   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "UPDATE org_members SET role = 'owner' WHERE org_id = '<組織の ID>' AND user_id = '<任せる人の ID>' AND removed_at IS NULL AND role IN ('member', 'admin') AND user_id IN (SELECT id FROM users WHERE is_active = 1)"
   ```
   ゲストは owner にしません。無効の人や外された人を owner にしても、生きている owner とは数えられず、誰も管理できないままです。
3. 監査の記録を1行足す（`audit_log` は書き換えも消すこともできず、足すことだけができます）:
   ```sh
   bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "INSERT INTO audit_log (id, org_id, actor_via, action, target_type, target_id, detail, created_at) VALUES (lower(hex(randomblob(16))), '<組織の ID>', 'system', 'org.owner_restored_by_operator', 'user', '<任せる人の ID>', json_object('reason', '<理由>'), CAST(strftime('%s','now') AS INTEGER) * 1000)"
   ```
4. 変えたことを、組織のメンバーに知らせる。

文書の持ち主は変えなくて構いません。

## 5. 部屋が壊れたとき（修復）

- 文書・ボードなどの部屋が読み込みで壊れた記録を見つけると、その部屋は編集を止め、組織の管理者に知らせ、監査の記録に `room.damaged` を残します。
- 修復の画面はありません。管理者（admin・owner）が、ログインしたブラウザーから API を呼びます:

```
POST /api/admin/artifacts/<文書の ID>/room/repair
{ "mode": "check" }
{ "mode": "quarantine", "expectHash": "<check のハッシュ>" }
{ "mode": "revert-to-snapshot", "expectHash": "<check のハッシュ>", "acceptLoss": true }
```

1. **まず `check` を呼びます。** 数と、確かめた結果のハッシュだけが返ります（中身は出しません）。
2. 修復（`quarantine` か `revert-to-snapshot`）には、`check` が返したハッシュを `expectHash` に入れます。今の記録と合わないと `409 hash_mismatch` で断ります（見た結果と違う記録を書き換えないため）。そのときは、もう1度 `check` から。
3. `quarantine`（当てられない記録を外して R2 に退避する）: 外す記録に頼る編集があるときは、それを失うので `"acceptLoss": true` が要ります。
4. `revert-to-snapshot`（最後の正常な写しに戻す）: それ以降の記録は退避され、その分の更新は失われます。`check` の `afterSnapshot` が、失う更新の数です（記録の数。画面は 0.5 秒ほどの打鍵を1つの更新にまとめて送るので、打鍵の数ではありません）。`"acceptLoss": true` が要ります。保存した版から戻したいときは、修復の後に、版の復元を使います。

点検だけでも、監査の記録に残ります。

- `quarantine` で全部の記録を外すと、部屋の保存は空になります。次に開くとき、部屋は D1 の「今の版」から始め、監査に `room.started_from_version` と `room.damaged`（`reason: storage_empty`）を残します（最後の版より後の編集は戻りません）。
- 部屋の保存が消えた・空になった文書も、同じように「今の版」から始まり、`room.damaged` の知らせが出ます。複製したばかりの写しが初めて開かれたときだけは、知らせを出しません（写しは版から始まるのが正しい動きのため）。（分かっているすき間: 写しが初めて開かれて版から始めた直後に、D1 への記録が失敗し、さらにその間に部屋の保存がもう一度消えると、次も「複製したばかり」と見て知らせを出しません。二重に起きたときだけです。）
- 版の中身が R2 に無い、または中身のハッシュが合わないときは、部屋は空では開かず、閉じたままです（[`backup.md`](backup.md)）。

## 6. 漏れを疑ったら

- 設定の画面の「エージェントをつなぐ」（つないだエージェントの一覧）と「API キー」から、その許可・鍵を取り消してください。クライアントの側でつなぎを外しただけでは、許可が残ることがあります。取り消しはすぐ効きます（検証では、取り消しの2秒後にトークンは 401、更新券は 400）。
- 更新券の使い回しの検出は、**30秒の猶予の分だけ遅れることがあります**（同時の更新を壊さないための猶予）。
- 秘密（`SESSION_SECRET`・`ROOM_TICKET_SECRET`）が漏れたと思ったら、新しい値を入れて置き直します（`openssl rand -hex 32 | bunx wrangler secret put SESSION_SECRET -c packages/api/wrangler.deploy.jsonc`。全員がもう一度ログインします）。`LINK_TOKEN_KEY` は 2c の手順で替えます。

## 7. 書き込み止め（保守）

- `packages/api/wrangler.deploy.jsonc` の `WRITE_FREEZE` を `"1"` にして `bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc` で置き直すと、書き換える要求を 503 で断ります。読むのは止めません。
- `bun run setup`・`bun run upgrade`（`--rollback` も）を流しても、書き込み止めは外れません（手で足した設定は引き継ぎます。手で足した設定を引き継がない古い版へ戻すときを除く。[`upgrade.md`](upgrade.md) の「手で足した設定」）。流したときに「書き込み止め（WRITE_FREEZE）は入ったまま置く」と出ます。外すときは `"0"` にして置き直します。
- 止めている間も、**許可と API キーの取り消しはできます**。
- 止めている間に、保存が空の部屋を開くと、部屋は版を読まずに空で開き、何も書きません（止めを外してから開き直してください）。
- 台帳の表を作り直したり、バックアップから戻したりした後は、その間に失われた恐れのある取り消しをやり直すか、全部の許可と鍵を止めてください。

## 7a. メール（招待と通知）

- 既定は **メールなし**（`MAIL_PROVIDER` が `"none"`）。招待はリンクをコピーして渡し、通知はアプリの中だけに出ます。どの機能も、メールなしで使えます。
- メールを送るには、**Workers Paid** と、**Cloudflare のアカウントに載せた、送り元のドメイン**が要ります（Cloudflare のメール送信。ベータ）。Workers 無料では、先に確かめた宛先にしか送れないので、招待のメールは実質送れません。会社のメールに使っているドメインではなく、メール用のドメイン（またはサブドメイン）を勧めます（DMARC に触るため）。
- 設定: `packages/api/wrangler.deploy.jsonc` の `vars` に `"MAIL_PROVIDER": "cloudflare"` と `"MAIL_FROM": "<送り元の住所>"`、束ね `"send_email": [{ "name": "MAIL" }]` を足して置き直します。足し忘れると `/api/health` が 503 と設定の名前を答え、毎分の定期実行が失敗として記録されます。送り元は、この設定の1つだけです（利用者は変えられません）。
  この設定は、`bun run setup`・`bun run upgrade` を流しても引き継ぎます（[`upgrade.md`](upgrade.md) の「手で足した設定」）。
- 手元の `wrangler dev` では、束ねは**送りません**。宛先と題を端末に出し、本文を一時ファイルに置きます（止めると消えます）。
- 送りすぎの歯止め（仮の値）: 1人が24時間に招けるのは20通、1つの組織は200通、1つの住所が受け取る招待は3通。1人が受け取る通知は24時間に50通（24時間より古い通知は送りません）。メールには題・だれが何をしたか・開くリンクだけを入れ、本文やコメントは入れません。送る直前に、もう一度権限を確かめます。
- Cloudflare に断られたとき: 1日の上限 → 翌日（UTC 0:05 以降）に送ります。止められた宛先 → 30日「届かない」と覚え、招いた人にアプリの中で知らせます。**アカウントが止められた・送り元のドメインの設定が無い → 全部止めて、管理者にアプリの中で知らせます**。原因を直したら、配置の組織の管理者が `POST /api/mail/resume`（本文 `{"orgId": "…"}`）で戻します（状態は `GET /api/mail/status?orgId=…`）。
- 全部の通知メールに止めるリンクがあります（ログインなしで使え、そのメールの宛先の設定だけを変えます）。**メールを使うときは、3 の「通す」
  アプリに `/mail/unsubscribe` も足してください。** 足さないと、止めるリンクを押した人が Access のログインに回されます。

## 7b. 招待

- 文書などの持ち主は「共有」の窓から、組織の管理者は「設定 → 人を招く」から、メールアドレスで招けます。招待のリンクは `/invite#…` の形で、作った直後に一度だけ表示されます（なくしたら「リンクを作り直す」。前のリンクは使えなくなります）。期限は 14 日です。
- **招待を受けられるのは、招いたメールアドレスで Access にログインした人だけ**です（リンクを転送されても使えません）。当方は Access の設定を変えないので、**招いた人のアドレスを、Access の許可リストにも管理者が足してください**。
- 招待は、Access の印のメールを「確かめ済み」として使います。**招待を使うなら、Access につなぐログインは、メールを確かめるもの（ワンタイムの番号、Google など）だけにしてください**。
- 招待メールの数を、配置の全体で絞れます（任意。`vars` の `MAIL_CAPS`。JSON）: 例 `"MAIL_CAPS": "{\"invitesPerDay\": 300, \"newAccountDays\": 7, \"newAccountInvitesPerDay\": 5}"`。`invitesPerDay` は 24 時間の全体の招待メールの数、`newAccountDays`・`newAccountInvitesPerDay` は登録したての人が文書への招待で送れる数（2つは一緒に書く）。無ければ、上限は1人 20 通などの今の数だけです。形が違うと `/api/health` が 503 と `MAIL_CAPS` を答え、メールは送られません。
- メールを送らない設定（`MAIL_PROVIDER` が `none`）でも、リンクをコピーして渡せば使えます。
- 1人が 24 時間に作れる招待は 20、1つの組織は 200 です。

## 7c. 組織の決まりと監査の記録

「設定 → 組織の決まり」で、組織の管理者（admin・owner）が選びます。変えるとすぐに効き、だれが・いつ・前後の値を、監査の記録に残します。クラウド版と同じ動きです。

| 決まり | 切ったとき | 入れ直すと |
|---|---|---|
| 外部共有 | ゲストが開けない。公開リンクが止まる | 再開する |
| 公開リンク | 今あるリンクが止まり、新しく作れない（リンクは消えない） | 同じリンクが再開する |
| ページ | 新しく作れない・複製できない。ページの公開リンクが止まる。今あるページは開ける・書き出せる | 戻る |
| エージェント（API キーと MCP） | この組織の文書などに、鍵でも MCP でも届かない（一覧からも消える）。鍵は消えない | 同じ鍵が使える |
| 組織に人を招ける人 | 「管理者だけ」にすると、メンバーの、まだ受けていない組織への招待は受けられなくなる | 「メンバーも」に戻すと受けられる |
| 招ける相手のドメイン | メールでの招待と、組織の外の人への新しい共有を、そのドメインだけにする（下の階層は含まない）。まだ受けていない招待も、外のドメインなら受けられない。今ある共有は止めない | 空にすると制限なし |
| 通報の宛先 | 公開リンクの画面に「通報する」を出す（https の URL かメール） | 空にすると出さない |

- 監査の記録は「設定 → 監査の記録」で見られ、CSV（新しい 10,000 件まで）で書き出せます。管理者だけ、画面でログインした人だけです（API キーや MCP からは読めません）。記録に、文書の題・本文・メールは入りません。
- API: `GET /api/org`（設定を含む。メンバーも読める）、`PATCH /api/org`（本文 `{"orgId": "…", "settings": {"agents": false}}` のように、変える欄だけ）、`GET /api/org/audit?orgId=…&limit=50&before=…`、`GET /api/org/audit.csv?orgId=…`。
- 移行 `0013_org_settings` で列を足します。上げる前の組織は、前と同じ動き（全部オン、招くのは管理者だけ、制限なし）になります。

## 7d. 組織の上限

セルフホストは、**何も置かなければ上限なし**です。数を置きたいときだけ、本体の設定 `packages/api/wrangler.deploy.jsonc`（スクリプトでも手で置いても同じファイル）の `vars` に足して流し直します（秘密ではありません。`bun run setup` の流し直しでも消えません）。

| 設定 | 意味 | 例 |
|---|---|---|
| `LIMIT_ARTIFACTS` | 生きている（ごみ箱に無い）アーティファクトの数 | `"5000"` |
| `LIMIT_ATTACHMENT_MB` | 添付の合計（MiB。同じ画像は1回だけ数える。ごみ箱の中のものも、完全に消すまで数える） | `"10240"` |
| `LIMIT_PUBLIC_LINKS` | 取り消していない公開リンクの数（期限が切れたものも、止めるまで数える） | `"100"` |
| `LIMIT_MEMBERS` | メンバーの数（owner・admin・member。ゲストは数えない） | `"50"` |
| `LIMIT_KINDS_OFF` | 新しく作れない種類（`doc`・`board`・`sheet`・`slides`・`page` をカンマで） | `"page"` |
| `LIMIT_PUBLIC_LINK_KINDS_OFF` | 公開リンクを作れない種類 | `"page"` |

- 止まるのは、**作る**（作る・複製・取り込み・ごみ箱から戻す）・**上げる**（画像）・**公開する**（公開リンク）・**招く**（組織への招待と受け取り、ゲストをメンバーに上げる、外した人を戻す）だけです。**読む・書き出す・直す・消すは、上限を越えていても止まりません**（数を下げても、中身は消えません）。
- 断るときは 403 `limit_reached`（`limit` に、どの上限か、`max`・`used` に数）。画面にも、どの上限かが出ます。
- `LIMIT_MEMBERS` に届いた後で初めて入った人は、ゲスト（共有されたものだけ見える）として入ります。最初の owner（`BOOTSTRAP_OWNER_EMAIL` の人）は、数に関わらず owner です。
- 読めない値（`"ten"`・負の数・知らない種類の名前）は、閉じる側（0・全部の種類で不可）に倒し、`GET /api/org/limits` の `problems` に設定の名前を出します。数は文字（`"100"`）でも数（`100`）でも書けます。
- 今の数と残りは `GET /api/org/limits?orgId=…`（メンバー以上。API キー・MCP の鍵でも読めます）。数はその場で表を数えるので、ずれません（数え直しの定期実行はありません）。
- 上限を1つでも置くと、設定の画面に「使用量」が出ます（メンバー以上。何も置かなければ出ません）。上限に当たったときの画面の文も、そこへ案内します。
- `LIMIT_PUBLIC_LINKS` を今の数より下げても、今ある公開リンクは止まりません（新しく作れないだけです）。

## 7e. プロジェクト（`PROJECTS_MODE`）

プロジェクトは、いちばん上のフォルダを、決まった人と共有する入れ物にする機能です。本体の設定 `packages/api/wrangler.deploy.jsonc` の `vars` の `"PROJECTS_MODE"` で切り替えます（秘密ではありません）。

| 値 | 動き |
|---|---|
| `"on"` | プロジェクトを使える（画面、API、MCP の道具） |
| `"off"`、または行が無い | 使えない（画面は前のフォルダのまま） |

- **新しく置く配置は `"on"` です。** ひな形 `packages/api/wrangler.example.jsonc` と `bun run setup` が書く設定に入っています。
- コードの既定は `off` です。行を消すと `off` になります。
- **前の版で置いた配置は、上げても `off` のままです**（`bun run setup` や `bun run upgrade` は、この行を足しません）。使うときは、自分で `"PROJECTS_MODE": "on"` を足して流します（[`upgrade.md`](upgrade.md) の「プロジェクトの切り替え」）。
- 自分で書いた値（`on` でも `off` でも、行を消したことも）は、流し直しても引き継ぎます。
- `.setup/` を失くしたときや、別の機械で流すときは、先に設定のファイルに `PROJECTS_MODE` を書いてから流します（`.setup/` と `wrangler.deploy.jsonc` は git に入らないので、前の値が分かりません）。
- `on` にした後で `off` に戻すと、画面は前のフォルダに戻り、プロジェクトの API と MCP の道具、招待の受け取り、1時間ごとの見直しが止まります。**もう共有したプロジェクトの境の決まりは、サーバー側で続きます**（共有していた中身が、ほかの人に広がることはありません）。

## 8. 気をつけること（検証で分かったこと）

- **公開リンクの印**: Workers Logs（Observability）は要求の URL を残します。Cloudflare は「21字以上で、大文字・小文字・数字が2つずつ以上」の並びを `REDACTED` に置き換えますが、推測の決まりなので、数字の少ない印は素のまま残りました（Access の記録には、バイパスの道は残りませんでした）。そのため、新しいリンクは `/s#<印>` の形にしました（2c）。画面が印を送るヘッダー `X-Link-Token` の値は、保存された Workers Logs では、数字の無い印でも `REDACTED` でした（ヘッダーの名前で伏せる決まり）。ただし、Tail Workers は `getUnredacted()` で素の値を取れるので、印のヘッダーを外へ送る Tail Worker・Logpush を足すときは気をつけてください。前の形（`/s/<印>`）のリンクを持っている人は、作り直すと記録に残らなくなります。
- **Python の既定のクライアント名**（`Python-urllib/…`）からの要求は、workers.dev の入口で 403 になりました（Worker に届く前）。スクリプトからつなぐときは、User-Agent を付けてください。
- 無い `/assets/…` の道は、今のところ画面の殻（index.html）を長いキャッシュつきで返します。
- ブラウザーで約150万文字の文書を開くと、画面が重くなります（部屋そのものは落ちません）。
- **公開中の文書へのエージェントの書き込みと承認**: 公開リンクで共有中の文書に、エージェントや API キーが書く・版を戻すときは、持ち主の承認が要ります（承認の画面に、変わるブロックの前と後が出ます）。共有が変わったかは、部屋が書く直前に D1 から `meta_rev` を聞き直して確かめます。**この聞き直しと保存の間（D1 の問い合わせ1回ぶん）に公開リンクが作られると、その1回の書き込みは承認なしで入ります**（分かっている動き）。そのときも、「最新」を見せる公開リンクには次に版が写された時点から見え、版を固定したリンクには出ません。気になる文書は、公開リンクを作る前に、エージェントの書き込みが終わったことを確かめてください。承認が20件たまった文書では、エージェントの新しい頼みは断られます。
- **バックアップの中身**: D1 の書き出しには、人のメール、組織、コメント、鍵のハッシュ、閉じた公開リンクの印が入ります。R2 の写しには文書の中身と画像が入ります。暗号をかけた所に置き、要らなくなったら消してください（[`backup.md`](backup.md)）。

## 9. バックアップと復元

[`backup.md`](backup.md) を見てください。D1 は Time Travel（Workers Paid で 30 日、無料で 7 日）と書き出し、R2 は自分で写す、
部屋（Durable Objects）は時点を指定して戻せない（最後の版から始まる）、です。

## 10. できないこと

種類ごとの制限は [`limits.md`](limits.md) に1か所にまとめてあります。
