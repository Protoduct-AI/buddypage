# 新しい版に上げる・前の版に戻す

English: [`docs/en/upgrade.md`](en/upgrade.md)

命令は**リポジトリの根**で流します。`<名前>` は配置の名前、設定は `packages/api/wrangler.deploy.jsonc` です（[`self-host.md`](self-host.md)）。

## 版の付け方

版は `major.minor.patch`（根の `package.json` の `version`）。版ごとの変更は [`CHANGELOG.md`](../CHANGELOG.md) にあり、
**壊す変更**（上げる前に手ですることがある、または前の版のコードに戻せない変更）は、その版の節の頭の `### 壊す変更` に書きます。

- patch: 直しだけ。設定・移行の手順は変わらない。
- minor: 機能や移行を足す。移行は、1つ前の版のコードでも動く形にする（戻すときは、コードだけを前の版に戻せる）。
- major: 壊す変更がある。

移行（D1 の表の変え方）は**前へだけ**進みます。表を作り直す移行（`DROP TABLE`・`RENAME` など）は書かない決まりで、`bun run lint` が断ります。
外部キーの CASCADE で、版・共有・コメントなどの行が消えるためです（`packages/api/drizzle/README.md`）。

## 上げる（`bun run setup` で置いたとき）

```sh
git pull                      # 新しい版のコードを取る（または、その版のタグを取り出す）
bun install --frozen-lockfile
bun run upgrade --dry-run --name <名前>   # 今の版・新しい版・間の版の記録・当てる移行・する順を出すだけ（Cloudflare に触らない）
bun run upgrade --name <名前>
```

- `bun run upgrade` は、`.setup/<名前>.json`（`bun run setup` が作る控え）が無いと止まります。手で置いたときは、下の「手で上げる」です。
- **移行の前に、D1 の今の時点の印（Time Travel の bookmark）を取って** `.setup/<名前>.json` に控え、画面にも出します。取れなければ止まります。
  この印は、戻すときに使います（下）。
- する順: 置き場（新しい版で足したものだけ作る）→ 設定のファイルを作り直す → D1 の印 → 当たっていない移行 → 計算 → 中身 → 本体 →
  新しい版で足した秘密だけ入れる（今ある秘密は作り直さない）。
- major を上げる（壊す変更がある）ときは、`CHANGELOG.md` の「壊す変更」を読んで済ませてから `--allow-major` を付けます。
- 止まったら、もう一度流せば続きからです。
- 大きな変更の前には、D1 と R2 のバックアップも取ってください（[`backup.md`](backup.md)。Time Travel は D1 だけを戻します）。

### 手で足した設定

`bun run setup`・`bun run upgrade`・`bun run upgrade --rollback` は、流すたびに `packages/*/wrangler.deploy.jsonc` を
ひな形（`wrangler.example.jsonc`）と入れた値から作り直しますが、**手で足した・変えた設定は引き継ぎます**
（`WRITE_FREEZE`、メールの `MAIL_PROVIDER`・`MAIL_FROM` と束ね `send_email`、上限の `LIMIT_*`、そのほかひな形に無い値）。
引き継いだ所の名前は、流したとき（と `--dry-run`）に出ます（値は出しません）。書き込み止めが入っていれば、そう出ます。

- setup が入れる値（名前・オリジン・Access の値・最初の owner・置き場の ID・計算の Worker の名前・頻度の制限）は、手で変えても
  入れた値で書き直します（書き直した所の名前を出します）。変えるときは `bun run setup` の引数で。
- 手で変えた所を、新しい版のひな形も変えていると、何も書き換えずに止まって所の名前を出します。その所をひな形の値にそろえて流し、
  その後にもう一度手で変えて流してください（次からは引き継ぎます）。
- 設定のファイルが読めない形のとき、別の配置（Worker の名前が違う）の設定のときも止まります。
- 設定のファイルを消すと、手で足した設定は無くなります。ファイルに書いた注記（`//` の行）は、流すと消えます（値は残ります）。
- 前に作った控え（`.setup/<名前>.json`）が無いときは、ひな形にもある値が違えば「見分けられないので、今のファイルの値を残す」と
  名前を出します。新しい版の値にしたいなら、手で直してください。

## 手で上げる

1. 戻せる時点を控えます: `bunx wrangler d1 time-travel info <名前>-db`（出た時刻か bookmark を控える）。
2. 当たっていない移行を確かめます: `bunx wrangler d1 migrations list DB --remote -c packages/api/wrangler.deploy.jsonc`。
3. 移行を当ててから、Worker を置きます（**コードより先に移行**。順は計算 → 中身 → 本体。命令は [`self-host.md`](self-host.md) の 2）。
   移行は `migrations apply` だけで当ててください（ファイルを `d1 execute --file` で直接流すと、記録が残らず、2回目に失敗します）。
   もう当たっていれば「No migrations to apply」です。
   ```sh
   bunx wrangler d1 migrations apply DB --remote -c packages/api/wrangler.deploy.jsonc
   ```
4. 本体と計算の Worker は、同じ版を置いてください（違うと、計算の Worker は断ります）。

### 移行ごとの確かめ

**0007（種類の新しい列 `kind_v2`）**: 表を作り直さず、列を1つ足して種類を写すだけです（`artifacts` の行の数だけ UPDATE が走ります）。
当てた後に、次が空であることを確かめてください（`n` が 0、`foreign_key_check` が空）:

```sh
bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "SELECT count(*) AS n FROM artifacts WHERE kind <> (CASE WHEN kind_v2 IN ('sheet','slides') THEN 'page' ELSE kind_v2 END); PRAGMA foreign_key_check"
```

**0013（組織の決まり）**: 列を足すだけです。上げる前の組織は、前と同じ動き（全部オン、招くのは管理者だけ、制限なし）になります。

**0014（メールを確かめた時刻）**: `users` に列を1つ足すだけです。セルフホスト（Access）では使わず、空のままです。手ですることはありません。

## 戻す

### コードだけを前の版に戻す（ふつうはこちら）

`bun run setup` で置いたなら、前の版のコードを取り出して `--rollback` です（移行は流さず、D1 はそのまま。前の版のコードを置き直します）:

```sh
git checkout <前の版のタグ>
bun install --frozen-lockfile
bun run upgrade --rollback --dry-run --name <名前>
bun run upgrade --rollback --name <名前>
```

`--rollback` は、置いた版より古いコードでだけ使えます（同じか新しい版では、止まって知らせます）。手で置いたなら、前の版のコードで
計算 → 中身 → 本体を置き直します（移行は流しません）。

移行は「1つ前の版のコードでも動く」形で書く決まりなので、D1 はそのままで構いません。分かっている動き:

- 0007 の後に、0007 より前のコードに戻すと、前のコードは古い列 `kind` を読みます。シート・スライドは `page` に見え、書き込みは断られます
  （文書としては開きません）。前の版のコードが作った行は、引き金が新しい列をそろえるので、もう一度新しい版に上げても、ボードが文書になる
  ことはありません。ただし、前の版のコードでシート・スライドを**複製**すると、写しは古い列の `page` で作られ、新しい版に上げても `page`
  のままです（元は無事）。戻している間は、シート・スライドを複製しないでください。
- 新しい版に上がった後、前の版の画面を開いたままの人のシートへの書き込みは断られ、読み直しになります。

### D1 を前の時点に戻す

上げる前に控えた印（`.setup/<名前>.json` の `upgrades` の `bookmark`、または手で控えた時刻）へ戻します。
**その時点より後の D1 への書き込みは全部消えます**。その後にした取り消し（共有・公開リンク・メンバー・鍵・許可・招待・組織の決まり）も
なかったことになります。部屋の中身と R2 は戻りません（[`backup.md`](backup.md) の「D1 だけを前の時点に戻す」と「戻すと生き返る守り」）。

順は次のとおりです（古い形の D1 の上で新しいコードが動く時間を作らないため）:

1. 書き込み止め（`WRITE_FREEZE` を `"1"`。[`self-host.md`](self-host.md) の 7）にする。
2. [`backup.md`](backup.md) の「戻すと生き返る守り」の一覧を書き出す。
3. **先にコードを前の版に戻す**（上の `--rollback`。前の版のコードは新しい形の D1 でも動く決まりです）。
   書き込み止めは外れません（`--rollback` も手で足した設定を引き継ぎます。上の「手で足した設定」）。流したときに
   「書き込み止め（WRITE_FREEZE）は入ったまま置く」と出ることを確かめてください。**出なければ**（手で足した設定を引き継がない、
   古い版へ戻したとき）、止めが外れています。すぐに `packages/api/wrangler.deploy.jsonc` の `WRITE_FREEZE` を `"1"` に
   入れ直し、`bunx wrangler deploy -c packages/api/wrangler.deploy.jsonc` で置き直してください（メールなど、手で足した設定も入れ直す）。
4. D1 を戻す:
   ```sh
   bunx wrangler d1 time-travel restore <名前>-db --bookmark <印>
   # または: bunx wrangler d1 time-travel restore <名前>-db --timestamp <時刻（Unix 秒か RFC3339）>
   ```
   戻す命令は、取り消すための印を出します。控えてください。
5. 2 の一覧の取り消しをやり直す（[`backup.md`](backup.md) の順: 止めの間に鍵と許可を取り消し、止めを外したら最初に組織の決まりで
   公開リンクを切ってから、共有・メンバー・招待・決まりを直す）。書き込み止めは読むのを止めないので、D1 を戻した直後から、
   生き返った共有と公開リンクは開けます。この間を短くしてください。

### 0007 そのものを戻す（列を消す。勧めません）

シート・スライドの行は種類を失います（`page` になる）。表は作り直しません:

```sh
bunx wrangler d1 execute DB --remote -c packages/api/wrangler.deploy.jsonc --command "DROP TRIGGER IF EXISTS artifacts_kind_fixed; DROP TRIGGER IF EXISTS artifacts_kind_pair_insert; DROP TRIGGER IF EXISTS artifacts_kind_from_legacy; DROP TRIGGER IF EXISTS artifacts_kind_pair_update; ALTER TABLE artifacts DROP COLUMN kind_v2; DELETE FROM d1_migrations WHERE name = '0007_kinds.sql'"
```

手元の D1 で、行と外部キーが前と同じに戻り、もう一度当てられることを確かめてあります。

**表を作り直す SQL（`DROP TABLE` と `RENAME`）は、D1 では流さないでください。** 外部キーの CASCADE で、版・共有・コメントなどの行が消えます。
