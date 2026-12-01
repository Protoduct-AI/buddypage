// R2 の置き場（束ね `FILES`）。**鍵は、中身のハッシュ**（SPEC 5.1「同じ中身は1つにまとまる」）。
// 版の写し（T1-7a）と、添付（段2a）が、ここを通して置く。T1-5a は、完全に消すときの片づけに使う。
//
// 元にしたもの: Glance の packages/api/src/lib/storage.ts の `deleteKeys`（1回 1000 個までに分けて消す）と、
// lib/object-read.ts（キャッシュつきの読み出し）。MIT。NOTICE の 1.1。
// Glance は「1つの中身は、1つの行だけが指す」作りだった（複製のときに中身も写す）。ここは逆で、同じ中身を
// 何個の行が指してもよい。だから、**消すのは、どの行からも指されなくなった中身だけ**にする。
//
// 決まり:
// - 鍵は `contentKey(hash)`（`sha256/<64字の16進>`）。**鍵は、中身のハッシュだけで決まる**（同じ鍵なら同じ中身）。
//   片づけ（`deleteArtifactObjects` の `referencedElsewhere`）は、この決まりに頼って、ハッシュの索引で「ほかから指されているか」を引く。
// - 置くとき（T1-7a ほか）: `putContent` で置く → 表に行を足す → `ensureContent` で、まだあることを確かめる。
//   中身が消えていれば置き直せる。別の更新が同じ鍵を新しく参照する処理との順序づけは、書き手側でも決める必要がある。
// - R2 の消去は、1回 1000 個まで（"Up to 1000 keys may be deleted per call."）。読み・書き・消去は、すぐに
//   反映される（"R2 provides strong global consistency for reads, writes, deletes, and list operations."）。
//   https://developers.cloudflare.com/r2/api/workers/workers-api-reference/ （2026-11-24 に確かめた）
//   無い鍵を消したときの動きは、この資料に書かれていない。手元の workerd では、失敗しなかった
//   （test/workerd/artifacts.test.ts）。

import { type SQL, and, asc, eq, gt, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { artifacts, attachments, versions } from '../db/schema'
import { batchAll } from './d1'

/** 鍵の頭。 */
export const CONTENT_KEY_PREFIX = 'sha256/'
/** R2 の1回の消去で渡せる鍵の数。 */
export const R2_DELETE_MAX_KEYS = 1000
/** Reserved deleted_at value for artifacts whose contents may already be gone. */
export const PURGE_CLAIMED = -1

const HASH_PATTERN = /^[0-9a-f]{64}$/

/** 中身のハッシュ（SHA-256 の16進）から、R2 の鍵を作る。 */
export function contentKey(contentHash: string): string {
  if (!HASH_PATTERN.test(contentHash)) throw new Error('contentKey: not a SHA-256 hex digest')
  return `${CONTENT_KEY_PREFIX}${contentHash}`
}

/** バイト列の SHA-256（16進）。 */
export async function sha256HexOfBytes(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as ArrayBuffer)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export interface StoredContent {
  /** R2 の鍵。 */
  key: string
  /** 中身の SHA-256（16進）。 */
  contentHash: string
  sizeBytes: number
}

/**
 * 中身を置く。鍵は、中身のハッシュ。**もうあっても、置き直す**（同じ中身なので、結果は同じ。「あるから置かない」
 * にすると、片づけと重なったときに、消える中身を指す行ができる）。
 */
export async function putContent(
  bucket: R2Bucket,
  bytes: ArrayBuffer | Uint8Array,
  options: { contentType?: string } = {},
): Promise<StoredContent> {
  const contentHash = await sha256HexOfBytes(bytes)
  const key = contentKey(contentHash)
  await bucket.put(key, bytes, options.contentType ? { httpMetadata: { contentType: options.contentType } } : undefined)
  return { key, contentHash, sizeBytes: bytes.byteLength }
}

/** 表に行を足した後で呼ぶ: 中身がまだあることを確かめ、無ければ置き直す。置き直したら true。 */
export async function ensureContent(
  bucket: R2Bucket,
  key: string,
  bytes: ArrayBuffer | Uint8Array,
  options: { contentType?: string } = {},
): Promise<boolean> {
  if ((await bucket.head(key)) !== null) return false
  if (contentKey(await sha256HexOfBytes(bytes)) !== key) throw new Error('Cannot repair content under a different hash')
  await bucket.put(key, bytes, options.contentType ? { httpMetadata: { contentType: options.contentType } } : undefined)
  return true
}

/** 鍵を名指しして消す（1回 1000 個までに分ける）。Glance の `deleteKeys`。 */
export async function deleteKeys(bucket: R2Bucket, keys: readonly string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += R2_DELETE_MAX_KEYS) {
    await bucket.delete(keys.slice(i, i + R2_DELETE_MAX_KEYS))
  }
}

/**
 * 「この中身（ハッシュ `hash`・鍵 `key`）を、**ほかの、生きている**文書・ボードの行が指している」条件。
 * 完全に消すときに、R2 から消してよいのは、これが成り立たない中身だけ。
 *
 * 「ほかから指されている」は、ハッシュの索引（`versions_content_hash`）で引き、鍵も同じことを確かめる。
 * 添付は、鍵の列を持たないので、鍵は `contentKey(ハッシュ)`。消し始めた（削除中の印の）文書・ボードは数えない。
 * 列は、表の名前つきの文字で書いてある（Drizzle は、SELECT の中で列の名前から表の名前を外すため）。
 */
function referencedElsewhere(artifactId: string, hash: SQL, key: SQL): SQL {
  return sql`(
    EXISTS (
      SELECT 1 FROM "versions" o JOIN "artifacts" live ON live."id" = o."artifact_id"
      WHERE live."deleted_at" IS NOT ${PURGE_CLAIMED} AND o."content_hash" = ${hash} AND o."storage_key" = ${key}
        AND o."artifact_id" <> ${artifactId}
    )
    OR EXISTS (
      SELECT 1 FROM "attachments" oa JOIN "artifacts" live ON live."id" = oa."artifact_id"
      WHERE live."deleted_at" IS NOT ${PURGE_CLAIMED} AND oa."content_hash" = ${hash}
        AND (${CONTENT_KEY_PREFIX} || oa."content_hash") = ${key} AND oa."artifact_id" <> ${artifactId}
    )
  )`
}

/**
 * 版の行を、番号の順に1ページ。`free` は、ほかから指されていない（R2 から消してよい）か。
 * Drizzle の組み立てで書く（batch の中で流すため。生の `db.all(sql)` は、手元の SQLite では組み立てた時点で流れる）。
 */
function versionPageStatement(db: DrizzleD1Database, artifactId: string, after: number, limit: number) {
  const hash = sql`"versions"."content_hash"`
  const key = sql`"versions"."storage_key"`
  return db
    .select({
      n: versions.versionNo,
      key: versions.storageKey,
      free: sql<number>`CASE WHEN ${referencedElsewhere(artifactId, hash, key)} THEN 0 ELSE 1 END`.as('free'),
    })
    .from(versions)
    .where(and(eq(versions.artifactId, artifactId), gt(versions.versionNo, after)))
    .orderBy(asc(versions.versionNo))
    .limit(limit)
}

/** 添付の行を、ID の順に1ページ。 */
function attachmentPageStatement(db: DrizzleD1Database, artifactId: string, after: string | null, limit: number) {
  const hash = sql`"attachments"."content_hash"`
  const key = sql`(${CONTENT_KEY_PREFIX} || "attachments"."content_hash")`
  return db
    .select({
      id: attachments.id,
      key: sql<string>`${key}`.as('key'),
      free: sql<number>`CASE WHEN ${referencedElsewhere(artifactId, hash, key)} THEN 0 ELSE 1 END`.as('free'),
    })
    .from(attachments)
    .where(and(eq(attachments.artifactId, artifactId), after === null ? undefined : gt(attachments.id, after)))
    .orderBy(asc(attachments.id))
    .limit(limit)
}

/**
 * 消しかけの続きの位置（fix 58）。版は番号の順、添付は ID の順に消していき、どこまで済んだかを持つ。
 * 文書の行（`artifacts.purge_progress`）に持つ。入れるのは番号・ID・真偽だけ（鍵やハッシュは入れない）。
 */
export interface ObjectsCursor {
  /** この番号までの版は済み。 */
  versionsAfter: number
  versionsDone: boolean
  /** この ID までの添付は済み（null なら、まだ1つも）。 */
  attachmentsAfter: string | null
  attachmentsDone: boolean
}

export const OBJECTS_CURSOR_START: ObjectsCursor = {
  versionsAfter: 0,
  versionsDone: false,
  attachmentsAfter: null,
  attachmentsDone: false,
}

/** 記録から読んだ値を、続きの位置にする。形が違えば、はじめから（何回消しても同じ結果なので、困らない）。 */
export function toObjectsCursor(value: unknown): ObjectsCursor {
  if (typeof value !== 'object' || value === null) return { ...OBJECTS_CURSOR_START }
  const v = value as Record<string, unknown>
  const ok =
    typeof v.versionsAfter === 'number' &&
    Number.isInteger(v.versionsAfter) &&
    v.versionsAfter >= 0 &&
    typeof v.versionsDone === 'boolean' &&
    (v.attachmentsAfter === null || typeof v.attachmentsAfter === 'string') &&
    typeof v.attachmentsDone === 'boolean'
  if (!ok) return { ...OBJECTS_CURSOR_START }
  return {
    versionsAfter: v.versionsAfter as number,
    versionsDone: v.versionsDone as boolean,
    attachmentsAfter: v.attachmentsAfter as string | null,
    attachmentsDone: v.attachmentsDone as boolean,
  }
}

export interface ObjectsPurge {
  /** この呼び出しで R2 から消した鍵。 */
  keys: string[]
  /** 版と添付の分を、全部消し終えたか。 */
  done: boolean
  /** 次に続ける位置（`done` なら、終わりの位置）。 */
  cursor: ObjectsCursor
  /** 外へ出した要求の数（D1 の問い合わせと R2 の消去）。 */
  calls: number
}

/**
 * その文書・ボードだけが指している中身を、R2 から消す（版は番号の順、添付は ID の順に、1ページずつ）。
 * **表の行を消す前に呼ぶ**（先に行を消すと、鍵が分からなくなり、途中で落ちたときに中身が残る）。
 * 何回呼んでも困らない（もう無い鍵を消すだけ）。
 *
 * fix 58: `maxCalls`（外へ出してよい要求の数）に届く前に止め、`done: false` と続きの位置（`cursor`）を返す。
 * 次の回は `from` に、その位置を渡して続ける（1つの文書・ボードの中身が多く、1回の予算に収まらなくても、
 * 回を重ねれば必ず終わる）。1ページは、R2 の1回の消去の上限（1000）まで。
 */
export async function deleteArtifactObjects(
  db: DrizzleD1Database,
  bucket: Pick<R2Bucket, 'delete'>,
  artifactId: string,
  options: { maxCalls?: number; from?: ObjectsCursor; pageSize?: number } = {},
): Promise<ObjectsPurge> {
  const maxCalls = options.maxCalls ?? Number.POSITIVE_INFINITY
  const pageSize = Math.min(options.pageSize ?? R2_DELETE_MAX_KEYS, R2_DELETE_MAX_KEYS)
  const cursor: ObjectsCursor = { ...(options.from ?? OBJECTS_CURSOR_START) }
  const deleted = new Set<string>()
  let calls = 0
  // 1ページに、読む1回と消す1回。
  const fits = () => calls + 2 <= maxCalls
  const removeFree = async (rows: { key: string; free: number }[]) => {
    const keys = [...new Set(rows.filter((r) => Number(r.free) === 1).map((r) => r.key))].filter((k) => !deleted.has(k))
    if (keys.length === 0) return
    calls += 1
    await bucket.delete(keys)
    for (const key of keys) deleted.add(key)
  }
  const result = (done: boolean): ObjectsPurge => ({ keys: [...deleted], done, cursor, calls })

  const advanceVersions = (rows: { n: number }[], size: number) => {
    const last = rows.at(-1)
    if (last) cursor.versionsAfter = Number(last.n)
    if (rows.length < size) cursor.versionsDone = true
  }
  const advanceAttachments = (rows: { id: string }[], size: number) => {
    const last = rows.at(-1)
    if (last) cursor.attachmentsAfter = last.id
    if (rows.length < size) cursor.attachmentsDone = true
  }
  while (!cursor.versionsDone || !cursor.attachmentsDone) {
    if (!fits()) return result(false)
    calls += 1
    if (!cursor.versionsDone && !cursor.attachmentsDone) {
      // 両方が残っている間は、1回の batch で半分ずつ読む（1回の消去は 1000 個まで。要求の数を増やさない）。
      const half = Math.max(1, Math.floor(pageSize / 2))
      const [versionRows, attachmentRows] = await batchAll(db, [
        versionPageStatement(db, artifactId, cursor.versionsAfter, half),
        attachmentPageStatement(db, artifactId, cursor.attachmentsAfter, half),
      ] as const)
      await removeFree([...versionRows, ...attachmentRows])
      advanceVersions(versionRows, half)
      advanceAttachments(attachmentRows, half)
    } else if (!cursor.versionsDone) {
      const rows = await versionPageStatement(db, artifactId, cursor.versionsAfter, pageSize)
      await removeFree(rows)
      advanceVersions(rows, pageSize)
    } else {
      const rows = await attachmentPageStatement(db, artifactId, cursor.attachmentsAfter, pageSize)
      await removeFree(rows)
      advanceAttachments(rows, pageSize)
    }
  }
  return result(true)
}

/**
 * 中身のハッシュのうち、**どれかの生きている**文書・ボード（自分も含む。消し始めた `PURGE_CLAIMED` は数えない。ごみ箱の中は
 * 数える＝戻せるため）の版の行か添付の行が指しているもの（T2b-5）。`referencedElsewhere` と同じ決まりで、自分を外さない形。
 */
export async function contentsInUse(db: DrizzleD1Database, hashes: readonly string[]): Promise<Set<string>> {
  const list = [...new Set(hashes)].filter((h) => HASH_PATTERN.test(h))
  if (list.length === 0) return new Set()
  const json = JSON.stringify(list)
  const [byVersion, byAttachment] = await batchAll(db, [
    db
      .select({ hash: versions.contentHash })
      .from(versions)
      .innerJoin(artifacts, eq(artifacts.id, versions.artifactId))
      .where(
        and(
          sql`${versions.contentHash} IN (SELECT "value" FROM json_each(${json}))`,
          sql`${versions.storageKey} = (${CONTENT_KEY_PREFIX} || ${versions.contentHash})`,
          sql`${artifacts.deletedAt} IS NOT ${PURGE_CLAIMED}`,
        ),
      ),
    db
      .select({ hash: attachments.contentHash })
      .from(attachments)
      .innerJoin(artifacts, eq(artifacts.id, attachments.artifactId))
      .where(
        and(
          sql`${attachments.contentHash} IN (SELECT "value" FROM json_each(${json}))`,
          sql`${artifacts.deletedAt} IS NOT ${PURGE_CLAIMED}`,
        ),
      ),
  ] as const)
  return new Set([...byVersion, ...byAttachment].map((r) => r.hash))
}

export interface ContentRelease {
  /** R2 から消した中身のハッシュ。 */
  deleted: string[]
  /** 消した後に、ほかの行が指し始めていたので、置き直した中身のハッシュ。 */
  restored: string[]
}

/**
 * 行を消した後で呼ぶ（T2b-5 の画像の取り消し。SPEC v06 R12）: **どの行からも指されていない**中身だけを R2 から消す。
 * ほかの文書と分け合う中身（同じ画像を別の文書でも使っている）は消さない。
 *
 * 行き違いの守り: ほかの文書が同じ中身を今まさに上げている（R2 に置く → 行を足す → まだあるか確かめる）と、
 * 「指されていない」と見た後、消す前に、その行が足されて確かめも済むことがある。そこで、消す前に中身を読んで持ち、
 * 消した後に指す行をもう一度確かめ、指されていれば置き直す。消した後に確かめる上げ手は、自分で置き直す（`ensureContent`）。
 * 中身は1つずつ扱い、持つのは1つ分（最大で `ATTACHMENT_MAX_BYTES`）だけ。
 */
export async function releaseContents(
  db: DrizzleD1Database,
  bucket: Pick<R2Bucket, 'get' | 'put' | 'delete'>,
  hashes: readonly string[],
): Promise<ContentRelease> {
  const wanted = [...new Set(hashes)].filter((h) => HASH_PATTERN.test(h))
  if (wanted.length === 0) return { deleted: [], restored: [] }
  const used = await contentsInUse(db, wanted)
  const free = wanted.filter((h) => !used.has(h))
  if (free.length === 0) return { deleted: [], restored: [] }
  // 1つずつ「読む → 消す → 確かめ直す → 要れば置き直す」（レビュー1: まとめて読んで持つと、片づけ（40 個）と大きい画像
  // （10 MiB）が重なって、Worker のメモリーを越える）。持つのは、いつも1つ分だけ。
  const deleted: string[] = []
  const restored: string[] = []
  for (const hash of free) {
    const key = contentKey(hash)
    const object = await bucket.get(key)
    if (!object) continue
    let bytes: Uint8Array | null = new Uint8Array(await object.arrayBuffer())
    const contentType = object.httpMetadata?.contentType
    await bucket.delete(key)
    if ((await contentsInUse(db, [hash])).has(hash)) {
      await bucket.put(key, bytes, contentType ? { httpMetadata: { contentType } } : undefined)
      restored.push(hash)
    } else {
      deleted.push(hash)
    }
    bytes = null
  }
  return { deleted, restored }
}

/** 部屋の修復が外した記録を退避する場所（room/repair.ts）。完全に消すときに、この下も全部消す。 */
export const roomQuarantinePrefix = (artifactId: string): string => `room-quarantine/${artifactId}/`

/**
 * 修復で退避した記録（本文のかけら）を、その文書・ボードの分だけ消す。消した数を返す。
 * 1000 個ずつ「読んで、消す」を、無くなるまで繰り返す。いつも頭から読み直す（R2 の一覧は、消したものを
 * すぐに外す。"R2 provides strong global consistency for reads, writes, deletes, and list operations."）ので、
 * 位置はずれず、途中で止めても、次の回が続きから消せる。
 * fix 58: `maxCalls` に届く前に止め、`done: false` を返す。
 */
export async function deleteRoomQuarantine(
  bucket: Pick<R2Bucket, 'list' | 'delete'>,
  artifactId: string,
  options: { maxCalls?: number } = {},
): Promise<{ deleted: number; done: boolean; calls: number }> {
  const maxCalls = options.maxCalls ?? Number.POSITIVE_INFINITY
  const prefix = roomQuarantinePrefix(artifactId)
  let deleted = 0
  let calls = 0
  for (;;) {
    if (calls + 2 > maxCalls) return { deleted, done: false, calls }
    calls += 1
    const page = await bucket.list({ prefix, limit: R2_DELETE_MAX_KEYS })
    const keys = page.objects.map((object) => object.key)
    if (keys.length === 0) return { deleted, done: true, calls }
    calls += 1
    await bucket.delete(keys)
    deleted += keys.length
    if (!page.truncated) return { deleted, done: true, calls }
  }
}

// ---------------------------------------------------------------------------------------------
// キャッシュつきの読み出し（Glance の lib/object-read.ts。中身は変えていない。鍵の名前だけ変えた）。
// 鍵が中身のハッシュなので、同じ鍵の中身は変わらない。だから、消すまでは、いつまでも覚えてよい。
// **権限の確かめは、呼ぶ側が先に済ませる**（ここは、鍵が分かれば読める。公開リンクの添付の取得（T1-6a）は、
// 毎回 `authorizeLink` を通してから呼ぶ）。
// ---------------------------------------------------------------------------------------------

/** Workers の Cache API のうち、ここで使う部分。 */
export type CacheLike = {
  match(key: string): Promise<Response | undefined>
  put(key: string, response: Response): Promise<void>
}

type StoredBody = ReadableStream | Uint8Array

/** R2 の束ねのうち、ここで使う部分。 */
export type BucketLike = {
  get(key: string): Promise<{ body: StoredBody; httpEtag: string } | null>
}

/** 変わらない中身の Cache-Control。 */
export const IMMUTABLE = 'public, max-age=31536000, immutable'

/** キャッシュの鍵（中の URL）。鍵の区切りごとに符号化するので、`#`・`?`・`%` を含む鍵が混ざらない。 */
export function storageCacheKey(storageKey: string): string {
  return `https://object-cache.internal/${storageKey.split('/').map(encodeURIComponent).join('/')}`
}

function teeBody(body: StoredBody): [StoredBody, StoredBody] {
  return body instanceof ReadableStream ? body.tee() : [body, body]
}

export type FullRead = { body: StoredBody; etag: string }

/**
 * 中身を、まるごと読む。キャッシュがあれば先に見る。無ければ（キャッシュが壊れていても）R2 から1回読み、
 * 答えを流しながら、キャッシュを温める（`defer` は、本番では `waitUntil`）。温めの失敗は、外に出さない。
 * 中身が無ければ null。
 */
export async function readFullObject(
  cache: CacheLike | null,
  bucket: BucketLike,
  storageKey: string,
  contentTypeHeader: string,
  defer: (p: Promise<unknown>) => Promise<void>,
): Promise<FullRead | null> {
  const key = storageCacheKey(storageKey)
  if (cache) {
    let hit: Response | undefined
    try {
      hit = await cache.match(key)
    } catch {
      // キャッシュが使えなくても、R2 から読む。
    }
    if (hit?.body) return { body: hit.body, etag: hit.headers.get('etag') ?? '' }
  }
  const object = await bucket.get(storageKey)
  if (!object) return null
  const [clientBody, cacheBody] = teeBody(object.body)
  if (cache) {
    const stored = new Response(cacheBody as BodyInit, {
      headers: { etag: object.httpEtag, 'content-type': contentTypeHeader, 'cache-control': IMMUTABLE },
    })
    await defer(cache.put(key, stored).catch(() => {}))
  }
  return { body: clientBody, etag: object.httpEtag }
}
