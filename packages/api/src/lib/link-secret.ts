// 公開リンクの印の暗号と、公開の添付の署名の道（T2b-8。SPEC v08 の T2b-8、2a 章 X12）。
//
// 鍵:
// - Worker の秘密 `LINK_TOKEN_KEY`（32字以上。`openssl rand -hex 32`）。鍵を替える間だけ、前の鍵を
//   `LINK_TOKEN_KEY_PREVIOUS` に置く（読むだけに使う。新しく閉じるのは、いつも今の鍵）。手順は docs/self-host.md。
// - 秘密の文字から、HKDF-SHA256 で、使い道ごとに別の AES-GCM 256 の鍵を作る（印の暗号と、添付の道の署名で、鍵を分ける）。
// - 鍵の名札（kid）は、秘密から作った SHA-256 の頭の8字。どの鍵で閉じたかを、暗号の頭に書く（秘密は分からない）。
//
// 印の暗号（持ち主が、後から URL をコピーするため。D1 の `shares.link_token_enc`）:
// - 形: `v1.<kid>.<iv>.<暗号と認証の印>`（どれも base64url）。追加の認証データに共有の ID を入れる
//   （D1 の中で、別の行の暗号と入れ替えても開けない）。
// - D1 だけが漏れても、印は読めない（鍵は Worker の秘密にしか無い）。D1 には、ほかに印の SHA-256 しか無い。
//
// 添付の署名の道（公開の中身の答えに入れる。印そのものを含まない）:
// - 形: `v1.<kid>.<iv>.<暗号と認証の印>`。中身は { リンクの印のハッシュ, アーティファクト, 版, 添付の ID, 期限 } の JSON。
//   AES-GCM なので、中身は見えず、1字でも変えると開けない（署名の代わり）。
// - 添付の経路は、開いた中身のハッシュでリンクを毎回判定し直す（取り消し・期限切れ・外部共有の停止が、すぐ効く）。
//   判定が指すアーティファクト・版と、中身のアーティファクト・版が違えば断る（別のアーティファクト・別の版では使えない）。
//
// 記録（console）に、秘密・印・暗号を出さない。

import { checkSecret } from '../auth/config'
import { b64urlDecode, b64urlEncode } from './hmac'

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 添付の署名の道の期限（ミリ秒）。10分（仮の値。SPEC v08 X12）。 */
export const FILE_URL_TTL_MS = 10 * 60 * 1000

/** 暗号の形の版。 */
const FORMAT = 'v1'
/** HKDF の塩（使い道ごとの鍵を分けるためだけ。秘密ではない）。 */
const SALT = enc.encode('link-secret-v1')
/** 暗号の長さの上限（読む前に断る）。 */
const SEALED_MAX_CHARS = 1024

type Purpose = 'token' | 'file'

export interface LinkKey {
  kid: string
  token: CryptoKey
  file: CryptoKey
}

/** 使える鍵（今の鍵と、替える間だけの前の鍵）。 */
export interface LinkKeys {
  current: LinkKey
  previous: LinkKey | null
}

const derived = new Map<string, Promise<LinkKey>>()

async function deriveKey(secret: string): Promise<LinkKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey'])
  const make = (purpose: Purpose) =>
    crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: enc.encode(`link-${purpose}`) },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`kid|${secret}`)))
  const kid = [...digest.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return { kid, token: await make('token'), file: await make('file') }
}

function keyFor(secret: string): Promise<LinkKey> {
  let found = derived.get(secret)
  if (!found) {
    found = deriveKey(secret)
    derived.set(secret, found)
    // 鍵の数は、今と前の2つだけのはず。多くなったら捨てる（替えた後の古い鍵を持ち続けない）。
    if (derived.size > 4) derived.delete(derived.keys().next().value as string)
  }
  return found
}

export type LinkKeysCheck = { ok: true; keys: LinkKeys } | { ok: false; detail: string }

/**
 * 環境から鍵を読む。今の鍵が無い・短い・置き換え前の値なら使わない（呼ぶ側は 503）。前の鍵は、あれば使う
 * （使えない値なら、無いものとして扱い、記録に出す。今の鍵と同じ値なら、無いものとして扱う）。
 */
export async function readLinkKeys(env: {
  LINK_TOKEN_KEY?: string
  LINK_TOKEN_KEY_PREVIOUS?: string
}): Promise<LinkKeysCheck> {
  const current = checkSecret(env.LINK_TOKEN_KEY)
  if (!current.ok) return { ok: false, detail: `link_token_key_${current.detail}` }
  let previous: LinkKey | null = null
  if (env.LINK_TOKEN_KEY_PREVIOUS !== undefined && env.LINK_TOKEN_KEY_PREVIOUS !== '') {
    const old = checkSecret(env.LINK_TOKEN_KEY_PREVIOUS)
    if (old.ok && old.value !== current.value) previous = await keyFor(old.value)
    else if (!old.ok) console.warn('link keys: LINK_TOKEN_KEY_PREVIOUS is not usable:', old.detail)
  }
  return { ok: true, keys: { current: await keyFor(current.value), previous } }
}

async function seal(key: LinkKey, purpose: Purpose, plain: Uint8Array, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
    key[purpose],
    plain,
  )
  return `${FORMAT}.${key.kid}.${b64urlEncode(iv.buffer)}.${b64urlEncode(cipher)}`
}

/** 閉じた文字の鍵の名札（形が違えば null）。 */
export function sealedKid(sealed: string): string | null {
  const parts = sealed.split('.')
  if (parts.length !== 4 || parts[0] !== FORMAT || !/^[0-9a-f]{8}$/.test(parts[1])) return null
  return parts[1]
}

async function open(keys: LinkKeys, purpose: Purpose, sealed: string, aad: string): Promise<Uint8Array | null> {
  if (sealed.length > SEALED_MAX_CHARS) return null
  const kid = sealedKid(sealed)
  if (kid === null) return null
  const key =
    kid === keys.current.kid ? keys.current : keys.previous !== null && kid === keys.previous.kid ? keys.previous : null
  if (key === null) return null
  const [, , ivText, cipherText] = sealed.split('.')
  try {
    const iv = b64urlDecode(ivText)
    if (iv.length !== 12) return null
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
      key[purpose],
      b64urlDecode(cipherText),
    )
    return new Uint8Array(plain)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------
// 印の暗号
// ---------------------------------------------------------------------------------------------

const tokenAad = (shareId: string) => `link-token|${shareId}`

/** 公開リンクの印を、今の鍵で閉じる（`shares.link_token_enc` に入れる）。 */
export function sealLinkToken(keys: LinkKeys, shareId: string, token: string): Promise<string> {
  return seal(keys.current, 'token', enc.encode(token), tokenAad(shareId))
}

/** 閉じた印を開く（鍵が合わない・形が違う・別の行の暗号なら null）。 */
export async function openLinkToken(keys: LinkKeys, shareId: string, sealed: string): Promise<string | null> {
  const plain = await open(keys, 'token', sealed, tokenAad(shareId))
  return plain === null ? null : dec.decode(plain)
}

/** 今の鍵で閉じ直す要るか（前の鍵で閉じたもの）。 */
export function needsReseal(keys: LinkKeys, sealed: string): boolean {
  const kid = sealedKid(sealed)
  return kid !== null && kid !== keys.current.kid
}

// ---------------------------------------------------------------------------------------------
// 添付の署名の道
// ---------------------------------------------------------------------------------------------

/** 添付の署名の道の中身。 */
export interface FileGrant {
  /** リンクの印の SHA-256（D1 の `shares.link_token_hash`。印そのものではない）。 */
  tokenHash: string
  artifactId: string
  versionNo: number
  /** 添付の ID（ハッシュの頭の32字、小文字）。 */
  attachment: string
  /** 期限（ミリ秒）。 */
  expiresAt: number
}

const FILE_AAD = 'link-file'

/** 添付の署名の道の、道の部分（`/s/~/f/` の後ろ）を作る。 */
export function signFileGrant(keys: LinkKeys, grant: FileGrant): Promise<string> {
  const body = JSON.stringify([grant.tokenHash, grant.artifactId, grant.versionNo, grant.attachment, grant.expiresAt])
  return seal(keys.current, 'file', enc.encode(body), FILE_AAD)
}

/** 添付の署名の道を開く。形が違う・鍵が合わない・期限の後なら null。 */
export async function openFileGrant(keys: LinkKeys, sealed: string, now: number): Promise<FileGrant | null> {
  const plain = await open(keys, 'file', sealed, FILE_AAD)
  if (plain === null) return null
  let value: unknown
  try {
    value = JSON.parse(dec.decode(plain))
  } catch {
    return null
  }
  if (!Array.isArray(value) || value.length !== 5) return null
  const [tokenHash, artifactId, versionNo, attachment, expiresAt] = value
  if (
    typeof tokenHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(tokenHash) ||
    typeof artifactId !== 'string' ||
    typeof versionNo !== 'number' ||
    !Number.isInteger(versionNo) ||
    typeof attachment !== 'string' ||
    !/^[0-9a-f]{32}$/.test(attachment) ||
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt)
  ) {
    return null
  }
  if (now >= expiresAt) return null
  return { tokenHash, artifactId, versionNo, attachment, expiresAt }
}
