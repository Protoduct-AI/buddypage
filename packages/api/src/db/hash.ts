// 秘密の値（API キー、OAuth の券、公開リンクの印、同意の画面の印）のハッシュ。
// D1 には、ここで作った SHA-256 の16進（小文字64字）だけを置く（SPEC 9.3）。元の値は置かない。
// 秘密は長いでたらめな値なので、遅いハッシュ（KDF）は要らない（Glance の lib/api-key.ts と同じ考え）。

/** SHA-256 の16進（小文字64字）。 */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** SHA-256 の16進の形かどうか（表の CHECK と同じ決まり）。 */
export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}
