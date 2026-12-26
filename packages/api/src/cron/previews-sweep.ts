// 一覧のカードの下見を、後から埋める（SPEC_thumbs_v01 5.4 (2)。TH-3）。1時間に1回。
//
// 対象: 版が1つ以上ある文書（`current_version` > 0。ごみ箱は除く）で、下見の行が無い・形の版 `v` が古い・元にした `rev` が今の版の
// `rev` より古いもの。新しく直された順に、1回 200 件まで、または 20 秒まで。
// 今の版の中身を R2 から読み（中身のハッシュを確かめてから）、部屋と同じ `buildPreview` で作り、「新しい方が勝つ」文で書く
// （部屋が後から書いた新しい行は上書きされない）。部屋は起こさない。版がまだ無い文書は、部屋の道が受け持つ。
// 作れなかった文書は `json = NULL` で書く（印。同じ `v`・同じ `rev` では作り直さない）。版の中身が R2 に無い・ハッシュが合わない・
// 読めない形のときも、同じ印を付ける（直らない失敗。印が無いと、毎時、新しい順の先頭で読み直し続け、見回りが進まなくなる）。
// R2 を読む途中で例外が出たとき（一時の失敗かもしれない）だけは、印を付けずに次の回へ回す。
// 書き込み止め（WRITE_FREEZE=1）の間は、何もしない。記録には、文書の ID と「作れなかった」だけを出す（中身は出さない）。

import { type ArtifactKind, isArtifactKind } from '@app/shared'
import { PREVIEW_VERSION } from '@app/shared/preview'
import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { primaryDb } from '../db/client'
import { withVersionDoc } from '../doc/read/form'
import { previewJson, tryBuildPreview } from '../lib/preview'
import { previewUpsert } from '../lib/preview/store'
import { sha256HexOfBytes } from '../lib/storage'
import { CRON, type CronJob } from './types'

export const PREVIEWS_SWEEP_LIMIT = 200
export const PREVIEWS_SWEEP_BUDGET_MS = 20_000

const READABLE_FORMAT = /^yjs-update-v1(;|$)/

export interface PreviewsSweepDeps {
  db: DrizzleD1Database
  bucket: Pick<R2Bucket, 'get'>
  now(): number
  limit?: number
  budgetMs?: number
}

export interface PreviewsSweepReport {
  /** 書いた行（要約あり・NULL の印の両方）。 */
  written: number
  /** 作れなかった・版の中身が無いか壊れていた（NULL の印を書いた）数。 */
  failed: number
  /** R2 を読む途中で例外が出て、書かなかった数（次の回にもう1度）。 */
  skipped: number
  /** 時間か件数で止まったか。 */
  stopped: boolean
}

interface Target {
  id: string
  kind: string
  rev: number
  storageKey: string
  contentHash: string
  contentFormat: string
}

/** 対象を、新しく直された順に引く。 */
async function targets(db: DrizzleD1Database, limit: number): Promise<Target[]> {
  const rows = await db.all<{
    id: string
    kind: string
    rev: number
    storage_key: string
    content_hash: string
    content_format: string
  }>(sql`SELECT a."id", a."kind_v2" AS "kind", v."rev", v."storage_key", v."content_hash", v."content_format"
    FROM "artifacts" a
    JOIN "versions" v ON v."artifact_id" = a."id" AND v."version_no" = a."current_version"
    LEFT JOIN "artifact_previews" p ON p."artifact_id" = a."id"
    WHERE a."current_version" > 0 AND a."deleted_at" IS NULL
      AND (p."artifact_id" IS NULL OR p."v" < ${PREVIEW_VERSION} OR (p."v" = ${PREVIEW_VERSION} AND p."rev" < v."rev"))
    ORDER BY a."updated_at" DESC, a."id"
    LIMIT ${limit}`)
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    rev: Number(r.rev),
    storageKey: r.storage_key,
    contentHash: r.content_hash,
    contentFormat: r.content_format,
  }))
}

/** 版の中身を読む。無い・ハッシュが合わない・読めない形なら null。 */
async function versionBytes(bucket: Pick<R2Bucket, 'get'>, t: Target): Promise<Uint8Array | null> {
  if (!READABLE_FORMAT.test(t.contentFormat)) return null
  const object = await bucket.get(t.storageKey)
  if (!object) return null
  const bytes = new Uint8Array(await object.arrayBuffer())
  return (await sha256HexOfBytes(bytes)) === t.contentHash ? bytes : null
}

export async function sweepPreviews(deps: PreviewsSweepDeps): Promise<PreviewsSweepReport> {
  const started = deps.now()
  const budget = deps.budgetMs ?? PREVIEWS_SWEEP_BUDGET_MS
  const limit = deps.limit ?? PREVIEWS_SWEEP_LIMIT
  const report: PreviewsSweepReport = { written: 0, failed: 0, skipped: 0, stopped: false }
  const list = await targets(deps.db, limit)
  if (list.length >= limit) report.stopped = true
  for (const t of list) {
    if (deps.now() - started >= budget) {
      report.stopped = true
      break
    }
    if (!isArtifactKind(t.kind)) continue
    let bytes: Uint8Array | null
    try {
      bytes = await versionBytes(deps.bucket, t)
    } catch {
      // 一時の失敗かもしれないので、印を付けずに次の回へ。
      report.skipped++
      console.error(`previews-sweep: reading the version content failed (artifact ${t.id})`)
      continue
    }
    let json: string | null = null
    let ok = bytes !== null
    if (bytes === null) {
      console.error(`previews-sweep: the version content is missing or does not match its hash (artifact ${t.id})`)
    } else {
      const b = bytes
      try {
        const built = withVersionDoc(b, (doc) => tryBuildPreview(t.kind as ArtifactKind, doc))
        ok = built.ok
        json = built.ok ? previewJson(built.preview) : null
      } catch {
        ok = false
      }
      if (!ok) console.error(`previews-sweep: building the preview failed (artifact ${t.id})`)
    }
    if (!ok) report.failed++
    await previewUpsert(deps.db, {
      artifactId: t.id,
      rev: t.rev,
      v: PREVIEW_VERSION,
      json,
      at: deps.now(),
      from: 'sweep',
    })
    report.written++
  }
  return report
}

export const previewsSweep: CronJob = {
  name: 'previews-sweep',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    await sweepPreviews({ db: primaryDb(env.DB), bucket: env.FILES, now: () => Date.now() })
  },
}
