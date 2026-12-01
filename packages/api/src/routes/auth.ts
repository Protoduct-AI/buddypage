import { apiError } from '@app/shared'
import { and, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { getUserById, listMemberships } from '../db/repo'
import { users } from '../db/schema'
import { InputError, readJsonObject } from '../lib/artifact-input'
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
// - 今の項目は `toolbarLabels`（道具の帯のボタンに名前の文字も出す。既定は false＝絵だけ）だけ。
// - 知らない項目・形の違う値は断る（422）。書くのは送られた項目だけで、ほかの項目は残す（同じ文の中で json_set）。

/** 画面の設定。知らない項目は返さない。 */
export interface Preferences {
  toolbarLabels: boolean
}

const PREFERENCE_KEYS = ['toolbarLabels'] as const satisfies readonly (keyof Preferences)[]

/** 列の値（JSON のオブジェクトか null）を、既定を埋めた設定にする。形の違う値は既定にする。 */
export function readPreferences(raw: unknown): Preferences {
  const value = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return { toolbarLabels: value.toolbarLabels === true }
}

const forbidden = (c: Context<AppEnv>) =>
  c.json(apiError('forbidden', 'This page requires a browser session.', 'Sign in from the app.'), 403)
const signedOut = (c: Context<AppEnv>) =>
  c.json(apiError('unauthorized', 'Sign in to continue.', 'Sign in, then try again.'), 401)

async function loadPreferences(
  c: Context<AppEnv>,
  userId: string,
): Promise<{ preferences: Preferences; rememberedOrgId: string | null }> {
  const [row] = await c
    .get('db')
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  const raw = row?.preferences ?? null
  return { preferences: readPreferences(raw), rememberedOrgId: rememberedOrgOf(raw) }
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
          'Send { "toolbarLabels": true } or false.',
        ),
        422,
      )
    }
    if (typeof body.toolbarLabels !== 'boolean') {
      return c.json(
        apiError('invalid_setting', 'toolbarLabels must be true or false.', 'Send { "toolbarLabels": true } or false.'),
        422,
      )
    }
    const value = body.toolbarLabels ? 'true' : 'false'
    // 読んでから書く、をしない: 今の値に、送られた項目だけを重ねる（ほかの項目は残す）。無効の人には書かない。
    const [row] = await c
      .get('db')
      .update(users)
      .set({
        preferences: sql`json_set(coalesce(${users.preferences}, '{}'), '$.toolbarLabels', json(${value}))`,
        updatedAt: Date.now(),
      })
      .where(and(eq(users.id, person.userId), eq(users.isActive, true)))
      .returning({ preferences: users.preferences })
    if (!row) return signedOut(c)
    return c.json({ preferences: readPreferences(row.preferences) })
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
