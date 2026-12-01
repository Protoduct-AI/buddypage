// リンクの入力を、`@app/editor` の決まり（http・https・mailto・#… だけ。isSafeUrl）に合わせて読む。
// 決まりを緩めない: ここで足すのは、スキームの無い「example.com」に https:// を、「a@b.jp」に mailto: を付ける
// ことだけ。付けた後も、決まりに合わなければ断る（エディターも、部屋も、同じ関数で確かめ直す）。
import { isSafeUrl } from '@app/editor'

// isSafeUrl は型を狭める関数なので、文字列のまま答えだけを使う。
const safe = (value: string): boolean => isSafeUrl(value)

export type LinkInput = { ok: true; href: string } | { ok: false; reason: 'empty' | 'unsafe' }

const HOST_LIKE = /^[^\s:/?#@]+\.[^\s:/?#@.]{2,}(?:[/?#]\S*)?$/
const MAIL_LIKE = /^[^\s:/?#@]+@[^\s:/?#@]+\.[^\s:/?#@]+$/

export function readLinkInput(raw: string): LinkInput {
  const value = raw.trim()
  if (value === '') return { ok: false, reason: 'empty' }
  if (safe(value)) return { ok: true, href: value }
  // スキームの無いものだけ補う（「javascript:」などは、ここに来ても補わない。コロンを含むものは見ない）。
  if (!value.includes(':')) {
    const guess = MAIL_LIKE.test(value) ? `mailto:${value}` : HOST_LIKE.test(value) ? `https://${value}` : null
    if (guess && safe(guess)) return { ok: true, href: guess }
  }
  return { ok: false, reason: 'unsafe' }
}
