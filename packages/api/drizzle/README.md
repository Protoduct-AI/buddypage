# drizzle（移行）

**T1-3 だけが触る**（`src/db/schema.ts` と一緒に）。表を足す・直す必要が出たら、自分で足さずに、止めて知らせる。

| ファイル | 中身 |
|---|---|
| `0000_tables.sql` | SPEC 5.2 の表の全部（24個）。`src/db/schema.ts` から作った（`drizzle-kit generate`）。手で直さない |
| `0001_immutable_rows.sql` | 版（`versions`）と監査の記録（`audit_log`）の UPDATE を止めるトリガー。手で書いた（`drizzle-kit generate --custom`） |
| `0002_purge_progress.sql` | `artifacts.purge_progress`（完全に消すときの続きの位置。直し C の 58、仕様設計の決め。最初のデプロイの前なので、0000 を作り直さず、新しい番号で足した）。`drizzle-kit generate --name purge_progress` で作った。手で直さない |
| `0003_version_title.sql` | `versions.title`（写したときの題。固定の版の公開リンクが返す題。直しの一覧の 11、仕様設計の決め）。空（NULL）は、この移行の前に写した版。`drizzle-kit generate --name version_title` で作った。手で直さない |
| `0004_last_editor.sql` | `artifacts` の「最後に直した人」の5列（T2a-11。時刻、道、利用者、鍵・許可の ID、頼んだ人）。移行の前に作ったものは空。CHECK は付けない（SQLite は表の CHECK を後から足せず、表の作り直しになるため。形は `src/lib/last-editor.ts` が守る）。`drizzle-kit generate --name last_editor` で作った。手で直さない |
| `0005_questions.sql` | 表 `questions`（エージェントの質問のカード。T2a-10）。問い・選択肢・状態・答え・答えた人・期限・冪等の印。`drizzle-kit generate --name questions` で作った。手で直さない |
| `0006_notices.sql` | 表 `notifications` に `approval_id`・`question_id`（アプリの中の知らせ。T2b-1）と、索引（時刻、同じ人・同じ承認／質問の一意、読んでいない返信の知らせの一意）。`drizzle-kit generate --name notices` で作った。**`ON DELETE cascade` だけ手で足した**（drizzle-kit は `ALTER TABLE … ADD … REFERENCES` に消したときの動きを書かない。無いと、質問の片づけが外部キーで止まる。`db/notifications.test.ts` が確かめる） |
| `0007_kinds.sql` | 種類の新しい列 `artifacts.kind_v2`（doc・board・page・sheet・slides。TC-1）。**手で書いた。表を作り直さない**（SPEC v07 3b 章の V1: D1 では `artifacts` を落とすと、10の表の子の行が CASCADE で消える）。古い列 `kind` は残す（CHECK を変えられないため。sheet・slides の行は 'page'）。2つの列を食い違わせない引き金3つ（古い列だけの INSERT は、新しい列を古い列に合わせる）と、種類を変えさせない引き金1つ。`drizzle-kit generate --name kinds` が出した作り直しの SQL は捨てて、`meta/0007_snapshot.json` と journal だけを使った。`db/kinds-migration.test.ts`（bun）と `test/workerd/kinds-migration.test.ts`（本物の手元の D1）が前後を比べる |
| `0008_link_token_enc.sql` | `shares.link_token_enc`（公開リンクの印を、Worker の秘密の鍵 `LINK_TOKEN_KEY` で閉じたもの。持ち主が後から URL をコピーするため。T2b-8）。移行の前に作ったリンクは空（後からはコピーできない）。CHECK は付けない（0004 と同じ理由。形は `src/lib/link-secret.ts` が守る）。`drizzle-kit generate --name link_token_enc` で作った。手で直さない |
| `0009_mail.sql` | 表 `mail_outbox`（送るメール。中身は持たない）・`mail_blocks`（送らない宛先）・`mail_state`（全体の止め・翌日までの待ち）。TM-1。`drizzle-kit generate --name mail` で作った。手で直さない。表を足すだけ |
| `0010_comment_created.sql` | `comments` の索引 `comments_created`（コメントを付けた時刻）。通知メールのまとめ（TM-3）が、区切りの時間に付いたコメントを読む。`drizzle-kit generate --name comment_created` で作った。手で直さない。索引を足すだけ |
| `0011_invitations.sql` | 表 `invitations`（招待。TM-2）。印は SHA-256 だけ。生きている招待は、同じ相手・同じ宛先に1つ（部分の一意の索引）。`drizzle-kit generate --name invitations` で作った。手で直さない。表を足すだけ |
| `0012_page_width.sql` | `artifacts.page_width`（文書のページの幅。`normal`・`wide`・`full`。T2b-13・D22）。空は `normal`（移行の前の文書を含む）。CHECK は付けない（0004 と同じ理由。形は `@app/shared` の `isPageWidth` と、`PUT /api/artifacts/:id/page-width` が守る）。`drizzle-kit generate --name page_width` で作った。手で直さない。列を足すだけ |
| `0013_org_settings.sql` | `orgs` に管理者の設定の6列（TC-3）: `public_links_enabled`・`pages_enabled`・`agents_enabled`（既定 1）、`invite_policy`（既定 'admins'）、`invite_domains`・`report_contact`（既定 空）。移行の前の組織は、前と同じ動き。CHECK は付けない（0004 と同じ理由。形は `src/authz/org-settings.ts` が読むときに守り、読めない値は閉じる側に倒す）。`drizzle-kit generate --name org_settings` で作った。手で直さない。列を足すだけ |
| `0014_email_checked.sql` | `users.email_checked_at`（メールを、ログインの提供元に最後に聞いた時刻。TM-4）。クラウド版（差し込んだログイン）だけが書く。セルフホストと移行の前の行は空。CHECK は付けない（0004 と同じ理由）。`drizzle-kit generate --name email_checked` で作った。手で直さない。列を足すだけ |
| `0015_team_orgs.sql` | `orgs` に `created_by`（作った人。利用者への外部キー）・`deleted_at`（消した時刻）（TK-1a。チームの組織）。人ごと・セルフホストの組織と、移行の前の組織は、どちらも空。CHECK は付けない（0004 と同じ理由。形は `routes/orgs.ts` が守る）。消すときはメンバーの行も外すので、判定と既定の組織の選び方は、この列を見なくても消した組織を選ばない。`drizzle-kit generate --name team_orgs` で作った。手で直さない。列を足すだけ |
| `0016_account_deletion.sql` | 表 `account_deletions`（退会の申し込み。1人に1行。猶予・消している最中・消し終えた）と、`users.deleted_at`（消し終えた時刻。画面は「退会した人」と出す）（TK-5）。移行の前の行は空。`users.deleted_at` に CHECK は付けない（0004 と同じ理由）。`drizzle-kit generate --name account_deletion` で作った。手で直さない。表と列を足すだけ |
| `0017_mail_locale.sql` | `mail_outbox.locale_v2`（メールの言語。10 の言語。SPEC_i18n_v01 4.5・5章。TI-5）。**CHECK は付けない**（言語を足すたびに移行を作らないため。値は `src/mail/locale.ts` が読むときに確かめ、知らない値は英語）。古い列 `locale`（`CHECK IN ('ja','en')`）は残し、ほかの言語の行には 'en' を入れる（コードだけを前の版に戻しても、前の版は英語で送れる）。仕様は「表を作り直して写す」だったが、作り直し（`DROP TABLE`・`RENAME`）はこの README の決まりと `check-release.ts` が断るので、列を足す形にした（送り待ちの行は、そのまま残る。`db/mail-locale-migration.test.ts`）。移行の前の行は空（古い列を読む）。`drizzle-kit generate --name mail_locale` で作った。手で直さない。列を足すだけ |
| `0018_artifact_previews.sql` | 表 `artifact_previews`（一覧のカードの下見の要約。文書ごとに1行。SPEC_thumbs_v01 5.1・TH-2）。`artifacts` への外部キーは `ON DELETE cascade`（完全削除・退会で一緒に消える）。CHECK は付けない（形と大きさは `@app/shared/preview` の `checkPreview` が、書く前と描く前に守る）。`drizzle-kit generate --name artifact_previews` で作った。手で直さない。表を足すだけ |
| `0019_mail_outbox_purpose.sql` | `mail_outbox` の索引 `mail_outbox_purpose_created`（`purpose`・`created_at`。配置の全体の招待メールの数を、表を全部読まずに数える。SPEC_open_abuse_v01 の TU-3）。`drizzle-kit generate --name mail_outbox_purpose` で作った。手で直さない。索引を足すだけ |
| `0020_upload_tickets.sql` | 表 `upload_tickets`（エージェントの上げる券。TD-6。SPEC_files_v02 の 5.1・6.4）。券は SHA-256 だけ。出したエージェント（鍵・許可の ID、OAuth のクライアント）、申告の中身のハッシュ・大きさ・名前、期限、使った時刻。文書を完全に消すと一緒に消える（CASCADE）。期限の切れた行は、毎時の定期実行（`cron/upload-tickets-sweep.ts`）が消す。`drizzle-kit generate --name upload_tickets` で作った。手で直さない。表を足すだけ |
| `0021_recent_opens.sql` | 表 `recent_opens`（人ごとの、最後に開いた時刻。左のメニューの「最近使ったもの」）。主キーは（利用者, 文書）。人への外部キーは消すのを止める形（ピン留めと同じ。退会の最後の取引が消す）、文書への外部キーは `ON DELETE cascade`。1人あたりの行の数は、書く経路（`src/lib/recent-opens.ts`）が同じ batch で抑える。`drizzle-kit generate --name recent_opens` で作った。手で直さない。表を足すだけ |
| `0022_projects.sql` | プロジェクト（SPEC_projects v06 の5章。T2）。`folders.project_id`（いちばん上の先祖のフォルダの ID。いちばん上のフォルダは自分の ID）と索引 `folders_project`、表 `projects`（共有・止まり・組織の役割・説明）・`project_members`・`project_pins`・`project_invitations`（`invitations` と同じ形の CHECK。印は SHA-256 だけ）。4つの表のフォルダへの外部キーは `ON DELETE cascade`（フォルダ・組織・退会の削除がそのまま通る）。`drizzle-kit generate --name projects` で作った。**最後の `WITH RECURSIVE … UPDATE` だけ手で足した**（前からあるフォルダの `project_id` を埋める。`WHERE project_id IS NULL` で絞る。親をたどっても上に着かない行は空のまま = プロジェクトの役割なし。`db/projects-migration.test.ts` が確かめる）。`folders.project_id` の外部キーは消したときの動きを付けない（空のフォルダしか消せず、組織を消すときは1つの文でまとめて消すため）。その代わり、フォルダを動かす口（`PATCH /folders/:id`）が、同じ batch の1つの `WITH RECURSIVE` の文で、動いたフォルダと子孫の `project_id` を書き直す。古い値が残ると、もとのいちばん上のフォルダが外部キーで消せなくなり、埋め戻し（空の行だけ）でも直らないため（`routes/folders.test.ts` が確かめる）。CHECK は付けない（0004 と同じ理由。書くのはフォルダを作る・動かす口だけ）。表と列を足すだけ |
| `meta/` | drizzle-kit が、次の移行を作るときに比べる写し。手で直さない |
| `released.json` | 基準の版（1つ前の版）: その版のコミット、最後の移行、その版に入っている移行の SHA-256（TO-5）。`bun scripts/check-release.ts --record --commit <40字> [--version x.y.z]` で書く（新しい版を出すとき。手で） |

Glance の移行（0000〜0030）は持ってこなかった（表を作り直したため）。

**子を持つ表（`artifacts`、`versions`、`comment_threads`、`comments`、`approvals`、`questions`、`oauth_grants` など）を作り直す移行は書かない。**
drizzle-kit は、CHECK や外部キーを変えると `PRAGMA foreign_keys=OFF` → 新しい表 → `DROP TABLE` → `RENAME` の SQL を出す。D1 は
`PRAGMA foreign_keys` を変えられず、`defer_foreign_keys` は ON DELETE CASCADE を止めないので、この SQL は失敗せずに子の行を消す
（https://developers.cloudflare.com/d1/sql-api/foreign-keys/ ）。`db/kinds-migration.test.ts` が、全部の移行に `DROP TABLE`・`RENAME`・
`PRAGMA foreign_keys`・`DELETE FROM` が無いことを見張る。要るときは、書く前に仕様設計に相談する。

## 移行の決まり（TO-5。`bun run lint` の `scripts/check-release.ts` と、テストが見張る）

移行は前へだけ進む。戻すときは、コードだけを前の版に戻す（`bun run upgrade --rollback`。D1 はそのまま）。そのため、**移行は、1つ前の版のコードでも
読める・書ける形で書く**:

- してよい: 表を足す、列を足す（空を許すか、`DEFAULT` つきの `NOT NULL`）、索引を足す、引き金を足す、`WHERE` で絞った UPDATE（新しい列を埋める）。
- しない（`check-release.ts` が断る）: `DROP TABLE`・`RENAME`（表の作り直し）、`DROP COLUMN`、`DROP INDEX`・`DROP TRIGGER`・`DROP VIEW`、
  `PRAGMA foreign_keys` などの PRAGMA、`DELETE FROM`、`REPLACE`、既定の無い `NOT NULL` の列、`__new_` の表。
- 文では見えないもの（前の版の INSERT を断る引き金、前からある値を書き換える UPDATE など）は、テストが見る:
  - `src/db/upgrade-migration.test.ts`（bun）と `test/workerd/upgrade-migration.test.ts`（本物の手元の D1）: 基準の版の形の見本の行
    （`test/fixtures/baseline-rows.sql`。全部の表）に、基準より後の移行を当てて、行・前からある列の値・外部キー・引き金が変わらないこと、
    見本の INSERT（前の版のコードと同じ形）が移行の後もそのまま入ること。
  - `bun run check:upgrade`（手元だけ。main に入れる前）: 基準の版のコミットの木を取り出し、基準より後の移行を足して、**前の版のテスト**
    （本体の bun のテストと workerd のテスト）を回す。
- 断りはしないが「要確認」として出すもの（`check-release.ts` と `bun run upgrade --dry-run`）: 前からある表への一意の索引、断る（RAISE）引き金、
  `WHERE` の無い UPDATE。前の版の書き込みを断りうるので、`bun run check:upgrade` で前の版のテストに当たることを確かめる。
- **新しい値を書き始める版**（新しい種類・状態・列挙の値など。移行が無くても）では、前の版のコードがその値を読めることを、その版のテストで
  確かめる（`check:upgrade` は移行が無い版の間では何もしない。コードだけを戻したとき、前の版は新しいコードが書いた値を読む）。
  読めないなら、その版は壊す変更（major）として `CHANGELOG.md` の頭に書く。
- 番号は 0000 から抜けも重なりもなく続け、`meta/_journal.json` と合わせる。並んだ作業が同じ番号を使ったら、後から main に入れる方が
  付け直す（`drizzle-kit generate` をやり直す）。
- `released.json` に入った移行は、1字も変えない（どこかで、もう当たっている）。直すときは、新しい番号で足す。
- どうしても壊す形が要るとき（major を上げる）は、書く前に仕様設計に相談する。`CHANGELOG.md` の、その版の節の頭に
  `### 壊す変更` を書き、`bun run upgrade` は `--allow-major` が無ければ止まる。

新しい版を出すとき: `package.json` の version と `CHANGELOG.md` の節を合わせ（`check-release.ts` が見る）、出したコミットで
`released.json` を書き直し、見本の行（`test/fixtures/baseline-rows.sql`）を、その版の形に作り直す（新しい表に行が無ければテストが落ちる）。

## 使い方

```sh
bun run db:generate            # schema.ts を変えたあと。名前を付けるなら: cd packages/api && bunx drizzle-kit generate --name <名前>
bun run db:migrate:local       # 手元の D1 に当てる（リモートには当てない）
```

- `src/test/harness.ts` の `makeDb()` は、このフォルダの `.sql` を名前の順に当てる（手元の SQLite）。
- `src/db/migrations.test.ts` が、`schema.ts` と移行がずれていないこと（作り直しても差が出ないこと）を見張る。
- `test/workerd/db.test.ts` が、本物の workerd の D1 に `wrangler d1 migrations apply --local` で当てて確かめる。
- 時刻は全部、整数のミリ秒。秘密は SHA-256 の16進だけ。くわしくは `src/db/schema.ts` の頭。
