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
  'example.com': 'base URL used by pdf.js (pdfjs) only to test whether a link is relative; not fetched',
  'foo.bar': 'base URL used by pdf.js (pdfjs) only to parse a file name out of a URL; not fetched',
  'ns.adobe.com': 'XDP/XFA XML namespace names compared as strings in pdf.js (pdfjs-worker); identifiers, not fetched',
  'www.xfa.org': 'XFA XML namespace names compared as strings in pdf.js (pdfjs-worker); identifiers, not fetched',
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

export interface BundleCheckOptions {
  /**
   * 束に残ってよい `import(` の数（ちょうどこの数。既定 0）。pdf.js の束（pdfjs・pdfjs-worker）だけが使う: pdf.js は、
   * 使わない道（Worker の無いときの「主の糸で解く」と、wasm の代わりの JS）で `import()` を書いている。PDF の枠の CSP は
   * `script-src <中身>/lib/` だけで、その道の先（`/pdfjs/wasm/*_nowasm_fallback.js`）は配らず、module の読み込みは
   * 不透明なオリジンの CORS で止まるので、動かない。数が変わったら（pdf.js の版を上げたら）、読み直して数を直す。
   */
  dynamicImports?: number
  /**
   * `import.meta` が残っていたら止める（pdf.js の束だけ。esbuild の `define` で置き換えた後に、残りが無いか）。ほかの束では
   * 見ない（Sucrase は、変換する字としての `import.meta` を持っている）。
   */
  noImportMeta?: boolean
}

/** 束の文字の問題（空なら通る）。 */
export function checkBundleText(text: string, options: BundleCheckOptions = {}): string[] {
  const problems: string[] = []
  if (text.includes('org.eclipse.elk')) problems.push('the ELK layout (org.eclipse.elk) is in the bundle')
  // esbuild は、遅れて読む塊も1つの束に入れる。`import(` が残っていたら、束の外から読む所がある。
  const imports = text.match(/\bimport\s*\(/g)?.length ?? 0
  const expected = options.dynamicImports ?? 0
  if (imports !== expected)
    problems.push(
      expected === 0
        ? 'a dynamic import() is left in the bundle'
        : `expected ${expected} dynamic import() in the bundle, found ${imports}`,
    )
  if (options.noImportMeta && /\bimport\.meta\b/.test(text))
    problems.push('import.meta is left in the bundle (it is not valid in a classic script)')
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

/**
 * スライドの枠の糸の束に入れる `@font-face` の CSS の見張り（SPEC_slides_ext_v02 の 8.3 の 2）。CSS の中の URL が全部、
 * 配るファイル（`served`。中身のオリジンの道）にあること。`@import` が無いこと。`@font-face` が1つ以上あること。
 */
export function fontCssProblems(css: string, served: ReadonlySet<string>): string[] {
  const problems: string[] = []
  if (!/@font-face/.test(css)) problems.push('no @font-face in the font CSS')
  if (/@import/i.test(css)) problems.push('an @import is in the font CSS')
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g)) {
    const u = m[2] ?? ''
    if (!served.has(u)) problems.push(`a font URL is not served by the content Worker: ${u.slice(0, 200)}`)
  }
  return problems
}
