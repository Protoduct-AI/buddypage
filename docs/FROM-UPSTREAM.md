# Glance から変えた所（T1-1）

元: Glance の当社の分家（ブランチ protoduct、a691898。元は上流の 8f4666f。出どころと許諾文は `NOTICE`）。

## 入れなかったもの

- `packages/cli`（Go の CLI）、中身の Worker（HTML ページの配信、注釈）、ページ用のデータ置き場、お知らせ、Slack、音声、要約・質問・文字起こし、利用状況の集計、ページ用のテーマ。T0-1 の分類で「使わない」のもの（257 ファイル）。
- 上流の会社のもの3か所: デザイントークンのパッケージ、会社の名前のテーマ、アイコン（favicon）。
- OG 画像（`workers-og`、`satori`、`@resvg/resvg-wasm`）。
- Google ログイン（`arctic`、`lib/oauth.ts`）。
- 移行のファイル（`drizzle/0000`〜`0030`）。表は T1-3 が作り直す。
- 元の `wrangler.jsonc` の本番の値（ID、ドメイン、Access の AUD、メール）。

## 生かしてあるもの（中身を直した所）

| いまの場所                                                                   | 元                                           | 直した所                                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api/src/db/client.ts`（＋テスト）                                  | 同じ道                                       | T1-3 が書き直した: D1 の Sessions API を呼ばず、主だけを読む（読み取りの複製を使わない）。ブラウザーと印（bookmark）をやり取りする作りは外した。時間切れの守りと、エラーの本文の形は残っている |
| `packages/api/src/lib/d1.ts`、`hmac.ts`、`mime.ts`、`range.ts`（＋テスト）   | 同じ道                                       | 直していない（`d1.ts` と `hmac.ts` には、テストを足した）。`hmac.ts` は、使い道の無い `hmacSignHex` と、無いファイル・Slack を指すコメントを外した（T1-2a・直し H）                                                                                                                                      |
| `packages/api/src/middleware/csrf.ts`（＋テスト）                            | `middleware/auth.ts` の一部と `csrf.test.ts` | Origin の確かめの部分だけを切り出した。Cookie の名前と本体の URL の読み先を変えた                                                                                                              |
| `packages/api/src/test/harness.ts`（＋テスト）                               | 同じ道                                       | 表に頼らない部分だけ。種まきの関数は止め置き。テストは、自前の小さな表で同じことを確かめる                                                                                                     |
| `packages/api/src/app.ts`、`index.ts`、`types.ts`、`wrangler.jsonc`          | `index.ts` ほか                              | 作り直し。安全のヘッダー、CSRF、書き込み止め、D1 の順番は引き継いだ                                                                                                                            |
| `packages/api/src/app.ts` のログインの門、`lib/api-key.ts`（空）             | `lib/session.ts` の `readCredential`         | 「API キーの形の印は、API キーとしてだけ確かめる。だめなら、ほかの道に落とさない」という決まりを引き継いだ。接頭辞は仮の値に替えた                                                             |
| `packages/web/src/components/ui/*`（19）                                     | 同じ道                                       | 色・丸み・影・文字の大きさを、自社のトークンから引く形に                                                                                                                                       |
| `packages/web/src/lib/api.ts`、`utils.ts`、`time.ts`、`emoji.ts`（＋テスト） | 同じ道                                       | `api.ts`: D1 の印（bookmark）のやり取りを外した（そのテスト4本は消し、入口の基本の動きのテストに替えた）。`utils.ts` とそのテスト: 文字の役割の名前                                            |
| `packages/web/src/csp.test.ts`                                               | 同じ道                                       | `_headers` をビルドのときに作る形にしたので、作った文字を読む。中身のオリジンのテスト1本は `test.skip`（段5）                                                                                  |
| `packages/web/src/test/dom.ts`、`bunfig.toml`、`components.json`             | 同じ道                                       | 説明の文だけ                                                                                                                                                                                   |

## 安全のヘッダー

`packages/shared/src/security-headers.ts` の1か所にまとめ、Worker の応答と、画面の静的ファイル（`_headers`）の両方が使う。HSTS、nosniff、X-Frame-Options、Referrer-Policy は Glance の値のまま。CSP は、指示（directive）を1つも外さず、**許す先を減らした**: 行内スクリプトのハッシュ、アクセス解析、外の書体の配布元、中身の Worker のオリジン。`frame-ancestors 'none'` を足した。

## 止め置き

まだ直していないファイルは、このリポジトリには入れていない（直したものだけを入れる）。
