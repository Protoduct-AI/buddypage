# 版の記録 / Changelog

版の付け方（Versioning）: `major.minor.patch`。**1.0.0 までは 0.x**（形が変わることがある）: 壊す変更は 0.■.0、足しと直しは 0.x.■。
2026-12-20 に、それまでの 1.0.0〜3.0.0 を 0.1.0〜0.3.0 に付け直した（旧番号との対応は `docs/upgrade.md` の「番号の付け直し」）。
1.0.0 から後は、下の決まり（壊す変更は major）。
Before 1.0.0 the version is **0.x** (things may still change): breaking changes go in 0.N.0, additions and fixes in 0.x.N.
On 2026-12-20 the earlier versions 1.0.0 to 3.0.0 were renumbered 0.1.0 to 0.3.0 (mapping in `docs/en/upgrade.md`, "Renumbering").
From 1.0.0 on, the rules below apply (breaking changes raise major).

- **patch**（直し / fixes）: 動きの直しだけ。設定・移行の手順は変わらない。
- **minor**（足し / additions）: 機能や移行を足す。移行は、1つ前の版のコードでも動く形にする（戻すときは、コードだけを前の版に戻せる）。
- **major**（壊す変更 / breaking changes）: 上げる前に手ですることがある変更、または前の版のコードに戻せない変更（前の版のコードが、新しい版が書いた値を読めない、を含む）。その版の節の頭に
  `### 壊す変更` を書く（上げる人が最初に読む所）。

上げ方は `bun run upgrade`（`docs/self-host.md` の 2a）。戻し方は、コードだけを前の版に戻す（2b）。
新しい版が上。まだ出していない版は「未公開」。

How to upgrade: `bun run upgrade` (see `docs/self-host.md`, 2a). To roll back, deploy the previous version's code; migrations stay
(they are written so that the previous version keeps working). Breaking changes are listed first in each version, under
`### 壊す変更` (Breaking changes).

## 0.3.0 — 2026-12-26

旧番号 3.0.0（公開の前に、この番号に付け直した）。Formerly prepared as 3.0.0 (renumbered before release).

公開している版は 0.1.0（旧 1.0.0）・0.1.1（旧 1.0.1）の次がこの版（0.1.2〜0.2.0 は公開していない）。**0.1.0・0.1.1 からは、
`docs/upgrade.md` の「1.0.0・1.0.1 から 0.3.0 へ」のとおり、1回で上げる**（版を保存する、画面を全部閉じる、控えを取る、`--allow-major`。
0.1.4 を間にはさまない）。0.2.0 の「壊す変更」も当てはまる。番号は下がって見えるが、0.3.0 のほうが新しい。
The published versions before this one are 0.1.0 and 0.1.1 (formerly 1.0.0 and 1.0.1; 0.1.2 to 0.2.0 were not published). **From those,
upgrade in one step as described in `docs/en/upgrade.md`, "From 1.0.0 or 1.0.1 to 0.3.0"**: save versions, close every screen, back up,
use `--allow-major`. The breaking changes of 0.2.0 apply too. The number looks lower, but 0.3.0 is newer.

### 壊す変更

- 文書の決まりを版 4 に上げた（ファイルのブロック `[名前](attachment:ID)`。動画・PDF・そのほかのファイル）。**この版より前のコードには
  戻せない**: 前のコード（0.2.0、版 3）はファイルのブロックを知らず、その画面が共有の文書からブロックを消す。不具合は前へ直す
  （`docs/upgrade.md` の「戻す」）。上げる前に D1 と文書の控えを取る（`docs/backup.md`）。上げた時に開いていた画面は、次の接続で
  「読み直してください」になる（決まりの版の門）。D1 の移行は 0019（`mail_outbox` の索引）と 0020（表 `upload_tickets`）で、どちらも足すだけ。
  Document rules version 4 (file blocks `[name](attachment:ID)`). You cannot roll back below this version: 0.2.0 code does not know
  file blocks and its screens remove them from the shared document. Back up D1 and documents first. Migrations 0019 (an index on
  `mail_outbox`) and 0020 (table `upload_tickets`) only add.
- スライドの決まりを版 3 に上げた（TQ-10: 発表者ノート、本文の欄の表と `chart` のコードの塊のグラフ、章）。**この版より前のコードには戻せない**:
  前のコード（スライドの決まりの版 2）はノートの欄・表・グラフ・章の印を知らず、その部屋が書き込みを断るか、版に戻す・写しで落とす。
  上げた時に開いていたスライドの画面は、次の接続で「読み直してください」になる。D1 の移行なし。
  Slides rules version 3 (speaker notes, tables and `chart` code blocks in body slots, chapters). You cannot roll back below this
  version: older code does not know notes, tables, charts or chapter marks. Open slide screens are asked to reload. No migration.
- スライドの決まりを版 4 に上げた（M3: HTML のスライド・デッキのテーマ・共通の CSS を開ける。`SLIDES_RULES_TARGET` を html に）。
  道具の形（`HTML_SLIDES_OPEN`）と本体・部屋の門（`htmlSlidesEnabled`）が、この1つの値でそろって開く。`get_guide` は HTML を先に案内する。
  **戻せるのは HTML を知るコード（M2 以降、スライドの決まりの版 3）まで**: そのコードの部屋は HTML のスライドを見せ、CSS を保ち、型のスライドと
  ノートを書けるが、HTML の書き込みは `slides.html-not-enabled` で断る（何も消さない）。版 4 を名のる画面は読むだけになり、読み直すと戻る。
  戻している間は、HTML のデッキを**版に戻さない・複製しない**（版に戻すのは断られ、写しは開けない。写しは版 4 に上げ直せば開く）。
  M2 と M3 はどちらも 0.3.0 なので、`upgrade --rollback` では戻せない（Workers の前の版へ戻すか、手で置き直す。`docs/upgrade.md`）。
  **M2 より前のコードには戻せない**（HTML のスライドを知らない）。上げた時に開いていたスライドの画面は、次の接続で「読み直してください」になる。
  HTML のスライドは、まだ PDF・.pptx に書き出せない（書き出すときに知らせる）。D1 の移行なし。
  Slides rules version 4 (HTML slides, deck theme and shared CSS are open). You can roll back only to code that knows HTML slides
  (M2 or later, rules version 3): it shows HTML decks and keeps their CSS but refuses HTML writes. Do not roll back below M2.
  While rolled back, do not restore versions of or copy HTML decks. `upgrade --rollback` cannot go from M3 to M2 (both are 0.3.0).
  Open slide screens are asked to reload. HTML slides are not exported to PDF or .pptx yet. No migration.

### 足したもの / Added

- 設定の画面を 6 つのタブに分けた（自分・エージェント・組織の決まり・メンバー・使用量・記録）。設定の中身は同じ。前の `#` のリンクは、
  そのタブを開いてから同じ所へ移る。
  The settings page is split into six tabs. The settings themselves are unchanged, and old `#` links open the right tab.
- プロジェクト（いちばん上のフォルダを、決まった人と共有する入れ物にする）の切り替え `PROJECTS_MODE`。**新しく置く OSS 版は `on`**
  （ひな形 `packages/api/wrangler.example.jsonc` と `bun run setup` が書く）。コードの既定は `off` のまま。**前の版で置いた配置は、
  上げても `off` のまま**（`bun run setup`・`bun run upgrade` は足さない。使うときは自分で `"PROJECTS_MODE": "on"` を足して流す。
  `docs/upgrade.md` の「プロジェクトの切り替え」、`docs/self-host.md` の 7e）。`on` の後に `off` へ戻しても、もう共有したプロジェクトの
  境の決まりはサーバー側で続く。E2E は `E2E_PROJECTS_MODE=on` で `on` でも流せる。
  Projects switch `PROJECTS_MODE`: new OSS deployments are `on`; the code default stays `off`. Deployments set up by an earlier version
  stay `off` after an upgrade until you add `"PROJECTS_MODE": "on"` yourself (`docs/en/upgrade.md`, "The projects switch"). Turning it
  back off keeps the boundary rules of projects already shared.
- 共有が止まっているプロジェクトの画面（`PROJECTS_MODE` が `on` のとき）: 左のメニューの「停止中」、ホームと設定の帯、管理の人の「確かめ直す」、
  止まっている間に押せない操作とその理由。上限が 0 の組織には、作れない・メンバーと使えないことを押す前に知らせる。**OSS 版は上限なしのままで、
  止まることはない**。（クラウド版）申し込みの口が開いている配置では、無料のプランはプロジェクトとフォルダを新しく作れない（もうあるものは
  そのまま使える）。メンバーと使うのは有料のプランだけ。プロジェクトの招待でも登録できる。
  Screens for projects whose sharing is paused (with `PROJECTS_MODE` `on`): a "Paused" label, a notice, "Check again" for managers, and
  reasons for actions that are unavailable. Organizations with a limit of 0 are told before they try. The self-hosted edition still has
  no limits and never pauses. Cloud: where sign-up for paid plans is open, the free plan cannot create new projects or folders (existing
  ones keep working), sharing needs a paid plan, and a project invitation also lets a person sign up.
- スライドの持ち方（TQ-10）: 1枚ごとの発表者ノート（文字・太字・斜体・リンク・2段までの箇条。5,000 字まで。開ける人全員に見え、
  公開リンクには出ない）。本文の欄の表（8 行 × 5 列まで）と `chart` のコードの塊のグラフ（1つの欄に1つ）。章（章の頭のスライドに名前、80 字まで。
  頭のスライドを消すと次のスライドへ移る）。部屋の読む口がノートと章を返す。画面で表・グラフを作る操作（TQ-12）と道具（TQ-11）は後から。
  Speaker notes, tables and charts in body slots, and chapters in slide decks (storage and room rules).

- 文書のファイルのブロック（TD-2）: 添付の ID と表示名だけを持つ。Markdown は段落に1つだけの `[名前](attachment:ID)`（文の中は名前の
  文字になる。読みの知らせ `inline_attachment_file_as_text`・`file_title_removed`）。囲みの中にも置ける（表のセルと画像の並びには置けない）。
  版の履歴・版に戻す・複製・ごみ箱・完全に消す・退会で、画像と同じに扱う。書き出しは名前の1行。File blocks in documents.
- エージェントの道具 `upload_file`（TD-6）: 5 MiB までは `data`（base64）、それより大きいファイルは上げる券（30 分・1回・申告した中身と
  大きさだけ）と `PUT /mcp/upload`。`doc_read` が `files` を返し、`get_guide` にファイルの節。D1 の表 `upload_tickets`（移行 0020）、
  毎時の片づけ `upload-tickets-sweep`。Agent tool `upload_file` (inline data up to 5 MiB, or a one-time upload ticket for `/mcp/upload`).
- PDF を文書の中で読む枠（TD-3。中身のオリジンで pdf.js を描く）。PDF viewer frame on the content origin.
- 一般公開に向けた不正対策（TU）: 運営の手順書 `packages/cloud/RUNBOOK.md`（TU-0）。通報を運営にメールで知らせる定期の処理（TU-1、
  宛先 `OPS_ALERT_TO` が無ければ送らない）。招待メールの上限 `MAIL_CAPS`（TU-3、D1 の移行 0019。設定が無ければ上限なし）。運営が人を
  無効にする（TU-2。`403 account_suspended` と止めの画面）。チームの組織から最後の owner を外せない（TU-2b）。誰でも登録できる形に
  開くときの出す前の確かめ（TU-4）。（クラウド版の運営の D1 の移行 0004〜0006。）Abuse controls for open signup.
- 招待制のクラウド版で、プロジェクトにだけ招かれた新しい人が登録できなかった（`403 signup_closed`）のを直した。People invited only to a
  project can now sign up on an invite-only cloud deployment.
- クラウド版の一般公開に向けた2つの上限（TU-5・TU-6）。登録したての無料の人は、しばらく新しい公開リンクの数が少ない（`NEW_ACCOUNT_LIMITS`。
  見本は 3 日間 1 本。今あるリンクは止めない）。同じ接続元からの新しい登録の数に上限（`SIGNUP_CAPS`。見本は 1 時間 5 人・1 日 20 人。
  `429 signup_limited`。もう居る人は止めない。招待された人は、招いた人の登録から 3 日たっていれば、4 倍の数まで入れる。
  生の IP は保存しない）。どちらも設定が無ければ今までどおりで、OSS 版の動きは
  変わらない。（クラウド版の D1 の移行 0007。）
  Two cloud-only limits for open signup: new free accounts can create fewer public links for a few days (`NEW_ACCOUNT_LIMITS`; existing
  links keep working), and new sign-ups from one network are capped (`SIGNUP_CAPS`, `429 signup_limited`; existing people are not
  affected, people invited by accounts at least 3 days old get a 4x larger cap, and raw IP addresses are not stored). Without these settings nothing changes, and self-hosted deployments are unaffected.
- 公式の LINE と Discord の入り口（LP とクラウド版の設定）。`COMMUNITY_LINE_URL`・`COMMUNITY_DISCORD_URL` が無ければ出さない。
  Official LINE and Discord links, shown only when configured.
- 部屋への自分の書き込みを 500 ms ごとにまとめて送る（TY-1。シートの部屋はまとめない）。Room writes are batched every 500 ms.
- 型のスライドを HTML のスライドへ移す土台（TJ-10）。スライドの決まりの版 5（`SLIDES_RULES.html_only`）を名前だけ決めた。
  **出す版は 4 のまま**（`SLIDES_RULES_TARGET` は html。版 5 にするのは M4）なので、今の動きは変わらない。版 5 の部屋は、開くときに
  型のデッキを1度だけ HTML に移す（`#ensureSlidesHtml`。移す前の版を1つ残し、1つの書き込みで移す。ID・並び・章・ノートは同じ）。
  移したことは監査 `slides.converted`（移す前の版の番号・数だけ。中身は入れない）に残す。
  文字の比べ・上限・版の控えのどれかで移せなければ、何も変えずに読むだけで開き、管理者とデッキの持ち主に1度知らせる。版 5 の部屋は型の書き込み
  （型の名前の `:l`、ノートでない欄への書き込み）を `slides.layout-retired` で断り、型の版に戻すときは HTML に移して戻す。
  公開リンク・版の中身・下見は、本体が版 5 のとき型の版をメモリーで HTML にして返す（保存は変えない。移せない版は、今の
  「読めない」の答え。下見は出さない）。下見は HTML のスライドが
  先頭のデッキにも出る（題と最初のスライドの文字）。D1 の移行なし。
  Groundwork for moving layout slides to HTML slides (slides rules version 5 is named only; the target stays 4, so nothing changes yet).

- HTML のスライド・デッキのテーマ・共通の CSS の土台（TG-1〜TG-3 と M2）。スライドの決まりの版 4（`SLIDES_RULES.html`）を決めたが、
  **出す版は 3 のまま**（`SLIDES_RULES_TARGET` は notes）。版 3 の部屋と本体は、HTML のソース・テーマ・CSS・`layout: html` の書き込みを
  1つの関数（`htmlSlidesEnabled`）で決めて断る（部屋は `slides.html-not-enabled`、道具と HTTP は `422 html_not_enabled`。何も書かない）。
  道具の説明は、開けるまで HTML を案内しない。ノートと章は HTML のスライドにも付く（版 4 で開けたとき）。M3 で版 4 に上げて開けた（壊す変更）。
  Groundwork for HTML slides, a deck theme and shared CSS (M2 kept version 3 and refused those writes with `html_not_enabled`;
  M3 opens them with version 4, see Breaking changes).

### 直したもの / Fixed

- 空の段落に2人が同時に最初の字を打つと、字が増えたり消えたりした（TZ。y-tiptap に当てる直し）。Concurrent first characters in an
  empty paragraph no longer duplicate or drop text.
- Cloudflare Access で守った配置で、サインインしていない人が開いた公開リンクの、ページ・HTML のスライド・図が描けなかった（中身のオリジンを
  公開リンクの答えに入れた。Access の設定は変えなくてよい）。Public links of pages, HTML slides and diagrams now draw for signed-out
  visitors when the deployment is behind Cloudflare Access. No Access change is needed.
- 左のメニューの開閉をなめらかにし、畳んだ状態を覚える。一度見た一覧とメニューは、控えからすぐ出して裏で読み直す（控えは開いている頁の
  メモリーだけ。ログアウト・人の交代で捨てる）。一覧で1文字だけ落ちる折り返しを直した。The side menu opens and closes smoothly and
  remembers its state; lists you have already seen appear at once and refresh in the background. Fixed one-character line wraps in lists.
- 更新券を使えるクライアント（ChatGPT など）が頼まなくても、許可の画面に「離れている間も使う」を出す。The consent page offers "Keep access
  while you are away" to clients that can use refresh tokens, even when they do not ask.

## 0.2.0 — 2026-12-08

旧番号 2.0.0（社内だけで出した版）。Formerly 2.0.0 (internal only).

### 壊す変更

- 文書の決まりを版 3 に上げた（囲み・画像のキャプション・画像の横並び・表のセルの中の画像）。**この版より前のコードには戻せない**: 前のコードは
  新しい部品を知らず、その画面が共有の文書から部品を消す。不具合は前へ直す（`docs/upgrade.md` の「戻す」→「コードだけを前の版に戻す」。英語は `docs/en/upgrade.md` の同じ節）。上げる前に D1 と文書の
  控えを取る（`docs/backup.md`）。上げた時に開いていた画面は、次の接続で「読み直してください」になる（0.1.2 の決まりの版の門）。
  0.1.2（旧 1.0.2）より前の版から上げるときは、先に 0.1.4（旧 1.1.1）に上げて、開いている画面が読み直されてから 0.2.0 に上げる
  （公開の版の 0.1.0・0.1.1 からは、0.3.0 へ1回で上げる。0.3.0 の節の頭）。
  Document rules version 3 (callouts, image captions, image rows, images in table cells). You cannot roll back below this version:
  older code does not know the new parts and its screens remove them from the shared document. Back up D1 and documents first.
  If you are older than 0.1.2 (formerly 1.0.2), upgrade to 0.1.4 (formerly 1.1.1) first and let open screens reload
  (from the published 0.1.0 and 0.1.1, go to 0.3.0 in one step instead).

### 足したもの / Added

- 囲み（`> [!NOTE]` など GitHub と同じ5種: メモ・ヒント・重要・警告・注意）、画像のキャプション（`![代替](attachment:ID "キャプション")`、
  500 字まで）、画像の横並び（1つの段落に画像だけを並べる。1行めの枚数が列の数、2〜6 列、24 枚まで）、表のセルの中の画像。
  エージェントの `doc_create`・`doc_edit`・`doc_read`、公開リンク、版の画面、印刷、Word と Markdown の書き出し、Markdown の取り込みで
  使える。`get_guide` と `docs/agents.md`・`docs/limits.md` に書いた。Callouts, captions, image rows and images in cells for agents,
  public links, history, print, Word and Markdown export and Markdown import.
- 読みの知らせ `image_caption_truncated`（キャプションを 500 字で切った）と `gallery_reflowed`（列を 6 に直した・24 枚ごとに分けた）。
  `image_title_removed` は、スライドの欄の画像（キャプションを持たない）でだけ出る。
- 画面から囲み・キャプション・画像の並びを入れて直す道具: ツールバーの「囲み」（5種と、引用にする・外す）、引用の1行めに `[!NOTE]` などを
  書いて Enter で囲みに、画像を選んだときのキャプションの窓と並びのメニュー（次の画像と並べる、前へ・後ろへ、列の数、ほどく）、
  「そのほかの道具」の「画像の並び」（何枚か選ぶと1つの並びに）。キーボードだけで使える。Editor tools for callouts, captions and image rows.
- 文書にファイル（動画・PDF・そのほか）を上げる・読む API: `POST /api/artifacts/:id/files/check`（同じ中身がもうあるか、上げる前に分かる断り）と
  `PUT /api/artifacts/:id/files`（`X-Content-SHA256` 必須）。保存先は R2 の `FILES`。1つのファイルの上限は設定 `LIMIT_FILE_MB`（技術の上限 95 MiB）。
  File upload and read API for documents (`files/check`, `PUT files`), stored in R2 `FILES`; per-file cap `LIMIT_FILE_MB` (at most 95 MiB).
- （クラウド版）1つのファイルの上限をプランごとに: 無料 25 MiB、個人・チーム 95 MiB。公開リンクで動画・PDF 以外のファイルを配るのは有料のプランだけ。
  料金の表に「1ファイルの大きさ」の行、設定の「使用量」に1行。`GET /api/org/limits` に `fileMaxBytes`。値段は変えていない。
  (Cloud) Per-file size cap by plan (free 25 MiB, personal and team 95 MiB); other files on public links for paid plans only.
- 一覧のカードに中身の下見（文書・スライド・ボード・シート・ページ）。D1 の表 `artifact_previews`（移行 0018）に、部屋が中身の変わった
  約 30〜90 秒後に書き、古い分は毎時の定期の処理（previews-sweep）が埋める。`GET /api/artifact-previews?ids=…`（24 個まで）、一覧の行の
  `previewRev`、画面の設定 `listPreviews`（既定オン）。
  List cards show a preview of the content (table `artifact_previews`, migration 0018; `GET /api/artifact-previews`, `previewRev`,
  setting `listPreviews`, on by default).

### 直したもの / Fixed

- （クラウド版）運営が `PLAN_ASSIGNMENTS` でプランを割り当てた組織にも、設定の「プランと支払い」に「個人にする」「チームにする」
  （有料の申し込み）が出ていて、二重に払えた。割り当てのある組織には申し込みのボタンを出さず、「運営が割り当てたプランです
  （お支払いは要りません）」と出す。`GET /api/org/billing` に `assigned` を足し、`POST /api/org/billing/checkout` は 409
  `plan_assigned` で断る（外の支払いの画面を作らない）。前からの契約の「支払いと請求書」（解約など）は残す。セルフホストは変わらない。
  (Cloud) Organizations with a plan assigned by the operator no longer see the paid checkout buttons; the billing summary
  has `assigned`, and checkout answers 409 `plan_assigned` without opening a payment page. An existing subscription can still be
  managed or canceled.

### 注意 / Notes

- ファイルの API・プランごとのファイルの上限・一覧の下見・割り当てたプランの申し込み止めは、版の数が 0.1.4（旧 1.1.1）のまま 2026-12-08 から
  本番（クラウド版）で動いている。The file API, per-plan file caps, list previews and the assigned-plan checkout fix have run on the
  cloud service since 2026-12-08 under version 0.1.4 (formerly 1.1.1).
- GitHub は、リストや引用の中の囲みを描かない。書き出した Markdown を GitHub で見ると、その分はふつうの引用になる。

## 0.1.4 — 2026-12-07

旧番号 1.1.1（社内だけで出した版）。Formerly 1.1.1 (internal only).

### 直したもの / Fixed

- エージェントがふつうに書いた分が、版の履歴で「自動」の版になり、エージェントの札が付かなかった。書き込みが落ち着くと（最後の
  書き込みから約 1 分。続いても 30 分に 1 回）、きっかけ「作業の終わりに保存」・エージェントの札の版を写す。書き始める前の、まだ版に
  なっていない変更は、先に「自動」の版にする。表・移行・画面は変わらない。**「いつも最新」の公開リンクに出るのが早くなる**: エージェントの
  変更は書いて約 1 分で出る（前は 5 分静かになるか 30 分たつまで出なかった）。エージェントが書き始めた時に、人の書きかけも「自動」の版
  として出る（前も自動の版で出ていた。早くなるだけ。公開中の物へのエージェントの書き込みは、今までどおり承認が要る）。
  Agent writes now leave an `agent_done` version with the Agent label about 1 minute after the last write (at most every
  30 minutes while writing continues); unsaved changes from before the agent wrote are saved first as an automatic version.
  "Always latest" public links therefore show agent changes sooner (about 1 minute instead of 5–30 minutes), and a
  person's unsaved changes appear there when an agent starts writing (they were already published by automatic versions;
  only sooner). Agent writes to publicly shared items still need approval, as before.

## 0.1.3 — 2026-12-07

旧番号 1.1.0（社内だけで出した版）。Formerly 1.1.0 (internal only).

### 足したもの / Added

- 画面を 10 の言語に（日本語・英語と、ベータの 8 言語: 中国語の簡体字・繁体字、韓国語、スペイン語、ブラジルのポルトガル語、フランス語、
  ドイツ語、インドネシア語。ベータは機械の翻訳）。ブラウザーの言語で選び、左下のメニューとログインの前の画面の足元で替えられる。
  The app in 10 languages (Japanese, English, and 8 beta languages by machine translation), chosen from the browser language.
- メールを 10 の言語に。メールの言語は画面の言語に合わせる。移行 `0017_mail_locale.sql`（列を足し、前からいる人の空のメールの
  言語を `ja` にする。前の既定と同じ）。Mail in 10 languages, following the screen language. Migration 0017 adds a column and sets
  an empty mail language to `ja` for existing people (the previous default).
- `bun run setup`・`bun run upgrade` の出力を英語と日本語に（`--lang=en|ja`、無ければ `LC_ALL`・`LANG`）。CLI output in English
  and Japanese.
- エージェントに返す断りの文を英語に（印の `reason` と答えの形は同じ）。`whoami` に `locale`。Agent-facing error text is English;
  `whoami` returns `locale`.
- 差し込み口（`docs/SLOTS.md`）の言語の型が、日本語と英語の2つから 10 の言語（`Locale`）に広がった。自分で差し込み口を書いた人には、
  `ko` などの値も届く（知らない値は英語として扱えば壊れない）。Slot locale type widened from ja/en to the 10 languages.

### 変えたもの / Changed

- MCP の最初の案内・作る道具5つの説明・`get_guide` に、5つの種類（文書・ホワイトボード・スライド・シート・ページ）と種類の選び方を
  書いた。`get_guide` の答えに `choosing` を足した（今のキーは同じ）。道具の名前・入力・答えの形は同じ。つないだままのクライアントは、
  つなぎ直すか道具の一覧を更新すると新しい文を読む。MCP server instructions, the five create tools and `get_guide` (new key
  `choosing`) now describe the five kinds and how to choose one. Tool names, inputs and outputs are unchanged.
- クラウド版: 利用規約（第17条 言語。日本語が正本）とプライバシーポリシー（言語の設定を保存する）を 2026-12-07 版に上げた。
  ログインした人には、次に開いたときに同意をもう一度聞く。英語の参考訳を /legal/en/ に出す。Cloud: the Terms (Article 17,
  Japanese is authoritative) and the Privacy Policy (language settings are stored) move to the 2026-12-07 version; signed-in people
  are asked to agree again. English reference translations are served under /legal/en/.

## 0.1.2 — 2026-12-07

旧番号 1.0.2（社内だけで出した版）。Formerly 1.0.2 (internal only).

### 変えたもの / Changed

- 文書の書式の道具の帯は、初めは閉じる。上の帯の「書式の道具」のボタンで開け閉めし、端末ごとに覚える。閉じていても、近道
  （⌘B など）と、`/` や Markdown の入力の決まりは効く。スマホで開いたときは1段で横にスクロールする。The document format bar
  starts closed; the "Formatting tools" button in the top bar opens and closes it, remembered per device. Shortcuts, `/` and Markdown input
  rules work while it is closed. On phones it is one row that scrolls sideways.
- ページ（HTML）の画面は、だれでも初めは「見る」で開き、並べる形（ソースと見た目を並べる）を外した。The page screen opens in View
  for everyone; the side-by-side mode is removed.
- 一覧で、種類ごとに色を付けた（新しく作るの札、行・左のメニュー・ごみ箱・上の帯の種類の絵）。Kinds have their own colour in the
  list, the left menu, the trash, the new menu and the top bar.

### 直したもの / Fixed

- 文書の決まりの版の門: 部屋は、文書の決まり（エディターの節と属性）の版が部屋より古い画面（前の版の画面を開いたままのタブ）に、
  中身を送らずに閉じ、画面は「読み直してください」になる。接続がデプロイをまたいで残った場合も、次のメッセージで閉じる。前の版の
  画面は、知らない部品を共有の文書から消すため（次に決まりを足す版の前の守り）。移行・設定の手順の変更は無し。この版へは、前の
  版のコードに戻せる。Rules gate for documents: the room no longer sends a document to a screen whose editor rules are older than
  the room's (a tab left open on the previous version) and closes it; the screen asks to reload. A connection left open across a
  deploy is closed on its next message. Older screens would otherwise remove parts they do not know from the shared document. No
  migration or configuration changes; you can roll back to the previous version's code.
- 画像を何枚かまとめて選ぶと、選んだ順に、カーソルの所へ続けて入る（上げている間に打っても、ほかの人の変更が届いても、ずれない）。
  Several images chosen at once go in at the cursor in the order chosen, even if someone types or edits meanwhile.
- 画面より高い窓（ダイアログ・確かめの窓・横から出る欄）は、画面の高さに収まり、中でスクロールする。低い画面で最後のボタンに
  届かなかった。Dialogs, alert dialogs and sheets taller than the screen stay inside it and scroll inside.
- エージェントの許可の画面で、「共有を変える」は初めから選ばない（要るときだけ選ぶ）。The agent consent screen leaves
  "change sharing" unticked by default.
- 狭い画面（40rem 未満）の表は、列に最小の幅（8em）を持たせ、表の箱の中で横にスクロールする（1文字ずつ折り返していた）。広い画面と
  印刷は今までどおり。読むだけの公開リンクも同じ。On narrow screens, tables keep 8em columns and scroll sideways inside their box
  (they wrapped one character per line). Wide screens and print are unchanged; the read-only public link does the same.
- 狭い画面で、コメントの印の無い文書が 16px 横にずれていた（印の列が空でも幅を持っていた）。On phones, documents without comment
  marks no longer shift 16px sideways.
- 長い行のコードのかたまりと図のソースが、文書の本文とページを横に広げていた（1280px の画面で 1586px）。コードのかたまりは本文の
  幅に収まり、中で横にスクロールする。エディター・読むだけの公開リンク・版の履歴の「見る」で同じ。Long lines in code blocks and
  diagram sources no longer widen the document body and the page; the block scrolls sideways inside (editor, read-only public
  link, and an earlier version in the history).
- 版の履歴で前の版を開いたとき、題の見出しが楕円の焦点の輪で囲まれて見えていた。題は焦点を受けても輪を出さない（ほかの画面の見出しと
  同じ）。欄の見出しの焦点の輪は残し、角は焦点の輪の丸みにする。Opening an earlier version no longer circles its title with an
  oval focus ring; the title takes focus without a ring, like other page headings. Panel headings keep their ring, with the
  focus-ring corner.
- メンバーの上限で断った答え（`limit_reached`、`limit: "members"`）に、上限が買った人数で決まるときだけ `seats: true` と、
  人数を増やす案内を付ける（クラウド版のチームのプラン。セルフホストの `LIMIT_MEMBERS` は今までどおり）。The member-limit answer
  carries `seats: true` and points to adding people in billing only when the limit is the number of seats bought (cloud team plan).
  Self-hosted `LIMIT_MEMBERS` is unchanged.
- 受けられなかった招待（期限切れ・取り消し）の行を、期限の 30 日後に、宛先のメールごと消す（1日1回のメールの片づけ）。今までは
  残っていた。受けた招待は残す。移行・設定の手順の変更は無し。Invitations nobody accepted (expired or cancelled) are now deleted,
  with their email address, 30 days after they expire (daily mail clean-up). Accepted ones stay. No migration or configuration changes.
- スライドの部屋の片づけ: 新しくつないだ人が1つの書き込みで続けて足した項目（長さ 2 以上）のうち、最後の1つしか片づけの数に
  入らず、消したスライドの欄に打たれた文字の一部が消し残ることがあった。中身は壊さない（消し残すだけ）。移行・設定の手順の変更は
  無し。Slides room clean-up: for a run of several items written at once by a newly connected person, only the last one was
  counted, so some text typed into a deleted slide's slot could be left behind (nothing was corrupted). No migration or
  configuration changes.

## 0.1.1 — 2026-12-03

旧番号 1.0.1（公開リポジトリで出した版）。Formerly 1.0.1 (published).

### 直したもの / Fixed

- `bun run setup`: 本体と中身の Worker が同じアカウントの workers.dev の下にあるとき、同じ登録ドメインになると知らせ、別にする方法
  （本体を自分のドメインに置く、または中身を別のアカウントの workers.dev に置く）を出す。`docs/self-host.md`（英語版も）、
  `packages/content/README.md`、`packages/content/wrangler.example.jsonc` も同じ説明に。The setup warning and docs now explain that
  hostnames under one account's workers.dev share a registrable domain, and how to separate them.
- 開発用の依存の ws を 8.23.1 に（`package.json` の overrides。GHSA-37g9-w4hg-h9qr。置く Worker の束には入らない）。Dev-only
  dependency ws pinned to 8.23.1 (GHSA-37g9-w4hg-h9qr); not in the deployed bundles.
- 0.1.0（旧 1.0.0）の節の移行の一覧を、本当に入っている 0000〜0016 に直した。The 0.1.0 (formerly 1.0.0) entry now lists migrations 0000–0016.
- 移行・設定の手順の変更は無し。No migration or configuration changes.

## 0.1.0 — 2026-12-01

旧番号 1.0.0（公開リポジトリで出した最初の版）。Formerly 1.0.0 (first published release).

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
