// 文書とスライドの添付（画像）を上げる・読む経路（T2a-7。SPEC v05 3章 T2a-7、6章「画像」。決まりは lib/attachments.ts）。
// TL-4a（SPEC v07 5.5 L10）: スライドのデッキにも上げられる（決まりは文書と同じ: 300 の上限、ハッシュの鍵、種類と大きさ、
// SVG を断る）。ボードとシートは、今までどおり断る。
//
//   POST /api/artifacts/:id/attachments?name=<名前>   本文は画像のバイト列そのもの（multipart ではない）
//        → 201 { id, mediaType, sizeBytes }（同じ中身がもうあれば 200 で同じ答え）
//   GET  /api/artifacts/:id/attachments/:attachmentId  画像（その文書の添付だけ）
//   GET  /api/artifacts/:id/attachments                 上げた画像の一覧と、使われ方（T2b-5。編集以上）
//   DELETE /api/artifacts/:id/attachments/:attachmentId 間違えて上げた画像の取り消し（T2b-5。編集以上）
//   POST /api/artifacts/:id/attachments/cleanup         使っていない画像を、まとめて取り消す（T2b-5。編集以上）
//
// 取り消しの決まり（T2b-5。SPEC v06 の T2b-5 の行と R12）:
// - 消せるのは、**この文書のどの版にも入っていない**、**今の中身（部屋の文書）も指していない**画像だけ。版に入っている
//   画像は消せない（版の中身が欠けない）。版の確かめは、行を消す文の中でする（版の写しと重なっても、版が勝つ）。
//   今の中身は、部屋の読む口に、版の写しと同じ関数（`versionImageRefs`）で聞く（スライドは隠れた欄も数える）。
// - 消すのは下書きの行だけ（版の行は、もともと消さない）。消した後に部屋をもう一度読み、その間に本文が同じ画像を
//   指していたら、行を戻して断る（確かめと消すの間の行き違い）。
// - R2 の中身はハッシュの鍵で、ほかの文書と分け合う。**どの行からも指されなくなった中身だけ**を消す
//   （lib/storage.ts の `releaseContents`。ほかの文書で同じ画像を使っていれば、そちらでは出たまま）。
// - 300 の上限は下書きの行の数なので、消した画像は数えない。消した画像は、ID を知っていても取れない（行が無いので 404）。
//
// 決まり:
// - 上げるのは本文を書ける人（`content.edit`。編集以上。API キー・OAuth は `artifacts:write` が要り、公開共有中は
//   承認が要るので断る）。読むのは文書を読める人（`artifact.read`）。無い・権限が無いは、どちらも 404。
// - 文書とスライドだけ（`ATTACHMENT_KINDS`。ボードは v08 の T3b-3 で、同じ形で広げる。シートは無し）。ごみ箱の中・完全に消している最中の文書には足さない（行を足す文の中で
//   確かめる。判定の後にごみ箱へ入っても、足さない）。
// - 大きさは `ATTACHMENT_MAX_BYTES` まで（Content-Length を先に見て、読みながらも数える）。種類は中身の頭のバイトで
//   決める。SVG・HTML などは 415。
// - 読むときの答え: 種類は行の値（確かめた画像の種類だけ）。`Content-Disposition: inline`、`Cache-Control: private`、
//   ETag は中身のハッシュ（同じ ID は同じ中身）。CSP の sandbox は middleware/security-headers.ts が道から付ける。
//   ほかのサイトに貼らせない（`Cross-Origin-Resource-Policy: same-origin`）。
// - 書き込み止め・CSRF の守り・ログインは、app.ts の門が先にかける（`/api/*`）。上げる経路には頻度の制限。

import { API_STATUS, apiError } from '@app/shared'
import { type SQL, and, asc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { authorizeWith } from '../authz'
import { type ActorColumns, actorOf } from '../db/actor'
import { artifacts, attachments, auditLog } from '../db/schema'
import type { AuditAction } from '../lib/audit'
import { isId, notFound } from '../lib/artifact-input'
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_REF_RE,
  ATTACHMENTS_PER_DOC,
  IMAGE_MEDIA_TYPES,
  attachmentIdOf,
  cleanFileName,
  hashRangeOf,
  sniffImage,
} from '../lib/attachments'
import { batchAll } from '../lib/d1'
import { contentKey, ensureContent, putContent, releaseContents, sha256HexOfBytes } from '../lib/storage'
import { ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../room/wire'
import { attachmentRoomSql, checkLimits, limitProblem } from '../lib/limits'
import { writeLimit } from '../lib/write-limit'
import type { AppEnv, Bindings } from '../types'
import { refuse } from './artifacts'

type Ctx = Context<AppEnv>

/** 経路が外に頼るもの（テストが時計と R2 を差し替える）。 */
export interface AttachmentRouteDeps {
  now: () => number
  bucket: (env: Bindings) => Pick<R2Bucket, 'put' | 'head' | 'get' | 'delete'>
}

export const ATTACHMENT_ROUTE_DEPS: AttachmentRouteDeps = { now: () => Date.now(), bucket: (env) => env.FILES }

/** 上げた答え。 */
export interface AttachmentView {
  /** 文書の画像が指す ID（`![代替](attachment:ID)`）。 */
  id: string
  mediaType: string
  sizeBytes: number
}

/** 添付（画像）を上げられる種類（TL-4a）。 */
export const ATTACHMENT_KINDS = ['doc', 'slides'] as const
const takesAttachments = (kind: string | undefined): kind is (typeof ATTACHMENT_KINDS)[number] =>
  (ATTACHMENT_KINDS as readonly string[]).includes(kind ?? '')

const tooLarge = (c: Ctx) =>
  c.json(
    apiError(
      'attachment_too_large',
      `The image is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MiB.`,
      'Make the image smaller, then try again.',
    ),
    API_STATUS.tooLarge,
  )

/** 本文を、上限まで読む（越えたら null）。 */
async function readLimited(c: Ctx): Promise<Uint8Array | null> {
  const reader = c.req.raw.body?.getReader()
  if (!reader) return new Uint8Array()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > ATTACHMENT_MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

/** 文: その文書の下書きの行で、添付の ID に当たるもの（索引（文書, ハッシュ）で引く）。 */
export function draftByRefStmt(db: DrizzleD1Database, artifactId: string, ref: string) {
  const { lo, hi } = hashRangeOf(ref)
  return db
    .select({
      rowId: attachments.id,
      contentHash: attachments.contentHash,
      mediaType: attachments.mediaType,
      sizeBytes: attachments.sizeBytes,
    })
    .from(attachments)
    .where(
      and(
        eq(attachments.artifactId, artifactId),
        isNull(attachments.versionNo),
        gte(attachments.contentHash, lo),
        lt(attachments.contentHash, hi),
      ),
    )
    .limit(1)
}

/** 1回のまとめての片づけで取り消す画像の数の上限（R2 の読み・消しの数を、1回の要求に収める。残りは次の回）。 */
export const CLEANUP_MAX = 40

/** 一覧の1行（T2b-5）。名前（記録だけ）は返さない。 */
export interface AttachmentListItem {
  id: string
  mediaType: string
  sizeBytes: number
  createdAt: number
  /** 今の中身（部屋の文書）が指しているか。 */
  inBody: boolean
  /** この文書のどれかの版に入っているか。 */
  inVersion: boolean
}

type RoomImages = { ok: true; images: Set<string> } | { ok: false }

/** 部屋に、今の中身が指す画像の ID を聞く（版の写しと同じ決め方）。部屋が読む人の権限を聞き直す。 */
async function roomImages(env: Bindings, artifactId: string, userId: string, kind: string): Promise<RoomImages> {
  try {
    const res = await roomStub(env, artifactId).fetch(
      roomRequest(artifactId, ROOM_PATH.read, {
        method: 'GET',
        headers: { [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: kind, [ROOM_HEADER.want]: 'images' },
      }),
    )
    const body = (await res.json().catch(() => null)) as { ok?: unknown; images?: unknown } | null
    if (!res.ok || body?.ok !== true || !Array.isArray(body.images)) return { ok: false }
    return { ok: true, images: new Set(body.images.filter((v): v is string => typeof v === 'string')) }
  } catch {
    return { ok: false }
  }
}

const roomUnavailable = (c: Ctx) =>
  c.json(
    apiError(
      'room_unavailable',
      'We could not check where the image is used right now. Nothing was removed.',
      'Try again in a moment.',
    ),
    API_STATUS.unavailable,
  )

const inUse = (c: Ctx, where: 'body' | 'version') =>
  c.json(
    where === 'version'
      ? apiError(
          'attachment_in_version',
          'A saved version uses this image, so it cannot be removed. Nothing was removed.',
          'Images in saved versions stay so that the versions remain complete.',
        )
      : apiError(
          'attachment_in_body',
          'The current content uses this image. Nothing was removed.',
          'Remove the image from the content first, then try again.',
        ),
    API_STATUS.conflict,
  )

/** 文: その文書の版の行に、同じ中身があるか（下書きの行と同じハッシュ）。 */
const inSomeVersion = (artifactId: string) =>
  sql`EXISTS (SELECT 1 FROM "attachments" v WHERE v."artifact_id" = ${artifactId} AND v."version_no" IS NOT NULL AND v."content_hash" = "attachments"."content_hash")`

/**
 * 下書きの行を消す（T2b-5）。**版に入っていない**・**文書が生きている**を、同じ文の中で確かめる。`keep` は今の中身が
 * 指している ID（消さない）。消した行を返す（行き違いのときに戻すため）。
 * **監査の記録（v06 R25）を、同じ batch の中で、消す行と同じ条件から1行ずつ足す**（消す文の前に置く。1つの取引なので、
 * 「記録がある ⇔ 消えた」になる）。
 */
async function removeDrafts(
  db: DrizzleD1Database,
  artifactId: string,
  pick: { ref: string } | { keep: readonly string[]; limit: number },
  who: Who,
) {
  const scope =
    'ref' in pick
      ? and(
          gte(attachments.contentHash, hashRangeOf(pick.ref).lo),
          lt(attachments.contentHash, hashRangeOf(pick.ref).hi),
        )
      : sql`"attachments"."id" IN (SELECT d."id" FROM "attachments" d WHERE d."artifact_id" = ${artifactId} AND d."version_no" IS NULL
          AND substr(d."content_hash", 1, 32) NOT IN (SELECT "value" FROM json_each(${JSON.stringify(pick.keep)}))
          AND NOT EXISTS (SELECT 1 FROM "attachments" v WHERE v."artifact_id" = ${artifactId} AND v."version_no" IS NOT NULL AND v."content_hash" = d."content_hash")
          ORDER BY d."created_at", d."id" LIMIT ${pick.limit})`
  const where = and(
    eq(attachments.artifactId, artifactId),
    isNull(attachments.versionNo),
    scope,
    sql`NOT ${inSomeVersion(artifactId)}`,
    sql`EXISTS (SELECT 1 FROM "artifacts" live WHERE live."id" = ${artifactId} AND live."deleted_at" IS NULL)`,
  )
  const [, removed] = await batchAll(db, [
    attachmentAuditStatement(
      db,
      'attachment.remove',
      who,
      artifactId,
      attachments,
      where,
      sql`substr("attachments"."content_hash", 1, 32)`,
    ),
    db.delete(attachments).where(where).returning(),
  ] as const)
  return removed
}

/** だれが（監査の記録に入れる）。 */
interface Who {
  actor: ActorColumns
  orgId: string | null
  now: number
}

/**
 * 監査の記録を、`source` の `where` に当たる行ごとに1行足す文（T2b-5）。列は表の定義と同じ順（lib/audit.ts の
 * `auditWhenStatement` と同じ形。あちらは対象が1つなので、行ごとに ID と対象を変えるために、ここで組む）。
 * 入れるのは添付の ID と文書の ID だけ（名前・中身は入れない）。
 */
function attachmentAuditStatement(
  db: DrizzleD1Database,
  action: AuditAction,
  who: Who,
  artifactId: string,
  source: SQLiteTable,
  where: SQL | undefined,
  targetId: SQL,
) {
  return db.insert(auditLog).select(
    db
      .select({
        id: sql<string>`lower(hex(randomblob(16)))`.as('id'),
        orgId: sql<string | null>`${who.orgId}`.as('org_id'),
        actorVia: sql<ActorColumns['actorVia']>`${who.actor.actorVia}`.as('actor_via'),
        actorUserId: sql<string | null>`${who.actor.actorUserId}`.as('actor_user_id'),
        actorCredentialId: sql<string | null>`${who.actor.actorCredentialId}`.as('actor_credential_id'),
        requestedBy: sql<string | null>`${who.actor.requestedBy}`.as('requested_by'),
        action: sql<string>`${action}`.as('action'),
        targetType: sql<string>`'attachment'`.as('target_type'),
        targetId: sql<string>`${targetId}`.as('target_id'),
        artifactId: sql<string>`${artifactId}`.as('artifact_id'),
        detail: sql<unknown>`NULL`.as('detail'),
        createdAt: sql<number>`${who.now}`.as('created_at'),
      })
      .from(source)
      .where(where),
  )
}

/**
 * 消した行を戻す（消した後に、本文が同じ画像を指していたとき）。同じ中身の下書きがもうあれば、何もしない。
 * **ごみ箱・完全に消している最中の文書には戻さない**（`deleted_at IS NULL` を同じ文の中で確かめる。lib/trash.fix64.test.ts）。
 */
function restoreDraftStmt(db: DrizzleD1Database, row: typeof attachments.$inferSelect) {
  return db
    .insert(attachments)
    .select(
      db
        .select({
          id: sql<string>`${row.id}`.as('id'),
          artifactId: artifacts.id,
          versionNo: sql<null>`NULL`.as('version_no'),
          contentHash: sql<string>`${row.contentHash}`.as('content_hash'),
          mediaType: sql<string>`${row.mediaType}`.as('media_type'),
          sizeBytes: sql<number>`${row.sizeBytes}`.as('size_bytes'),
          fileName: sql<string | null>`${row.fileName}`.as('file_name'),
          createdBy: sql<string | null>`${row.createdBy}`.as('created_by'),
          createdAt: sql<number>`${row.createdAt}`.as('created_at'),
        })
        .from(artifacts)
        .where(and(eq(artifacts.id, row.artifactId), sql`"artifacts"."deleted_at" IS NULL`)),
    )
    .onConflictDoNothing()
}

/** 取り消しが使う、文書の種類（と権限）を確かめる。 */
async function authorizeRemoval(c: Ctx, deps: AttachmentRouteDeps, id: string) {
  const db = c.get('db')
  const { decision, extras } = await authorizeWith(
    db,
    c.get('person'),
    id,
    'content.edit',
    deps.now(),
    db.select({ kind: artifacts.kind, orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
  )
  if (!decision.ok) return { response: refuse(c, decision) } as const
  const kind = extras[0][0]?.kind
  const orgId = extras[0][0]?.orgId ?? null
  if (!takesAttachments(kind)) {
    return {
      response: c.json(
        apiError(
          'not_a_document',
          'Only documents and slide decks have images.',
          'Open a document or a slide deck and try again.',
        ),
        API_STATUS.unprocessable,
      ),
    } as const
  }
  const who: Who = { actor: actorOf(c.get('person')), orgId, now: deps.now() }
  return { kind, who } as const
}

/** 行を消した後: 部屋をもう一度読み、本文が指し始めた分を戻す。戻さなかった行の中身を、R2 から放す。 */
async function settleRemoved(
  c: Ctx,
  deps: AttachmentRouteDeps,
  id: string,
  kind: string,
  removed: (typeof attachments.$inferSelect)[],
  who: Who,
): Promise<{ removed: (typeof attachments.$inferSelect)[]; restored: (typeof attachments.$inferSelect)[] }> {
  if (removed.length === 0) return { removed, restored: [] }
  const db = c.get('db')
  const after = await roomImages(c.env, id, c.get('person').userId, kind)
  // 読めなければ、行き違いを確かめられない: 消した行を全部戻す（消さない側に倒す）。
  const back = after.ok ? removed.filter((r) => after.images.has(attachmentIdOf(r.contentHash))) : removed
  if (back.length > 0) {
    // 戻すたびに、監査の記録も足す（戻せる＝文書が生きていて、同じ中身の下書きがまだ無いときだけ。戻す文の前に置く）。
    const stmts = back.flatMap((r) => [
      attachmentAuditStatement(
        db,
        'attachment.restore',
        who,
        id,
        artifacts,
        and(
          eq(artifacts.id, id),
          sql`"artifacts"."deleted_at" IS NULL`,
          sql`NOT EXISTS (SELECT 1 FROM "attachments" d WHERE d."artifact_id" = ${id} AND d."version_no" IS NULL AND d."content_hash" = ${r.contentHash})`,
        ),
        sql`${attachmentIdOf(r.contentHash)}`,
      ),
      restoreDraftStmt(db, r),
    ])
    await batchAll(db, stmts as unknown as [ReturnType<typeof restoreDraftStmt>])
  }
  const gone = removed.filter((r) => !back.includes(r))
  if (gone.length > 0) {
    try {
      await releaseContents(
        db,
        deps.bucket(c.env),
        gone.map((r) => r.contentHash),
      )
    } catch {
      // 行は消えている（画像は取れない）。中身が R2 に残るだけ。
      console.error('attachments: releasing removed image contents failed')
    }
  }
  return { removed: gone, restored: back }
}

export function createAttachmentRoutes(deps: AttachmentRouteDeps = ATTACHMENT_ROUTE_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  // -------------------------------------------------------------------------------------------
  // 上げる（編集以上）
  // -------------------------------------------------------------------------------------------
  app.post('/artifacts/:id/attachments', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    // 本文を読む前に、申告の大きさで断る（読む分のメモリーを使わない）。
    const declared = Number(c.req.header('content-length'))
    if (Number.isFinite(declared) && declared > ATTACHMENT_MAX_BYTES) return tooLarge(c)
    const db = c.get('db')
    const person = c.get('person')
    const now = deps.now()
    const { decision, extras } = await authorizeWith(
      db,
      person,
      id,
      'content.edit',
      now,
      db.select({ kind: artifacts.kind, orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
    )
    if (!decision.ok) return refuse(c, decision)
    const kind = extras[0][0]?.kind
    const orgId = extras[0][0]?.orgId ?? ''
    if (!takesAttachments(kind)) {
      return c.json(
        apiError(
          'not_a_document',
          'Images can only be added to documents and slide decks.',
          'Open a document or a slide deck and try again.',
        ),
        API_STATUS.unprocessable,
      )
    }
    const bytes = await readLimited(c)
    if (bytes === null) return tooLarge(c)
    if (bytes.byteLength === 0) {
      return c.json(
        apiError('attachment_empty', 'The request has no image.', 'Send the image bytes as the request body.'),
        API_STATUS.unprocessable,
      )
    }
    const mediaType = sniffImage(bytes)
    if (mediaType === null) {
      return c.json(
        apiError(
          'unsupported_media_type',
          'This file is not an image we accept.',
          'Use PNG, JPEG, GIF, WebP or AVIF. SVG is not accepted.',
        ),
        415,
      )
    }
    const bucket = deps.bucket(c.env)
    const contentHash = await sha256HexOfBytes(bytes)
    const ref = attachmentIdOf(contentHash)
    // 添付の合計の上限（TC-4）。R2 に置く前に見る（置いた後で断ると、使われない中身が残るため）。同じ中身がもう組織に
    // あれば、合計は増えないので通す。数えて足すのは、下の行を足す文の中で（X6）。
    const allowance = await checkLimits(c.env, db, orgId, { attachment: { contentHash, sizeBytes: bytes.byteLength } })
    if (!allowance.ok) return c.json(allowance.body, allowance.status)
    // 先に R2 に置く（lib/storage.ts の決まり: 置く → 行を足す → まだあるか確かめる）。
    let stored: Awaited<ReturnType<typeof putContent>>
    try {
      stored = await putContent(bucket as R2Bucket, bytes, { contentType: mediaType })
    } catch {
      console.error('attachments: storing an image failed')
      return c.json(
        apiError('attachment_unavailable', 'We could not save the image right now.', 'Try again in a moment.'),
        API_STATUS.unavailable,
      )
    }
    const fileName = cleanFileName(c.req.query('name'))
    // 下書きの行を足す。**ごみ箱・完全に消している最中の文書には足さない**（`deleted_at IS NULL` を同じ文の中で
    // 確かめる。判定の後にごみ箱へ入った・消し始めたときも足さない）。数の上限も同じ文の中で数える。
    // 同じ中身の下書きがもうあれば、足さない（索引 attachments_draft_hash_unq）。
    const rowId = crypto.randomUUID()
    const insert = db
      .insert(attachments)
      .select(
        db
          .select({
            id: sql<string>`${rowId}`.as('id'),
            artifactId: artifacts.id,
            versionNo: sql<null>`NULL`.as('version_no'),
            contentHash: sql<string>`${contentHash}`.as('content_hash'),
            mediaType: sql<string>`${mediaType}`.as('media_type'),
            sizeBytes: sql<number>`${bytes.byteLength}`.as('size_bytes'),
            fileName: sql<string | null>`${fileName}`.as('file_name'),
            createdBy: sql<string>`${person.userId}`.as('created_by'),
            createdAt: sql<number>`${now}`.as('created_at'),
          })
          .from(artifacts)
          .where(
            and(
              eq(artifacts.id, id),
              // 守り: ごみ箱の中（deleted_at に時刻）と、完全に消している最中（PURGE_CLAIMED）の文書には足さない。
              sql`"artifacts"."deleted_at" IS NULL`,
              inArray(artifacts.kind, [...ATTACHMENT_KINDS]),
              sql`(SELECT COUNT(*) FROM "attachments" d WHERE d."artifact_id" = ${id} AND d."version_no" IS NULL) < ${ATTACHMENTS_PER_DOC}`,
              attachmentRoomSql(orgId, contentHash, bytes.byteLength, allowance.limits),
              // 同じ ID（頭の32字）で中身の違う画像が、この文書にもうあれば足さない（下書きでも版の添付でも）。
              // 同じ ID が2つの中身を指さないため（SPEC v05 T2a-7 の条件）。
              sql`NOT EXISTS (SELECT 1 FROM "attachments" x WHERE x."artifact_id" = ${id} AND x."content_hash" >= ${hashRangeOf(ref).lo} AND x."content_hash" < ${hashRangeOf(ref).hi} AND x."content_hash" <> ${contentHash})`,
            ),
          ),
      )
      .onConflictDoNothing()
    // T2b-5: 同じ画像の取り消し（ほかの人の「画像の一覧」など）と重なると、足した・見つけた行が、答える前に消えることが
    // ある。最後に行がまだあるかを確かめ、無ければ1度だけ足し直す（中身も置き直す）。
    let row: Awaited<ReturnType<typeof draftByRefStmt>>[number] | undefined
    for (let attempt = 1; ; attempt++) {
      const [, found, state] = await batchAll(db, [
        insert,
        draftByRefStmt(db, id, ref),
        db.select({ deletedAt: artifacts.deletedAt }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
      ])
      row = found[0]
      // 同じ ID（中身の SHA-256 の頭の32字）で、中身が違う画像がもうある: 別の中身にすり替えず、断る（SPEC v05 T2a-7 の条件）。
      if (row && row.contentHash !== contentHash) {
        return c.json(
          apiError(
            'attachment_id_collision',
            'Another image with the same ID is already in this document. Nothing was added.',
            'Change the image slightly (for example, re-save it) and upload again.',
          ),
          API_STATUS.conflict,
        )
      }
      if (!row) {
        if (!state[0] || state[0].deletedAt !== null) return notFound(c)
        // 同時に上げた分で、合計の上限に当たった（TC-4）。
        const hit = await limitProblem(db, orgId, allowance.limits, {
          attachment: { contentHash, sizeBytes: bytes.byteLength },
        })
        if (hit) return c.json(hit, API_STATUS.forbidden)
        return c.json(
          apiError(
            'too_many_attachments',
            kind === 'slides'
              ? `A slide deck can have up to ${ATTACHMENTS_PER_DOC} images.`
              : `A document can have up to ${ATTACHMENTS_PER_DOC} images.`,
            kind === 'slides'
              ? 'Remove images that no version and no slide uses (DELETE /api/artifacts/:id/attachments/:attachmentId, or the cleanup), or split the slide deck.'
              : 'Remove images that no version and no part of the text uses (the image list in the editor, or DELETE /api/artifacts/:id/attachments/:attachmentId), or split the document.',
          ),
          API_STATUS.unprocessable,
        )
      }
      // 行を足した後で、中身がまだあるか（完全削除の片づけと重なったときの守り）。
      try {
        await ensureContent(bucket as R2Bucket, stored.key, bytes, { contentType: mediaType })
      } catch {
        console.error('attachments: checking the stored image failed')
      }
      if (attempt >= 2) break
      const [still] = await draftByRefStmt(db, id, ref)
      if (still) break
    }
    if (!row) return notFound(c)
    const created = row.rowId === rowId
    const view: AttachmentView = { id: ref, mediaType: row.mediaType, sizeBytes: row.sizeBytes }
    return c.json(view, created ? 201 : 200)
  })

  // -------------------------------------------------------------------------------------------
  // 読む（文書・デッキを読める人）
  // -------------------------------------------------------------------------------------------
  app.get('/artifacts/:id/attachments/:ref', async (c) => {
    const id = c.req.param('id')
    const ref = c.req.param('ref').toLowerCase()
    if (!isId(id) || !ATTACHMENT_REF_RE.test(ref)) return notFound(c)
    const db = c.get('db')
    const { decision, extras } = await authorizeWith(
      db,
      c.get('person'),
      id,
      'artifact.read',
      deps.now(),
      draftByRefStmt(db, id, ref),
    )
    if (!decision.ok) return refuse(c, decision)
    const row = extras[0][0]
    if (!row) return notFound(c)
    const etag = `"${row.contentHash}"`
    const common = {
      'Cache-Control': 'private, no-cache',
      ETag: etag,
      'Cross-Origin-Resource-Policy': 'same-origin',
    }
    if ((c.req.header('if-none-match') ?? '').split(',').some((v) => v.trim() === etag)) {
      return new Response(null, { status: 304, headers: common })
    }
    let object: R2ObjectBody | null
    try {
      object = await deps.bucket(c.env).get(contentKey(row.contentHash))
    } catch {
      console.error('attachments: reading an image failed')
      return c.json(
        apiError('attachment_unavailable', 'We could not read the image right now.', 'Try again in a moment.'),
        API_STATUS.unavailable,
      )
    }
    if (!object) {
      console.error('attachments: an image content is missing')
      return notFound(c)
    }
    // 種類は、上げたときに中身で確かめた値だけ（画像のどれか）。それ以外の行は、ファイルとして渡す。
    const image = (IMAGE_MEDIA_TYPES as readonly string[]).includes(row.mediaType)
    return new Response(object.body, {
      status: 200,
      headers: {
        ...common,
        'Content-Type': image ? row.mediaType : 'application/octet-stream',
        'Content-Disposition': image ? 'inline' : 'attachment',
        'Content-Length': String(object.size),
      },
    })
  })

  // -------------------------------------------------------------------------------------------
  // 一覧（編集以上。T2b-5）
  // -------------------------------------------------------------------------------------------
  app.get('/artifacts/:id/attachments', async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const allowed = await authorizeRemoval(c, deps, id)
    if ('response' in allowed) return allowed.response
    const db = c.get('db')
    const rows = await db
      .select({
        contentHash: attachments.contentHash,
        mediaType: attachments.mediaType,
        sizeBytes: attachments.sizeBytes,
        createdAt: attachments.createdAt,
        inVersion: sql<number>`CASE WHEN ${inSomeVersion(id)} THEN 1 ELSE 0 END`.as('in_version'),
      })
      .from(attachments)
      .where(and(eq(attachments.artifactId, id), isNull(attachments.versionNo)))
      .orderBy(asc(attachments.createdAt), asc(attachments.id))
    const body = await roomImages(c.env, id, c.get('person').userId, allowed.kind)
    if (!body.ok) return roomUnavailable(c)
    const images: AttachmentListItem[] = rows.map((r) => ({
      id: attachmentIdOf(r.contentHash),
      mediaType: r.mediaType,
      sizeBytes: r.sizeBytes,
      createdAt: r.createdAt,
      inBody: body.images.has(attachmentIdOf(r.contentHash)),
      inVersion: Number(r.inVersion) === 1,
    }))
    return c.json({ images, limit: ATTACHMENTS_PER_DOC })
  })

  // -------------------------------------------------------------------------------------------
  // 取り消す（編集以上。T2b-5）
  // -------------------------------------------------------------------------------------------
  app.delete('/artifacts/:id/attachments/:ref', writeLimit, async (c) => {
    const id = c.req.param('id')
    const ref = c.req.param('ref').toLowerCase()
    if (!isId(id) || !ATTACHMENT_REF_RE.test(ref)) return notFound(c)
    const allowed = await authorizeRemoval(c, deps, id)
    if ('response' in allowed) return allowed.response
    const db = c.get('db')
    const [draft] = await draftByRefStmt(db, id, ref)
    if (!draft) return notFound(c)
    const body = await roomImages(c.env, id, c.get('person').userId, allowed.kind)
    if (!body.ok) return roomUnavailable(c)
    if (body.images.has(ref)) return inUse(c, 'body')
    const removed = await removeDrafts(db, id, { ref }, allowed.who)
    if (removed.length === 0) {
      // 版に入っていた（版の写しと重なった）か、もう無い。
      const [still] = await db
        .select({ id: attachments.id })
        .from(attachments)
        .where(
          and(
            eq(attachments.artifactId, id),
            isNotNull(attachments.versionNo),
            gte(attachments.contentHash, hashRangeOf(ref).lo),
            lt(attachments.contentHash, hashRangeOf(ref).hi),
          ),
        )
        .limit(1)
      return still ? inUse(c, 'version') : notFound(c)
    }
    const settled = await settleRemoved(c, deps, id, allowed.kind, removed, allowed.who)
    if (settled.removed.length === 0) return inUse(c, 'body')
    return c.json({ id: ref, removed: true })
  })

  // -------------------------------------------------------------------------------------------
  // 使っていない画像を、まとめて取り消す（編集以上。T2b-5）
  // -------------------------------------------------------------------------------------------
  app.post('/artifacts/:id/attachments/cleanup', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!isId(id)) return notFound(c)
    const allowed = await authorizeRemoval(c, deps, id)
    if ('response' in allowed) return allowed.response
    const db = c.get('db')
    const body = await roomImages(c.env, id, c.get('person').userId, allowed.kind)
    if (!body.ok) return roomUnavailable(c)
    const removed = await removeDrafts(db, id, { keep: [...body.images], limit: CLEANUP_MAX }, allowed.who)
    const settled = await settleRemoved(c, deps, id, allowed.kind, removed, allowed.who)
    // まだ残っている「使っていない画像」の数（次の回で消せる）。
    const [left] = await db
      .select({ n: sql<number>`COUNT(*)` })
      .from(attachments)
      .where(
        and(
          eq(attachments.artifactId, id),
          isNull(attachments.versionNo),
          sql`substr("attachments"."content_hash", 1, 32) NOT IN (SELECT "value" FROM json_each(${JSON.stringify([...body.images])}))`,
          sql`NOT ${inSomeVersion(id)}`,
        ),
      )
    return c.json({
      removed: settled.removed.map((r) => attachmentIdOf(r.contentHash)),
      remaining: Number(left?.n ?? 0),
    })
  })

  return app
}

export const attachmentRoutes = createAttachmentRoutes()
