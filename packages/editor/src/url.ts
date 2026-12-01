// リンクの URL の決まり（1つだけ）。部屋（サーバー）と画面のエディターが、同じこの関数を呼ぶ。
// 通す: http(s)://…、mailto:…、文書の中へのリンク（#…）。ほかは全部断る:
// javascript:、data:、vbscript:、file:、ftp:、tel:、相対の道（/x）、スキームの無い道（//host）。
// 試作B（doc-agent-edit/src/core/safety.ts）から移した。tel: は外した（SPEC v05 T2a-1）。

export const ALLOWED_SCHEMES = ['http', 'https', 'mailto'] as const
const ALLOWED = new Set<string>(ALLOWED_SCHEMES)

/** 受け付ける URL の長さの上限。長いものは切らずに断る（切った URL は別の場所を指す）。 */
export const MAX_URL_LENGTH = 2048

export function isSafeUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return false
  // 制御文字（タブ・改行・NUL など）は、場所によらず断る（"java\tscript:" をすり抜けさせない。制御文字を含む値を
  // そのまま保存させない。レビュー1回目の指摘）。前後の ASCII の空白だけは、ブラウザーと同じく無視する。全角の空白や
  // NBSP は取らない（ブラウザーは取らず、相対の道になる。判定と実際をそろえる。レビュー2回目の指摘）。
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を見るのが目的
  if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return false
  const cleaned = trimUrl(url)
  // ASCII の空白を取った後も端に空白（全角の空白・NBSP など）が残るものは断る。
  if (cleaned === '' || /^\s|\s$/.test(cleaned)) return false
  if (cleaned.startsWith('#')) return true
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(cleaned)
  if (!m) return false
  const scheme = m[1]!.toLowerCase()
  if (!ALLOWED.has(scheme)) return false
  if (scheme === 'mailto') return cleaned.length > 'mailto:'.length
  // http(s) は「//」と場所（ホスト）が続くものだけ
  return /^https?:\/\/[^/\\]/i.test(cleaned)
}

/** URL の前後の ASCII の空白だけを取る（ブラウザーと同じ）。描くときも、この値を使う。 */
export function trimUrl(url: string): string {
  return url.replace(/^ +| +$/g, '')
}
