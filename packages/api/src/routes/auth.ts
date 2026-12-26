import { apiError } from '@app/shared'
import { and, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { getUserById, listMemberships } from '../db/repo'
import { users } from '../db/schema'
import { InputError, isId, readJsonObject } from '../lib/artifact-input'
import { collectFacts } from '../authz'
import { agentFoldersFrom, agentFoldersStatement, placementIn } from '../lib/agent-folder'
import { projectsMode } from '../lib/projects'
import { cleanUserText } from '../mail/templates'
import { writeLimit } from '../lib/write-limit'
import type { AppEnv } from '../types'
import { chooseDefaultOrg, listMyOrgs, MAX_LISTED_ORGS } from '../db/my-orgs'
import { pagesAllowedIn } from './artifacts'
import { teamsOpen } from './orgs'

// app.ts のログインの門の後ろにだけ付く。組織から外された人の一覧には、その組織を出さない。
//
//   GET   /api/me               自分と所属と、画面の設定（`preferences`）
//   PATCH /api/me/preferences   画面の設定を変える（本文は変える項目だけ。人＝セッションだけ）
//   PUT   /api/me/current-org   今の組織（左上の切り替え。TK-1b）を覚える。本文 `{ orgId }`（人＝セッションだけ）
//   PUT   /api/me/name          表示名を決める（TV-2）。本文 `{ name }`（人＝セッションだけ）
//   GET   /api/me/agent-folder  エージェントの置き場（T6）を読む。`?orgId=`（人＝セッションだけ）
//   PUT   /api/me/agent-folder  エージェントの置き場を決める・外す。本文 `{ orgId, folderId | null }`（人＝セッションだけ）
//
// エージェントの置き場（SPEC_projects v12 の 5章、6章、7章、9.4。T6）:
// - 組織ごとに1つ（`users.preferences.agentFolderByOrg`）。エージェント（API キー・OAuth）は、作る道具で `folderId` を
//   言わなければ、ここに作る。置き場のプロジェクトへは、承認なしで入れられる（lib/agent-folder.ts）。
// - 決められるのは人だけ（403 `session_required`）。決めるフォルダは、自分がそこに項目を入れられるもの（`project.items.add`）。
//   見えない・無い・入れられないは、同じ 404。共有が止まっていれば 409 `project_paused`。切り替えが `off` なら 404。
// - 読む答えの `state`: `none`（決めていない）、`ok`、`paused`（止まっている間は直下に作る）、`lost`（使えなくなった。
//   直下に作る。画面が「置き場が直下に戻りました」と出す）。`lost` のときは、フォルダの ID を返さない。
//
// 表示名（TV-2。12/9 本番の通し試験のつまずき2）:
// - 名前は、ふつうはログインの提供元（Google など）から来る。メールのコードで登録した人・Access の人には無く、
//   その人が招くと、招待のメールの件名が「ほかの利用者が…」になる。メールの @ の前は使わない（本人の知らないうちに
//   アドレスの一部を相手に出すため）。代わりに、本人が画面で入れる。
// - 提供元が名前を渡す人は変えられない（要求のたびに提供元の名前で上書きされる。db/ensure-user.ts）。`GET /api/me` の
//   `nameEditable` が false、`PUT` は 409 `name_from_login`。
// - 1〜40 文字（招待のメールが件名に入れる長さ。mail/templates.ts の NAME_MAX）、1行。制御文字・書式の見えない文字と、
//   招待のメールが落とす形（リンク・メールアドレスに見える形。mail/templates.ts の cleanUserText）は断る（入れたのに
//   件名が「ほかの利用者」のまま、にしない。相手をだます文にもさせない）。
//
// 今の組織（TK-1b。SPEC v08 2f 章 F6 の 3・6）:
// - `GET /api/me` の `orgs` は、自分が owner・admin・member の組織（ゲスト・外された・消した組織は出さない）。
// - `currentOrgId` は、覚えた組織（users.preferences の `currentOrgId`）が今も `orgs` にあればそれ、無ければ既定の組織
//   （`db/my-orgs.ts` の `defaultOrgFor` と同じ決め方）。どれも無ければ null（ゲストとしてだけ居る人）。
// - 覚えた値は画面のためだけ。作る経路の既定（言わなかったとき）は、これを見ない（エージェントの作る先を、画面の
//   見えない状態で変えないため）。画面は、作るときに必ず `orgId` を送る。
// - `teams` は、チームの組織の経路（`/api/orgs`）が開いている配置か（クラウド版）。セルフホストは false。
//
// 画面の設定（段2a 波2の小さな直し。SPEC v05 5章「設定で名前を出せる」）:
// - 列は users.preferences（JSON のオブジェクト。移行は要らない）。権限の意味は持たせない。
// - 項目は `toolbarLabels`（道具の帯のボタンに名前の文字も出す。既定は false＝絵だけ）と、`listPreviews`（一覧のカードに中身の
//   下見を出す。TH-4。SPEC_thumbs_v01 4.3・6.3。既定は true＝出す。保存は false にしたときの false だけが効く）。
// - 知らない項目・形の違う値は断る（422）。書くのは送られた項目だけで、ほかの項目は残す（同じ文の中で json_set）。

/** 表示名の長さの上限（文字。mail/templates.ts の NAME_MAX と同じ）。 */
export const MAX_DISPLAY_NAME_CHARS = 40

/**
 * 表示名を読む（TV-2）。使えなければ null。
 * 招待のメールが件名に入れる決まり（mail/templates.ts の cleanUserText。NFKC、見えない字を空白に、空白を1つに）を
 * 通した結果を返す（保存した名前と件名の名前を同じにする。㍿ などが広がって 40 字を超えるなら断る）。
 * リンク・メールアドレスに見える形（`@`、`://`、`www.`、「字.字字」など）も断る（入れたのに「ほかの利用者」のまま、にしない）。
 */
export function parseDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.normalize('NFKC')
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(raw)) return null
  // 上限より1字多く切らせる: 切られた（「…」が付いた）・ちょうど1字多い、のどちらも上限を超える。
  const name = cleanUserText(raw, MAX_DISPLAY_NAME_CHARS + 1)
  if (name === null || [...name].length > MAX_DISPLAY_NAME_CHARS) return null
  return name
}

/** 画面の設定。知らない項目は返さない。 */
export interface Preferences {
  toolbarLabels: boolean
  listPreviews: boolean
}

const PREFERENCE_KEYS = ['toolbarLabels', 'listPreviews'] as const satisfies readonly (keyof Preferences)[]

/** 列の値（JSON のオブジェクトか null）を、既定を埋めた設定にする。形の違う値は既定にする。 */
export function readPreferences(raw: unknown): Preferences {
  const value = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return { toolbarLabels: value.toolbarLabels === true, listPreviews: value.listPreviews !== false }
}

const forbidden = (c: Context<AppEnv>) =>
  c.json(apiError('forbidden', 'This page requires a browser session.', 'Sign in from the app.'), 403)
const sessionRequired = (c: Context<AppEnv>) =>
  c.json(apiError('session_required', 'Only a person signed in to the app can do this.', 'Do it in the app.'), 403)
const notFoundHere = (c: Context<AppEnv>) => c.json(apiError('not_found', 'There is nothing at this address.'), 404)
const signedOut = (c: Context<AppEnv>) =>
  c.json(apiError('unauthorized', 'Sign in to continue.', 'Sign in, then try again.'), 401)

/**
 * 提供元のプロフィールに名前があるか（TV-2。auth/verified-email.ts の同期が `preferences.loginName` に書く）。
 * あれば、表示名は提供元が決める（同期で上書きされるので、画面からは変えさせない）。
 */
export function loginNameOf(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).loginName === true
  )
}

const nameFromLogin = (c: Context<AppEnv>) =>
  c.json(
    apiError(
      'name_from_login',
      'Your name comes from your sign-in account.',
      'Change it in the account you sign in with.',
    ),
    409,
  )

async function loadPreferences(
  c: Context<AppEnv>,
  userId: string,
): Promise<{ preferences: Preferences; rememberedOrgId: string | null; loginName: boolean }> {
  const [row] = await c
    .get('db')
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  const raw = row?.preferences ?? null
  return { preferences: readPreferences(raw), rememberedOrgId: rememberedOrgOf(raw), loginName: loginNameOf(raw) }
}

/** 覚えた今の組織（users.preferences の `currentOrgId`）。形が違えば null。 */
export function rememberedOrgOf(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const value = (raw as Record<string, unknown>).currentOrgId
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null
}

/** 画面に出す自分の組織（メンバー以上）。 */
export interface MyOrg {
  id: string
  name: string
  kind: 'instance' | 'personal' | 'team'
  role: 'owner' | 'admin' | 'member'
}

/** 覚えた組織が今も自分の組織なら、それ。無ければ既定の組織。 */
export function currentOrgOf(
  rows: readonly { id: string; kind: string; personalOwnerId: string | null }[],
  userId: string,
  remembered: string | null,
): string | null {
  if (remembered !== null && rows.some((r) => r.id === remembered)) return remembered
  return chooseDefaultOrg(rows, userId)
}

/**
 * 今の組織（画面が作るときに送る組織。TK-1b）で、ページを作れるか（TC-3・TP-4）。
 * 組織が決まらない（ゲストとしてだけ居る）・読めないときは true（断るのは作る経路）。
 */
async function pagesInOrg(db: DrizzleD1Database, orgId: string | null): Promise<boolean> {
  if (orgId === null) return true
  try {
    return await pagesAllowedIn(db, orgId)
  } catch {
    // 既定の組織が決まらない（org_required）・D1 が読めない: メニューは全部出す（断るのは作る経路）。この1つのために
    // ログインの確かめ（/me）を落とさない（TP-4 のレビュー2の任意）。
    return true
  }
}

export const auth = new Hono<AppEnv>()
  .get('/me', async (c) => {
    c.header('Cache-Control', 'no-store')
    const person = c.get('person')
    if (person.via !== 'session') return forbidden(c)
    const db = c.get('db')
    try {
      const user = await getUserById(db, person.userId)
      if (!user?.isActive) return signedOut(c)
      const [memberships, loaded, orgRows] = await Promise.all([
        listMemberships(db, user.id),
        loadPreferences(c, user.id),
        listMyOrgs(db, user.id, MAX_LISTED_ORGS),
      ])
      const currentOrgId = currentOrgOf(orgRows, user.id, loaded.rememberedOrgId)
      const pagesEnabled = await pagesInOrg(db, currentOrgId)
      const orgs: MyOrg[] = orgRows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        role: row.role as MyOrg['role'],
      }))
      return c.json({
        user: {
          id: user.id,
          loginProvider: person.loginProvider,
          email: user.email,
          name: user.name,
          avatarUrl: user.avatarUrl,
          // 表示名を画面から決められるか（TV-2）。提供元が名前を渡す人（印か、同期で分かった名前）は false。
          nameEditable: person.nameFromLogin !== true && !loaded.loginName,
        },
        memberships,
        preferences: loaded.preferences,
        // 今の組織（TK-1b）。画面の左上の切り替えと、一覧・作る・設定に送る組織。
        orgs,
        currentOrgId,
        teams: teamsOpen(c.env, person),
        // 今の組織で、ページを作れるか（TC-3 の設定。TP-4 の作るメニューが読む）。
        pagesEnabled,
      })
    } catch {
      console.warn('login check unavailable:', 'profile_lookup_failed')
      return c.json(apiError('database_unavailable', 'We could not load your profile.', 'Try again in a moment.'), 503)
    }
  })
  .patch('/me/preferences', writeLimit, async (c) => {
    c.header('Cache-Control', 'no-store')
    const person = c.get('person')
    // 画面の設定は人のもの。API キー・OAuth のエージェントには変えさせない。
    if (person.via !== 'session') return forbidden(c)
    let body: Record<string, unknown>
    try {
      body = await readJsonObject(c)
    } catch (err) {
      if (err instanceof InputError) return c.json(err.body, err.status)
      throw err
    }
    const keys = Object.keys(body)
    const unknown = keys.filter((key) => !(PREFERENCE_KEYS as readonly string[]).includes(key))
    if (keys.length === 0 || unknown.length > 0) {
      return c.json(
        apiError(
          'invalid_setting',
          unknown.length > 0 ? `Unknown setting: ${unknown.slice(0, 5).join(', ')}.` : 'No setting was sent.',
          'Send { "toolbarLabels": true } or { "listPreviews": false }.',
        ),
        422,
      )
    }
    const bad = keys.find((key) => typeof body[key] !== 'boolean')
    if (bad !== undefined) {
      return c.json(
        apiError('invalid_setting', `${bad} must be true or false.`, `Send { "${bad}": true } or false.`),
        422,
      )
    }
    // 送られた項目だけを、決まった名前の道で重ねる（道の名前はこちらの一覧から。値は true か false だけ）。
    const sets = sql.join(
      keys.map((key) => sql`${`$.${key}`}, json(${body[key] ? 'true' : 'false'})`),
      sql`, `,
    )
    // 読んでから書く、をしない: 今の値に、送られた項目だけを重ねる（ほかの項目は残す）。無効の人には書かない。
    const [row] = await c
      .get('db')
      .update(users)
      .set({
        preferences: sql`json_set(coalesce(${users.preferences}, '{}'), ${sets})`,
        updatedAt: Date.now(),
      })
      .where(and(eq(users.id, person.userId), eq(users.isActive, true)))
      .returning({ preferences: users.preferences })
    if (!row) return signedOut(c)
    return c.json({ preferences: readPreferences(row.preferences) })
  })
  .put('/me/name', writeLimit, async (c) => {
    c.header('Cache-Control', 'no-store')
    const person = c.get('person')
    // 名前は人のもの。API キー・OAuth のエージェントには変えさせない。
    if (person.via !== 'session') return forbidden(c)
    if (person.nameFromLogin === true) return nameFromLogin(c)
    let body: Record<string, unknown>
    try {
      body = await readJsonObject(c)
    } catch (err) {
      if (err instanceof InputError) return c.json(err.body, err.status)
      throw err
    }
    const extra = Object.keys(body).filter((key) => key !== 'name')
    const name = parseDisplayName(body.name)
    if (extra.length > 0 || name === null) {
      return c.json(
        apiError(
          'invalid_name',
          `The name must be 1 to ${MAX_DISPLAY_NAME_CHARS} characters, on one line, and must not look like a link.`,
          'Send { "name": "<your name>" }.',
        ),
        422,
      )
    }
    const db = c.get('db')
    // 提供元に名前がある人（同期が書く `loginName`）には書かない。読んでから書く、をせず同じ書き込みの条件で見る。
    const [row] = await db
      .update(users)
      .set({ name, updatedAt: Date.now() })
      .where(
        and(
          eq(users.id, person.userId),
          eq(users.isActive, true),
          sql`coalesce(json_extract(${users.preferences}, '$.loginName'), 0) != 1`,
        ),
      )
      .returning({ name: users.name })
    if (row) return c.json({ name: row.name })
    const [user] = await db
      .select({ isActive: users.isActive, preferences: users.preferences })
      .from(users)
      .where(eq(users.id, person.userId))
      .limit(1)
    if (user?.isActive && loginNameOf(user.preferences)) return nameFromLogin(c)
    return signedOut(c)
  })
  .put('/me/current-org', writeLimit, async (c) => {
    c.header('Cache-Control', 'no-store')
    const person = c.get('person')
    // 画面の切り替えは人のもの。エージェントには変えさせない。
    if (person.via !== 'session') return forbidden(c)
    let body: Record<string, unknown>
    try {
      body = await readJsonObject(c)
    } catch (err) {
      if (err instanceof InputError) return c.json(err.body, err.status)
      throw err
    }
    const extra = Object.keys(body).filter((key) => key !== 'orgId')
    const orgId = body.orgId
    if (extra.length > 0 || typeof orgId !== 'string' || orgId.length === 0 || orgId.length > 128) {
      return c.json(
        apiError(
          'invalid_org',
          'Send the organization to switch to.',
          'Send { "orgId": "<an organization you belong to>" }.',
        ),
        422,
      )
    }
    // 書く文の中で、今もメンバー以上で、消していない組織かを確かめる（読んでから書く、をしない）。
    const [row] = await c
      .get('db')
      .update(users)
      .set({
        preferences: sql`json_set(coalesce(${users.preferences}, '{}'), '$.currentOrgId', ${orgId})`,
        updatedAt: Date.now(),
      })
      .where(
        and(
          eq(users.id, person.userId),
          eq(users.isActive, true),
          sql`EXISTS (
            SELECT 1 FROM "org_members" cm JOIN "orgs" co ON co."id" = cm."org_id"
            WHERE cm."org_id" = ${orgId} AND cm."user_id" = ${person.userId} AND cm."removed_at" IS NULL
              AND cm."role" IN ('member', 'admin', 'owner') AND co."deleted_at" IS NULL
          )`,
        ),
      )
      .returning({ id: users.id })
    if (!row) {
      // 無効の人と、自分の組織でない組織を分けない（組織があるかを漏らさない）。無効の人は、次の要求で門が断る。
      return c.json(
        apiError('invalid_org', 'You cannot switch to that organization.', 'Choose one of your organizations.'),
        422,
      )
    }
    return c.json({ currentOrgId: orgId })
  })
  .get('/me/agent-folder', async (c) => {
    c.header('Cache-Control', 'no-store')
    const person = c.get('person')
    if (person.via !== 'session') return sessionRequired(c)
    if (projectsMode(c.env) !== 'on') return notFoundHere(c)
    const orgId = c.req.query('orgId')
    if (!isId(orgId)) return notFoundHere(c)
    const db = c.get('db')
    const stored = agentFoldersFrom(await agentFoldersStatement(db, person.userId))[orgId] ?? null
    if (stored === null) return c.json({ orgId, folderId: null, state: 'none' })
    const { facts } = await collectFacts(db, { principals: [person], folderIds: [stored] })
    const placement = placementIn(facts, person, orgId, stored, Date.now())
    if (placement.kind === 'none') return c.json({ orgId, folderId: null, state: 'lost' })
    return c.json({ orgId, folderId: stored, state: placement.kind })
  })
  .put('/me/agent-folder', writeLimit, async (c) => {
    c.header('Cache-Control', 'no-store')
    const person = c.get('person')
    // 置き場は人が決める。エージェントには変えさせない（承認なしで入れられる場所を、自分で広げさせない）。
    if (person.via !== 'session') return sessionRequired(c)
    if (projectsMode(c.env) !== 'on') return notFoundHere(c)
    let body: Record<string, unknown>
    try {
      body = await readJsonObject(c)
    } catch (err) {
      if (err instanceof InputError) return c.json(err.body, err.status)
      throw err
    }
    const extra = Object.keys(body).filter((key) => key !== 'orgId' && key !== 'folderId')
    const { orgId, folderId } = body
    if (extra.length > 0 || !isId(orgId) || !(folderId === null || isId(folderId))) {
      return c.json(
        apiError(
          'invalid',
          'Send the organization and the folder.',
          'Send { "orgId": "<organization>", "folderId": "<folder>" or null }.',
        ),
        422,
      )
    }
    const db = c.get('db')
    if (folderId !== null) {
      const { facts } = await collectFacts(db, { principals: [person], folderIds: [folderId] })
      const placement = placementIn(facts, person, orgId, folderId, Date.now())
      if (placement.kind === 'paused') {
        return c.json(
          apiError(
            'project_paused',
            'Sharing of this project is paused.',
            'Choose another folder, or ask a project manager to resume sharing.',
          ),
          409,
        )
      }
      if (placement.kind !== 'ok') return notFoundHere(c)
    }
    // 組織の ID は、ID の形（英数字と `_`・`-`）だけなので、JSON の道に入れてよい。
    const path = `$.agentFolderByOrg."${orgId}"`
    const current = sql`coalesce(${users.preferences}, '{}')`
    const value =
      folderId === null
        ? sql`json_remove(${current}, ${path})`
        : sql`json_set(json_set(${current}, '$.agentFolderByOrg', json(CASE
            WHEN json_type(${current}, '$.agentFolderByOrg') = 'object' THEN json_extract(${current}, '$.agentFolderByOrg')
            ELSE '{}' END)), ${path}, ${folderId})`
    // 書く文の中で、今もメンバー以上で、消していない組織かを確かめる。
    const [row] = await db
      .update(users)
      .set({ preferences: value, updatedAt: Date.now() })
      .where(
        and(
          eq(users.id, person.userId),
          eq(users.isActive, true),
          sql`EXISTS (
            SELECT 1 FROM "org_members" cm JOIN "orgs" co ON co."id" = cm."org_id"
            WHERE cm."org_id" = ${orgId} AND cm."user_id" = ${person.userId} AND cm."removed_at" IS NULL
              AND cm."role" IN ('member', 'admin', 'owner') AND co."deleted_at" IS NULL
          )`,
        ),
      )
      .returning({ id: users.id })
    if (!row) return notFoundHere(c)
    return c.json({ orgId, folderId, state: folderId === null ? 'none' : 'ok' })
  })
