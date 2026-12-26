// 規約などへの同意（TK-6）。差し込み口 `TermsSlot`（slots.ts）の答えを、本体が確かめ直して読む所。
// 読むのは app.ts の門（`requireTerms`）と routes/terms.ts と oauth/consent.ts だけ。
//
// 決まり（slots.ts の `TermsSlot` の頭と同じ）:
// - 画面のセッションの人だけに聞く。API キーと OAuth の券では聞かない（K7。エージェントを黙って止めない）。
// - 答えは形を確かめ直す。読めない形・投げた・答えないは「確かめられない」（閉じる側。呼ぶ側が 503）。

import type { Context } from 'hono'
import type { TermsDocument, TermsReference, TermsSlot } from '../slots'
import type { AppEnv } from '../types'

/** 一度に受ける文の数の上限（読めない大きな答えを受けない）。 */
export const MAX_TERMS_DOCUMENTS = 8
const KIND_RE = /^[a-z][a-z0-9_-]{0,31}$/
const VERSION_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
/** 同じオリジンの規約などのページの道だけ（`/legal/<名前>`。SPEC v08 2f 章 F15 の条件 (1)）。 */
const URL_RE = /^\/legal\/[a-z0-9][a-z0-9-]{0,63}$/
/** 英語の参考訳の道（`/legal/en/<名前>`。i18n の仕様 4.4 G2）。 */
const REFERENCE_URL_RE = /^\/legal\/en\/[a-z0-9][a-z0-9-]{0,63}$/

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim().length > 0 && [...v].length <= max ? v.trim() : null

/** 参考訳を確かめ直す。無い（null・undefined）は null、読めない形は false。 */
function readReference(value: unknown): TermsReference | null | false {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  const title = text(r.title, 100)
  const url = typeof r.url === 'string' && REFERENCE_URL_RE.test(r.url) && !r.url.includes('..') ? r.url : null
  const changes = r.changes === null || r.changes === undefined ? null : text(r.changes, 500)
  if (!title || !url) return false
  if (r.changes !== null && r.changes !== undefined && changes === null) return false
  return { title, url, changes }
}

/** 差し込み口の答えを確かめ直す。読めなければ null（呼ぶ側は 503）。 */
export function readTermsDocuments(value: unknown): TermsDocument[] | null {
  if (!Array.isArray(value) || value.length > MAX_TERMS_DOCUMENTS) return null
  const out: TermsDocument[] = []
  const kinds = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) return null
    const d = raw as Record<string, unknown>
    const kind = typeof d.kind === 'string' && KIND_RE.test(d.kind) ? d.kind : null
    const title = text(d.title, 100)
    const version = typeof d.version === 'string' && VERSION_RE.test(d.version) ? d.version : null
    const url = typeof d.url === 'string' && URL_RE.test(d.url) && !d.url.includes('..') ? d.url : null
    const changes = d.changes === null || d.changes === undefined ? null : text(d.changes, 500)
    const state = d.state === 'first' || d.state === 'updated' ? d.state : null
    const reference = readReference(d.reference)
    if (!kind || !title || !version || !url || state === null || reference === false || kinds.has(kind)) return null
    if (d.changes !== null && d.changes !== undefined && changes === null) return null
    kinds.add(kind)
    out.push({ kind, title, version, url, changes, ...(reference ? { reference } : {}), state })
  }
  return out
}

export type TermsCheck = { ok: true; pending: TermsDocument[] } | { ok: false }

/** その人（画面のセッション）のまだ同意していない文。差し込みが無ければ空。確かめられなければ `ok: false`。 */
export async function pendingTerms(c: Context<AppEnv>, slot: TermsSlot, userId: string): Promise<TermsCheck> {
  try {
    const env = c.env as unknown as Readonly<Record<string, unknown>>
    const pending = readTermsDocuments(await slot.pending({ env, db: c.get('db'), userId }))
    if (pending === null) {
      console.warn('terms: unreadable answer')
      return { ok: false }
    }
    return { ok: true, pending }
  } catch {
    console.warn('terms: check failed')
    return { ok: false }
  }
}

/** 送られた同意の本文 `{ accepted: [{ kind, version }] }` を読む。読めなければ null。 */
export function readAccepted(body: unknown): { kind: string; version: string }[] | null {
  if (typeof body !== 'object' || body === null) return null
  const keys = Object.keys(body)
  if (keys.length !== 1 || keys[0] !== 'accepted') return null
  const list = (body as { accepted: unknown }).accepted
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TERMS_DOCUMENTS) return null
  const out: { kind: string; version: string }[] = []
  const kinds = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'object' || item === null) return null
    const k = Object.keys(item).sort()
    if (k.length !== 2 || k[0] !== 'kind' || k[1] !== 'version') return null
    const { kind, version } = item as { kind: unknown; version: unknown }
    if (typeof kind !== 'string' || !KIND_RE.test(kind) || kinds.has(kind)) return null
    if (typeof version !== 'string' || !VERSION_RE.test(version)) return null
    kinds.add(kind)
    out.push({ kind, version })
  }
  return out
}
