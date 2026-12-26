# db（表、D1 のつなぎ、利用者と所属）— 使い方の手引き

T1-3 が持つフォルダ。**表（`schema.ts`）と移行（`../../drizzle/`）は T1-3 だけが触る。** 足りない項目があったら、自分で足さずに知らせる。権限の判定の手引きは `../authz/README.md`。

| ファイル             | 中身                                                                                                                                                   | 使う作業                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `schema.ts`          | 表の定義（SPEC 5.2 の24個）。時刻は整数のミリ秒。秘密は SHA-256 の16進だけ                                                                             | 全部                                             |
| `client.ts`          | D1 のつなぎ。`c.get('db')`（`withDb`）と、Hono の外で使う `primaryDb(env.DB)`。**読み取りの複製は読まない**（`drizzle(env.DB)` と自分で書かない）      | 全部                                             |
| `ensure-user.ts`     | 初めて入った人を、利用者と組織に入れる `ensureUser`                                                                                                    | T1-2a                                            |
| `bootstrap-owner.ts` | セルフホストの owner の設定（`BOOTSTRAP_OWNER_EMAIL`）の確かめ。`checkBootstrapOwnerEmail`、`isPlaceholderValue`、`isBootstrapOwner`、`normalizeEmail` | T1-2a                                            |
| `repo.ts`            | `getUserById`、`getUserByIdentity`、`listMemberships`（`GET /api/me`）、`isUniqueConstraintError`                                                      | T1-2a ほか                                       |
| `members.ts`         | 指名共有の相手の判定・ゲスト追加、持ち物の件数、所属変更と持ち主の移管                                                                                 | T1-6a、T1-10                                     |
| `actor.ts`           | 「だれがしたか」の4つの列を、`Person` から作る `actorOf(person)`、`SYSTEM_ACTOR`                                                                       | 版・コメント・出来事・承認・監査の記録を書く作業 |
| `hash.ts`            | `sha256Hex`（API キー、OAuth の券、公開リンクの印を、D1 に入れる前のハッシュ）                                                                         | T1-6a、T1-8a1、T1-8a3                            |
| `seed.ts`            | テスト用の種まき（`seedUser`、`seedCast` など）。**テストだけが読み込む**                                                                              | 全部（テスト）                                   |

## ensureUser（T1-2a が呼ぶ）

ログインを確かめ終わったら、1回呼ぶ。**`ok` を確かめてから使う。**

```ts
// セルフホスト（Access）
const ensured = await ensureUser(
  db,
  { loginProvider: 'access', externalId: claims.sub, verifiedEmail: claims.email, name: claims.name },
  { orgMode: 'single', bootstrapOwnerEmail: c.env.BOOTSTRAP_OWNER_EMAIL }, // 設定の値を、そのまま渡す
)
if (!ensured.ok) return { ok: false, reason: 'unavailable', detail: ensured.reason } // → 503（門が直す）
if (!ensured.user.isActive) return { ok: false, reason: 'anonymous' }               // 無効にされた人
return { ok: true, person: { via: 'session', userId: ensured.user.id, loginProvider: 'access' } }

// クラウド版（差し込み口から入るログイン。packages/cloud。`currentPerson` が、同じ形で呼ぶ）
const ensured = await ensureUser(db, { loginProvider: slot.provider, externalId: userId, verifiedEmail: null }, { orgMode: 'personal' })
```

答え:

| 形                                                                | 意味                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ ok: true, user, org, created, becameOwner }`                   | 入れた（か、もう居た）。`user.isActive` が false の人、`org.removed` が true の人も、ここに返る（**戻していない**。通すかどうかは、呼ぶ側と権限の判定が決める。判定は、どちらも通さない）                                                                     |
| `{ ok: false, reason: 'bootstrap_owner_not_configured', detail }` | セルフホストの owner の設定が使えない。`detail` は `missing`（無い・空）／`placeholder`（`REPLACE_WITH_…` のまま）／`not_an_email`。**誰も入れていない**（何も読まず、何も書いていない）。503 で断り、`reason` と `detail` を記録に出す（設定の値は出さない） |

決まり:

- **人は「ログインの出どころ＋その中の ID」で1人に決まる。メールでは決めない。** メールが同じでも、出どころか ID が違えば別の人。
- **`verifiedEmail` には、IdP（ログインの提供元）が確かめたメールだけを入れる。** 確かめていないメール（利用者が自分で言ってきたもの）は入れない（null にする）。セルフホストでは、このメールで owner を決める。
  - **クラウド版のログイン**: 確かめ済みの、主のメールだけ（確かめていない追加のメールは入れない）。
  - **Access**: JWT の `email`。Access に、メールを確かめない IdP を付けない（手順書で求める。T1-2b）。複数の IdP（Google、GitHub、OTP、汎用の OIDC）を付けると、同じメールで、別の ID の人が来うる。
- **セルフホスト（`orgMode: 'single'`）**: 組織は、配置に1つ。**owner は、設定したメール（`BOOTSTRAP_OWNER_EMAIL`）の人。** ほかの人は member。
  - 比べるのは、その呼び出しで渡された `verifiedEmail`（保存してあるメールではない）。前後の空白と、大文字・小文字の違いは見ない。メールが空の人は、owner にならない。
  - **メールで owner になれるのは、その組織に「生きている owner」が、まだ1人も居ないときだけ**（生きている owner ＝ 外されておらず、無効にもされていない owner）。同じメールを持つ別の ID の人が後から来ても、2人目は member（確かめの弱い IdP で同じメールを名乗った人を、owner にしないため）。**2人目からは、設定の画面（T1-10）で上げる。** 同時に2人が入っても、owner は1人。
  - 設定した人が、もう member・admin・guest として居れば、次に入ったときに owner になる（生きている owner が居ないときだけ。`becameOwner` が true）。
  - **外された人・無効にされた人は、設定したメールでも、戻さない・上げない。**
  - 設定を別のメールに変えても、前の owner は下げない。**前の owner が生きている間は、新しいメールの人は owner にならない**（member のまま。上げるのは、設定の画面）。
  - **owner が外された・無効にされた後は、設定したメールの人が次に入ると、owner になる。** 無効な owner は「居る」と数えない（数えると、だれも組織の設定を変えられなくなる。締め出しが起きない側にしてある）。無効にした owner を、あとで有効に戻すと、owner が2人になりうる。
  - owner の本人が入り直しても、答えは変わらない（読むだけの問い合わせ1回）。
  - 設定した人が入るまでは、owner の居ない組織になる（メンバーは使える。組織の設定は、まだ誰も変えられない）。
  - 設定を先に確かめたいとき（起動のときに 503 にする、など）は `checkBootstrapOwnerEmail(env.BOOTSTRAP_OWNER_EMAIL)`。ほかの設定の「置き換え前の値か」は `isPlaceholderValue(value)`。
- **クラウド版（`orgMode: 'personal'`）**: 人ごとに組織を1つ作り、その人が owner。設定は使わない。
- 分け方の既定は `orgModeFor(loginProvider)`（Access → `single`、差し込んだログイン → `personal`）。
- **同時に呼ばれても、人・組織・所属は1つずつ。** もう居る人は、読むだけの問い合わせ1回。初めての人、名前やメールが変わった人、owner に上がる人だけ、もう1回（書いて読み直す batch）。要求のたびに呼んでよい。
- `created`（初めて入った）と `becameOwner`（owner になった）は、監査の記録を書くときに使える。

## 指名共有の相手（T1-6a）

`namedShareTarget(db, orgId, userId)` は相手の役割、外されたか（`removed`）、組織の外か（`outsider`）、組織の外部共有がオンか（`externalSharingEnabled`）と、`canShare`・`block` を返す。未所属とゲストへの新しい指名共有は、オフの間は `external_sharing_off`。外された人は `removed`、存在しない・無効な利用者は `user_unavailable`。

共有を作るときは `addGuestIfAbsentStatement(db, orgId, userId, now)` と共有文を同じ batch に入れ、共有文にも `namedShareAllowedSql(orgId, userId)` を条件として入れる。既存の役割は変えず、外された人は戻さない。`addGuestIfAbsent(db, orgId, userId, now)` は単独で追加し、判定材料と `added` を返す。

## 所属変更と持ち主の移管（T1-10）

```ts
const decision = await authorizeOwnershipTransfer(db, person, orgId, {
  fromUserId: userId,
  toUserId: transferTo,
})
// decision.ok を確かめる。kind: 'access' は denyResponse(decision.decision)、'invalid' は 422。
const owned = await countOwnedArtifacts(db, orgId, userId) // 設定画面の確認件数
const result = await changeMembership(
  db,
  { orgId, userId, change: 'remove', transferTo, actor: actorOf(person) },
  ({ ownedWhere, membershipWhere, ownedCount, now }) => [
    // T1-10 が組み立てる、更新前の行を読む INSERT … SELECT 2文。
    transferAuditStatement(db, ownedWhere, now),
    membershipAuditStatement(db, membershipWhere, ownedCount, now),
  ],
)
```

- `change: 'remove'` は外す、`'guest'` はゲストに替える。移す先を選んでいないときは `transferTo: null`。書き込みのときにも管理者セッション・所属・移す先・最後の有効な owner・持ち物を確かめる。`{ ok: false, block: 'has_artifacts', owned }` が返ったら、件数を示して移す先を選び直してもらう。権限のない人に件数を返さない。
- 成功したら画面に `moved` を出す。内部の `movedArtifactIds` で部屋に権限の変更を知らせる。設定 API からは件数を返す。
- 管理者は自分を移す先にできる。ごみ箱の中も移す。`meta_rev` を1つ進めて、前の持ち主のときの照合・承認を無効にする。一覧の順は維持する。移す先への既存の指名共有は取り消し、将来また持ち主が変わってもその共有は復活させない。
- 監査文は T1-10 が書く。上の関数名は説明用で、テスト用の例は `../test/membership-audit.ts` にある。`ownedWhere` は `artifacts`、`membershipWhere` は `orgs` の `WHERE` にそのまま入れる。拒否時は両方とも該当行がなく、書き込みはない。片方の文が失敗すると、D1 は batch 全体を取り消す。
  - 監査名の案は `artifact.owner.transfer`。移した文書・ボードごとに1行。対象の文書 ID と、詳細 `{ from, to, reason, trashed }`。
  - 所属変更・移管ごとの監査名の案は `org.member.remove`／`org.member.to_guest`。対象は移す元の利用者 ID、詳細は `{ moved, to }`。実行した人は `actorOf(person)`。自分への移管は実行者と `to` が一致する。
- T1-5a は、新規作成・複製の `INSERT … SELECT … WHERE` に `liveMemberSql(orgId, ownerId)` を入れる。所属変更より先に作成されれば移管・拒否の対象になり、後なら INSERT が0行になる。0行の場合は作成成功を返さず、付随する D1 書き込みも同じ実行条件で止める。先の権限判定だけで作ると、その間に外された人が持ち主の文書が残りうる。

## D1 に触るとき（`client.ts`）

**D1 の束ね（`env.DB`）に、直に触らない。** 触ってよいのは `client.ts` だけ。

```ts
// 経路（Hono）: ミドルウェアが付けたものを読む
const db = c.get('db')

// Hono の外（部屋、定期実行、OAuth の層、MCP）: env から作る。要求（呼び出し）ごとに作り、覚えておかない
import { primaryDb } from '../db/client'

export async function run(env: Bindings) {
  // 例: cron/trash-purge.ts
  const db = primaryDb(env.DB)
  await db.delete(artifacts).where(lt(artifacts.deletedAt, cutoff))
}

const access = await roomAccess(primaryDb(this.env.DB), artifactId, userIds) // 例: room/room.ts
```

- `primaryDb(env.DB)` が返すのは、ふつうの Drizzle のクライアント。**主のデータベースだけを読む**（読み取りの複製を読まない。SPEC 5.1）。どの問い合わせにも、時間切れの守り（8秒で失敗 → 経路は 503）が付く。
- 止めてある書き方（`client.test.ts` が、src の全部のファイルをなめて見張る。テストのファイルは見ない）:
  - `withSession` という名前を、どんな形でも書くこと（`env.DB.withSession(…)`、`env.DB['withSession']`、別名、取り出し）。D1 は、Sessions API を使ったときだけ、複製を読む。
  - 束ねを、`primaryDb(…)`・`primaryOnly(…)` に渡す以外の形で使うこと: `env.DB.prepare(…)`・`env.DB.batch(…)` の直呼び（複製は読まないが、時間切れの守りを通らない）、`const d1 = env.DB`、`env['DB']`、`{ DB }` の取り出し、`drizzle(env.DB)`、`run(env.DB)`（束ねを、ほかの関数に渡す）。
  - `drizzle` を `drizzle-orm/d1` から読み込むこと（型の `DrizzleD1Database` は、読み込んでよい）。
- 生の SQL を流したいときは、`db.run(sql`…`)`・`db.all(sql`…`)` を使う（束ねの `prepare` ではなく）。
- この見張りは、文字で探すもの。わざと隠した書き方までは塞げない。ふつうに書いたときに、気づかずに抜けることを止める。

## 表を読む・書くときの決まり

- 時刻は `Date.now()`（整数のミリ秒）。文字の時刻を入れない。
- 秘密（キー、券、リンクの印）は `sha256Hex(value)` を入れる。元の値を入れる列は無い。
- `db.batch`（`lib/d1.ts` の `batchAll`）は、D1 では1つの取引。**batch の中の文は、結果の列の名前を重ねない**（2つの表の `id` を一緒に選ぶときは、別名を付ける）。
- 内側の問い合わせを持つ SQL を、列として選ぶときは、表の名前を文字で書く（`"artifacts"."id"`）。Drizzle の列（`${artifacts.id}`）は、SELECT の中では表の名前が外れる（`../authz/resolve.ts` の `artifactRoleSql` の説明）。
- 出来事（`events`）の連番は、足す文の中で決める: `INSERT INTO events (…) SELECT ?, COALESCE(MAX(seq), 0) + 1, … FROM events WHERE artifact_id = ?`。読んでから書く、をしない。
- 版（`versions`）と監査の記録（`audit_log`）は、UPDATE できない（トリガーが止める）。
- 外した人は、行を消さずに `org_members.removed_at` を入れる。利用者は消さずに `users.is_active` を 0 にする。
