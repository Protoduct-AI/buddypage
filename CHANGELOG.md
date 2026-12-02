# 版の記録 / Changelog

版の付け方（Versioning）: `major.minor.patch`。

- **patch**（直し / fixes）: 動きの直しだけ。設定・移行の手順は変わらない。
- **minor**（足し / additions）: 機能や移行を足す。移行は、1つ前の版のコードでも動く形にする（戻すときは、コードだけを前の版に戻せる）。
- **major**（壊す変更 / breaking changes）: 上げる前に手ですることがある変更、または前の版のコードに戻せない変更（前の版のコードが、新しい版が書いた値を読めない、を含む）。その版の節の頭に
  `### 壊す変更` を書く（上げる人が最初に読む所）。

上げ方は `bun run upgrade`（`docs/self-host.md` の 2a）。戻し方は、コードだけを前の版に戻す（2b）。
新しい版が上。まだ出していない版は「未公開」。

How to upgrade: `bun run upgrade` (see `docs/self-host.md`, 2a). To roll back, deploy the previous version's code; migrations stay
(they are written so that the previous version keeps working). Breaking changes are listed first in each version, under
`### 壊す変更` (Breaking changes).

## 1.0.1 — 2026-12-03

### 直したもの / Fixed

- `bun run setup`: 本体と中身の Worker が同じアカウントの workers.dev の下にあるとき、同じ登録ドメインになると知らせ、別にする方法
  （本体を自分のドメインに置く、または中身を別のアカウントの workers.dev に置く）を出す。`docs/self-host.md`（英語版も）、
  `packages/content/README.md`、`packages/content/wrangler.example.jsonc` も同じ説明に。The setup warning and docs now explain that
  hostnames under one account's workers.dev share a registrable domain, and how to separate them.
- 開発用の依存の ws を 8.23.1 に（`package.json` の overrides。GHSA-37g9-w4hg-h9qr。置く Worker の束には入らない）。Dev-only
  dependency ws pinned to 8.23.1 (GHSA-37g9-w4hg-h9qr); not in the deployed bundles.
- 1.0.0 の節の移行の一覧を、本当に入っている 0000〜0016 に直した。The 1.0.0 entry now lists migrations 0000–0016.
- 移行・設定の手順の変更は無し。No migration or configuration changes.

## 1.0.0 — 2026-12-01

### 足したもの / Added

- 最初の公開の版。文書・ボード・シート・スライド・ページ、共有と公開リンク、コメント、MCP でのエージェントのつなぎ方、
  組織の管理者の設定、招待と通知のメール（任意）。First public release.
- `bun run setup`（最初の設定）と `bun run upgrade`（新しい版に上げる。D1 の戻せる時点を先に控える）。
- 組織の上限と使用量（`GET /api/org/limits`）。セルフホストは何も置かなければ上限なし。置くときは `LIMIT_*`（`docs/self-host.md` の 7d。移行なし）。上限で止まるのは作る・上げる・公開する・招くだけで、読む・書き出す・直す・消すは止まらない。Organization limits and usage; none unless `LIMIT_*` is set.
- `bun run setup`・`bun run upgrade`（`--rollback` も）は、`wrangler.deploy.jsonc` を作り直すときに、手で足した・変えた設定
  （書き込み止め `WRITE_FREEZE`、メールの `MAIL_*`・`send_email`、上限の `LIMIT_*` など）を引き継ぎ、引き継いだ所の名前を出す
  （値は出さない）。引き継げない形なら止めて理由を出す。Re-running setup or upgrade keeps settings you added by hand.
- 前の版を読むだけで見る画面を、文書・ボード・シート・スライド・ページの全部に。版に戻す答えに `beforeRestore`（戻す直前の中身を写した版の番号。画面の「元に戻す」と `restore_version` の答え。移行なし）。Earlier versions of every kind can be viewed; restores answer `beforeRestore`.
- シートの書式（太字・斜体・名前の7色の文字色と塗り・そろえ）、列の幅、行と列の入れる・消す・動かす、シートのタブ（足す・名前・
  並べ替え・消す）。道具の `sheet_edit` の `set_format` に書式、`set_column_width`。Sheet styles, column widths, row/column and
  tab operations.
- シートの CSV の取り込み（新しいシートに。UTF-8 だけ。`=` で始まる値は文字、選んだときだけ式）と書き出し（表示の値。式として読まれる
  文字に `'`。画面と `GET /api/sheets/:id/export.csv`）。監査の CSV も同じ守り（`|`・`%` を足した）。Sheet CSV import and export with
  formula-injection guards.
- 課金の差し込み口（`docs/SLOTS.md` の 8.2）。差し込みの無い配置（セルフホスト）では、`/api/org/billing*`・`/billing/webhook` は 404、
  毎時の `billing-sync` は何もしない、画面も変わらない（移行なし）。A billing slot for hosted deployments; self-hosted builds are unchanged.
- クラウド版のメール（TM-4）: ログインの提供元が確かめた主のメールを利用者の行に持ち、間を空けて、また招待を開く・受ける前に読み直す
  （移行 0014。`users.email_checked_at` を足すだけ）。クラウド版では、共有の口がメールで利用者を探さない（招待を使う）。
- 設定の画面の「使用量」: 組織の数と上限（上限を置いたときだけ出る）。上限に当たったときの文から案内する。ごみ箱から戻せないときは、戻すのも作るのと同じに数えると出す。Settings > Usage (shown when limits are set).
- D1 の移行 0000〜0016（0015 は `orgs` に作った人と消した時刻の列、0016 はアカウントを消す受付の表 `account_deletions` と `users.deleted_at`）。
