// 初めて入った人を、利用者（users）と組織（orgs、org_members）に入れる。ログインの差し替え口（T1-2a）が呼ぶ。
// 呼び方は、このフォルダの README.md。
//
// 決まり:
//   - 人は「ログインの出どころ（`LoginProvider`）＋その中の ID」で1人に決まる。**メールでは決めない。**
//     メールが同じでも、出どころか ID が違えば別の人（勝手に同じ人にしない）。
//   - 同時に2回呼ばれても、人も組織も所属も1つ。読んでから書く、をしない。どの文も「あれば何もしない」形にして、
//     1つの batch（D1 では1つの取引）で流し、結果を読み直す。
//   - 無効にした人（`is_active` = 0）を、有効に戻さない。外した人（`org_members.removed_at`）を、戻さない。
//     どちらも、行はそのまま返す（通すかどうかは、呼ぶ側と権限の判定が決める）。
//   - 2つの版の違いは、設定（`orgMode`）で分ける:
//       `single`   セルフホスト。組織は、配置に1つ（`instance`）。**owner は、設定したメール
//                  （`BOOTSTRAP_OWNER_EMAIL`）の人**（SPEC 9.1）。ほかの人は member。
//                  設定が無い・置き換え前の値のまま・メールの形でないときは、**誰も入れない**
//                  （何も読まず、何も書かずに、`ok: false` を返す。呼ぶ側が 503 にする）。
//       `personal` クラウド版。人ごとに組織（`personal`）を1つ作り、その人が owner。設定は使わない。
//   - `single` の owner の決め方（細かい所）:
//       ・比べるのは、**この呼び出しで渡された、確かめ済みのメール**（保存してあるメールではない）。前後の空白と、
//         大文字・小文字の違いは見ない。メールが空の人は、owner にならない。
//       ・**メールで owner になれるのは、その組織に「生きている owner」が、まだ1人も居ないときだけ**
//         （生きている owner ＝ 外されておらず、無効にもされていない owner）。Access に複数の IdP を付けると、
//         確かめの弱い IdP で同じメールを名乗った別の ID が来うる。先に owner が居れば、メールが同じでも、
//         2人目は member（コードレビュー2回目の指摘）。2人目からは、設定の画面（T1-10）で上げる。
//         同時に2人が入っても、owner は1人（「owner が居なければ」を、足す文・上げる文の中の条件にしてある。
//         読んでから書く、をしない）。
//       ・設定したメールの人が、もう所属していれば（member・admin・guest）、次に入ったときに owner になる
//         （生きている owner が居ないときだけ）。
//       ・**外された人・無効にされた人は、設定したメールでも、戻さない・上げない**（外した・無効にしたのは
//         管理者。設定で元に戻らないようにする。直すのは、管理者か、データベースを触れる人）。
//       ・設定を別のメールに変えても、前の owner は下げない。**前の owner が生きている間は、新しいメールの人は
//         owner にならない**（member のまま。上げるのは、設定の画面）。
//       ・owner が外された・無効にされた後は、設定したメールの人が次に入ると、owner になる（無効な owner を
//         「居る」と数えると、だれも組織の設定を変えられなくなる。締め出しが起きない側にしてある）。
//       ・設定した人が入るまでは、owner の居ない組織になる（メンバーは使える。組織の設定は、まだ誰も変えられない）。
//
// 元にしたもの: Glance の routes/auth.ts の findOrCreateUser と、db/repo.ts の createPersonalSpace・
// bootstrapSuperadminByEmail（MIT。NOTICE の 1.1）。メールでの人の突き合わせ、最初の管理者の合言葉、
// スペースの slug は持ってこなかった。

import { type SQL, and, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { LoginProvider } from '../types'
import { defaultSettingsSelect } from '../authz/org-settings'
import { batchAll } from '../lib/d1'
import { type BootstrapOwnerCheck, checkBootstrapOwnerEmail, isBootstrapOwner, normalizeEmail } from './bootstrap-owner'
import type { UserIdentity } from './repo'
import { type Org, type OrgMember, orgMembers, orgs, users } from './schema'

export { normalizeEmail }

/** 組織の分け方。 */
export type OrgMode = 'single' | 'personal'

/**
 * ログインの提供元から決まる分け方。Access（本体。セルフホスト）は `single`。それ以外（差し込み口から入る
 * クラウド版のログイン）は、いつも `personal`（slots.ts の決まり 3。差し込んだ側では選べない）。
 */
export function orgModeFor(loginProvider: LoginProvider): OrgMode {
  return loginProvider === 'access' ? 'single' : 'personal'
}

/** 確かめ終わった、ログインの中身。 */
export interface Identity {
  loginProvider: LoginProvider
  /** 出どころの中の ID（Access の `sub`、クラウド版のログインの利用者の ID）。 */
  externalId: string
  /**
   * **ログインの提供元が確かめたメール**（Access の JWT の `email`）。確かめていないメール（利用者が自分で
   * 言ってきたもの）は、渡さない。無ければ null（クラウド版のログインのトークンには無い）。
   * `single` では、このメールで owner を決める。
   */
  verifiedEmail: string | null
  name?: string | null
  avatarUrl?: string | null
}

interface CommonOptions {
  /** 今の時刻（ミリ秒）。テスト用。 */
  now?: number
  /** 新しく作る組織の名前。 */
  orgName?: string
  /** 書き込み止め（`WRITE_FREEZE`）の間は true。何も書かない（居る人は今の行のまま通し、居ない人は入れない）。 */
  writeFrozen?: boolean
}

export type EnsureUserOptions =
  /**
   * セルフホスト。`bootstrapOwnerEmail` には、設定の値（`env.BOOTSTRAP_OWNER_EMAIL`）を**そのまま**渡す
   * （無ければ undefined のまま）。確かめるのは、こちら。
   */
  | (CommonOptions & {
      orgMode: 'single'
      bootstrapOwnerEmail: string | null | undefined
      /**
       * メンバーの上限（TC-4。配置の設定 `LIMIT_MEMBERS`。無い・null は上限なし）。初めて入った人は、メンバーの数が
       * これに届いていれば、ゲスト（共有されたものだけ見える）で入る。最初の owner は、上限に関わらず owner。
       */
      memberMax?: number | null
    })
  /** クラウド版。 */
  | (CommonOptions & {
      orgMode: 'personal'
      /**
       * 申し込みの門（TK-7。auth/person.ts が、差し込んだ門があるときだけ渡す）。**まだ利用者の行が無い人のときだけ**、
       * 書く前に1回呼ぶ。`admit: false` なら、何も書かずに `not_admitted`。`unavailable` なら、何も書かずに
       * `admission_unavailable`。`limited` なら、何も書かずに `signup_limited`（登録が多すぎる。TU-6）。
       * 入れるときに `verifiedEmail` があれば、それを新しい行のメールにする。
       */
      admitNew?: () => Promise<AdmitNew>
    })

/** 申し込みの門の答え（`admitNew`）。 */
export type AdmitNew =
  | { admit: true; verifiedEmail: string | null }
  | { admit: false }
  | { limited: true }
  | { unavailable: true }

export interface EnsuredUser {
  user: UserIdentity
  /** その人の組織（`single` は配置の組織、`personal` は本人の組織）と、そこでの役割。 */
  org: {
    id: Org['id']
    kind: Org['kind']
    role: OrgMember['role']
    /** 外されているか。外された人は、入り直しても戻らない。 */
    removed: boolean
  }
  /** この呼び出しで、利用者の行ができたか（初めて入った）。 */
  created: boolean
  /** この呼び出しで、owner になったか（owner として入った、または、居た人が owner に上がった）。 */
  becameOwner: boolean
  /** メールを、ログインの提供元に最後に聞いた時刻（`users.email_checked_at`。TM-4。クラウド版だけが書く）。 */
  emailCheckedAt: number | null
}

export type EnsureUserResult =
  | ({ ok: true } & EnsuredUser)
  /**
   * セルフホストの owner の設定が使えない。**誰も入れていない**（何も読まず、何も書いていない）。
   * 呼ぶ側は、503 で断り、`reason`（と `detail`）を記録に出す（設定の値そのものは、出さない）。
   */
  | {
      ok: false
      reason: 'bootstrap_owner_not_configured'
      detail: Extract<BootstrapOwnerCheck, { ok: false }>['detail']
    }
  /**
   * 書き込み止め（`writeFrozen`）の間に、まだ居ない人（または組織・所属の行が無い人）が来た。**何も書いていない**。
   * 呼ぶ側は 503 と保守の本文で断る（SPEC v03 6.1）。
   */
  | { ok: false; reason: 'write_frozen' }
  /** 申し込みの門（`admitNew`）が、まだ居ない人を入れなかった。**何も書いていない**。呼ぶ側は 403 で断る。 */
  | { ok: false; reason: 'not_admitted' }
  /** 申し込みの門が、登録が多すぎるので今は入れなかった（TU-6）。**何も書いていない**。呼ぶ側は 429 で断る。 */
  | { ok: false; reason: 'signup_limited' }
  /** 申し込みの門が、確かめられなかった。**何も書いていない**。呼ぶ側は 503 で断る。 */
  | { ok: false; reason: 'admission_unavailable' }

const blankToNull = (value: string | null | undefined): string | null => {
  const text = (value ?? '').trim()
  return text === '' ? null : text
}

type Row = UserIdentity & {
  orgId: string | null
  orgKind: Org['kind'] | null
  orgRole: OrgMember['role'] | null
  removedAt: number | null
  /** その組織に、生きている owner が居るか（1／0）。 */
  ownerExists: number
  emailCheckedAt: number | null
}

/**
 * 「その組織に、生きている owner が居る」（外されておらず、無効にもされていない owner）。
 * `orgId` には、組織の ID を出す SQL を渡す。表の名前は、文字で書いてある（別名 om・ou。SELECT の中で、
 * Drizzle が表の名前を外しても、外側の表と混ざらないように）。
 */
const liveOwnerExists = (orgId: SQL) => sql`EXISTS (
    SELECT 1 FROM "org_members" om JOIN "users" ou ON ou."id" = om."user_id"
    WHERE om."org_id" = ${orgId} AND om."role" = 'owner' AND om."removed_at" IS NULL AND ou."is_active" = 1
  )`

/** 人と、その人の組織と所属を、1つの文で読む。 */
function readStatement(db: DrizzleD1Database, identity: Identity, orgMode: OrgMode) {
  const homeOrg = orgMode === 'single' ? eq(orgs.kind, 'instance') : eq(orgs.personalOwnerId, users.id)
  return db
    .select({
      id: users.id,
      loginProvider: users.loginProvider,
      externalId: users.externalId,
      email: users.email,
      name: users.name,
      avatarUrl: users.avatarUrl,
      isActive: users.isActive,
      emailCheckedAt: users.emailCheckedAt,
      // 列の名前を重ねない（batch の結果は、名前で返る）。
      orgId: sql<string | null>`${orgs.id}`.as('org_id'),
      orgKind: orgs.kind,
      orgRole: orgMembers.role,
      removedAt: orgMembers.removedAt,
      ownerExists: sql<number>`${liveOwnerExists(sql`"orgs"."id"`)}`.as('owner_exists'),
    })
    .from(users)
    .leftJoin(orgs, homeOrg)
    .leftJoin(orgMembers, and(eq(orgMembers.orgId, orgs.id), eq(orgMembers.userId, users.id)))
    .where(and(eq(users.loginProvider, identity.loginProvider), eq(users.externalId, identity.externalId)))
    .limit(1)
}

function toResult(row: Row, created: boolean, becameOwner: boolean): EnsureUserResult {
  if (row.orgId === null || row.orgKind === null || row.orgRole === null) {
    // 書いた直後に読んで、組織か所属が無い。起きないはず（起きたら、通さずに気づけるように例外にする）。
    throw new Error('ensureUser: the user has no organization after the write')
  }
  return {
    ok: true,
    user: {
      id: row.id,
      loginProvider: row.loginProvider,
      externalId: row.externalId,
      email: row.email,
      name: row.name,
      avatarUrl: row.avatarUrl,
      isActive: row.isActive,
    },
    org: { id: row.orgId, kind: row.orgKind, role: row.orgRole, removed: row.removedAt !== null },
    created,
    becameOwner,
    emailCheckedAt: row.emailCheckedAt ?? null,
  }
}

/**
 * 利用者と、その組織・所属があるようにして、返す。
 * いつもの呼び出し（もう居る人）は、読むだけの問い合わせ1回。初めての人、名前やメールが変わった人、owner に
 * 上がる人だけ、もう1回（書いて読み直す batch）。
 * **`ok` を確かめてから使う。** `ok: false` は「セルフホストの owner の設定が使えない」（誰も入れていない）。
 */
export async function ensureUser(
  db: DrizzleD1Database,
  identity: Identity,
  options: EnsureUserOptions,
): Promise<EnsureUserResult> {
  const externalId = identity.externalId
  if (typeof externalId !== 'string' || externalId.trim() === '') {
    throw new Error('ensureUser: the external id is empty')
  }
  const { orgMode } = options
  const memberMax = options.orgMode === 'single' ? (options.memberMax ?? null) : null

  // 0. セルフホスト: owner の設定が使えなければ、誰も入れない（データベースに触る前に断る）。
  let isOwner = false
  if (options.orgMode === 'single') {
    const configured = checkBootstrapOwnerEmail(options.bootstrapOwnerEmail)
    if (!configured.ok) return { ok: false, reason: 'bootstrap_owner_not_configured', detail: configured.detail }
    // 比べるのは、いま渡された、確かめ済みのメール（保存してあるメールでは決めない）。
    isOwner = isBootstrapOwner(identity.verifiedEmail, configured.email)
  }

  let email = normalizeEmail(identity.verifiedEmail)
  const name = blankToNull(identity.name)
  const avatarUrl = blankToNull(identity.avatarUrl)
  const now = options.now ?? Date.now()

  // 1. もう居て、変わりが無ければ、読むだけで終わる。
  const found = (await readStatement(db, identity, orgMode))[0] as Row | undefined
  const unchanged =
    found !== undefined &&
    (email === null || found.email === email) &&
    (name === null || found.name === name) &&
    (avatarUrl === null || found.avatarUrl === avatarUrl)
  // 設定した人が、owner でない役割で所属していて（外されていない・無効でない）、その組織に生きている owner が
  // 居なければ、owner に上げる。ここは「書く道に入るか」を決めるだけ。上げるかどうかは、下の上げる文が、
  // 同じ条件を自分の中に持って、もう1度決める（読んだ後に、ほかの人が owner になっていても、2人目にしない）。
  const canRise =
    found?.isActive === true && found.orgRole !== null && found.orgRole !== 'owner' && found.removedAt === null
  const toPromote = isOwner && canRise && Number(found?.ownerExists) !== 1
  if (found !== undefined && found.orgRole !== null && unchanged && !toPromote) return toResult(found, false, false)

  // 書き込み止めの間は書かない（SPEC v03 6.1）。居る人は、名前・メールの変更や owner への昇格を書かずに、
  // 今の行のまま通す（解除した後の次の要求で反映される）。居ない人は入れない。
  if (options.writeFrozen === true) {
    if (found !== undefined && found.orgRole !== null) return toResult(found, false, false)
    return { ok: false, reason: 'write_frozen' }
  }

  // 申し込みの門（TK-7）: まだ利用者の行が無い人だけ。入れないなら、何も書かない（利用者の行も組織も作らない）。
  if (found === undefined && options.orgMode === 'personal' && options.admitNew) {
    const answer = await options.admitNew()
    if ('unavailable' in answer) return { ok: false, reason: 'admission_unavailable' }
    if ('limited' in answer) return { ok: false, reason: 'signup_limited' }
    if (!answer.admit) return { ok: false, reason: 'not_admitted' }
    email = normalizeEmail(answer.verifiedEmail) ?? email
  }

  // 2. 無いものを足す。どの文も、ぶつかったら何もしない（同時に呼ばれたほうが先に入れた、というだけ）。
  //    D1 の batch は1つの取引なので、「人はできたが組織が無い」という途中の形は残らない。
  const newUserId = crypto.randomUUID()
  const newOrgId = crypto.randomUUID()
  const who = and(eq(users.loginProvider, identity.loginProvider), eq(users.externalId, externalId))
  // 組織の名前に、メールは入れない（個人の情報を、表の外の列に写さない）。
  const orgName = options.orgName ?? (orgMode === 'single' ? 'Workspace' : (name ?? 'Personal'))

  // 人。居れば、メール・名前・絵だけを新しくする（空の値では上書きしない）。`is_active` には触らない。
  // （`excluded` は、入れようとした行。`users` は、もうある行。）
  const upsertUser = db
    .insert(users)
    .values({
      id: newUserId,
      loginProvider: identity.loginProvider,
      externalId,
      email,
      name,
      avatarUrl,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [users.loginProvider, users.externalId],
      set: {
        email: sql`COALESCE(excluded.email, users.email)`,
        name: sql`COALESCE(excluded.name, users.name)`,
        avatarUrl: sql`COALESCE(excluded.avatar_url, users.avatar_url)`,
        updatedAt: sql`excluded.updated_at`,
      },
      setWhere: sql`COALESCE(excluded.email, users.email) IS NOT users.email
        OR COALESCE(excluded.name, users.name) IS NOT users.name
        OR COALESCE(excluded.avatar_url, users.avatar_url) IS NOT users.avatar_url`,
    })

  // 組織。`single` は配置に1つ（一意の索引 orgs_instance_unq）。`personal` は1人に1つ（orgs_personal_owner_unq）。
  // `personal` の持ち主は、いま居る人の行から引く（同時に呼ばれたほうが先に人を入れていれば、その人の ID になる）。
  const insertOrg =
    orgMode === 'single'
      ? db
          .insert(orgs)
          .values({ id: newOrgId, kind: 'instance', name: orgName, createdAt: now, updatedAt: now })
          .onConflictDoNothing()
      : db
          .insert(orgs)
          .select(
            db
              .select({
                id: sql<string>`${newOrgId}`.as('id'),
                kind: sql<'personal'>`'personal'`.as('kind'),
                name: sql<string>`${orgName}`.as('name'),
                personalOwnerId: users.id,
                externalSharingEnabled: sql<boolean>`1`.as('external_sharing_enabled'),
                // 管理者の設定（TC-3）。表の既定と同じ（全部オン、招くのは管理者だけ、制限なし）。
                ...defaultSettingsSelect(),
                // チームの組織だけの列（TK-1a。移行 0015）。人ごとの組織では空。
                createdBy: sql<null>`NULL`.as('created_by'),
                deletedAt: sql<null>`NULL`.as('deleted_at'),
                createdAt: sql<number>`${now}`.as('created_at'),
                updatedAt: sql<number>`${now}`.as('updated_at'),
              })
              .from(users)
              .where(who),
          )
          .onConflictDoNothing()

  // 所属。役割は、この文の中で決める:
  //   `single`   … 設定したメールの人（で、無効にされていない人）で、その組織に生きている owner がまだ居なければ
  //                owner。そうでなければ member。「居なければ」は、この文の中で見る（同時に2人が入っても、
  //                先の文が owner を作った後なので、後の文は member になる）。
  //   `personal` … 本人の組織なので owner。
  //   もう行がある人（外された人を含む）は、何も変えない。
  const homeOrg = orgMode === 'single' ? eq(orgs.kind, 'instance') : eq(orgs.personalOwnerId, users.id)
  const role =
    orgMode === 'single'
      ? sql<
          'owner' | 'member'
        >`CASE WHEN ${isOwner ? 1 : 0} = 1 AND ${users.isActive} = 1 AND NOT ${liveOwnerExists(sql`"orgs"."id"`)} THEN 'owner'
          WHEN ${memberMax === null ? 0 : 1} = 1 AND (SELECT COUNT(*) FROM "org_members" cm WHERE cm."org_id" = "orgs"."id"
            AND cm."removed_at" IS NULL AND cm."role" IN ('owner', 'admin', 'member')) >= ${memberMax ?? 0} THEN 'guest'
          ELSE 'member' END`
      : sql<'owner'>`'owner'`
  const insertMember = db
    .insert(orgMembers)
    .select(
      db
        .select({
          orgId: orgs.id,
          userId: users.id,
          role: role.as('role'),
          createdAt: sql<number>`${now}`.as('created_at'),
          removedAt: sql<null>`NULL`.as('removed_at'),
        })
        .from(users)
        .innerJoin(orgs, homeOrg)
        .where(who),
    )
    .onConflictDoNothing()

  // 設定したメールの人が、もう owner でない役割で所属していたら、owner に上げる（`single` だけ）。
  // 外された人（`removed_at`）と、無効にされた人（`is_active` = 0）は、上げない。
  // **その組織に、生きている owner が居るときも、上げない**（メールで owner になれるのは、最初の1人だけ）。
  // 設定した人でないとき・`personal` のときは、どの行にも当たらない条件にして、同じ形の batch のまま流す。
  const promoteOwner = db
    .update(orgMembers)
    .set({ role: 'owner' })
    .where(
      sql`${isOwner ? 1 : 0} = 1
        AND "org_members"."removed_at" IS NULL
        AND "org_members"."role" <> 'owner'
        AND "org_members"."org_id" IN (SELECT "id" FROM "orgs" WHERE "kind" = 'instance')
        AND NOT ${liveOwnerExists(sql`"org_members"."org_id"`)}
        AND "org_members"."user_id" IN (
          SELECT "id" FROM "users"
          WHERE "login_provider" = ${identity.loginProvider} AND "external_id" = ${externalId} AND "is_active" = 1
        )`,
    )

  const results = await batchAll(db, [
    upsertUser,
    insertOrg,
    insertMember,
    promoteOwner,
    readStatement(db, identity, orgMode),
  ])
  const row = (results[4] as Row[])[0]
  if (!row) throw new Error('ensureUser: the user is missing after the write')
  const becameOwner =
    orgMode === 'single' && row.orgRole === 'owner' && row.removedAt === null && found?.orgRole !== 'owner'
  return toResult(row, row.id === newUserId, becameOwner)
}
