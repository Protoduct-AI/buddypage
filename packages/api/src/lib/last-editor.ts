// 最後に直した人（T2a-11。SPEC v05 の T2a-11 の行、v04 付録B の A1）。
//
// `artifacts` の5つの列（移行 0004）を、いつもここでまとめて書く（表に CHECK が無いので、形はここで守る）:
//   last_edited_at            直した時刻（ミリ秒）
//   last_editor_via           'session'（人）／'api_key'・'oauth'（エージェント）
//   last_editor_user_id       人。エージェントのときは、鍵・許可を出した人
//   last_editor_credential_id エージェントの鍵（API キーの ID か、OAuth の許可の ID）。外には出さない
//   last_editor_requested_by  頼んだ人（エージェントのとき）
//
// 書く所は3つ: 作ったとき（作った人。routes/artifacts.ts と doc_create）、部屋が本文の変更を記録したとき
// （room/last-edit.ts。人の打鍵は間引き、エージェントの書き込みは、その度）。サーバーの手当て（ID の付け直し、
// 保留の片づけ、形の変換）は、だれかが直したことにしない。
//
// 古い記録で新しい記録を上書きしない: 時刻が前の記録より古ければ書かない（部屋の送り直しが遅れて届いたとき）。
// 本文が変わったら `updated_at` も進める（一覧の「新しく直した順」と、MCP の `updatedAfter` が本文の変更を拾う。
// 表の定義の言葉「最後に変わった時刻（題・フォルダ・本文）」のとおり。段1は題とフォルダだけで進んでいた）。

import { eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ActorColumns } from '../db/actor'
import { artifacts } from '../db/schema'

/** 直した主体（サーバー自身は入らない）。 */
export interface EditorActor extends ActorColumns {
  actorVia: 'session' | 'api_key' | 'oauth'
  actorUserId: string
}

/** 表の5つの列の値。 */
export interface LastEditorColumns {
  lastEditedAt: number
  lastEditorVia: 'session' | 'api_key' | 'oauth'
  lastEditorUserId: string
  lastEditorCredentialId: string | null
  lastEditorRequestedBy: string | null
}

/** 主体と時刻から、5つの列を作る。書けない主体（サーバー自身・形の崩れ）なら null。 */
export function lastEditorColumns(actor: ActorColumns, at: number): LastEditorColumns | null {
  const editor = asEditor(actor)
  if (!editor || !Number.isSafeInteger(at) || at < 0) return null
  return {
    lastEditedAt: at,
    lastEditorVia: editor.actorVia,
    lastEditorUserId: editor.actorUserId,
    lastEditorCredentialId: editor.actorVia === 'session' ? null : editor.actorCredentialId,
    lastEditorRequestedBy: editor.actorVia === 'session' ? null : (editor.requestedBy ?? editor.actorUserId),
  }
}

const ID_MAX = 128
const isIdText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= ID_MAX

/**
 * 外から来た値（部屋に届く依頼の中身、部屋の保存）を、直した主体として読む。形が違えば null。
 * 人は `credential` と `requestedBy` を持たない。エージェントは `credential` を必ず持つ。
 */
export function asEditor(value: unknown): EditorActor | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (!isIdText(v.actorUserId)) return null
  if (v.actorVia === 'session') {
    if (v.actorCredentialId != null || v.requestedBy != null) return null
    return { actorVia: 'session', actorUserId: v.actorUserId, actorCredentialId: null, requestedBy: null }
  }
  if (v.actorVia === 'api_key' || v.actorVia === 'oauth') {
    if (!isIdText(v.actorCredentialId)) return null
    if (v.requestedBy != null && !isIdText(v.requestedBy)) return null
    return {
      actorVia: v.actorVia,
      actorUserId: v.actorUserId,
      actorCredentialId: v.actorCredentialId,
      requestedBy: (v.requestedBy as string | null | undefined) ?? v.actorUserId,
    }
  }
  return null
}

/** 2つの主体が同じか（同じ人、または同じ鍵で同じ人に頼まれたエージェント）。 */
export function sameEditor(a: EditorActor, b: EditorActor): boolean {
  return (
    a.actorVia === b.actorVia &&
    a.actorUserId === b.actorUserId &&
    a.actorCredentialId === b.actorCredentialId &&
    a.requestedBy === b.requestedBy
  )
}

/**
 * 本文が変わったことを記録する文。前の記録より古い時刻なら、何も変えない（遅れて届いた送り直し）。
 * `updated_at` は、進めるだけ（戻さない）。書けない主体なら null（呼ぶ側は書かない）。
 */
export function lastEditStatement(db: DrizzleD1Database, artifactId: string, actor: ActorColumns, at: number) {
  const cols = lastEditorColumns(actor, at)
  if (!cols) return null
  return db
    .update(artifacts)
    .set({ ...cols, updatedAt: sql`MAX(${artifacts.updatedAt}, ${at})` })
    .where(
      sql`${eq(artifacts.id, artifactId)} AND (${artifacts.lastEditedAt} IS NULL OR ${artifacts.lastEditedAt} <= ${at})`,
    )
}
