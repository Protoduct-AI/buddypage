// 書き出しに入れる名前と画像を、同じオリジンの API から読む（T2b-10）。外のどこにも通信しない。
//
// - 名前: GET /api/artifacts/:id/people?ids=…（T2b-7 の口）。**答えに入るのは、その文書を今見られる人だけ**。答えに無い人は
//   「見られない人」にする。書き出すたびに読み直す（画面の手元の名前は、最大 60 秒古いので使わない。共有を外された人の名前を
//   ファイルに残さない）。読めなかったときは、全員を「見られない人」にする（名前を推測で出さない）。
// - 画像: その文書の添付の経路（doc/images.ts の attachmentUrl）だけ。頭のバイトで種類を確かめ（model.ts の sniffImage）、
//   WebP・AVIF は、ブラウザーの中で PNG に描き直す（Word が読めないため）。読めない・大きすぎる画像は入れない（数を知らせる）。
import { attachmentUrl } from '../images'
import {
  EXPORT_IMAGE_MAX_BYTES,
  EXPORT_IMAGES_MAX_TOTAL,
  type ExportImage,
  type SniffedType,
  sniffImage,
} from './model'

/** 1回に名前を引ける数（API の namesMax と同じ）。 */
export const NAMES_PER_REQUEST = 200

/** 今見られる人の名前（ID → 名前。名前の無い人は null）。読めなかった人は入らない。 */
export async function loadNames(
  artifactId: string,
  ids: readonly string[],
  fetcher: typeof fetch = fetch,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  for (let i = 0; i < ids.length; i += NAMES_PER_REQUEST) {
    const chunk = ids.slice(i, i + NAMES_PER_REQUEST)
    try {
      const res = await fetcher(
        `/api/artifacts/${encodeURIComponent(artifactId)}/people?ids=${encodeURIComponent(chunk.join(','))}`,
        { credentials: 'include', cache: 'no-store' },
      )
      if (!res.ok) continue
      const body = (await res.json()) as { people?: { id?: unknown; name?: unknown }[] }
      const asked = new Set(chunk)
      for (const p of body.people ?? []) {
        // 頼んだ ID だけを受ける（答えに、頼んでいない人が混ざっても使わない）。
        if (typeof p.id === 'string' && asked.has(p.id)) out.set(p.id, typeof p.name === 'string' ? p.name : null)
      }
    } catch {
      /* 読めなかった分は「見られない人」 */
    }
  }
  return out
}

/** WebP・AVIF を PNG に描き直す（ブラウザーの中で）。できなければ null。 */
export type ToPng = (bytes: Uint8Array, type: SniffedType) => Promise<ExportImage | null>

/** PNG に描き直してよい画素の数の上限（4,000 万画素）。 */
export const MAX_REDRAW_PIXELS = 40_000_000

export const canvasToPng: ToPng = async (bytes, type) => {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null
  const mime = type === 'webp' ? 'image/webp' : 'image/avif'
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }))
  try {
    // 縦横がとても大きい画像は描き直さない（描き直す間に、大きな記憶を使うため。T2b-10 のレビュー1往復めの3）。
    if (bitmap.width * bitmap.height > MAX_REDRAW_PIXELS) return null
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) return null
    const png = new Uint8Array(await blob.arrayBuffer())
    const sniffed = sniffImage(png)
    return sniffed?.type === 'png' ? { bytes: png, type: 'png', width: sniffed.width, height: sniffed.height } : null
  } finally {
    bitmap.close()
  }
}

/** 画像を読んで確かめる。入れられた画像（ID → 画像）と、入れられなかった数。 */
export async function loadImages(
  artifactId: string,
  ids: readonly string[],
  options: { fetcher?: typeof fetch; toPng?: ToPng } = {},
): Promise<{ images: Map<string, ExportImage>; skipped: number }> {
  const fetcher = options.fetcher ?? fetch
  const toPng = options.toPng ?? canvasToPng
  const images = new Map<string, ExportImage>()
  let skipped = 0
  let total = 0
  for (const id of ids) {
    const url = attachmentUrl(artifactId, id)
    if (!url) {
      skipped++
      continue
    }
    try {
      const res = await fetcher(url, { credentials: 'include' })
      if (!res.ok) {
        skipped++
        continue
      }
      const declared = Number(res.headers.get('content-length'))
      if (declared > EXPORT_IMAGE_MAX_BYTES) {
        skipped++
        continue
      }
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > EXPORT_IMAGE_MAX_BYTES || total + bytes.length > EXPORT_IMAGES_MAX_TOTAL) {
        skipped++
        continue
      }
      const sniffed = sniffImage(bytes)
      let image: ExportImage | null = null
      if (sniffed && (sniffed.type === 'png' || sniffed.type === 'jpg' || sniffed.type === 'gif')) {
        image = { bytes, type: sniffed.type, width: sniffed.width, height: sniffed.height }
      } else if (sniffed) {
        image = await toPng(bytes, sniffed.type).catch(() => null)
      }
      if (!image) {
        skipped++
        continue
      }
      total += image.bytes.length
      images.set(id, image)
    } catch {
      skipped++
    }
  }
  return { images, skipped }
}
