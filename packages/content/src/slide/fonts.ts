// スライドの枠が使う書体（SPEC_slides_ext_v02 の 8.2・8.3 の 2。TG-4）。
//
// - ファイルは、本体が配っている `packages/web/public/fonts/v<番号>/` と同じもの（Inter・Noto Sans JP・M PLUS 1 Code の
//   woff2 と、各フォルダの OFL.txt）。組む時（build.ts）に写す。**書体の CSS のファイル（fonts.css）は配らない。**
// - `@font-face` の CSS は、組む時に fonts.css から作って、枠の糸の束の中に入れる（`@import`・`<link>` は `style-src` で止まる。
//   v02 の D3）。CSS の中の URL は、フォルダからの相対の道を、中身のオリジンの根からの道（`/fonts/v1/inter/…`）に書き換える。
//
// Worker からも読む（道の形だけ。Node も DOM も使わない）。

/** 書体の置き場（CSP の `font-src` にも入る）。 */
export const FONTS_BASE = '/fonts/'

/**
 * 配る書体の道の形。ASSETS に無い道は、形が合っても 404（worker.ts の serveAsset）。版のフォルダは1つだけ
 * （packages/web/FONTS.md）。書体のフォルダの名前と、ファイルの名前は、小文字・数字・`-` だけ。
 */
export const FONT_PATH = /^\/fonts\/v[0-9]{1,4}\/[a-z0-9-]{1,64}\/(?:[a-z0-9-]{1,128}\.woff2|OFL\.txt)$/

/**
 * fonts.css を、枠の糸の束に入れる形にする。`url(<相対の道>)` を `url(/fonts/<版>/<相対の道>)` に書き換える。
 * 相対の道でないもの（`/`・`..`・`:` を含むもの）や `@import` があれば、例外（組むのを止める）。
 */
export function rewriteFontCss(css: string, version: string): string {
  if (!/^v[0-9]{1,4}$/.test(version)) throw new Error(`rewriteFontCss: bad version folder ${version}`)
  if (/@import/i.test(css)) throw new Error('rewriteFontCss: @import in fonts.css')
  return css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, (_all, _q, rel: string) => {
    if (!/^[a-z0-9-]+\/[a-z0-9-]+\.woff2$/.test(rel)) throw new Error(`rewriteFontCss: unexpected url(${rel})`)
    return `url(${FONTS_BASE}${version}/${rel})`
  })
}
