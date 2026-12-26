# authz（権限の判定）— 使い方の手引き

T1-3 が作った。**「この人は、これをしてよいか」は、全部ここで決める**（SPEC 6.1、9.1、9.2）。経路・MCP の道具・部屋・公開リンクのどれも、自分で役割や共有の表を読んで判定しない。

読み込むのは `./index.ts` だけ:

```ts
import { authorize, denyResponse } from '../authz'
```

## 1. いちばんよく使う形（経路）

```ts
artifacts.patch('/artifacts/:id', async (c) => {
  const decision = await authorize(c.get('db'), c.get('person'), c.req.param('id'), 'meta.rename')
  if (!decision.ok) {
    const { status, body } = denyResponse(decision)
    return c.json(body, status)
  }
  // ここから先は、してよい。decision.role に、効いている役割が入っている。
})
```

- **`decision.ok` が true のときだけ、してよい。** ほかの項目で判断しない。
- 断るときは、必ず `denyResponse(decision)` を通す。401・403・404 の使い分けと本文は、そこで決まる。**自分で 403 と 404 を選ばない**（役割の無い人に 403 を返すと、文書があることが漏れる）。
- D1 に聞けなかったときは、例外になる（「権限なし」にはしない）。経路は `db/client.ts` の `onError` が 503 にする。部屋は 4503（SPEC 6.2、9.4）。

## 2. 入口の一覧

どれも、**D1 への問い合わせは1回**（`db.batch` 1つ。文は10で、人数・個数によらない）。

| 入口                                                                            | 使う所                                          | 中身                                                                                                           |
| ------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `authorize(db, person, artifactId, action, now?)`                               | 経路、MCP の道具                                | 1人 × 1つ                                                                                                      |
| `authorizeWith(db, person, artifactId, action, now, ...自分の文)`               | 判定と中身の読みを、同じ1回にしたい所           | 自分の文の結果は `extras` に返る。**`decision.ok` を確かめるまで、外に出さない**                               |
| `authorizeMany(db, person, artifactIds, action, now?)`                          | まとめて判定したい所                            | 1人 × 何個でも。答えは ID ごとの `Map`（無い ID も「できない」で入る）                                         |
| `roomAccess(db, artifactId, userIds, now?)`                                     | 部屋（T1-4a）。つなぐとき・聞き直すとき         | 何人でも × 1つ。答えは `Map<userId, { role, canEdit, canComment, expiresAt }>`。**入っていない人は、権限なし** |
| `authorizeOrg(db, person, orgId, action, now?)`                                 | 組織の操作（T1-10、T1-5a のフォルダと「作る」） | メンバー、外部共有のオンオフ、監査の記録、フォルダ、作る                                                       |
| `authorizeFolder(db, person, folderId, action, now?)`                           | フォルダ・プロジェクトの操作（SPEC_projects）   | プロジェクトそのもの、またはその中のフォルダ。答えに `projectId`・`projectState`・`projectRole` が付く         |
| `authorizeOwnershipTransfer(db, person, orgId, { fromUserId, toUserId }, now?)` | メンバーを外す・ゲストに替える（T1-10）         | セッションの管理者か、移す先が有効なメンバーかを判定                                                           |
| `authorizeAccount(db, person, action, now?)`                                    | 自分のアカウントの操作（T1-8a3、T1-8a1）        | API キー、つないだエージェント、`whoami`                                                                       |
| `authorizeLink(db, linkTokenHash, now?)`                                        | 公開リンク（T1-6a の `/s/:token`）              | 通ったら `{ artifactId, versionNo }`。**その版と、その版の添付だけ**を返してよい                               |
| `visibleArtifacts(person, now, action?)`                                        | 一覧・検索（T1-5a、T1-8a2）                     | 一覧の問い合わせに足す条件と、役割の列（下の 5章）                                                             |
| `ownedTrashWhere(person, now)`                                                  | ごみ箱の一覧（T1-5a）                           | 自分が持ち主の、ごみ箱の中のもの                                                                               |
| `denyResponse(decision)`                                                        | 断るとき                                        | `{ status, body }`（SPEC 6.1 の `{ error, message, fix }`）                                                    |
| `folderDenyResponse(decision)`                                                  | フォルダの判定で断るとき                        | `denyResponse` と同じ。共有が止まっている間にできない操作だけ 409 `project_paused`                             |

純粋な関数（`decideArtifact`、`decideFolder`、`decideOrg`、`decideAccount`、`decideLink`）と材料集め（`collectFacts`、`collectLinkFacts`）も出してある。自分の batch に相乗りさせたいときは `collectFacts(db, query, ...自分の文)` で材料を取り、`decide…(facts, …)` に渡す。

`person` は、`c.get('person')`（`src/types.ts` の `Person`）をそのまま渡す。組織は渡さない（判定が、所属から引く）。

## 3. 操作の言葉

言葉と「役割 × 操作」の表は `@app/shared` の `roles.ts` にある（**そこが、ただ1つの正**。画面も同じ表を読む。`canRole(role, action)`）。SPEC 9.1 の表と1マスずつ突き合わせるテストは `matrix.test.ts`。

文書・ボードに対する操作（`ArtifactAction`）:

| 役割             | 操作                                                                                                                                                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 閲覧から         | `artifact.read`（読む）、`artifact.export`（書き出す）、`version.read`（版の写しとその添付）、`version.list`（版の履歴）、`room.connect`（部屋につなぐ）、`artifact.duplicate`（複製）、`artifact.star`（スター。前の名前は `artifact.pin`）                                                                    |
| コメントから     | `comment.read`、`comment.write`（書く・開き直す・直す・消す・反応）、`comment.answer`（返信・解決。範囲は `artifacts:write` か `comments:reply`。T2b-2）、`comment.send_to_agent`（段2a）                                                                                                                       |
| 編集から         | `content.edit`（本文）、`version.create`（版を写す）、`version.restore`（復元）、`events.read`（出来事）                                                                                                                                                                                                        |
| オーナーだけ     | `meta.rename`（題）、`meta.move`（フォルダ）、`share.view`（共有の一覧）、`share.narrow`（狭める）、`share.widen`（広げる）、`artifact.trash`（ごみ箱へ）、`artifact.restore`（戻す）、`artifact.purge`（完全に消す）、`comment.moderate`（ほかの人のコメントを消す。人だけ。T2a-8）、`approval.decide`（承認） |
| 組織の管理者だけ | `admin.room_repair`（部屋の修復。中身は出ない）                                                                                                                                                                                                                                                                 |

組織に対する操作（`OrgAction`）: `org.read`、`org.members.read`、`folder.read`、`folder.manage`、`artifact.create`（メンバーから）。`org.members.manage`、`org.settings.manage`、`org.audit.read`、`org.artifacts.reassign`（管理者から。セッションだけ）。**ゲストは、組織に対する操作を1つもできない**（作れない。フォルダとメンバーの一覧は見えない）。

組織の役割（`OrgRole`）は、弱い順に `guest`・`member`・`admin`・`owner`。「メンバー以上か」は `isOrgMember(role)`、「管理者か」は `isOrgAdmin(role)`。

プロジェクトとフォルダに対する操作（`ProjectAction`。SPEC_projects v07 の 9.1・5.3・5.5。表は `PROJECT_ACTION_RULES`、役割は `canProjectRole(role, action)`）:

| 役割（`ProjectRole`） | 操作                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 閲覧から              | `project.read`（名前・中のフォルダ）、`project.members.read`（メンバーの一覧。ゲストは不可）                                                                                             |
| 編集から              | `project.items.add`、`project.folder.create`・`rename`・`move`・`delete`、`project.pins.manage`（ゲストも可）                                                                            |
| 管理だけ              | `project.update`（名前と説明）、`project.share`（「メンバーと使う」）、`project.widen`（広げる）、`project.narrow`（狭める）、`project.items.remove`（人の項目を外す）、`project.delete` |
| 組織の管理者だけ      | `project.manager.appoint`（管理の人が居なくなったときだけ。プロジェクトのメンバーでも、メンバーでなくてもよい。止まっている間もできる）                                                  |

- `organize`（整理だけのプロジェクトでの道の決まり）がある操作は、整理だけのプロジェクトで、組織のメンバーならだれでもできる（今のフォルダと同じ）。`organize` が `null` の操作は 403（`detail` は `project_not_shared`）。
- `guest` が false の操作は、ゲストのメンバーには 403（`guest_not_allowed`）。
- `paused` が false の操作は、共有が止まっている間、`outcome: 'project_paused'`（409）。
- 道（API キーと OAuth）の決まりは、プロジェクトの形で選ぶ（SPEC_projects v07 の 5.3 の道の表）。
  - 整理だけ: `organize` の決まり。中のフォルダを作る・名前を替える・動かす・消す、名前と説明を直す（`project.update`）、プロジェクトを消すは、今の `folder.manage` と同じ（`artifacts:write` で通る。成功の条件 24）。「メンバーと使う」（`project.share`）は人だけ。
  - 共有（止まっている間も）: 決まりの上に持つ `scope`・`apiKey`・`oauth`。読むことと項目を入れることは範囲で通す（入れるときの承認は、置き場を知る口が決める）。形を変える操作（`project.update`、中のフォルダの4つ、`project.delete`）とそれ以外は人だけ（403 `session_required`）。
  - `viaRulesOf(action)` は、プロジェクトの操作には共有のときの決まり（厳しいほう）を返す。

自分のアカウントに対する操作（`AccountAction`）: `api_key.manage`、`oauth_grant.manage`（人だけ）。`account.read`（どの道でも）。

**自分の作業に要る操作が表に無いとき**は、近い言葉で代用せず、止めて知らせる（表は `roles.ts`。T1-3 が持つ）。

## 4. 判定の決まり（知っておくこと）

- **役割**は、持ち主（オーナー）か、生きている共有（利用者あて・組織の全員あて）か、**入っているプロジェクトの役割**の、いちばん強いもの。取り消した共有・期限の切れた共有は数えない。
- **プロジェクトの役割**（SPEC_projects 5章）: 項目の置き場のフォルダの `project_id`（いちばん上の先祖の写し）が指すプロジェクトが、`shared_at` が入っていて `paused_at` が空のときだけ数える。メンバーの役割（外されていないもの）と「組織の全員」の役割（`projects.org_role`。**ゲストには当てない**）の強いほう。`manager` は項目に対しては `editor`。期限は無い（プロジェクトの役割のほうが強いか同じなら、`expiresAt` は null）。フォルダの組織か、`project_id` が指すいちばん上のフォルダの組織が、項目の組織と違えば、数えない（フォルダの判定でも、いちばん上のフォルダが別の組織なら、整理だけとして扱う）。`project_id` が空のフォルダ（移行の後に口がまだ書いていないもの）も数えない。
- **共有が止まっている間**（`paused_at`）は、プロジェクトの役割を項目に数えない。持ち主と、1件ずつ共有された人は、その権利のまま。フォルダの判定では役割を数えるが、広げる・足す操作は 409 `project_paused`。
- **共有のプロジェクトのフォルダ**は、役割が無い人には無いフォルダと同じ 404（メンバーでない組織の管理者も。管理者は、管理の人が居なくなったときに `project.manager.appoint` だけができる）。**外部共有がオフの間のゲストには、プロジェクトの中の項目もフォルダも、何も見えない**（404）。
- **役割を持つには、その文書・ボードの組織に、今、所属していること**（メンバー以上か、ゲスト）。外した人（`org_members.removed_at`）は、持ち主でも共有があっても、何もできない。
- **ゲスト（組織の外の人。`org_members.role` が `guest`）に効くのは、その人あて（指名）の共有だけ**（SPEC 9.1）。「組織の全員」あての共有は効かない。持ち主にもならない（ゲストが持ち主の行があっても、役割にしない）。組織に対する操作は、1つもできない。**組織の外部共有がオフの間は、ゲストは何もできない**（公開リンクと一緒に止まる。答えは、無い文書と同じ 404。オンに戻すと再開する）。
- **ゲストと複製**（T1-5a の条件）: ゲストは `artifact.duplicate`（閲覧以上）ができる。でも、その組織で `artifact.create` はできない。**複製の行き先は、自分が作れる組織だけ**（行き先の組織に `authorizeOrg(…, 'artifact.create')` を通す。元の文書の組織に、ゲストの写しを作らない）。
- **メンバーをゲストに替える・外すとき**（T1-10）: `authorizeOwnershipTransfer` を通し、`db/members.ts` の `changeMembership` で所属・持ち主・監査記録を同じ取引で変える。持ち物があれば移す先は必須。最後の有効な owner は外せない。管理者は自分への移管を選べる。移した後は持ち主として読める。
- **指名の共有を作るとき、相手が組織の外の人なら外部共有がオンであること**（T1-6a）。`namedShareTarget(db, orgId, userId)` の `outsider`・`externalSharingEnabled`・`block` を参照し、オフの間は理由を示して断る。書き込みの条件は次章。外された人は管理者が戻す。
- **利用者あて・組織あての共有に「固定の版」が入っていたら、役割にしない**（固定の版を選べるのは、公開リンクだけ。SPEC 5.2）。API で 422 にするのは T1-6a。
- **組織の管理者（admin・owner）は、共有されていない文書の中身を読めない。** 管理者も、ほかのメンバーと同じ役割の決まりで読む。管理者だけができるのは `admin.room_repair` と、組織の操作だけ。**「管理者なら通す」を、どこにも足さない。**
- **ごみ箱の中のもの**は、持ち主が `artifact.restore`・`artifact.purge` をするだけ。ほかは、だれも何もできない（404）。
- **無効にした利用者**（`users.is_active` = 0）は、何もできない（403 `user_inactive`）。
- **API キーと OAuth（エージェント）**は、「発行した人の今の権限」と「範囲（scopes）」の重なる所だけ。判定のたびに、鍵・許可の行も同じ1回で読み直す（取り消し・期限切れは 401）。保存してある行の欄が1つでも読めなければ、通さない。範囲は、`person.scopes` と、保存してある範囲の、重なる所だけが効く。
  - API キー: `artifacts:delete` があれば、ごみ箱へ入れる・戻すができる。キーを作る・消す、完全に消す、承認する、はできない。
  - OAuth（エージェント）: 削除はできない（範囲に何を持っていても）。
  - **共有を広げる（`share.widen`）**は、API キーでも OAuth でも、人の承認が要る（`needs_approval`）。狭める（`share.narrow`）は、承認なしで通る。
  - **公開リンクで共有中のものの本文を変える**（`content.edit`、`version.restore`）は、API キーでも OAuth でも、人の承認が要る（SPEC 7.4）。**「公開共有中」は、取り消されておらず、期限の内の公開リンクが、1つでもあること。組織の外部共有のオンオフでは、変わらない**（オフの間はリンクから読めないが、オンに戻すと、その間の変更が公開されるため）。ゲストや、指名・組織あての共有があるだけでは、数えない。
  - OAuth の許可に組織（`oauth_grants.org_id`）が入っていれば、その組織の文書・ボードにだけ効く。
- **公開リンクだけで来た人**は「誰か」を持たない。使えるのは `authorizeLink` だけで、返るのは「見せてよい、ただ1つの版の番号」。部屋・コメント・版の履歴の入口は `authorize` で、「誰か」が無いので通れない。取り消し・期限切れ・組織の外部共有の停止・ごみ箱は、本文にも添付にも同じように効く（**添付の取得も、毎回 `authorizeLink` を通す**）。外部共有をオンに戻すと、同じリンクが再開する。

### 組織の管理者の設定（TC-3）

- 設定の列（`orgs` の `public_links_enabled` ほか）を読むのは **`./org-settings.ts` だけ**（経路・道具は、そこが出す列・SQL のかけら・読む関数を使う。`routes/org-settings.test.ts` がソースを見張る）。読めない値は閉じる側（旗は 1 だけがオン、招く決まりは 'members' でなければ管理者だけ、ドメインの欄が読めなければだれも招けない）。
- **エージェント**（`agents`）: 切ってある組織の文書・ボードと組織の操作は、API キー・OAuth から 403 `agents_disabled`。役割・ごみ箱・所属の確かめの**後**に見る（役割の無い人には 404 のまま）。**一覧の条件（`visibleArtifacts`・`ownedTrashWhere`）にも同じ決まりがある**（`list.test.ts` の、でたらめな場面に旗を混ぜてある）。
- **公開リンク**（`publicLinks`）・**ページ**（`pages`）: `decideLink` が `public_links_off`・`pages_off`（どれも外への答えは同じ 404）。止めるだけで、リンクは消さない。「公開共有中」（承認の要否）は、外部共有と同じく変えない。ページを作る道は `routes/artifacts.ts` の `insertArtifactStatement` の条件が止める。
- **招く人・ドメイン**: 判定の形は変えない。招待の経路（`routes/invitations.ts`）と指名の共有の条件（`db/members.ts` の `namedShareAllowedSql`）が、`membersMayInviteSql`・`inviteDomainOkSql` を書く文の条件に入れる（受ける時にもう一度見る）。

## 5. 答えの形（`AccessDecision`）

| `outcome`        | `ok`      | 意味                                                                 | 入っているもの                                                                                          |
| ---------------- | --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `allow`          | true      | してよい                                                             | `role`（効いている役割）、`orgRole`、`expiresAt`                                                        |
| `needs_approval` | **false** | 役割と範囲は足りているが、**人の承認が要る**（まだ、してはいけない） | `approval`（`share_widen`／`public_content_change`）、`role` ほか                                       |
| `deny`           | false     | できない                                                             | `status`（401／403／404）、`reason`（外に出してよい理由）、`detail`（**記録とテスト用。外に出さない**） |

- **401** `unauthorized`: だれか分からない（利用者の行が無い。鍵・許可が無い・取り消し済み・期限切れ・読めない）。
- **403**: 役割がある人が断られた。`role_insufficient`（役割が足りない）、`scope_missing`（範囲が足りない。`scope` に、足りない言葉）、`session_required`（人だけができる）、`agent_not_allowed`（エージェントからはできない）、`agents_disabled`（組織の管理者がエージェントを切っている。TC-3）、`user_inactive`。
- **404** `not_found`: 無い、または見せられない。**役割が無い人には、無い文書と同じ答え**（本文も、`src/app.ts` の「無い」と同じ）。`detail` で理由（`artifact_missing`、`no_role`、`not_member`、`trashed`…）が分かるが、応答には入れない。
- `needs_approval` を `denyResponse` に渡すと 403 `approval_required`。承認を作る所（T1-8b）は、`outcome` を見て自分で扱う。
- `expiresAt` は「この役割が効く期限」。**過ぎたら、聞き直す**（弱い役割が残っていることがある。「権限なし」と決めつけない）。

### 共有を作るときの注意（T1-6a）

- **期限が切れても、取り消していない共有は、同じ相手への新しい共有を止める**（表の一意の決まり `shares_live_subject_unq` は、`revoked_at` が空かどうかだけを見る。期限は見ない）。同じ相手に共有し直すときは、**古い行を取り消してから足すか、その行を更新する**（役割・期限を書き換える）。判定は、期限の切れた行を数えないので、古い行が残っていても、権限が残ることは無い。
- 期限（`expires_at`）には、数（ミリ秒）か、空を入れる。数でない値が入った共有は、判定も一覧も、切れたものとして扱う。
- 指名の共有の相手が未所属なら、共有と同じ batch に `addGuestIfAbsentStatement` を入れる。共有を書き込む文の `WHERE` に `namedShareAllowedSql(orgId, userId)` を入れ、外部共有の停止・脱退・無効化を取引内で確かめる。詳しくは `../db/README.md`。
- 利用者あて・組織あての共有に、固定の版を入れない（422 で断る。入っていても、役割にはならない）。

## 6. 一覧（T1-5a、T1-8a2）

権限のあるものだけを、**1つの問い合わせで**引く。1件ずつ `authorize` しない。

```ts
const visible = visibleArtifacts(c.get('person'), Date.now())
const rows = await db
  .select({ id: artifacts.id, title: artifacts.title, role: visible.role.as('role') })
  .from(artifacts) // 別名を付けない（条件の中で "artifacts" という名前を使っている）
  .where(and(visible.where /* 自分の絞り込み（言葉、フォルダ、種類）*/))
  .orderBy(desc(artifacts.updatedAt))
```

- `visible.where` を外すと、権限の無いものが出る。**外さない。** 自分の条件は `and(…)` で足す（`or` で並べない）。
- 役割の列（`visible.role`）は、`owner`／`editor`／`commenter`／`viewer`。「自分のもの」は `owner`、「共有されたもの」はそれ以外。
- ごみ箱の一覧は `ownedTrashWhere(person, now)`。
- API キー・OAuth からの一覧では、鍵・許可の行も、同じ問い合わせの中で確かめる。**判定が行ごと断る鍵・許可（取り消し、期限切れ、持ち主やクライアントの違い、読めない欄、知らない言葉・その道で持てない言葉が混ざった範囲）は、一覧でも、何も出ない。**
- この条件は、判定（`access.ts`）と同じ決まりを SQL で書いたもの。2つが同じ答えになることを、`list.test.ts` が、でたらめに作った場面（1万マスあまり。深さ 8 までのフォルダの木、共有前・停止中・共有中のプロジェクト、外されたメンバー・ゲスト・知らない役割の言葉、別の組織のプロジェクトを指す `project_id` を含む。最後のものは、空にしてもだれの一覧も変わらないことも見る）で見張っている。プロジェクトの役割は `projectRankSql`（`effectiveRole` の `projectItemRole` と同じ決まり）。**決まりを変えるときは、`access.ts` の `effectiveRole` と `resolve.ts` の `artifactRoleSql` を一緒に変える。**

## 7. 部屋（T1-4a）

```ts
const access = (await roomAccess(db, artifactId, [userId])).get(userId)
if (!access) return /* 4403。つなぐ前なら 403 */
// access.role（接続に覚えておく）、access.canEdit（false なら、本文の更新は当てない・配らない・保存しない）
```

- つなぐたびに聞く。30秒より古ければ、**全部の接続の人をまとめて1回で**聞き直す（`userIds` に全員を渡す）。
- 前と `role` が違えば 4401（つなぎ直させる）。`Map` に入っていなければ 4403。
- `expiresAt` が入っていたら、その時刻にアラームをかけて聞き直す。
- `roomAccess` が例外を投げたら（D1 に聞けない）、当てない・配らない・答えない（4503）。
- 部屋の中で D1 を使うときは、`drizzle(env.DB)` と書かず、`db/client.ts` の `primaryDb(env.DB)` を使う（読み取りの複製を読まないため。`client.test.ts` が見張る）。

## 8. 「だれがしたか」を書くとき

版・コメント・出来事・承認・監査の記録には、同じ4つの列がある。`db/actor.ts` の `actorOf(person)` で作る:

```ts
await db.insert(comments).values({ threadId, body, ...actorOf(c.get('person')) })
```

サーバー自身がしたこと（自動で写した版、定期の処理）は `SYSTEM_ACTOR`。

## 9. テストの書き方

- 「誰か」は、経路の前に `c.set('person', …)` をする小さなミドルウェアで入れる（`docs/SLOTS.md` の 3.1）。
- 行は `db/seed.ts` で入れる。役割ごとの顔ぶれが要るときは `seedCast(db)`（持ち主・編集・コメント・閲覧・管理者・共有なしのメンバー・ほかの組織の人・外された人・無効な人・ゲスト4人（その人あての共有が編集／コメント／閲覧／無し）と、生きている文書・ごみ箱の中の文書）。
- **入口ごとに「権限なしで断る」テストを必ず書く**（SPEC 9.2）。少なくとも: 共有なしのメンバーは 404、管理者（共有なし）は 404、役割が足りない人は 403、取り消し・期限切れ・脱退・ごみ箱の後は 404、共有なしのゲストは 404、外部共有がオフの間のゲストは 404。
- 問い合わせの回数は `db.counters`（`batches`・`loose`）で確かめられる（`resolve.test.ts` に見本）。

## 10. ファイル

| ファイル                          | 中身                                                                                                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`                        | 入口（ここだけを読み込む）                                                                                                                            |
| `access.ts`                       | 判定。純粋な関数だけ（データベースも時計も読まない）                                                                                                  |
| `resolve.ts`                      | 材料集め（1回の問い合わせ）と、一覧用の条件                                                                                                           |
| `matrix.test.ts`                  | SPEC 9.1 の表（役割 × 操作（ゲストの4列を含む10列）、道 × 操作、組織の役割 × 操作）と、SPEC_projects 9.1 の表（プロジェクトの役割 × 操作）を1マスずつ |
| `access.test.ts`                  | 純粋な関数（期限・取り消し・脱退・ごみ箱・無効・鍵と許可・存在を漏らさない・公開リンク・プロジェクトの役割とフォルダ）                                |
| `resolve.test.ts`                 | 問い合わせが1回であること、今の行を読むこと、公開リンク                                                                                               |
| `list.test.ts`                    | 一覧の条件が、判定と同じ答えになること                                                                                                                |
| `shares.test.ts`、`roles.test.ts` | Glance から戻したテスト（共有の役割、受け取る言葉）                                                                                                   |

初めて入った人を入れる `ensureUser`（T1-2a）と、`db/` のほかの部品（D1 のつなぎ、「だれがしたか」、ハッシュ、種まき）の手引きは `../db/README.md`。

元にしたもの: Glance の `lib/access.ts`・`lib/site-access.ts`・`lib/visibility.ts`（MIT。`NOTICE` の 1.1）。
