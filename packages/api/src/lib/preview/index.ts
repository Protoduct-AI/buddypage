// 一覧のカードの下見の要約を作る（SPEC_thumbs_v01 5.3）。部屋（room/preview-wake.ts）と cron（cron/previews-sweep.ts）が同じ関数を使う。
//
// `buildPreview(kind, doc)` は待ちのない関数（I/O なし）。中身の先頭だけを読み、決まりの形（`@app/shared/preview`）にして、
// 4096 バイトに収める。空・作れない（例外）・収まらないときは null（一覧は飾りに落ちる）。
// 記録には、種類と「作れなかった」だけを書く（中身は書かない。9.2）。

import type { ArtifactKind } from '@app/shared'
import { type Preview, checkPreview, fitPreview } from '@app/shared/preview'
import type * as Y from 'yjs'
import { boardPreview } from './board'
import { docPreview } from './doc'
import { pagePreview } from './page'
import { sheetPreview } from './sheet'
import { slidesPreview } from './slides'

const BUILDERS: Record<ArtifactKind, (doc: Y.Doc) => Preview | null> = {
  doc: docPreview,
  slides: slidesPreview,
  board: boardPreview,
  sheet: sheetPreview,
  page: pagePreview,
}

export type BuildResult = { ok: true; preview: Preview | null } | { ok: false }

/** 要約を作る。作れなかった（例外）ときは `{ ok: false }`（呼ぶ側は `json = NULL` で書く）。 */
export function tryBuildPreview(kind: ArtifactKind, doc: Y.Doc): BuildResult {
  const build = BUILDERS[kind]
  if (!build) return { ok: false }
  try {
    const raw = build(doc)
    if (raw === null) return { ok: true, preview: null }
    // 作る側も、描く側と同じ確かめを通す（決まりの外の値を書かない）。
    const checked = checkPreview(raw)
    return { ok: true, preview: checked ? fitPreview(checked) : null }
  } catch {
    console.error(`preview: building failed (kind=${kind})`)
    return { ok: false }
  }
}

/** 要約を作る。空・作れない・収まらないときは null。 */
export function buildPreview(kind: ArtifactKind, doc: Y.Doc): Preview | null {
  const r = tryBuildPreview(kind, doc)
  return r.ok ? r.preview : null
}

/** D1 に書く文字（null は `json = NULL`）。 */
export function previewJson(preview: Preview | null): string | null {
  return preview === null ? null : JSON.stringify(preview)
}
