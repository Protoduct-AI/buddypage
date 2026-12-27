<!-- i18n:languages -->
[English](../README.md) · **日本語**

# BuddyPage

**AIに作らせた資料が、どこにあるか分からなくなった人へ。**<br>
**ClaudeとCodexを行き来している人へ。**

BuddyPageは、文書・ボード・シート・スライド・ページを1か所に置き、AIでも自分の手でも続きを直せる場所です。自分のCloudflareに置いて使います。

1.0.0 までは 0.x です。形が変わることがあります。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/hero-ja-dark.webp">
  <img alt="BuddyPage の文書の画面。見出し、比べる表、やることの一覧があり、上にコメント、編集、共有のボタンがある。" src="images/hero-ja-light.webp">
</picture>

## こんな人に

- **Claude と Codex を両方使う人へ**: 片方が書いた文書を、もう片方が開いて直せます。同じ URL、同じ中身。
- **いくつもの AI を使う人へ**: どの AI で作っても、BuddyPage に作れば置き場は1つ。プロジェクトで分けて、人とも共有できます。
- **MCP につながる AI の道具を使う人へ**: 一度置けば、つなぐのは URL を1つ足して、ブラウザーで許可するだけ。エージェントが、文書、ボード、シート、スライド、ページを作れるようになります。
- **資料を1つずつデプロイしすぎて、どこに何があるか分からなくなった人へ**: 次の資料からは、ここに作れます。一覧、プロジェクト、共有、
  版の履歴が1か所にそろい、置き場は自分の Cloudflare のままです（もうデプロイしたサイトの取り込みはありません。エージェントに、
  ここへ作り直すよう頼んでください）。

## できること

- **5つの種類**: 文書（タブ、画像、コメント、Markdown・Word）、ホワイトボード、式の使えるシート、スライド、ページ（HTML・React・SVG・
  Mermaid。別のオリジンの、閉じた枠の中で動きます）。
- **エージェントも同じ場所で**: エージェントは MCP で、人と同じものを作り・読み・直し、コメントに答えます。URL を足して、ブラウザーで
  許可するだけでつながります。公開中のものへの書き込みは、持ち主の承認を待ちます。
- **プロジェクト**: ファイルをまとめ、プロジェクトごと、選んだ人と共有できます。
- **共有**: 組織の人、ゲスト、公開リンク。
- **版の履歴**: エージェントが書いた版には印が付き、前の版に戻せます。
- **自分のもの**: ログインは Cloudflare Access。当方へは何も送りません（使われ方の集計も、版の確かめもしません）。
- **言語**: 画面は日本語と英語のほか、ベータの8つの言語（機械の翻訳）があります。中国語（簡体字・繁体字）、韓国語、スペイン語、
  ブラジルのポルトガル語、フランス語、ドイツ語、インドネシア語です。問い合わせ・Issue・議論は、日本語と英語だけで受けます。

まだできないことも書いてあります: [`limits.md`](limits.md)。

## 始め方

要るもの: Workers の有料プランの Cloudflare のアカウント、Cloudflare Zero Trust（無料の枠でよい）、[Bun](https://bun.sh) 1.4.5、Node 20 以上。

```sh
git clone https://github.com/Protoduct-AI/buddypage.git && cd buddypage
bun install --frozen-lockfile
bunx wrangler login
bun run setup --dry-run     # 作るものを出すだけ（何も触らない）
bun run setup               # D1・R2・KV を作り、3つの Worker を置き、乱数の秘密を入れる
# 出た手順で Cloudflare Access のアプリを2つ作ってから:
bun run setup --name <名前> --access-aud <AUD>
```

そのあと、owner（`--owner-email` に入れたメールの人）が URL を開いて、最初に入ります。
最短の道、確かめ方、細かい所は [`self-host.md`](self-host.md) にあります。
もう 1.0.0 か 1.0.1（2026-12-20 より前の番号）を置いている人は、先に [`upgrade.md`](upgrade.md) を見てください。

「Deploy to Cloudflare」のボタンはありません。ボタンが置けるのは1つの Worker で、BuddyPage は1つのワークスペースに3つあるためです。

## エージェントをつなぐ

URL は `https://<ホスト>/mcp` です（終わりに `/` を付けません）。Claude Code なら:

```sh
claude mcp add --transport http buddypage https://<ホスト>/mcp
```

次に Claude Code の中で `/mcp` を開き、ブラウザーでログインして許可します。あとは「このメモを BuddyPage の文書にして」のように頼むだけです。
ほかのクライアントの手順と、スクリプト用の鍵は [`agents.md`](agents.md) にあります。

## しくみ

```mermaid
flowchart LR
  P[ブラウザーの人] -- Cloudflare Access --> M
  A[AI エージェント] -- MCP --> M
  M["本体の Worker<br>画面・API・/mcp・部屋"] --> D1[(D1<br>台帳)]
  M --> R2[(R2<br>版の中身・画像)]
  M --> KV[(KV<br>ログインの状態)]
  M --> DO[Durable Objects<br>1つのファイルに1つの部屋]
  M -- サービスの束ね --> C[計算の Worker<br>シートの式。任意]
  P -. 閉じた枠 .-> X[中身の Worker<br>ページと図。任意。別のオリジン]
```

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

## クラウド版

こちらで動かす版は、近日公開です。お知らせは [Discord](https://discord.gg/asrkxXeBWb) に出します。

## ライセンス

コードは MIT License（[`LICENSE`](../LICENSE)）。束に入るほかの人のコード・部品・書体は、それぞれのライセンスのまま（[`NOTICE`](../NOTICE)）。
BuddyPage は Glance の分家から始めました。もらった所と変えた所は [`FROM-UPSTREAM.md`](FROM-UPSTREAM.md) にあります。

製品の名前とロゴは、MIT License の対象の外です。フォークして配る・サービスにするときは、別の名前とロゴを使ってください
（名前は `packages/shared/src/product.ts` の1か所）。
