// スライドのリンクの決まり（SPEC_slides_ext_v03 8.5 の 6・7。TJ-9a）。
//
// 枠の掃除（`packages/content/src/slide/protocol.ts` の `safeSlideLink`）と、本体がソースに入れる側（html-struct・html-tags の
// `href`）が、同じ決まりを使う。枠は別オリジンで束ねるので、ここを読み込まず、同じ中身を持つ。2つが同じであることは、
// slide-link.test.ts が同じ表で両方を確かめる（8.5 の 6「同じテストの表で両方を確かめる」）。

/** リンクの字数の上限（枠の `SLIDE_LIMITS.linkChars` と同じ）。 */
export const SLIDE_LINK_MAX = 2048

// `URL` の型は DOM・bun の型が無い読み手（packages/slides の typecheck など）では見えないので、使う所だけを型にする。
interface ParsedUrl {
  protocol: string
  username: string
  password: string
  href: string
}
const UrlCtor = (globalThis as unknown as { URL: new (s: string) => ParsedUrl }).URL

/**
 * スライドから開いてよいリンクか（http・https・mailto だけ。ユーザー名・パスワードつきは断る。2,048 字まで）。よければ、
 * 直した形（`URL.href`）。相対の道（`#…`、`/x`）は null。
 */
export function safeSlideLink(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > SLIDE_LINK_MAX) return null
  let url: ParsedUrl
  try {
    url = new UrlCtor(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return null
  if (url.username !== '' || url.password !== '') return null
  if (url.href.length > SLIDE_LINK_MAX) return null
  return url.href
}

/** 添付の ID の形（`packages/content` の `ATTACHMENT_ID` と同じ）。 */
export const SLIDE_ATTACHMENT_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/

/** `img` の `src` に書いてよい値（`attachment:` + 添付の ID だけ。8.5 の 7）。 */
export const isAttachmentSrc = (v: string) =>
  typeof v === 'string' && v.startsWith('attachment:') && SLIDE_ATTACHMENT_ID.test(v.slice('attachment:'.length))
