// フォルダの API（T1-5a。SPEC 6.3、5.2 の `folders`）。フォルダは、組織のもの（メンバーが読み書きする）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/folders?orgId=   その組織のフォルダの全部（平らな並び。親は `parentId`）
//   POST   /api/folders          作る
//   PATCH  /api/folders/:id      名前を変える・親を変える
//   DELETE /api/folders/:id      消す（中の文書・ボードは、いちばん上に戻る。子のフォルダがあれば消せない）
//
// 決まり:
// - 権限は、authz の組織に対する操作（読むのは `folder.read`、変えるのは `folder.manage`。メンバーから）。
// - **ゲストには、フォルダが見えない**（SPEC 9.1）。ID を名指しした経路では、ゲストと、メンバーでない人には、
//   無いフォルダと同じ答え（404）を返す（403 を返すと、その ID のフォルダがあることが漏れる）。
// - 親の輪（自分の子孫を親にする）は、検めで断り、変更の文の中でも、もう1度確かめる（同時に2つの
//   移動が来ても、輪ができないように）。
// - フォルダを消すと、中の文書・ボードはいちばん上に戻る。そのとき、`meta_rev` を進める
//   （「フォルダを変えるたびに進む」。SPEC 5.3）。外部キーの SET NULL に任せず、同じ取引で書く。
// - 監査の記録には、名前を入れない（lib/audit.ts）。

import { API_STATUS, apiError } from '@app/shared'
import { and, count, eq, isNull, sql } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { authorizeOrg, collectFacts, decideAccount, decideOrg } from '../authz'
import { actorOf } from '../db/actor'
import { liveMemberSql } from '../db/members'
import { artifacts, folders as folderTable } from '../db/schema'
import {
  InputError,
  isId,
  notFound,
  onlyFields,
  parseFolderName,
  parseIdField,
  parseNullableIdField,
  readJsonObject,
} from '../lib/artifact-input'
import { auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import { idempotent } from '../lib/idempotency'
import { writeLimit } from '../lib/write-limit'
import type { AppEnv } from '../types'
import { defaultOrgId, guarded, refuse } from './artifacts'

/** 1つの組織のフォルダの数の上限（案）。 */
export const FOLDERS_MAX_PER_ORG = 1000
/** フォルダの深さの上限（いちばん上が 1。案）。 */
export const FOLDER_MAX_DEPTH = 8

type Ctx = Context<AppEnv>
const iso = (ms: number): string => new Date(ms).toISOString()

interface FolderRow {
  id: string
  orgId: string
  name: string
  parentId: string | null
  createdAt: number
  updatedAt: number
}

const view = (row: FolderRow) => ({
  id: row.id,
  orgId: row.orgId,
  name: row.name,
  parentId: row.parentId,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
})

const FOLDER_COLUMNS = {
  id: folderTable.id,
  orgId: folderTable.orgId,
  name: folderTable.name,
  parentId: folderTable.parentId,
  createdAt: folderTable.createdAt,
  updatedAt: folderTable.updatedAt,
}

const parentNotFound = () =>
  new InputError(
    'folder_not_found',
    'That parent folder does not exist in this organization.',
    'Choose a folder from the list.',
  )
const tooDeep = () =>
  new InputError('folder_too_deep', 'Folders cannot be nested this deep.', `Use at most ${FOLDER_MAX_DEPTH} levels.`)
const cycle = () =>
  new InputError(
    'folder_cycle',
    'A folder cannot be moved into itself or into one of its own folders.',
    'Choose another parent.',
  )

/** `id` から、親をたどった並び（自分を含む）。輪があっても、止まる。 */
function ancestors(byId: Map<string, { parentId: string | null }>, id: string): string[] {
  const path: string[] = []
  const seen = new Set<string>()
  for (let at: string | null = id; at !== null && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
    seen.add(at)
    path.push(at)
  }
  return path
}

/** そのフォルダの下の、いちばん深い所までの段の数（自分を 1 と数える）。 */
function heightOf(children: Map<string, string[]>, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0
  seen.add(id)
  return 1 + Math.max(0, ...(children.get(id) ?? []).map((child) => heightOf(children, child, seen)))
}

const folderConflict = (c: Ctx) =>
  c.json(
    apiError(
      'folder_conflict',
      'The folders changed while this was being saved.',
      'Read the folders again, then retry.',
    ),
    API_STATUS.conflict,
  )

/** Bound both recursive walks. An invalid cycle or a missing root cannot pass. */
function parentFits(orgId: string, parentId: string, folderId: string | null) {
  return sql`(
    WITH RECURSIVE
      up(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM folders WHERE id = ${parentId} AND org_id = ${orgId}
        UNION ALL
        SELECT f.id, f.parent_id, up.depth + 1 FROM folders f JOIN up ON f.id = up.parent_id
        WHERE f.org_id = ${orgId} AND up.depth < ${FOLDER_MAX_DEPTH}
      ),
      down(id, depth) AS (
        SELECT ${folderId}, 1
        UNION ALL
        SELECT f.id, down.depth + 1 FROM folders f JOIN down ON f.parent_id = down.id
        WHERE f.org_id = ${orgId} AND down.depth < ${FOLDER_MAX_DEPTH}
      )
    SELECT EXISTS (SELECT 1 FROM up WHERE parent_id IS NULL)
      AND NOT EXISTS (SELECT 1 FROM up WHERE id = ${folderId})
      AND (SELECT MAX(depth) FROM up) + (SELECT MAX(depth) FROM down) <= ${FOLDER_MAX_DEPTH}
  )`
}

/**
 * ID を名指しした経路の入口: 「誰か」が生きているか → フォルダがあるか → その組織に対して、してよいか。
 * ゲストと、メンバーでない人には、無いフォルダと同じ答え。
 */
async function openFolder(c: Ctx, id: string, now: number): Promise<{ folder: FolderRow } | { response: Response }> {
  const db = c.get('db')
  const person = c.get('person')
  const first = await collectFacts(
    db,
    { principals: [person] },
    db.select(FOLDER_COLUMNS).from(folderTable).where(eq(folderTable.id, id)).limit(1),
  )
  const who = decideAccount(first.facts, person, 'account.read', now)
  if (!who.ok) return { response: refuse(c, who) }
  const folder = first.extras[0][0]
  if (!folder) return { response: notFound(c) }
  const decision = await authorizeOrg(db, person, folder.orgId, 'folder.manage', now)
  if (!decision.ok) {
    const member = decision.orgRole !== null && decision.orgRole !== 'guest'
    return { response: member ? refuse(c, decision) : notFound(c) }
  }
  return { folder }
}

const folderRoutes = new Hono<AppEnv>()

// ---------------------------------------------------------------------------------------------
// 一覧
// ---------------------------------------------------------------------------------------------
folderRoutes.get(
  '/folders',
  guarded(async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const requested = c.req.query('orgId')
    const orgId = requested === undefined ? await defaultOrgId(c, person) : parseIdField(requested, 'orgId')
    // 判定と一覧を、同じ1回で読む。判定が通るまで、一覧は外に出さない。
    const { facts, extras } = await collectFacts(
      db,
      { principals: [person], orgIds: [orgId] },
      db
        .select(FOLDER_COLUMNS)
        .from(folderTable)
        .where(eq(folderTable.orgId, orgId))
        .orderBy(folderTable.name, folderTable.id)
        .limit(FOLDERS_MAX_PER_ORG),
    )
    const decision = decideOrg(facts, person, orgId, 'folder.read', Date.now())
    if (!decision.ok) return refuse(c, decision)
    return c.json({ orgId, items: extras[0].map(view) })
  }),
)

// ---------------------------------------------------------------------------------------------
// 作る
// ---------------------------------------------------------------------------------------------
folderRoutes.post(
  '/folders',
  writeLimit,
  guarded(async (c) => {
    const body = await readJsonObject(c)
    onlyFields(body, ['orgId', 'name', 'parentId'])
    const name = parseFolderName(body.name)
    const requestedOrgId = body.orgId === undefined ? null : parseIdField(body.orgId, 'orgId')
    const parentId = parseNullableIdField(body.parentId, 'parentId') ?? null

    return idempotent(c, { operation: 'POST /api/folders', payload: body }, async (idem) => {
      const db = c.get('db')
      const person = c.get('person')
      const now = Date.now()
      const orgId = requestedOrgId ?? (await defaultOrgId(c, person))
      const { facts, extras } = await collectFacts(
        db,
        { principals: [person], orgIds: [orgId] },
        db
          .select({ id: folderTable.id, parentId: folderTable.parentId })
          .from(folderTable)
          .where(eq(folderTable.orgId, orgId))
          .limit(FOLDERS_MAX_PER_ORG + 1),
      )
      const decision = decideOrg(facts, person, orgId, 'folder.manage', now)
      if (!decision.ok) return refuse(c, decision)
      const all = extras[0]
      if (all.length >= FOLDERS_MAX_PER_ORG) {
        throw new InputError(
          'too_many_folders',
          'This organization has too many folders.',
          'Delete folders you no longer need.',
        )
      }
      const byId = new Map(all.map((f) => [f.id, f]))
      if (parentId !== null) {
        if (!byId.has(parentId)) throw parentNotFound()
        if (ancestors(byId, parentId).length + 1 > FOLDER_MAX_DEPTH) throw tooDeep()
      }
      const id = crypto.randomUUID()
      const row: FolderRow = { id, orgId, name, parentId, createdAt: now, updatedAt: now }
      const answer = view(row)
      const writesAllowed = and(
        liveMemberSql(orgId, person.userId),
        sql`(SELECT COUNT(*) FROM folders WHERE org_id = ${orgId}) < ${FOLDERS_MAX_PER_ORG}`,
        parentId === null ? undefined : parentFits(orgId, parentId, null),
      )
      const guard = idem.guard()
      const result = await batchAll(db, [
        ...guard,
        db
          .insert(folderTable)
          .select(sql`
          SELECT ${id}, ${orgId}, ${name}, ${parentId}, ${person.userId}, ${now}, ${now} WHERE ${writesAllowed}
        `)
          .returning({ id: folderTable.id }),
        auditWhenStatement(
          db,
          {
            orgId,
            actor: actorOf(person),
            action: 'folder.create',
            targetType: 'folder',
            targetId: id,
            detail: { parentId },
            now,
          },
          folderTable,
          eq(folderTable.id, id),
        ),
        ...idem.commit(201, answer, { orgId, action: 'folder.manage' }, true),
      ])
      if ((result[guard.length] as { id: string }[]).length === 0) {
        const allowed = await authorizeOrg(db, person, orgId, 'folder.manage', Date.now())
        if (!allowed.ok) return refuse(c, allowed)
        return folderConflict(c)
      }
      return c.json(answer, 201)
    })
  }),
)

// ---------------------------------------------------------------------------------------------
// 名前を変える・親を変える
// ---------------------------------------------------------------------------------------------
folderRoutes.patch(
  '/folders/:id',
  writeLimit,
  guarded(async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const body = await readJsonObject(c)
    onlyFields(body, ['name', 'parentId'])
    const name = body.name === undefined ? undefined : parseFolderName(body.name)
    const parentId = parseNullableIdField(body.parentId, 'parentId')
    if (name === undefined && parentId === undefined) {
      throw new InputError('nothing_to_change', 'There is nothing to change.', 'Send "name", "parentId", or both.')
    }

    return idempotent(c, { operation: `PATCH /api/folders/${id}`, payload: body }, async (idem) => {
      const db = c.get('db')
      const person = c.get('person')
      const now = Date.now()
      const opened = await openFolder(c, id, now)
      if ('response' in opened) return opened.response
      const folder = opened.folder
      const reparent = parentId !== undefined && parentId !== folder.parentId

      if (reparent && parentId !== null) {
        // 親は、同じ組織のフォルダ。無いものと、ほかの組織のものは、同じ答え。
        const all = await db
          .select({ id: folderTable.id, parentId: folderTable.parentId })
          .from(folderTable)
          .where(eq(folderTable.orgId, folder.orgId))
          .limit(FOLDERS_MAX_PER_ORG + 1)
        const byId = new Map(all.map((f) => [f.id, f]))
        if (!byId.has(parentId)) throw parentNotFound()
        const up = ancestors(byId, parentId)
        if (up.includes(id)) throw cycle()
        const children = new Map<string, string[]>()
        for (const f of all) {
          if (f.parentId !== null) children.set(f.parentId, [...(children.get(f.parentId) ?? []), f.id])
        }
        if (up.length + heightOf(children, id) > FOLDER_MAX_DEPTH) throw tooDeep()
      }

      const nextName = name ?? folder.name
      const nextParent = reparent ? parentId : folder.parentId
      // 変更の文の中でも、もう1度確かめる: 親が同じ組織に今もあり、親をたどっても自分に戻らない。
      // （検めの後で、別の要求が先に動かしていても、輪はできない。）
      const safeParent = reparent && typeof parentId === 'string' ? parentFits(folder.orgId, parentId, id) : undefined
      const still = and(
        eq(folderTable.id, id),
        eq(folderTable.orgId, folder.orgId),
        eq(folderTable.name, folder.name),
        liveMemberSql(folder.orgId, person.userId),
        folder.parentId === null ? isNull(folderTable.parentId) : eq(folderTable.parentId, folder.parentId),
        safeParent,
      )
      const answer = view({ ...folder, name: nextName, parentId: nextParent, updatedAt: now })
      const guard = idem.guard()
      const result = await batchAll(db, [
        ...guard,
        auditWhenStatement(
          db,
          {
            orgId: folder.orgId,
            actor: actorOf(person),
            action: 'folder.update',
            targetType: 'folder',
            targetId: id,
            detail: { renamed: nextName !== folder.name, parentId: nextParent },
            now,
          },
          folderTable,
          still,
        ),
        db
          .update(folderTable)
          .set({ name: nextName, parentId: nextParent, updatedAt: now })
          .where(still)
          .returning({ id: folderTable.id }),
        ...idem.commit(200, answer, { orgId: folder.orgId, action: 'folder.manage' }, true),
      ])
      const updated = result[guard.length + 1] as { id: string }[]
      if (updated.length === 0) {
        // 検めの後で、消された・親が消された・輪になる形に変わった。
        const current = await openFolder(c, id, Date.now())
        return 'response' in current ? current.response : folderConflict(c)
      }
      return c.json(answer)
    })
  }),
)

// ---------------------------------------------------------------------------------------------
// 消す
// ---------------------------------------------------------------------------------------------
folderRoutes.delete(
  '/folders/:id',
  writeLimit,
  guarded(async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    return idempotent(c, { operation: `DELETE /api/folders/${id}`, payload: null }, async (idem) => {
      const db = c.get('db')
      const person = c.get('person')
      const now = Date.now()
      const opened = await openFolder(c, id, now)
      if ('response' in opened) return opened.response
      const folder = opened.folder
      const hasChildren = sql`EXISTS (SELECT 1 FROM "folders" child WHERE child."parent_id" = ${id})`
      const empty = and(eq(folderTable.id, id), liveMemberSql(folder.orgId, person.userId), sql`NOT ${hasChildren}`)
      const answer = { id, deleted: true }
      const guard = idem.guard()
      const results = await batchAll(db, [
        ...guard,
        auditWhenStatement(
          db,
          {
            orgId: folder.orgId,
            actor: actorOf(person),
            action: 'folder.delete',
            targetType: 'folder',
            targetId: id,
            now,
          },
          folderTable,
          empty,
        ),
        // 中の文書・ボードを、いちばん上に戻す（番号を進める）。子のフォルダがあるときは、動かさない。
        db
          .update(artifacts)
          .set({ folderId: null, metaRev: sql`${artifacts.metaRev} + 1` })
          .where(and(eq(artifacts.folderId, id), sql`EXISTS (SELECT 1 FROM "folders" WHERE ${empty})`)),
        db.delete(folderTable).where(empty).returning({ id: folderTable.id }),
        ...idem.commit(200, answer, { orgId: folder.orgId, action: 'folder.manage' }, true),
      ])
      const deleted = results[guard.length + 2] as { id: string }[]
      if (deleted.length === 0) {
        const current = await openFolder(c, id, Date.now())
        if ('response' in current) return current.response
        const [children] = await db.select({ n: count() }).from(folderTable).where(eq(folderTable.parentId, id))
        if ((children?.n ?? 0) > 0) {
          return c.json(
            apiError(
              'folder_not_empty',
              'This folder still contains folders.',
              'Move or delete the folders inside it first.',
            ),
            API_STATUS.conflict,
          )
        }
        return notFound(c) // 判定の後で、もう消されていた
      }
      return c.json(answer)
    })
  }),
)

// 表の `folders`（db/schema.ts）と名前が重なるので、中では別の名前で持ち、外へは `folders` として出す。
export { folderRoutes as folders }
