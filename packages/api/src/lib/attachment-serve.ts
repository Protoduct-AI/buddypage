// 添付の中身を返す答え（TD-1。SPEC_files_v02 の 6.2）。文書の添付（routes/attachments.ts）が使い、公開リンクの添付（TD-5）も
// 同じものを呼ぶ（Range・HEAD・種類の表の決まりを2つに書かない）。**権限の確かめは、呼ぶ側が先に済ませる**（毎回）。
//
// 決まり:
// - 種類と `Content-Disposition` は lib/attachments.ts の `deliveryOf` の表（PDF はいつも `application/octet-stream` と
//   `attachment`。`inline` は画像と動画だけ）。名前は `filename*=UTF-8''…`。
// - ETag は行の中身のハッシュ（`"<sha256>"`）。R2 の etag は使わない（分けて上げた中身の etag は中身のハッシュではない）。
//   `If-None-Match` が合えば 304。
// - 途中から読む（動画のため）: `Accept-Ranges: bytes`。`Range: bytes=a-b`・`a-`・`-n` の1つだけ → 206 と `Content-Range`。
//   範囲が外なら 416 と `Content-Range: bytes */大きさ`。複数の範囲・形の崩れた範囲は 200 で全部（lib/range.ts）。
//   `If-Range` は、強い ETag が同じときだけ範囲で返す（R2 の条件は `If-Range` を見ないので、ここで見る）。違う ETag・
//   弱い ETag・日付なら 200 で全部。
// - HEAD は本文なしで、GET と同じ状態とヘッダー（R2 は `head` だけ）。
// - `Cache-Control: private, no-cache`、`Cross-Origin-Resource-Policy: same-origin`。CSP の sandbox と nosniff は
//   middleware/security-headers.ts が道から付ける。Workers のキャッシュ（`cache.enabled`）は使わない（Range を外すため）。
// - 大きさの全体は、行の `size_bytes`（上げる時に確かめた値）。範囲で読むときに R2 を2回引かないため。

import { deliveryOf } from './attachments'
import { decideRange } from './range'
import { contentKey } from './storage'

/** 返す行（下書きの行か、版の行）。 */
export interface ServedAttachment {
  contentHash: string
  mediaType: string
  sizeBytes: number
  fileName: string | null
}

export interface ServeRequest {
  method: string
  headers: Headers
  /** `?download=1`（画像・動画も `attachment` にする）。 */
  download: boolean
}

export type ServeOutcome = { ok: true; response: Response } | { ok: false; reason: 'missing' | 'unavailable' }

/** `If-Range` が、この ETag と同じ（強い比べ。日付と弱い ETag は合わない）。 */
export function ifRangeHolds(ifRange: string | null, etag: string): boolean {
  if (ifRange === null) return true
  return ifRange.trim() === etag
}

/**
 * 添付の中身の答えを作る。中身が R2 に無ければ `missing`（呼ぶ側が 404）、R2 が読めなければ `unavailable`（503）。
 * `extraHeaders` は呼ぶ側の上書き（公開リンクの `Cache-Control` など。種類・名前・範囲のヘッダーは上書きできない）。
 */
export async function serveAttachment(
  bucket: Pick<R2Bucket, 'get' | 'head'>,
  row: ServedAttachment,
  req: ServeRequest,
  extraHeaders: Record<string, string> = {},
): Promise<ServeOutcome> {
  const etag = `"${row.contentHash}"`
  const delivery = deliveryOf(
    { mediaType: row.mediaType, fileName: row.fileName, id: row.contentHash.slice(0, 32) },
    req.download,
  )
  const headers = new Headers({
    'Cache-Control': 'private, no-cache',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...extraHeaders,
  })
  headers.set('ETag', etag)
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Content-Type', delivery.contentType)
  headers.set('Content-Disposition', delivery.contentDisposition)
  if ((req.headers.get('if-none-match') ?? '').split(',').some((v) => v.trim() === etag)) {
    headers.delete('Content-Type')
    headers.delete('Content-Disposition')
    return { ok: true, response: new Response(null, { status: 304, headers }) }
  }
  const total = row.sizeBytes
  const rangeHeader = ifRangeHolds(req.headers.get('if-range'), etag)
    ? (req.headers.get('range') ?? undefined)
    : undefined
  const decision = decideRange(rangeHeader, total, headers)
  const key = contentKey(row.contentHash)
  const head = req.method === 'HEAD'
  try {
    if (decision.status === 416) {
      // 中身が無い行は、範囲の外でも 404（416 は中身があるときだけ）。
      if (!(await bucket.head(key))) return { ok: false, reason: 'missing' }
      headers.delete('Content-Disposition')
      return { ok: true, response: new Response(null, { status: 416, headers }) }
    }
    if (head) {
      const object = await bucket.head(key)
      if (!object) return { ok: false, reason: 'missing' }
      if (decision.status === 200) headers.set('Content-Length', String(object.size))
      return { ok: true, response: new Response(null, { status: decision.status, headers }) }
    }
    if (decision.status === 206) {
      const object = await bucket.get(key, {
        range: { offset: decision.start, length: decision.end - decision.start + 1 },
      })
      if (!object) return { ok: false, reason: 'missing' }
      return { ok: true, response: new Response(object.body, { status: 206, headers }) }
    }
    const object = await bucket.get(key)
    if (!object) return { ok: false, reason: 'missing' }
    headers.set('Content-Length', String(object.size))
    return { ok: true, response: new Response(object.body, { status: 200, headers }) }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}
