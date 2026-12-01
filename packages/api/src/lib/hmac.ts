// HMAC-SHA256 の署名と確かめ、base64url の読み書き（短い券に使う部品）。
//
// 使う所（直し H で確かめた。ほかには無い）:
//   - room/ticket.ts … 部屋の接続券（`hmacSign`・`hmacVerify`・`b64urlEncode`・`b64urlDecode`）
//   - auth/access.ts、クラウド版のログイン（packages/cloud） … JWT の頭と中身を読む（`b64urlDecode` だけ）
//   - room/compact.ts … 前の世代の状態ベクトルを部屋の kv に置く（`b64urlEncode`・`b64urlDecode`。TC-2）
// 確かめは crypto.subtle.verify で行う（時間で中身が漏れない比べ方。文字列の `===` で比べない）。
const enc = new TextEncoder()

export function b64urlEncode(buf: ArrayBuffer): string {
  let s = ''
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4))
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad), (c) => c.charCodeAt(0))
}

function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ])
}

/** base64url(HMAC-SHA256(secret, message)). */
export async function hmacSign(secret: string, message: string): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', await importKey(secret), enc.encode(message))
  return b64urlEncode(mac)
}

/** Constant-time verify of a base64url MAC against `message`. False on any decode error. */
export async function hmacVerify(secret: string, message: string, macB64: string): Promise<boolean> {
  let mac: Uint8Array
  try {
    mac = b64urlDecode(macB64)
  } catch {
    return false
  }
  return crypto.subtle.verify('HMAC', await importKey(secret), mac, enc.encode(message))
}
