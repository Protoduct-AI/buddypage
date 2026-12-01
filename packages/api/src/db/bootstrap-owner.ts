// セルフホストの組織の owner を決める設定（`BOOTSTRAP_OWNER_EMAIL`）の確かめ（SPEC 9.1）。
//
// owner は「設定したメールの人」。最初に入った人、ではない（入れた人より先に、許可リストの別の人が入ると、
// その人が owner になってしまうため）。**設定が無い・置き換え前の値のまま・メールの形でないときは、誰も入れない**
// （呼ぶ側が 503 で断る）。
//
// ログインの差し替え口（T1-2a）も、設定を先に確かめたいときは、ここの関数を使う（同じ決まりを2か所に書かない）。

/** 設定の値が、置き換え前のまま（`REPLACE_WITH_…` の形）か。wrangler.jsonc の仮の値は、全部この形。 */
export function isPlaceholderValue(value: string): boolean {
  return /^REPLACE_WITH_/i.test(value.trim())
}

/** メールは、前後の空白を取り、小文字にする。空なら null。比べるときは、いつもこれを通す。 */
export function normalizeEmail(email: string | null | undefined): string | null {
  const value = (email ?? '').trim().toLowerCase()
  return value === '' ? null : value
}

/** 1つのメールの形か（空白・区切りを含まない、`名前@場所.何か`）。届くかどうかは見ない。 */
function looksLikeOneEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value)
}

export type BootstrapOwnerCheck =
  /** 使える。`email` は、前後の空白を取って小文字にしたもの。 */
  | { ok: true; email: string }
  /** 使えない。`missing`＝無い・空、`placeholder`＝置き換え前の値のまま、`not_an_email`＝メールの形でない。 */
  | { ok: false; detail: 'missing' | 'placeholder' | 'not_an_email' }

/** 設定の値（`env.BOOTSTRAP_OWNER_EMAIL`）を確かめる。 */
export function checkBootstrapOwnerEmail(value: unknown): BootstrapOwnerCheck {
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, detail: 'missing' }
  if (isPlaceholderValue(value)) return { ok: false, detail: 'placeholder' }
  const email = normalizeEmail(value)
  if (email === null || !looksLikeOneEmail(email)) return { ok: false, detail: 'not_an_email' }
  return { ok: true, email }
}

/**
 * この人が、設定した owner か。**`verifiedEmail` は、ログインの提供元（Access）が確かめたメール**であること。
 * 前後の空白と、大文字・小文字の違いは見ない。メールが空の人は、owner ではない。
 */
export function isBootstrapOwner(verifiedEmail: string | null | undefined, ownerEmail: string): boolean {
  const email = normalizeEmail(verifiedEmail)
  return email !== null && email === normalizeEmail(ownerEmail)
}
