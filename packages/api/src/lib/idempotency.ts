// 冪等キー（SPEC 6.1「作成と書き込みには、呼ぶ側が決めたキーを付けられる。同じキーの2回目は、1回目の結果を返す」）。
//
// 元にした考え方: artifact-server（plannotator）の「キーと、入力のハッシュを一緒に覚える。同じキーで入力が違えば
// 断る」という作り（設計だけを借りた。コードは写していない。SPEC 8.3）。表は `idempotency_keys`（T1-3）。
//
// 使い方（経路の中）:
//
//   return idempotent(c, { operation: 'POST /api/artifacts', payload: body }, async (idem) => {
//     …権限の判定、検め…
//     await batchAll(db, [...idem.guard(), 作る文, 監査の文, ...idem.commit(201, answer, { artifactId: id, action: 'meta.rename' })])
//     return c.json(answer, 201)
//   })
//
// 決まり:
// - キーは、ヘッダー `Idempotency-Key`（見える ASCII の 1〜255 文字）。無ければ、ふつうに1回動かす。
// - 1行は「だれの（user_id）・何の（operation）・キー」で決まる。**ほかの人のキーとは、ぶつからない。**
// - 入力のハッシュには、要求の中身のほかに、どの道（セッション／API キー／OAuth）のどの鍵で来たかを入れる。
//   同じ人の、範囲の狭い別の鍵が、同じキーで前の結果を読み出すことはできない（入力が違う扱いで、断る）。
// - 覚えた結果を返す前に、利用者と鍵が生きていること、保存した対象を今も操作できることを確かめる。
//   ごみ箱への移動と復元では、対象の現在の状態に合う方の操作で同じ削除権限を確かめる。
// - 覚えるのは、成功（2xx）の結果だけ。断った結果（4xx・5xx）は覚えず、キーを空ける（直して、同じキーで
//   やり直せる）。
// - 流れ: (1) 行を取る（処理中の印 `claim` を入れる）→ (2) 処理する → (3) 結果を入れる。
//   - **作る操作は、(2) と (3) を同じ batch（1つの取引）にする**（`idem.commit`）。「作れたが、結果を覚えて
//     いない」が起きないので、やり直しても2つできない。
//   - 処理中の行は、60秒で期限が切れる（処理が途中で落ちても、同じキーでやり直せる）。期限の切れた行は、
//     次の要求が取り直す。遅れていた前の処理が後から書き込まないように、作る操作は batch の先頭に
//     `idem.guard()` を入れる（自分の印がもう無ければ、batch 全体が失敗する）。
//   - 同じキーの要求が重なったら、後から来たほうは、少し待って、先の結果を返す。待ちきれなければ 409。
// - 同じキーで中身が違う要求は 422（`idempotency_key_reused`）。
// - 結果は 24時間 覚える（案）。期限の切れた行は、定期実行（cron/trash-purge.ts）が消す。

import { API_STATUS, apiError, type ArtifactAction, type OrgAction } from '@app/shared'
import { type SQL, and, eq, lt, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { Context } from 'hono'
import { authorizeOrg, collectFacts, decideAccount, decideArtifact, denyResponse } from '../authz'
import { sha256Hex } from '../db/hash'
import { idempotencyKeys } from '../db/schema'
import type { AppEnv, Person } from '../types'
import { NOT_FOUND_BODY } from './artifact-input'
import { batchAll } from './d1'

export const IDEMPOTENCY_HEADER = 'Idempotency-Key'
/** 覚えた結果を返したときに付けるヘッダー。 */
export const IDEMPOTENCY_REPLAY_HEADER = 'Idempotent-Replayed'
/** 結果を覚えておく長さ（案）。 */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
/** 処理中の行の期限。1つの要求は、これよりずっと早く終わる（D1 の1回の呼び出しは、8秒で打ち切る）。 */
export const IDEMPOTENCY_LEASE_MS = 60 * 1000
/** 期限が切れてから、消すまでの間（遅れた処理が、自分の行を見失わないように）。 */
export const IDEMPOTENCY_SWEEP_GRACE_MS = 60 * 60 * 1000
/** 重なった要求が、先の結果を待つ長さと、見に行く間。 */
export const IDEMPOTENCY_WAIT_MS = 1500
export const IDEMPOTENCY_POLL_MS = 100

const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/

/** 冪等キーの形（見える ASCII の 1〜255 文字）。 */
export const isIdempotencyKey = (key: string): boolean => KEY_PATTERN.test(key)

type ReplayAccess =
  | { orgId: string; action: OrgAction }
  | { artifactId: string; action: ArtifactAction | 'trash-or-restore' }

/**
 * 名前を替えた操作の、前の名前（覚えた答えの中に、替える前の名前が残っている。覚えるのは 24時間）。
 * `artifact.pin` → `artifact.star`（SPEC_projects v03 T1。決まりは同じ）。
 */
const LEGACY_ARTIFACT_ACTIONS: Readonly<Record<string, ArtifactAction>> = { 'artifact.pin': 'artifact.star' }

/** The response and the permission needed to disclose it are recorded together. */
interface StoredResponse {
  body: unknown
  access: ReplayAccess
}

/** 経路に渡す道具。キーが無い要求では、どれも「何もしない」。 */
export interface IdempotentRun {
  /** この要求に、キーが付いているか。 */
  readonly active: boolean
  /**
   * 頼みの印（キーが付いているときだけ。無ければ null）。だれの・どの鍵の・何の操作の・どのキーかのハッシュ
   * （キーそのものは入れない）。経路の外（部屋）で書いた結果を覚えるのに使う（版の写し。直しの一覧の 1）。
   */
  readonly mark: string | null
  /** 作る操作の batch の**先頭**に入れる文（自分の印がもう無ければ、batch 全体を失敗させる）。 */
  guard(): BatchItem<'sqlite'>[]
  /** 作る操作の batch の**最後**に入れる文（結果を、同じ取引で覚える）。 */
  commit(status: number, body: unknown, access: ReplayAccess, condition?: true | SQL): BatchItem<'sqlite'>[]
}

const INACTIVE: IdempotentRun = { active: false, mark: null, guard: () => [], commit: () => [] }

export interface IdempotencyOptions {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** キーの順をそろえた JSON（同じ中身なら、同じ文字になる）。 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** 頼みの印（`IdempotentRun.mark`）。利用者・入力のハッシュ（道・鍵・操作・中身）・キーから作る。 */
export function requestMarkOf(userId: string, requestHash: string, key: string): Promise<string> {
  return sha256Hex(canonicalJson({ mark: 1, userId, requestHash, key }))
}

/** 入力のハッシュ。どの道のどの鍵で来たかも入れる。 */
export function requestHashOf(person: Person, operation: string, payload: unknown): Promise<string> {
  return sha256Hex(
    canonicalJson({ via: person.via, credentialId: person.credentialId ?? null, operation, payload: payload ?? null }),
  )
}

interface Row {
  requestHash: string | null
  responseStatus: number | null
  responseBody: unknown
  expiresAt: number
}

const claimOf = (row: Row): string | null => {
  const body = row.responseBody as { claim?: unknown } | null
  return row.responseStatus === null && typeof body?.claim === 'string' ? body.claim : null
}

function statements(db: DrizzleD1Database, userId: string, operation: string, key: string) {
  const mine = and(
    eq(idempotencyKeys.userId, userId),
    eq(idempotencyKeys.operation, operation),
    eq(idempotencyKeys.key, key),
  )
  const held = (token: string) =>
    sql`"idempotency_keys"."response_status" IS NULL AND json_extract("idempotency_keys"."response_body", '$.claim') = ${token}`
  return {
    read: () =>
      db
        .select({
          requestHash: idempotencyKeys.requestHash,
          responseStatus: idempotencyKeys.responseStatus,
          responseBody: idempotencyKeys.responseBody,
          expiresAt: idempotencyKeys.expiresAt,
        })
        .from(idempotencyKeys)
        .where(mine)
        .limit(1),
    /** 行を取る。無ければ足す。期限の切れた行（処理中でも、結果でも）は、取り直す。生きている行には触らない。 */
    claim: (token: string, requestHash: string, now: number) =>
      db
        .insert(idempotencyKeys)
        .values({
          userId,
          operation,
          key,
          requestHash,
          responseStatus: null,
          responseBody: { claim: token },
          createdAt: now,
          expiresAt: now + IDEMPOTENCY_LEASE_MS,
        })
        .onConflictDoUpdate({
          target: [idempotencyKeys.userId, idempotencyKeys.operation, idempotencyKeys.key],
          set: {
            requestHash: sql`excluded.request_hash`,
            responseStatus: sql`NULL`,
            responseBody: sql`excluded.response_body`,
            createdAt: sql`excluded.created_at`,
            expiresAt: sql`excluded.expires_at`,
          },
          setWhere: sql`"idempotency_keys"."expires_at" <= excluded.created_at`,
        }),
    /** NOT NULL rolls the batch back when the claim was replaced or is missing. */
    guard: (token: string) =>
      db.insert(idempotencyKeys).select(sql`
        SELECT ${userId}, ${operation}, NULL, NULL, NULL, NULL, 0, 0
        WHERE NOT EXISTS (SELECT 1 FROM "idempotency_keys" WHERE ${mine} AND ${held(token)})
      `),
    complete: (token: string, status: number, response: StoredResponse, now: number, condition?: true | SQL) =>
      db
        .update(idempotencyKeys)
        .set({ responseStatus: status, responseBody: response, expiresAt: now + IDEMPOTENCY_TTL_MS })
        .where(and(mine, held(token), condition === true ? sql`changes() = 1` : condition)),
    /** キーを空ける（自分の印が残っているときだけ）。 */
    release: (token: string) => db.delete(idempotencyKeys).where(and(mine, held(token))),
  }
}

/** 期限の切れた行を消す文（定期実行が呼ぶ）。 */
export function sweepIdempotencyStatement(db: DrizzleD1Database, now: number) {
  return db.delete(idempotencyKeys).where(lt(idempotencyKeys.expiresAt, now - IDEMPOTENCY_SWEEP_GRACE_MS))
}

/** 冪等の部品が答えを作る口（経路は Hono の答え、MCP の道具は道具の答え）。 */
export interface IdempotencyIo<R> {
  /** 中身（`run`）の答えの状態コード。2xx なら結果を覚える。 */
  statusOf(result: R): number
  /**
   * 部品が自分で答えるとき（覚えた結果、断り）。`headers` は、覚えた結果なら `Idempotent-Replayed: true`、処理中なら
   * `Retry-After: 1`。
   */
  reply(status: number, body: unknown, headers?: Record<string, string>): R
}

/**
 * 経路の中身（`run`）を、冪等キーつきで動かす。キーが無ければ、そのまま1回動かす。
 * `operation` は「何の操作か」（例: `POST /api/artifacts`、`DELETE /api/artifacts/<id>`）。
 * `payload` は、要求の中身（読み終えた本文）。
 */
export function idempotent(
  c: Context<AppEnv>,
  request: { operation: string; payload: unknown },
  run: (idem: IdempotentRun) => Promise<Response>,
  options: IdempotencyOptions = {},
): Promise<Response> {
  return idempotentCore(
    { db: c.get('db'), person: c.get('person'), key: c.req.header(IDEMPOTENCY_HEADER) },
    request,
    run,
    {
      statusOf: (res) => res.status,
      reply: (status, body, headers) => c.json(body as never, status as never, headers),
    },
    options,
  )
}

/**
 * `idempotent` の中身（Hono の文脈なし。T2a-4 の doc_create が、MCP の道具からも使う）。キーは呼ぶ側が渡す
 * （経路はヘッダー `Idempotency-Key`、道具は入力の `idempotency_key`）。決まりは上の頭書きのとおり。
 */
export async function idempotentCore<R>(
  scope: { db: DrizzleD1Database; person: Person; key: string | undefined },
  request: { operation: string; payload: unknown },
  run: (idem: IdempotentRun) => Promise<R>,
  io: IdempotencyIo<R>,
  options: IdempotencyOptions = {},
): Promise<R> {
  const { key } = scope
  if (key === undefined) return run(INACTIVE)
  if (!KEY_PATTERN.test(key)) {
    return io.reply(
      API_STATUS.unprocessable,
      apiError(
        'invalid_idempotency_key',
        'The Idempotency-Key header is not valid.',
        'Use 1 to 255 printable ASCII characters, for example a UUID.',
      ),
    )
  }
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const { db, person } = scope
  const stmt = statements(db, person.userId, request.operation, key)
  const requestHash = await requestHashOf(person, request.operation, request.payload)
  const mark = await requestMarkOf(person.userId, requestHash, key)

  const replay = async (row: Row): Promise<R> => {
    const stored = row.responseBody as StoredResponse | null
    if (!stored?.access) return io.reply(API_STATUS.notFound, NOT_FOUND_BODY)
    const { access } = stored
    const at = now()
    let decision: Awaited<ReturnType<typeof authorizeOrg>>
    if ('orgId' in access) {
      decision = await authorizeOrg(db, person, access.orgId, access.action, at)
    } else {
      const { facts } = await collectFacts(db, { principals: [person], artifactIds: [access.artifactId] })
      const action =
        access.action === 'trash-or-restore'
          ? facts.artifacts.get(access.artifactId)?.deletedAt == null
            ? 'artifact.trash'
            : 'artifact.restore'
          : (LEGACY_ARTIFACT_ACTIONS[access.action as string] ?? access.action)
      decision = decideArtifact(facts, person, access.artifactId, action, at)
    }
    if (!decision.ok) {
      const denied = denyResponse(decision)
      return io.reply(denied.status, denied.body)
    }
    return io.reply(row.responseStatus ?? 200, stored.body, { [IDEMPOTENCY_REPLAY_HEADER]: 'true' })
  }
  const reused = () =>
    io.reply(
      API_STATUS.unprocessable,
      apiError(
        'idempotency_key_reused',
        'This Idempotency-Key was already used for a different request.',
        'Use a new key for a new request.',
      ),
    )
  const inProgress = () =>
    io.reply(
      API_STATUS.conflict,
      apiError(
        'idempotency_in_progress',
        'A request with this Idempotency-Key is still running.',
        'Wait a moment, then send the same request again.',
      ),
      { 'Retry-After': '1' },
    )
  /** 生きている行があるときの答え。処理中なら null（待つ）。 */
  const answerFrom = (row: Row): R | Promise<R> | null => {
    if (row.requestHash !== requestHash) return reused()
    return row.responseStatus === null ? null : replay(row)
  }

  // 1. 「誰か」が今も生きているかと、今ある行を、1回で読む。
  const first = await collectFacts(db, { principals: [person] }, stmt.read())
  const who = decideAccount(first.facts, person, 'account.read', now())
  if (!who.ok) {
    const denied = denyResponse(who)
    return io.reply(denied.status, denied.body)
  }
  let existing: Row | undefined = first.extras[0][0]
  let waited = 0
  for (;;) {
    const at = now()
    if (existing && existing.expiresAt > at) {
      const answer = answerFrom(existing)
      if (answer) return answer
      if (waited >= IDEMPOTENCY_WAIT_MS) return inProgress()
      await sleep(IDEMPOTENCY_POLL_MS)
      waited += IDEMPOTENCY_POLL_MS
      existing = (await stmt.read())[0]
      continue
    }
    // 2. 行を取る。取れたかどうかは、読み直して、自分の印かで決める（同じ batch）。
    const token = crypto.randomUUID()
    const [, after] = await batchAll(db, [stmt.claim(token, requestHash, at), stmt.read()])
    existing = after[0]
    if (existing && claimOf(existing) === token) return execute(token)
    // ほかの要求が、先に取った。その行を見て、答えるか待つ。
  }

  async function execute(token: string): Promise<R> {
    let committed = false
    let guarded = false
    const idem: IdempotentRun = {
      active: true,
      mark,
      guard: () => {
        guarded = true
        return [stmt.guard(token)]
      },
      commit: (status, body, access, condition) => {
        committed = true
        return [stmt.complete(token, status, { body, access }, now(), condition)]
      },
    }
    let res: R
    try {
      res = await run(idem)
    } catch (err) {
      if (guarded && lostClaim(err)) {
        const row = (await stmt.read())[0]
        return (row && answerFrom(row)) || inProgress()
      }
      // 失敗した。キーを空けて、同じキーでやり直せるようにする（空けられなくても、60秒で期限が切れる）。
      await stmt.release(token).catch(() => undefined)
      throw err
    }
    const status = io.statusOf(res)
    if (status >= 200 && status < 300) {
      if (!committed) throw new Error('An idempotent write must record its result with the change')
    } else {
      await stmt.release(token)
    }
    return res
  }
}

function lostClaim(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause.message.includes('NOT NULL constraint failed: idempotency_keys.key')) return true
  }
  return false
}
