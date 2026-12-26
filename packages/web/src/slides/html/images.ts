// HTML のスライドの画像を、枠へ渡すバイトにする（TG-5。v02 の 6.2）。
//
// 枠は外へ読みに行けない（CSP の img-src は data: と blob: だけ）。本体が、そのデッキの添付（`attachment:<ID>`）だけを、
// ログインの道（または公開リンクの道）から読み、種類と大きさを確かめてから渡す。
// - 1枚 12 個まで、合計 20 MiB まで（越えた分・読めない分・知らない種類は渡さない。枠の糸が灰色の箱にし、`missing` に数える）。
// - 読んだバイトは、道ごとに少しだけ覚えておく（描き直しのたびに読み直さない）。48 個まで、合計 64 MiB まで（古いものから捨てる）。
// - 1つの読みは 8 秒まで（止まった読みで「読み中」のままにしない。枠の見張りは送ってから始まるため）。
// - 読めなかった道は 30 秒だけ覚え、その間は読み直さない（打つたびの描き直しで、止まる道を何度も待たない）。
import { SLIDE_IMAGE_TYPES, SLIDE_LIMITS, type SlideImage } from '@app/content/slide/protocol'
import { htmlAttachmentIds } from '@app/shared'

export type SlideImageSource = (attachment: string) => string | null

const CACHE_MAX = 48
const CACHE_BYTES = 64 * 1024 * 1024
const FETCH_TIMEOUT_MS = 8_000
const FAILED_FOR_MS = 30_000
type Loaded = { type: SlideImage['type']; bytes: ArrayBuffer } | null
const cache = new Map<string, Promise<Loaded>>()
/** 読み終えたもののバイト数（合計を抑える）。 */
const sizes = new Map<string, number>()
/** 読めなかった道と、その時刻（しばらく読み直さない）。 */
const failed = new Map<string, number>()
let now = () => Date.now()

const isType = (v: string): v is SlideImage['type'] => (SLIDE_IMAGE_TYPES as readonly string[]).includes(v)

async function fetchImage(url: string): Promise<{ type: SlideImage['type']; bytes: ArrayBuffer } | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) return null
    const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    if (!isType(type)) return null
    const bytes = await res.arrayBuffer()
    if (bytes.byteLength > SLIDE_LIMITS.imageBytes) return null
    return { type, bytes }
  } catch {
    return null
  }
}

function forget(url: string) {
  cache.delete(url)
  sizes.delete(url)
}

/** 数と合計のバイト数が上限に収まるまで、古いものから捨てる（`keep` は残す）。 */
function trim(keep: string) {
  let total = 0
  for (const n of sizes.values()) total += n
  for (const url of [...cache.keys()]) {
    if (cache.size <= CACHE_MAX && total <= CACHE_BYTES) break
    if (url === keep) continue
    total -= sizes.get(url) ?? 0
    forget(url)
  }
}

function recentlyFailed(url: string) {
  const at = failed.get(url)
  if (at === undefined) return false
  if (now() - at < FAILED_FOR_MS) return true
  failed.delete(url)
  return false
}

function cached(url: string) {
  let p = cache.get(url)
  if (!p && recentlyFailed(url)) return Promise.resolve(null)
  if (!p) {
    const mine = fetchImage(url)
    p = mine
    mine.then((r) => {
      if (cache.get(url) !== mine) return
      // 読めなかったものはバイトとしては覚えず、30 秒たってから読み直す。
      if (r === null) {
        forget(url)
        failed.set(url, now())
        if (failed.size > CACHE_MAX) failed.delete(failed.keys().next().value as string)
        return
      }
      sizes.set(url, r.bytes.byteLength)
      trim(url)
    })
    cache.set(url, mine)
    trim(url)
  }
  return p
}

/** ソースと共通の CSS が指す添付を読んで、枠へ渡す並びにする（上限を越えた分は渡さない）。 */
export async function loadSlideImages(html: string, css: string, src: SlideImageSource): Promise<SlideImage[]> {
  const ids = htmlAttachmentIds(html, css).slice(0, SLIDE_LIMITS.images)
  const got = await Promise.all(
    ids.map(async (id) => {
      const url = src(id)
      return url ? { id, image: await cached(url) } : { id, image: null }
    }),
  )
  const out: SlideImage[] = []
  let total = 0
  for (const { id, image } of got) {
    if (!image) continue
    if (total + image.bytes.byteLength > SLIDE_LIMITS.imageBytes) continue
    total += image.bytes.byteLength
    out.push({ id, type: image.type, bytes: image.bytes })
  }
  return out
}

/** テスト用: 覚えたバイトを捨てる。 */
export function clearSlideImagesForTest(): void {
  cache.clear()
  sizes.clear()
  failed.clear()
  now = () => Date.now()
}

/** テスト用: 時計を差し替える。 */
export function setSlideImageClockForTest(clock: () => number): void {
  now = clock
}

/** テスト用: 覚えている数と合計のバイト数。 */
export function slideImageCacheForTest(): { count: number; bytes: number } {
  let bytes = 0
  for (const n of sizes.values()) bytes += n
  return { count: cache.size, bytes }
}
