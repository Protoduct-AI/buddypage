// 下見の要約を D1 に書く文（SPEC_thumbs_v01 5.1。TH-2）。部屋（room/preview-wake.ts）と cron（cron/previews-sweep.ts）が使う。
//
// 書く人は2つ:
// - cron（`from: 'sweep'`。保存した版から作る）は「新しい方が勝つ」: 形の版 `v` が上なら勝つ。同じ `v` なら、元にした改訂番号
//   `rev` が同じか上なら勝つ。部屋と重なっても、古い版の要約で、部屋が書いた新しい行を上書きしない。
// - 部屋（`from: 'room'`。いま開いている中身から作る）は、中身のいちばん新しい持ち主なので、形の版 `v` が同じか上なら必ず勝つ。
//   部屋の保存が消えて版から始め直すと、部屋の `rev` は 0 から数え直しになる（行の `rev` より小さい）。それでも書けるように、
//   行の番号は `MAX(元の番号 + 1, 部屋の番号)` にして、下がらないようにする（画面は番号で下見を取り直すので、番号は書くたびに進む。
//   cron は番号の下がった行を「古い」と見ないので、部屋の新しい中身を古い版で上書きしない）。
// 文書の行が無い（完全に消した後に遅れて届いた）ときは、何も書かない（外部キーで落とさない）。

import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'

export interface PreviewWrite {
  artifactId: string
  rev: number
  v: number
  /** 要約の JSON。作れなかった・空なら null（一覧は飾り）。 */
  json: string | null
  at: number
  /** 書く人（上の決まり）。 */
  from: 'room' | 'sweep'
}

/** 1行を書く文（`await` で流す。`db.batch` にも入れられる）。 */
export function previewUpsert(db: DrizzleD1Database, w: PreviewWrite) {
  if (w.from === 'room') {
    return db.run(sql`INSERT INTO "artifact_previews" ("artifact_id", "rev", "v", "json", "updated_at")
    SELECT ${w.artifactId}, ${w.rev}, ${w.v}, ${w.json}, ${w.at}
    WHERE EXISTS (SELECT 1 FROM "artifacts" a WHERE a."id" = ${w.artifactId})
    ON CONFLICT ("artifact_id") DO UPDATE SET
      "rev" = MAX("artifact_previews"."rev" + 1, excluded."rev"), "v" = excluded."v", "json" = excluded."json",
      "updated_at" = excluded."updated_at"
    WHERE excluded."v" >= "artifact_previews"."v"`)
  }
  return db.run(sql`INSERT INTO "artifact_previews" ("artifact_id", "rev", "v", "json", "updated_at")
    SELECT ${w.artifactId}, ${w.rev}, ${w.v}, ${w.json}, ${w.at}
    WHERE EXISTS (SELECT 1 FROM "artifacts" a WHERE a."id" = ${w.artifactId})
    ON CONFLICT ("artifact_id") DO UPDATE SET
      "rev" = excluded."rev", "v" = excluded."v", "json" = excluded."json", "updated_at" = excluded."updated_at"
    WHERE excluded."v" > "artifact_previews"."v"
      OR (excluded."v" = "artifact_previews"."v" AND excluded."rev" >= "artifact_previews"."rev")`)
}
