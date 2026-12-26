// 一覧のカードの下見を取る口（SPEC_thumbs_v01 6.2。TH-4）。
//
//   GET /api/artifact-previews?ids=<ID>,<ID>,…   （24 個まで）
//   → 200 { "previews": { "<ID>": { "rev": 12, "data": { …Preview… } }, … } }
//
// 決まり:
// - 認証と権限は一覧と同じ: ログインの門を通り、`visibleArtifacts(person, now)` の条件を **同じ1つの SQL** に入れる（1件ずつ判定
//   しない。一覧と下見で権限がずれない）。下見は、中身と同じ重さの秘密として扱う。
// - 読めない ID・無い ID・ごみ箱の ID・下見の無い ID は、**答えに入らないだけ**（「有るが読めない」と「無い」を見分けさせない）。
// - ID が 25 個以上・形の違う ID・同じ ID の重なりは 400。
// - `Cache-Control: private, no-store`（答えは人ごと・権限ごと）。
// - 返す前に、形の版 `v` が今の版か、要約が決まりの形か（`checkPreview`）を見る（古い・壊れた要約は返さない → 画面は飾り）。
// - GET では何も書かない（脅威モデル P13。一覧を開いても、下見は作られない）。

import { PREVIEW_BATCH_MAX, PREVIEW_ID_RE, PREVIEW_VERSION, type Preview, checkPreview } from '@app/shared/preview'
import { apiError } from '@app/shared'
import { and, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { visibleArtifacts } from '../authz'
import { artifacts } from '../db/schema'
import type { AppEnv } from '../types'

export interface ArtifactPreviewsDeps {
  now(): number
}

export const ARTIFACT_PREVIEWS_DEPS: ArtifactPreviewsDeps = { now: () => Date.now() }

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const

/** `ids` を読む。だめなら null。 */
export function parsePreviewIds(raw: string | undefined): string[] | null {
  if (raw === undefined || raw === '') return null
  const ids = raw.split(',')
  if (ids.length > PREVIEW_BATCH_MAX) return null
  if (!ids.every((id) => PREVIEW_ID_RE.test(id))) return null
  if (new Set(ids).size !== ids.length) return null
  return ids
}

export function createArtifactPreviewRoutes(deps: ArtifactPreviewsDeps = ARTIFACT_PREVIEWS_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  app.get('/artifact-previews', async (c) => {
    const ids = parsePreviewIds(c.req.query('ids'))
    if (!ids) {
      return c.json(
        apiError(
          'bad_request',
          `ids must be 1 to ${PREVIEW_BATCH_MAX} different artifact IDs separated by commas.`,
          'Ask for the cards you show, at most 24 at a time.',
        ),
        400,
        NO_STORE,
      )
    }
    const visible = visibleArtifacts(c.get('person'), deps.now())
    const idList = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )
    // 一覧と同じ条件を、同じ1つの文に入れる。主キーで引く。
    const rows = await c
      .get('db')
      .select({
        id: artifacts.id,
        rev: sql<number>`p."rev"`.as('preview_rev'),
        json: sql<string>`p."json"`.as('preview_json'),
      })
      .from(artifacts) // 別名を付けない（条件の中で "artifacts" という名前を使っている）
      .innerJoin(
        sql`"artifact_previews" p`,
        sql`p."artifact_id" = "artifacts"."id" AND p."json" IS NOT NULL AND p."v" = ${PREVIEW_VERSION}`,
      )
      .where(and(visible.where, sql`"artifacts"."id" IN (${idList})`))
    const previews: Record<string, { rev: number; data: Preview }> = {}
    for (const r of rows) {
      let data: Preview | null = null
      try {
        data = checkPreview(JSON.parse(r.json))
      } catch {
        data = null
      }
      if (data) previews[r.id] = { rev: Number(r.rev), data }
    }
    return c.json({ previews }, 200, NO_STORE)
  })
  return app
}

export const artifactPreviewRoutes = createArtifactPreviewRoutes()
