# packages/content — 中身の Worker（ページの枠）

ページ（HTML・React・SVG・Mermaid）を描く枠の中身を配る、別の Worker。SPEC v07 の 4.1・4.2。

- 配るのは `/runner.html`・`/pdf.html`・`/slide.html` と `/lib/<名前>.<中身の印>.js`、pdf.js の付属のファイル（`/pdfjs/…`）、
  書体（`/fonts/v<番号>/…`。本体の `packages/web/public/fonts` と同じファイル。fonts.css は配らない）だけ。ほかの道は 404。
- スライドの枠（`/slide.html`。SPEC_slides_ext_v02 の 8.2・8.3）: 枠の糸は `src/slide/frame.ts`、知らせの形は
  `src/slide/protocol.ts`（本体が読む口は `@app/content/slide/protocol`）。`/fonts/` にだけ `Access-Control-Allow-Origin: *` を付ける。
- 利用者のデータは通らない。ログイン・cookie・D1・R2・KV を持たない。依頼のヘッダーをログに残さない。
- 本体の画面は、描くたびに `sandbox="allow-scripts"` の新しい枠を作り、`ready` の後に形とソースを1回だけ渡す
  （知らせの形は `src/protocol.ts`。本体の画面が読む口は `@app/content/protocol`）。

## 設定（wrangler.jsonc の vars）

| 名前             | 中身                                                                             |
| ---------------- | -------------------------------------------------------------------------------- |
| `CONTENT_ORIGIN` | この Worker のオリジン（例 `https://content.example.net`）。runner の CSP に入る |
| `APP_ORIGINS`    | 本体のオリジン。空白で区切って並べられる。runner の `frame-ancestors` に入る     |

どちらも `https://ホスト[:番号]` だけ（`http:` は localhost・127.0.0.1・[::1] だけ）。おかしい値、置き換え前の値、
本体と同じオリジンなら、全部の依頼を 503 で断る。宛先が `CONTENT_ORIGIN` でない依頼は 421。

## 置くときの決まり

- 本体と**別の登録ドメイン**に置くのがいちばんよい（本体の cookie が届かない。Firefox で重いページが本体を固めない）。
  本体が自分のドメインなら、この Worker を workers.dev のホスト名に置けば、別の登録ドメインになる。
  本体も workers.dev なら、同じアカウントの `<名前>.<アカウント>.workers.dev` どうしは同じ登録ドメインになる。別にするには、本体を自分の
  ドメインに置くか、この Worker を別のアカウントの workers.dev に置く。
- 会社のドメインの Domain 付き cookie（社内の SSO など）は、同じドメインの下に置いた中身の Worker にも届く。
- `CONTENT_ORIGIN` の1つのホスト名だけで配る（workers.dev とカスタムドメインの両方に出すと、`CONTENT_ORIGIN` でない方は全部 421）。
- Cloudflare Access の後ろに置かない（置くと、枠が runner を読めない）。
- 依頼のヘッダーをログに残さない（observability を切ったまま。Logpush を付けない）。
- 本体の CSP の `frame-src` には、このオリジン1つだけを足す（TP-4）。

## 動かし方

```sh
bun run build   # dist/public に束を作る（esbuild。ELK を抜く。外の URL を見張る）
bun test        # Worker の応答・ヘッダー・束の中身
bun run dev     # 手元で 8789 番に立てる
```

ブラウザーのテストは、ルートの `bun run test:browser -- --project=content-chromium --project=content-firefox`。

## ELK を入れない

Mermaid の ELK の配置（elkjs。EPL-2.0 OR GPL-3.0-or-later）は入れない（SPEC v07 4.8 の P6）。ルートの
`package.json` の overrides で `elkjs` を空の部品（`stubs/elkjs`）に差し替え、`build.ts` でも Mermaid の ELK の塊を
エラーを出すだけの部品に替える。`layout: elk` の図は、描かずにエラーを出す。
