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

## Translations / 翻訳

### English

Japanese and English are the reference languages: they are written together, in the same commit, and a difference between them is a bug.
The other eight languages are **beta**: machine translation, not checked by a person who reads the language.

Where the text lives:

- Screens: `packages/web/src/i18n/` (one folder per language). Each term (document, board, guest, public link, approval, API key,
  trash and others) has one translation per language, fixed in the glossary, `packages/web/src/i18n/GLOSSARY.md`.
- Docs: Japanese in `docs/*.md`, English in `docs/en/`, other languages in `docs/<code>/` (for example `docs/zh-Hans/self-host.md`).
  The first line of a translated doc says what it was translated from:
  `<!-- i18n: source=docs/en/agents.md sha256=1a2b3c4d5e6f machine=yes -->` (English is translated from Japanese, the other languages
  from English).

To fix a translation:

1. Open an issue with the "Translation error" form, or send a pull request that changes only that language.
2. In docs, keep code blocks (```) exactly as in English, and keep the same links (only the language folder may differ).
   Keep the one-line machine translation note at the top while the language is beta.
3. If you changed a doc after comparing it with its source, update the hash: `bun scripts/i18n-docs.ts --stamp docs/<code>/<file>.md`.
   Only do this after reviewing; it tells the check that the translation matches the current source.
4. Run the checks: `bun run test` (includes the doc check, `bun run i18n:docs`) and, before a release, `bun run i18n:status --strict`
   (nothing missing, no translation older than its English source).

Rules for accepting a translation (all languages, every string):

- No URLs, `<`, `>` or `javascript:` (unless the same URL is in the source text).
- No bidirectional control characters, zero-width characters or control characters.
- Placeholders (such as `{count}`) are the same as in the source text.
- At most 3 times the length of the English text plus 20 characters.
- A pull request that touches a heavy key (`packages/web/src/i18n/heavy-keys.ts`: deleting, sharing and public links, permissions, approval,
  billing, agreeing to terms, invitations) needs a back-translation check: the reviewer translates it back to English and checks that
  the meaning did not change and nothing was added.

Beta and verified: a language stops being beta when a person who reads it has reviewed every screen string in a pull request and the
back-translation check of the heavy keys passes. The table below records who did it and when.

| Language | Tier | Verified by | Date |
|---|---|---|---|
| 日本語 (`ja`) | reference | maintainers | — |
| English (`en`) | reference | maintainers | — |
| 简体中文 (`zh-Hans`) | beta, machine translation, not human-verified | — | — |
| 繁體中文 (`zh-Hant`) | beta, machine translation, not human-verified | — | — |
| 한국어 (`ko`) | beta, machine translation, not human-verified | — | — |
| Español (`es`) | beta, machine translation, not human-verified | — | — |
| Français (`fr`) | beta, machine translation, not human-verified | — | — |
| Deutsch (`de`) | beta, machine translation, not human-verified | — | — |
| Português (Brasil) (`pt-BR`) | beta, machine translation, not human-verified | — | — |
| Bahasa Indonesia (`id`) | beta, machine translation, not human-verified | — | — |

### 日本語

日本語と英語が元の言語です。2つは同じコミットで直し、食い違いは不具合として直します。
ほかの 8 つの言語は**ベータ**です（機械翻訳で、その言語を読める人がまだ確かめていません）。

置き場:

- 画面: `packages/web/src/i18n/`（言語ごとのフォルダ）。言葉（文書、ボード、ゲスト、公開リンク、承認、API キー、ごみ箱など）の訳は、
  言語ごとに1つに決めて、用語集 `packages/web/src/i18n/GLOSSARY.md` に書きます。
- 手引き: 日本語は `docs/*.md`、英語は `docs/en/`、ほかの言語は `docs/<印>/`（例 `docs/zh-Hans/self-host.md`）。訳したファイルの1行めに、
  何から訳したかを書きます: `<!-- i18n: source=docs/en/agents.md sha256=1a2b3c4d5e6f machine=yes -->`（英語は日本語から、ほかの言語は英語から）。

訳の直し方:

1. 「Translation error」の Issue のひな形で知らせるか、その言語だけを直す PR を出してください。
2. 手引きでは、コードの塊（```）を英語と一字も変えず、リンクの先も同じにします（違ってよいのは言語のフォルダだけ）。
   ベータの間は、頭の機械翻訳の注記の1行を残します。
3. 元と見比べて直したら、ハッシュを書き直します: `bun scripts/i18n-docs.ts --stamp docs/<印>/<ファイル>.md`。
   見比べた後だけ使ってください（「訳が今の元に合っている」と検査に伝えるものです）。
4. 検査を回します: `bun run test`（手引きの検査 `bun run i18n:docs` を含む）。出す前は `bun run i18n:status --strict`
   （抜けが無い、元の英語より古い訳が無い）。

受け付けの決まり（全部の言語の、全部の文）:

- URL・`<`・`>`・`javascript:` が無い（元の文に同じ URL がある場合を除く）。
- 向きを変える文字・幅の無い文字・制御文字が無い。
- 置き場所の印（`{count}` など）が元の文と同じ。
- 長さが英語の 3 倍＋20 字まで。
- 重い文（`packages/web/src/i18n/heavy-keys.ts` の一覧: 消す、共有と公開リンク、許可、承認、請求、規約への同意、招待）に触れる PR は、訳し戻しを通す
  （レビューする人が英語に訳し戻し、意味が変わっていないか、言っていないことを足していないかを見る）。

ベータと確かめ済み: その言語を読める人が画面の辞書の全部を見た PR を出し、重い文の訳し戻しが通ったら、ベータを外します。
だれがいつ見たかは、上の表に書きます。
