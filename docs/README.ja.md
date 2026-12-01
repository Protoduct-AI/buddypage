# BuddyPage

人と AI エージェントが、同じ文書・ボード・シート・スライド・ページを、同時に直す置き場です。
自分の Cloudflare のアカウント（Workers、D1、R2、KV、Durable Objects）で動き、エージェントは MCP でつなぎます。

English: [`README.md`](../README.md)

- **5つの種類**: 文書（タブ、画像、コメント、Markdown・Word の取り込みと書き出し）、ボード、シート（式）、スライド、ページ
  （HTML・React・SVG・Mermaid。別のオリジンの、閉じた枠の中で動きます）。
- **エージェントも同じ場所で**: エージェントは OAuth か API キーで `https://<ホスト>/mcp` につなぎ、人と同じものを作り・読み・直し、
  コメントに答えます。公開中のものへの書き込みは、持ち主の承認を待ちます。
- **共有**: 組織の人、ゲスト、公開リンク（`/s#<印>`。印はサーバーが見る URL に入りません）。
- **セルフホスト**: ログインは Cloudflare Access。当方へは何も送りません（使われ方の集計も、版の確かめもしません）。

## しくみ

```mermaid
flowchart LR
  P[ブラウザーの人] -- Cloudflare Access --> M
  A[AI エージェント] -- MCP: OAuth か API キー --> M
  M["本体の Worker<br>画面・API・/mcp・部屋"] --> D1[(D1<br>台帳)]
  M --> R2[(R2<br>版の中身・画像)]
  M --> KV[(KV<br>ログインの状態)]
  M --> DO[Durable Objects<br>1つのファイルに1つの部屋]
  M -- サービスの束ね --> C[計算の Worker<br>シートの式。任意]
  P -. 閉じた枠 .-> X[中身の Worker<br>ページと図。任意。別のオリジン]
```

## 始め方

要るもの: Workers の有料プランの Cloudflare のアカウント、Cloudflare Zero Trust（無料の枠でよい）、[Bun](https://bun.sh) 1.4.5、Node 20 以上。

```sh
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run     # 作るものを出すだけ（何も触らない）
bun run setup               # D1・R2・KV を作り、3つの Worker を置き、乱数の秘密を入れる
# 出た手順で Cloudflare Access のアプリを2つ作ってから:
bun run setup --name <名前> --access-aud <AUD>
```

そのあと、owner（`--owner-email` に入れたメールの人）が URL を開いて、最初に入ります。
手引きの全部は [`self-host.md`](self-host.md) です。

## 文書

| 中身 | 日本語 | English |
|---|---|---|
| セルフホスト | [`self-host.md`](self-host.md) | [`en/self-host.md`](en/self-host.md) |
| 上げる・戻す | [`upgrade.md`](upgrade.md) | [`en/upgrade.md`](en/upgrade.md) |
| バックアップと復元 | [`backup.md`](backup.md) | [`en/backup.md`](en/backup.md) |
| エージェントのつなぎ方（MCP） | [`agents.md`](agents.md) | [`en/agents.md`](en/agents.md) |
| できないこと・上限 | [`limits.md`](limits.md) | [`en/limits.md`](en/limits.md) |
| 守りの一覧（守り・テスト・残るリスク） | [`threat-model.md`](threat-model.md) | [`en/threat-model.md`](en/threat-model.md) |
| 弱い所の知らせ方 | [`SECURITY.md`](SECURITY.md) | 同じファイル |
| 開発 | [`CONTRIBUTING.md`](CONTRIBUTING.md) | 同じファイル |
| 版ごとの変更 | [`CHANGELOG.md`](../CHANGELOG.md) | 同じファイル |

## ライセンス

コードは MIT License（[`LICENSE`](../LICENSE)）。束に入るほかの人のコード・部品・書体は、それぞれのライセンスのまま（[`NOTICE`](../NOTICE)）。

製品の名前とロゴは、MIT License の対象の外です。フォークして配る・サービスにするときは、別の名前とロゴを使ってください
（名前は `packages/shared/src/product.ts` の1か所）。
