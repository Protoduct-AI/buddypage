# バックアップと復元

English: [`docs/en/backup.md`](en/backup.md)

命令は**リポジトリの根**で、bash で流します。`<名前>` は配置の名前、設定は `packages/api/wrangler.deploy.jsonc` です（[`self-host.md`](self-host.md)）。

> **戻せない所があります。** 部屋（Durable Objects）の中身は、時点を指定して戻せません。戻すと、最後に保存した版から始まり、
> その後の編集は失われます。大事な時点では、画面から版を保存してください。

## 何がどこにあるか

| 置き場 | 入っているもの | 戻し方 |
|---|---|---|
| D1 `<名前>-db` | 人・組織・メンバー、文書の一覧と題、共有と公開リンク（印は閉じた形）、版の一覧、コメント、通知、承認、監査の記録、API キーと OAuth の許可（ハッシュ）、招待 | **Time Travel**（Workers Paid で 30 日、無料で 7 日。その場で上書き）と、**書き出し**（自分で取る。いつの分でも） |
| R2 `<名前>-files` | 版の中身（文書・ボードなどの写し）と画像。鍵は中身の SHA-256（`sha256/<64字>`）。修復で退避した記録（`room-quarantine/…`） | **Cloudflare には戻す仕組みがありません**（版も時点の戻しも無い）。自分で写しを取ります（下） |
| Durable Objects（部屋） | 文書・ボード・シート・スライド・ページの**今の中身**（最後の版より後の編集を含む） | **戻せません**。Cloudflare の時点の戻し（30 日）は Durable Object のコードの中からしか呼べず、BuddyPage はその道を持ちません。部屋の保存が空なら、最後の版（D1＋R2）から始まります |
| KV `<名前>-sessions` | ブラウザーのログインの状態 | 戻しません（無くなっても、もう一度ログインするだけ） |
| KV `<名前>-oauth` | OAuth の部品の置き場（正は D1） | 戻しません。新しい置き場では、OAuth でつないだエージェントはつなぎ直しが要る見込みです（確かめていません） |
| Worker の秘密 | `SESSION_SECRET`・`ROOM_TICKET_SECRET`・`LINK_TOKEN_KEY` | Cloudflare から読み出せません。`LINK_TOKEN_KEY` は自分の秘密の置き場に控えてください（[`self-host.md`](self-host.md) の 2c）。ほかの2つは作り直してかまいません（全員がもう一度ログインします） |
| 設定 | `packages/*/wrangler.deploy.jsonc`、`.setup/<名前>.json` | `bun run setup` で作り直せます |

R2 の中身は、鍵が中身のハッシュなので、上書きされません。消えるのは、ごみ箱に入って 30 日たった文書を消すとき（毎日 03:00 UTC）に、
どこからも指されなくなった中身だけです。

## バックアップを取る

D1 を2つのファイル（表の形と行）に書き出し、D1 に載っている R2 の鍵を1つずつ写します。

```bash
set -euo pipefail
N=<名前>
CFG=packages/api/wrangler.deploy.jsonc
OUT="$HOME/backups/$N/$(date -u +%Y%m%dT%H%M%SZ)"   # リポジトリの外に置く
mkdir -p "$OUT/r2"
# 1. D1（表の形と行を分けて書き出す。1つのファイルにまとめると、戻すときに失敗します。下の「分かっていること」）
bunx wrangler d1 export DB --remote -c "$CFG" --no-data --output "$OUT/d1-schema.sql"
bunx wrangler d1 export DB --remote -c "$CFG" --no-schema --output "$OUT/d1-data.sql"
# 2. R2 の鍵の一覧（版の中身と画像）
bunx wrangler d1 execute DB --remote -c "$CFG" --json \
  --command "SELECT storage_key AS k FROM versions UNION SELECT 'sha256/' || content_hash FROM attachments" \
  | bun -e 'for (const r of JSON.parse(await Bun.stdin.text())[0].results) console.log(r.k)' > "$OUT/r2-keys.txt"
# 3. R2 を1つずつ写す（取れなかった鍵は r2-missing.txt に）
while read -r k; do
  mkdir -p "$OUT/r2/$(dirname "$k")"
  bunx wrangler r2 object get "$N-files/$k" --remote -c "$CFG" --file "$OUT/r2/$k" < /dev/null > /dev/null 2>&1 \
    || { rm -f "$OUT/r2/$k"; echo "$k" >> "$OUT/r2-missing.txt"; }
done < "$OUT/r2-keys.txt"
wc -l "$OUT/r2-keys.txt"; [ -f "$OUT/r2-missing.txt" ] && wc -l "$OUT/r2-missing.txt" || echo "r2-missing: 0"
```

写しを確かめる（どの中身も、鍵のハッシュと同じか）:

```bash
cd "$OUT" && bun -e '
const { readFileSync } = require("node:fs")
const { createHash } = require("node:crypto")
let bad = 0
for (const k of readFileSync("r2-keys.txt", "utf8").split("\n").filter(Boolean)) {
  let h = ""
  try { h = createHash("sha256").update(readFileSync(`r2/${k}`)).digest("hex") } catch { console.log("missing:", k); bad++; continue }
  if (k.startsWith("sha256/") && h !== k.slice(7)) { console.log("hash differs:", k); bad++ }
}
console.log(bad === 0 ? "OK: every object is present and matches its key" : `${bad} object(s) missing or different`)'
```

気をつけること:

- **`--remote` を必ず付けてください。** `wrangler r2 object` と `wrangler d1 export` は、付けないと手元の置き場（`wrangler dev` の分）を読みます。
- **バックアップには人のデータが入ります**（メール、文書の中身と画像、コメント、鍵のハッシュ、閉じた公開リンクの印）。暗号をかけた所に置き、
  ほかの人と共有せず、要らなくなったら消してください。リポジトリの中には置かないでください。
- D1 の書き出しの間、その D1 へのほかの要求は待たされます（Cloudflare の資料）。人の少ない時間に取ってください。
- 毎日 03:00 UTC の片づけの間に取ると、写す前に消えた中身が `r2-missing.txt` に出ることがあります。その時間を避けてください。
- R2 を1つずつ写すので、中身の数だけ時間がかかります（手元では1つ約1秒）。中身が多いときは、R2 の S3 互換の API と、
  それに対応した道具（rclone など）で `<名前>-files` を丸ごと写す方法もあります（R2 の API トークンが要ります。この方法は確かめていません）。
- `room-quarantine/…`（修復で外した記録）は一覧に入りません。戻すのに要らないためです。

## 戻す

### D1 だけを前の時点に戻す（Time Travel。30 日以内）

まちがえて大きく消した・変えた、移行の後に戻したい、などのとき。D1 をその場で上書きします。
**先に、下の「戻すと生き返る守り」の一覧を書き出してください。**

```sh
bunx wrangler d1 time-travel info <名前>-db                                 # 今の印（控える）
bunx wrangler d1 time-travel restore <名前>-db --timestamp <時刻>            # Unix 秒か RFC3339（例 2026-11-28T09:00:00Z）
# または: bunx wrangler d1 time-travel restore <名前>-db --bookmark <印>
```

- 戻す命令は、**取り消すための印**を出します。控えてください（その印へもう一度 restore すれば、戻す前に戻ります）。
- 戻している間の要求は取り消されます。書き込み止め（`WRITE_FREEZE`。[`self-host.md`](self-host.md) の 7）をしてから戻すと安全です。
- **戻らないもの**:
  - 部屋の中身。文書などの本文は**今のまま**です（戻した D1 の版の一覧と、部屋の中身が食い違うことがあります）。
    文書の中身を前に戻したいときは、画面の版の履歴から、その文書の版に戻してください。
  - R2。その時点より後に足した中身は残ります（どこからも指されなければ、使われないまま残ります）。
  - その時点より後に、ごみ箱から完全に消した文書は、D1 には戻りますが、中身が R2 から消えているので開けません（部屋は空では開かず、閉じたままです）。
    ごみ箱に入れ直してください（この場合の画面の出方は確かめていません）。
  - **その時点より後の取り消しは、全部なかったことになります**（下の「戻すと生き返る守り」）。戻す前に一覧を書き出し、戻した後にやり直してください。

### 新しい置き場に全部を戻す（書き出しから）

D1 を失った、30 日より前に戻したい、別のアカウントへ移す、などのとき。上の「バックアップを取る」の写し（`$OUT`）から戻します。
写しを取った時点より後の取り消しは、なかったことになります（下の「戻すと生き返る守り」）。今の D1 がまだ読めるなら、先に一覧を書き出してください。
Cloudflare のアカウントが2つ以上あるときは、`CLOUDFLARE_ACCOUNT_ID` に戻す先のアカウントの ID を入れてから流します（下の命令は設定のファイルを使わず、名前で指すため）。

```bash
set -euo pipefail
N=<名前>                 # 新しい配置の名前（前と同じ名前でもよい。そのときは、前の置き場が無いこと）
OUT=<写しのフォルダ>
# 1. 空の D1 を作り、表の形 → 行の順に入れる（移行の記録も入るので、後で移行は流れない）
bunx wrangler d1 create "$N-db"
bunx wrangler d1 execute "$N-db" --remote --file "$OUT/d1-schema.sql" -y
bunx wrangler d1 execute "$N-db" --remote --file "$OUT/d1-data.sql" -y
# 2. R2 を作り、写しを戻す
bunx wrangler r2 bucket create "$N-files"
while read -r k; do
  [ -f "$OUT/r2/$k" ] || continue
  bunx wrangler r2 object put "$N-files/$k" --remote --file "$OUT/r2/$k" < /dev/null > /dev/null
done < "$OUT/r2-keys.txt"
```

3. `bun run setup --name <名前> …` を流します（[`self-host.md`](self-host.md) の 1）。スクリプトは、名前で D1 と R2 を見つけて使い、
   移行は「No migrations to apply」になり、KV を作り、3つの Worker を置き、新しい秘密を入れます。
4. 控えた `LINK_TOKEN_KEY` があれば、入れ替えます（無ければ、今ある公開リンクは開けますが、後からはコピーできません）:
   `bunx wrangler secret put LINK_TOKEN_KEY -c packages/api/wrangler.deploy.jsonc`（値は聞かれたときに貼る）。
5. Access のアプリを作るか、新しいホスト名に向けます（[`self-host.md`](self-host.md) の 3）。
6. 戻した後の動き:
   - 部屋は全部空から始まるので、文書などを開くと、**最後の版から始まり**、組織の管理者に「部屋が壊れた（保存が空）」の知らせが文書ごとに出ます。
     最後の版より後の編集は戻りません。
   - 全員がもう一度ログインします。OAuth でつないだエージェントは、つなぎ直しが要る見込みです。
   - 版の中身が R2 に無い文書（`r2-missing.txt` に出た鍵）は、開けません（部屋は空では開かず、閉じたままです）。
   - 写しの後の取り消しをやり直します（下）。

## 戻すと生き返る守り

D1 を前の時点に戻す（Time Travel、写しからの戻し、上げた後の戻し）と、**その時点より後にした取り消し・外し・切り替えが、全部前に戻ります**。
手引きどおりに戻しても、何も言わずに守りが外れます。

| 戻るもの | 起きること |
|---|---|
| 取り消した共有と公開リンク（`shares.revoked_at`） | 漏れて取り消したリンクが、また開ける |
| 組織から外した人（`org_members.removed_at`）、役割を下げた変更 | 外した人が、また入れる・前の役割に戻る |
| 無効にした人（`users.is_active`・`deactivated_at`） | また入れる |
| 取り消した招待（`invitations.revoked_at`） | また受けられる |
| 取り消した API キーと OAuth の許可（`api_keys`・`oauth_grants`・`oauth_access_tokens` の `revoked_at`） | また使える |
| 組織の決まり（外部共有・公開リンク・ページ・エージェントを切った、招ける相手のドメインを狭めた など） | 前の決まりに戻る |
| 監査の記録 | 一緒に戻るので、その間のことは後から追えない |

**戻す前に**、今の D1 から「その時点より後の取り消し」を書き出して、暗号をかけた所に置きます（`<時刻ms>` は戻す時点の Unix ミリ秒。例 `date -u -d 2026-11-28T09:00:00Z +%s000`、macOS は `date -u -j -f %Y-%m-%dT%H:%M:%SZ 2026-11-28T09:00:00Z +%s000`）:

```sh
bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --json --command "SELECT 'share' AS what, id, revoked_at AS at FROM shares WHERE revoked_at >= <時刻ms> UNION ALL SELECT 'member_removed', org_id || '/' || user_id, removed_at FROM org_members WHERE removed_at >= <時刻ms> UNION ALL SELECT 'user_deactivated', id, deactivated_at FROM users WHERE deactivated_at >= <時刻ms> UNION ALL SELECT 'invitation', id, revoked_at FROM invitations WHERE revoked_at >= <時刻ms> UNION ALL SELECT 'api_key', id, revoked_at FROM api_keys WHERE revoked_at >= <時刻ms> UNION ALL SELECT 'oauth_grant', id, revoked_at FROM oauth_grants WHERE revoked_at >= <時刻ms> UNION ALL SELECT 'org_rules_changed', id, updated_at FROM orgs WHERE updated_at >= <時刻ms>" > revoked-after.json
```

役割を下げた変更は時刻が残らないので、この一覧に出ません。

**戻した後に**、一覧のものを画面でやり直します:

1. 書き込み止めのまま（[`self-host.md`](self-host.md) の 7）、「設定 → API キー」「設定 → エージェントをつなぐ」（つないだエージェントの一覧）で鍵と許可を取り消す
   （この2つは、止めの間もできます）。
   書き込み止めは読むのを止めないので、止めの間も、生き返った共有と公開リンクは開けます（組織の決まりを変えるのも書き込みなので、止めの間はできません）。
2. 書き込み止めを外したら、**最初に「設定 → 組織の決まり」で公開リンクを切り**、すぐに、共有の窓で共有と公開リンクを取り消す、メンバーを外す・無効にする、招待を取り消す、
   「設定 → 組織の決まり」をほかも直す（公開リンクを使い続けるなら、取り消しが済んでから入れ直す）。

一覧が無いとき（今の D1 が読めないとき）は、共有・メンバー・鍵・つないだエージェント・組織の決まりの画面を全部見直してください。

## 分かっていること（手元で確かめた範囲）

手元の D1・R2（`wrangler dev` と同じ miniflare、wrangler 4.167）で、全部の表に作り物の行を入れて確かめました。

- 上の「バックアップを取る」と「新しい置き場に全部を戻す」の D1 と R2 の部分を、`--remote` を `--local` に替えて流し、戻した所から
  もう一度取った写しが、元と同じでした（表の形が同じ、行が同じ、外部キーの違反 0、R2 の中身がバイトまで同じ）。違いは、自動の番号の
  記録（`sqlite_sequence`）の1行だけです。戻した後の `migrations apply` は「No migrations to apply」でした。
- **1つのファイルにまとめた書き出し**（`--no-data`・`--no-schema` を付けない）は、空の D1 に戻すと `no such table: main.users` で
  失敗しました（書き出しは表を名前の順に作って行を入れるので、親の表より先に子の行が入るため）。必ず2つに分けてください。
- 書き出しを、移行を流した後の D1 に入れると、移行の記録がぶつかって失敗しました。戻す先の D1 は空にしてください。
- `wrangler r2 object get` は、取れなかったときも空のファイルを作りました（上の命令は、そのとき消して `r2-missing.txt` に書きます）。
- `wrangler r2 object` は、`--remote` を付けないと手元の置き場に向きました。
- 部屋（テストで確かめた動き）: 保存が空の部屋は、最後の版から始まり、管理者に知らせます。版の中身が R2 に無い、またはハッシュが
  合わないときは、空では開かず閉じたままです。書き込み止めの間は、版を読まずに空で開き、何も書きません。

## 確かめていないこと

- 本物の Cloudflare での、上の命令の全部（`--remote` の書き出しと取り込み、R2 の写し、Time Travel の戻し、戻した後の部屋の開き方）。
- Time Travel で D1 だけを戻した後に、部屋の中身が新しいままの文書で、版を足したときの動き。
- 新しい置き場で、OAuth でつないだエージェントと API キーがどうなるか。
- 大きな D1（数百 MB〜）の書き出しにかかる時間と、`d1 execute --file` の上限（Cloudflare の資料では 5 GiB）に近いときの動き。
- R2 を S3 互換の道具で丸ごと写す方法。

出典（Cloudflare の資料）: [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)、
[D1 の書き出しと取り込み](https://developers.cloudflare.com/d1/best-practices/import-export-data/)、
[Durable Objects の SQLite の時点の戻し](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)、
[wrangler の R2 の命令](https://developers.cloudflare.com/workers/wrangler/commands/r2/)。
