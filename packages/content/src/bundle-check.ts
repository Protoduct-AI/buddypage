// 配る束の中身の見張り（build.ts が束ねるたびに、テストが dist を開いて、もう一度）。SPEC v07 4.7 の TP-1 の判定
// 「束に、外の配布元の URL が無い」と、4.8 の P6「束の中に `org.eclipse.elk` の文字が無い」。
//
// 束の中の URL の文字は、全部拾って、下の一覧のホストだけを許す。一覧にあるのは、読み込み先ではない文字だけ
// （XML の名前空間、エラーの文の中の説明のリンク、許諾文の中のリンク、例の文字）。**一覧に無いホストが1つでも出たら、
// 束ねを止める**（新しい版で、外の配布元から読む所が増えたら、ここで気づく）。どのみち、runner の CSP は外への読み込みを
// 全部止める（`default-src 'none'`、`script-src` は中身のオリジンの /lib/ だけ）。これは、二重目の見張り。

/** 束に出てよいホストと、その理由。 */
export const ALLOWED_URL_HOSTS: Readonly<Record<string, string>> = {
  'www.w3.org': 'XML namespaces (SVG, XHTML, XLink, MathML) — identifiers, not fetched',
  'github.com': 'links in error messages and licence comments (Mermaid, Chevrotain, marked, Babel helpers, jQuery)',
  'chevrotain.io': 'documentation links in Chevrotain parser error messages',
  'langium.org': 'documentation link in a Langium error message (Mermaid parser)',
  'react.dev': 'React production error decoder link in error messages',
  'en.wikipedia.org': 'links in a Chevrotain error message and a licence comment',
  'lodash.com': 'licence comment (lodash-es through Mermaid)',
  'openjsf.org': 'licence comment (lodash)',
  'jquery.org': 'licence comment',
  'underscorejs.org': 'licence comment',
  'opensource.org': 'licence comment',
  'tldrlegal.com': 'licence comment',
  'engelschall.com': 'licence comment (author URL)',
  'foo.com': 'example string inside Sucrase',
}

/** はっきり外の配布元と分かるもの（一覧のホストより先に見て、分かりやすい文で止める）。 */
export const CDN_HOSTS =
  /(^|\.)(jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|skypack\.dev|jspm\.io|googleapis\.com|gstatic\.com|iconify\.design|cdn\.[a-z0-9-]+\.[a-z]+)$/i

const URL_IN_TEXT = /\b(?:https?|wss?):\/\/([a-z0-9.-]+[a-z0-9])/gi

/** 文字の中の URL のホスト（小文字。重なりは除く）。 */
export function urlHosts(text: string): string[] {
  const hosts = new Set<string>()
  for (const m of text.matchAll(URL_IN_TEXT)) hosts.add((m[1] ?? '').toLowerCase())
  return [...hosts].sort()
}

/** 束の文字の問題（空なら通る）。 */
export function checkBundleText(text: string): string[] {
  const problems: string[] = []
  if (text.includes('org.eclipse.elk')) problems.push('the ELK layout (org.eclipse.elk) is in the bundle')
  // esbuild は、遅れて読む塊も1つの束に入れる。`import(` が残っていたら、束の外から読む所がある。
  if (/\bimport\s*\(/.test(text)) problems.push('a dynamic import() is left in the bundle')
  if (/\/\/[#@]\s*sourceMappingURL=/.test(text)) problems.push('a sourceMappingURL comment is in the bundle')
  for (const host of urlHosts(text)) {
    if (CDN_HOSTS.test(host)) problems.push(`a CDN URL is in the bundle: ${host}`)
    else if (!Object.hasOwn(ALLOWED_URL_HOSTS, host))
      problems.push(
        `an unknown external host is in the bundle: ${host} (add it to ALLOWED_URL_HOSTS only if it is not fetched)`,
      )
  }
  return problems
}
