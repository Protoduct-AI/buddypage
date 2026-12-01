# Contributing / 開発のしかた

## English

Tools: [Bun](https://bun.sh) 1.4.5 (pinned in `packageManager`) and Node 20 or later.

```sh
bun install --frozen-lockfile
bun run dev        # app and Worker locally (http://localhost:5173, API on :8787)
bun run dev:api    # the Worker only, with the built app (http://localhost:8787)
```

Signing in needs Cloudflare Access, so the local app is for development and tests (tests sign in with test keys).
Secrets for local runs go in `packages/api/.dev.vars` (copy `.dev.vars.example`; never commit it).

Before you send a change, run: `bun run typecheck && bun run lint && bun run lint:tokens && bun run test`.
`bun run test:workerd` (real local workerd) and `bun run test:browser` (Playwright, Chromium and Firefox;
first `bunx playwright install chromium-headless-shell`) run the slower suites.

Rules:

- New dependencies: write the name, version and license in the pull request, run `bun run licenses --write`, then `bun run licenses`.
  Licenses allowed in the bundles are listed in `scripts/bundle-licenses.ts` (`BUNDLE_ALLOWED`). GPL, AGPL, LGPL, EPL, SSPL,
  commercial-only and unlicensed packages fail the check.
- Before a pull request is merged: `bun run check:supply` (needs `gitleaks`; on macOS `brew install gitleaks`). It must report 0 known vulnerabilities, 0 secrets and no development files in the bundles.
- Database changes: add a migration with `bun run db:generate`. Migrations only add (no `DROP TABLE`, no `RENAME`), and the previous
  version's code must keep working (`packages/api/drizzle/README.md`). Add an entry to `CHANGELOG.md`.
- Look: take colours, radii, shadows and type from the design tokens (`packages/web/src/tokens/README.md`); `bun run lint:tokens` checks it.
- Words on screen go in `packages/web/src/i18n/`, in Japanese and English.
- The product name is written only in `packages/shared/src/product.ts`.

## 日本語

道具: [Bun](https://bun.sh) 1.4.5（`package.json` の `packageManager` に固定。1.3.x は画面の単体テストをまとめて回すと落ちることがある）、Node 20 以上。

```sh
bun install --frozen-lockfile
bun run dev        # 画面と Worker を手元で動かす（http://localhost:5173 。API は :8787）
bun run dev:api    # Worker だけを、組んだ画面つきで動かす（http://localhost:8787）
```

ログインには Cloudflare Access が要るので、手元の画面は開発とテストのためのものです（テストは、テストの鍵で入ります）。
手元の秘密は `packages/api/.dev.vars`（`.dev.vars.example` を写す。git に入れない）。

### 命令（根で）

| 命令 | すること |
|---|---|
| `bun run typecheck` | 型の検査（パッケージと、scripts・e2e） |
| `bun run lint` | Biome の検査、名前の検査（`check-names`）ほか、`scripts/` の検査（版と移行の決まりを含む） |
| `bun run lint:tokens` | 色・丸み・影・書体・文字の大きさの直書きと、余白の任意の値（`p-[13px]`）を見つける |
| `bun run test` | 単体のテスト（bun） |
| `bun run test:workerd` | 本物の workerd（`wrangler dev`）の上のテスト。絞るときは `bun run test:workerd -- auth` |
| `bun run test:browser` | ブラウザー（Playwright）のテスト。絞るときは `bun run test:browser -- room-tabs`。初回は `bunx playwright install chromium-headless-shell` |
| `bun run licenses` | 束（本体・画面・中身・計算）に入った部品とライセンスを確かめる。`--write` で `NOTICE` の一覧を作り直す |
| `bun run check:supply` | 依存の弱い所（`bun audit`。外へ送るのはパッケージの名前と版だけ）、秘密（gitleaks で全部の履歴と公開用の木。`.gitleaks.toml`）、束に開発用のもの（テスト・作り物・ソースマップ・手元の秘密）が無いこと。main に入れる前に毎回回す。通信できないと落ちる（`--allow-offline` で知らせて通す）。束を作り直すので、手元の `packages/web/dist`・`packages/content/dist`・`packages/calc/gen` を上書きする |
| `bun run format` | 整形 |
| `bun run db:generate` | 表の定義から移行を作る |
| `bun run db:migrate:local` | 手元の D1 に移行を当てる |
| `bun run setup` | Cloudflare に置く（[`self-host.md`](self-host.md)） |
| `bun run upgrade` | 新しい版に上げる（[`upgrade.md`](upgrade.md)） |

変更を出す前に通すもの: `bun run typecheck && bun run lint && bun run lint:tokens && bun run test`。

### フォルダ

```
package.json、biome.json、tsconfig.base.json、bun.lock
LICENSE                   このプロジェクトのライセンス（MIT）
NOTICE                    借りたコード・束に入る部品・書体の出どころと許諾文（束の一覧は `bun run licenses --write` が作る）
CHANGELOG.md              版の記録
playwright.config.ts      ブラウザーのテストの設定
packages/
  shared/                 サーバーと画面が同じものを使う定義（製品の名前、役割、エラー、上限、安全のヘッダー）
  ykv/ editor/ board/ sheet/ slides/   種類ごとの共有の部品
  api/                    本体の Worker（Hono）。wrangler.jsonc（手元用）と wrangler.example.jsonc（置くときのひな形）
    drizzle/              移行と、その決まり（README.md）
    src/                  入口、ログイン、権限、部屋、経路、OAuth、MCP、定期実行
    test/workerd/         workerd の上のテスト
  calc/                   計算の Worker（シートの式）
  content/                中身の Worker（ページの枠と文書の図）
  web/                    画面（React、Vite、Tailwind、shadcn/ui）
e2e/                      ブラウザーのテスト
scripts/                  検査、テストの起動、setup・upgrade
stubs/                    束に入れない部品の代わりの空パッケージ（sharp、elkjs ほか）
docs/                     手引き（日本語。英語は docs/en/）と、差し込み口（SLOTS.md）
```


### 決まり

- **見た目**は、トークンから引く（`packages/web/src/tokens/README.md`）。切り替えは `tokens/theme.ts` の1行。
- **画面の言葉**は `packages/web/src/i18n/` に足す（日本語と英語）。
- **製品の名前**は `packages/shared/src/product.ts` の1か所だけに書く（`bun run lint` が見張る）。
- **新しい依存**を足したら、名前・版・ライセンス（npm の登録情報）を書き、`bun run licenses --write` で `NOTICE` の一覧を作り直してから `bun run licenses` を通す。束に入れてよいライセンスは `scripts/bundle-licenses.ts` の `BUNDLE_ALLOWED`。
- **移行**は足すだけ（表を作り直さない）。1つ前の版のコードでも動く形にする（`packages/api/drizzle/README.md`）。`CHANGELOG.md` に書く。
- **API キーを発行し直す**: キーの値は、発行の応答で1度だけ表示される。応答を受け取れなかったときに同じ要求を再送すると、別のキーができることがある。本人のセッションで `GET /api/api-keys` を開き、名前と作成時刻で該当するキーを確かめ、作られていれば `DELETE /api/api-keys/:id` で取り消してから `POST /api/api-keys` で発行し直す。
