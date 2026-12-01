// API キーの経路（T1-8a3。SPEC 6.3、7.3、9.1）。app.ts が `/api` の下に付ける。
//
//   GET    /api/api-keys        自分のキーの一覧（元の値もハッシュも返さない）
//   POST   /api/api-keys        キーを作る（元の値は、この応答に1回だけ出る）
//   DELETE /api/api-keys/:id    キーを取り消す（行は消さず、取り消した時刻を入れる）
//
// 元にしたもの: Glance の packages/api/src/routes/api-keys.ts（MIT。NOTICE の 1.1）。
//
// 決まり:
// - ログインは app.ts の門が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - **3つとも、人（セッション）だけ。** 判定は、権限の関数（authz の `authorizeAccount`、操作は
//   `api_key.manage`）の答えに従う。API キーや OAuth（エージェント）からは、作れない・取り消せない・一覧も
//   見られない（403 `session_required`）。漏れたキーで、取り消しの後も残る別のキーを作らせないため。
//   **判定は、ID を見るより前。** キーで来た要求には、どの ID があるかも分からない。
// - **自分のキーだけ。** 問い合わせは、いつも `user_id = 自分` で絞る。ほかの人のキーは、無いものと同じ 404。
// - **期限は必須**で、決まった日数（`KEY_DURATIONS`）からだけ選ぶ。期限の時刻は、サーバーが計算する
//   （本文の `expiresAt` は読まない）。
// - **範囲**は、API キーが持てる言葉（読む／書く／共有／削除）だけ。省いたら、読むと書く。
//   知らない言葉や `offline_access` が1つでもあれば、作らない（422）。
// - **元の値は、D1 にも、監査の記録にも、記録（console）にも置かない。** 置くのは、ハッシュと、秘密でない頭の部分だけ。
// - 冪等性のキー（SPEC 6.1）は、ここでは受けない: 同じ応答をもう1度返すには、元の値を保存しておく必要があるため。
// - 監査の記録（`audit_log`）は、キーの行と同じ1回のまとめ（batch＝1つの取引）で入れる。「だれがしたか」は
//   db/actor.ts の4列。書き込みの部品（lib/audit.ts）は T1-5a が別に作っているので、ここでは自分で書いている
//   （あとで寄せる）。

import {
  API_KEY_SCOPES,
  API_STATUS,
  type ApiKeyScope,
  DEFAULT_API_KEY_SCOPES,
  apiError,
  isApiKeyScope,
} from '@app/shared'
import { type SQL, and, desc, eq, getTableColumns, sql } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { type AccessDecision, authorizeAccount, denyResponse } from '../authz'
import { actorOf } from '../db/actor'
import { apiKeys as apiKeysTable, auditLog } from '../db/schema'
import {
  DEFAULT_KEY_DURATION_DAYS,
  KEY_DURATIONS,
  MAX_KEY_NAME_LENGTH,
  type KeyDurationDays,
  apiKeyDisplayPrefix,
  generateApiKey,
  hashApiKey,
  isApiKeyDisplayPrefix,
  readApiKeyRow,
  readStoredScopes,
} from '../lib/api-key'
import { batchAll } from '../lib/d1'
import type { AppEnv } from '../types'

export { DEFAULT_KEY_DURATION_DAYS, KEY_DURATIONS } from '../lib/api-key'

/** 名前の長さの上限（字）。 */
export const MAX_NAME_LENGTH = MAX_KEY_NAME_LENGTH

/**
 * 1人が同時に持てる、生きているキーの数（取り消していない、期限の内）。
 * 取り消したキー・期限の切れたキーは数えない（1つ取り消せば、すぐ1つ作れる）。Glance と同じ値。
 */
export const MAX_ACTIVE_KEYS = 10

/** 一覧に出す行の上限。生きているキーを先に、その後は新しい順。 */
export const MAX_LISTED_KEYS = 200

/** 作るときの本文の大きさの上限（バイト）。名前と範囲だけなので、小さい。 */
export const MAX_CREATE_BODY_BYTES = 8 * 1024

const DAY_MS = 24 * 60 * 60 * 1000

/** 監査の記録に書く言葉。 */
export const AUDIT_API_KEY_CREATE = 'api_key.create'
export const AUDIT_API_KEY_REVOKE = 'api_key.revoke'
const AUDIT_TARGET_TYPE = 'api_key'

export const apiKeys = new Hono<AppEnv>()

/** 一覧と、作ったときの応答に出すキー。**元の値とハッシュは、ここに無い。** */
export interface ApiKeyView {
  id: string
  name: string
  /** 秘密でない頭の部分（`appk_` ＋ 6字）。 */
  prefix: string
  scopes: ApiKeyScope[]
  /** 時刻は、どれも整数のミリ秒。 */
  createdAt: number | null
  expiresAt: number | null
  lastUsedAt: number | null
  revokedAt: number | null
  /** `active`: 使える。`expired`: 期限切れ。`revoked`: 取り消し済み。`unusable`: 行が読めず、通らない。 */
  status: 'active' | 'expired' | 'revoked' | 'unusable'
}

const refuse = (c: Context<AppEnv>, decision: Exclude<AccessDecision, { ok: true }>) => {
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

const invalid = (c: Context<AppEnv>, error: string, message: string, fix: string) =>
  c.json(apiError(error, message, fix), API_STATUS.unprocessable)

/** 「無い」の答え。ほかの人のキーも、無い ID も、同じ本文（src/app.ts の「無い」と同じ文）。 */
const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

/** 列の名前（表の定義から引く。列の名前が変われば、型の検査で落ちる）。 */
const col = (column: { name: string }): SQL => sql`${sql.identifier(column.name)}`

/**
 * `INSERT INTO 表 (全部の列) SELECT …` の、SELECT の並び。Drizzle の `insert().select()` は、表の全部の列を、
 * 定義の順に並べる。ここで、同じ順に値を並べる（渡さなかった列は NULL）。列が増えても、順がずれない。
 * 値は、そのまま渡せば差し込みの値（?）になる。列や式を書くときは `sql` を渡す。
 *
 * D1 のまとめ（batch）は、Drizzle の組み立て（insert・update・select）しか受けない（生の `db.run(sql)` を
 * 入れると、値つきの文で落ちる）。条件つきの INSERT を batch に入れるために、この形にしている。
 */
function insertRow<T extends SQLiteTable>(table: T, values: { [K in keyof T['$inferInsert']]?: unknown }): SQL {
  const given = values as Record<string, unknown>
  return sql.join(
    Object.keys(getTableColumns(table)).map((key) => (key in given ? sql`${given[key]}` : sql`NULL`)),
    sql`, `,
  )
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null

// ---------------------------------------------------------------------------------------------
// GET /api/api-keys — 自分のキーの一覧
// ---------------------------------------------------------------------------------------------

apiKeys.get('/api-keys', async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  const now = Date.now()
  const decision = await authorizeAccount(db, person, 'api_key.manage', now)
  if (!decision.ok) return refuse(c, decision)

  const live = sql`(${apiKeysTable.revokedAt} IS NULL AND ${apiKeysTable.expiresAt} > ${now})`
  const rows = await db
    .select({
      id: apiKeysTable.id,
      userId: apiKeysTable.userId,
      name: apiKeysTable.name,
      prefix: apiKeysTable.prefix,
      // ハッシュは、行を確かめるためにだけ読む。応答には入れない（下で、出す項目を1つずつ書いている）。
      hash: apiKeysTable.hash,
      scopesText: sql<unknown>`"api_keys"."scopes"`.as('scopes_text'),
      expiresAt: sql<unknown>`"api_keys"."expires_at"`.as('expires_at_raw'),
      createdAt: sql<unknown>`"api_keys"."created_at"`.as('created_at_raw'),
      lastUsedAt: sql<unknown>`"api_keys"."last_used_at"`.as('last_used_at_raw'),
      revokedAt: sql<unknown>`"api_keys"."revoked_at"`.as('revoked_at_raw'),
    })
    .from(apiKeysTable)
    // 自分のキーだけ。この条件を外すと、ほかの人のキーが出る。
    .where(eq(apiKeysTable.userId, person.userId))
    // 生きているキーを先に（取り消せなくならないように）。その後は、新しい順。
    .orderBy(desc(live), desc(apiKeysTable.createdAt), desc(apiKeysTable.id))
    .limit(MAX_LISTED_KEYS)

  const items: ApiKeyView[] = rows.map((row) => {
    // 持ち主（自分）が有効なことは、上の判定が確かめている。
    const checked = readApiKeyRow({ ...row, ownerActive: 1 }, typeof row.hash === 'string' ? row.hash : '', now)
    const status: ApiKeyView['status'] = checked.ok
      ? 'active'
      : checked.why === 'revoked'
        ? 'revoked'
        : checked.why === 'expired'
          ? 'expired'
          : 'unusable'
    return {
      id: row.id,
      name: typeof row.name === 'string' ? row.name : '',
      prefix: isApiKeyDisplayPrefix(row.prefix) ? row.prefix : '',
      scopes: [...(readStoredScopes(row.scopesText) ?? [])],
      createdAt: numberOrNull(row.createdAt),
      expiresAt: numberOrNull(row.expiresAt),
      lastUsedAt: numberOrNull(row.lastUsedAt),
      revokedAt: numberOrNull(row.revokedAt),
      status,
    }
  })

  return c.json(
    {
      items,
      // 画面（T1-10）が、同じ数字を自分で持たなくて済むように、決まりも返す。
      limits: {
        durations: [...KEY_DURATIONS],
        defaultDurationDays: DEFAULT_KEY_DURATION_DAYS,
        maxActiveKeys: MAX_ACTIVE_KEYS,
        maxNameLength: MAX_NAME_LENGTH,
        scopes: [...API_KEY_SCOPES],
        defaultScopes: [...DEFAULT_API_KEY_SCOPES],
      },
    },
    200,
    { 'Cache-Control': 'no-store' },
  )
})

// ---------------------------------------------------------------------------------------------
// POST /api/api-keys — キーを作る
// ---------------------------------------------------------------------------------------------

/** 本文の範囲を読む。省いたら既定（読むと書く）。読めなければ null。 */
function readRequestedScopes(value: unknown): readonly ApiKeyScope[] | null {
  if (value === undefined) return DEFAULT_API_KEY_SCOPES
  // 知らない言葉・`offline_access`・文字でない値が1つでもあれば、全体を断る（読める分だけで作らない）。
  if (!Array.isArray(value) || value.length === 0 || !value.every(isApiKeyScope)) return null
  const asked = new Set<ApiKeyScope>(value)
  // 返信だけの範囲は、読む範囲と一緒に付ける（T2b-2。SPEC v06 R1「返信だけでは何も読めない」）。画面と同じ決まりを
  // サーバーでも掛ける（読めない鍵が、返信の答えの違いで、スレッドがあるかを知らないように）。
  if (asked.has('comments:reply')) asked.add('artifacts:read')
  return API_KEY_SCOPES.filter((scope) => asked.has(scope))
}

const isKeyDuration = (value: unknown): value is KeyDurationDays =>
  typeof value === 'number' && (KEY_DURATIONS as readonly number[]).includes(value)

apiKeys.post(
  '/api-keys',
  async (c, next) => {
    const decision = await authorizeAccount(c.get('db'), c.get('person'), 'api_key.manage')
    if (!decision.ok) return refuse(c, decision)
    await next()
  },
  bodyLimit({
    maxSize: MAX_CREATE_BODY_BYTES,
    onError: (c) =>
      c.json(apiError('too_large', 'The request is too large.', 'Send only a name, an expiry and scopes.'), 413),
  }),
  async (c) => {
    const db = c.get('db')
    const person = c.get('person')
    const now = Date.now()
    const body: unknown = await c.req.json().catch(() => null)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return invalid(
        c,
        'invalid_body',
        'The request body must be a JSON object.',
        'Send { name, expiresInDays, scopes }.',
      )
    }
    const input = body as { name?: unknown; expiresInDays?: unknown; scopes?: unknown }

    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > MAX_NAME_LENGTH) {
      return invalid(c, 'invalid_name', 'A key needs a name.', `Give it a name of 1 to ${MAX_NAME_LENGTH} characters.`)
    }
    // 期限は必須。省いても、既定の日数を当てはめない（期限を選ばずに作れるキーにしない）。
    if (!isKeyDuration(input.expiresInDays)) {
      return invalid(
        c,
        'invalid_expiry',
        'A key needs an expiry.',
        `Set expiresInDays to one of ${KEY_DURATIONS.join(', ')}.`,
      )
    }
    const scopes = readRequestedScopes(input.scopes)
    if (scopes === null) {
      return invalid(
        c,
        'invalid_scopes',
        'These scopes cannot be given to a key.',
        `Use a non-empty list from ${API_KEY_SCOPES.join(', ')}.`,
      )
    }

    const id = crypto.randomUUID()
    const secret = generateApiKey()
    const hash = await hashApiKey(secret)
    const prefix = apiKeyDisplayPrefix(secret)
    // 期限は、ここで計算する。本文の `expiresAt` は、上で読んでいない。
    const expiresAt = now + input.expiresInDays * DAY_MS
    const actor = actorOf(person)
    const t = apiKeysTable
    const a = auditLog

    const [, , stored] = await batchAll(db, [
      // 生きているキーが上限より少ないときだけ、入れる。数えるのと入れるのを1文にする（同時に作っても、上限を超えない）。
      db.insert(t).select(sql`
        SELECT ${insertRow(t, {
          id,
          userId: person.userId,
          name,
          prefix,
          hash,
          scopes: JSON.stringify(scopes),
          expiresAt,
          createdAt: now,
        })}
        WHERE (
          SELECT count(*) FROM ${t}
          WHERE ${col(t.userId)} = ${person.userId} AND ${col(t.revokedAt)} IS NULL AND ${col(t.expiresAt)} > ${now}
        ) < ${MAX_ACTIVE_KEYS}`),
      // 監査の記録は、キーが入ったときだけ。元の値・ハッシュ・名前は入れない。
      db.insert(a).select(sql`
        SELECT ${insertRow(a, {
          id: crypto.randomUUID(),
          ...actor,
          action: AUDIT_API_KEY_CREATE,
          targetType: AUDIT_TARGET_TYPE,
          targetId: id,
          detail: JSON.stringify({ prefix, scopes, expiresAt }),
          createdAt: now,
        })}
        WHERE EXISTS (SELECT 1 FROM ${t} WHERE ${col(t.id)} = ${id})`),
      db.select({ storedId: t.id }).from(t).where(eq(t.id, id)),
    ] as const)

    if (stored.length === 0) {
      return c.json(
        apiError(
          'api_key_limit',
          `You already have ${MAX_ACTIVE_KEYS} active keys.`,
          'Revoke a key you no longer use, then try again.',
        ),
        API_STATUS.conflict,
      )
    }

    const view: ApiKeyView = {
      id,
      name,
      prefix,
      scopes: [...scopes],
      createdAt: now,
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
      status: 'active',
    }
    // 元の値は、この応答に1回だけ出す。途中の入れ物（キャッシュ）に残させない。
    return c.json({ ...view, secret }, 201, { 'Cache-Control': 'no-store' })
  },
)

// ---------------------------------------------------------------------------------------------
// DELETE /api/api-keys/:id — キーを取り消す
// ---------------------------------------------------------------------------------------------

apiKeys.delete('/api-keys/:id', async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  const now = Date.now()
  // 人だけ。ID を見るより前に決める（キーで来た要求には、どの ID があるかも分からない）。
  const decision = await authorizeAccount(db, person, 'api_key.manage', now)
  if (!decision.ok) return refuse(c, decision)

  const id = c.req.param('id')
  if (id.length === 0 || id.length > 128) return notFound(c)

  const actor = actorOf(person)
  const t = apiKeysTable
  const a = auditLog
  // 自分のキーで、まだ取り消していないもの。
  const mineAndLive = and(eq(t.id, id), eq(t.userId, person.userId), sql`${t.revokedAt} IS NULL`)

  const [, , after] = await batchAll(db, [
    // 監査の記録は、これから取り消す行があるときだけ（同じ取引の中で、取り消しより先に、同じ条件で入れる）。
    // もう取り消してあるキーを取り消し直しても、記録は増えない。
    db.insert(a).select(sql`
      SELECT ${insertRow(a, {
        id: crypto.randomUUID(),
        ...actor,
        action: AUDIT_API_KEY_REVOKE,
        targetType: AUDIT_TARGET_TYPE,
        targetId: sql`${col(t.id)}`,
        createdAt: now,
      })}
      FROM ${t}
      WHERE ${col(t.id)} = ${id} AND ${col(t.userId)} = ${person.userId} AND ${col(t.revokedAt)} IS NULL`),
    // 行は消さない。取り消した時刻を入れる。次の要求から、このキーは通らない。
    db.update(t).set({ revokedAt: now }).where(mineAndLive),
    db
      .select({ storedId: t.id, revokedAt: sql<unknown>`"api_keys"."revoked_at"`.as('revoked_at_raw') })
      .from(t)
      .where(and(eq(t.id, id), eq(t.userId, person.userId))),
  ] as const)

  // 無い ID も、ほかの人のキーも、同じ 404（あることを漏らさない）。
  if (after.length === 0) return notFound(c)
  // もう取り消してあったキーも、成功として返す（何度呼んでも同じ）。
  return c.json({ id, revoked: true, revokedAt: numberOrNull(after[0].revokedAt) }, 200, {
    'Cache-Control': 'no-store',
  })
})
