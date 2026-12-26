// 中身の Worker の応答のヘッダー（SPEC v07 4.2 と 4.8 の P5）。
//
// runner の守りは、枠の `sandbox` 属性だけに頼らない。**枠の外で直に開かれても同じ守りになるように、ヘッダーにも書く**
// （CSP の `sandbox allow-scripts` で、直に開いても不透明なオリジンになる）。
// `'unsafe-inline'`・`'unsafe-eval'` は、人の書いたコードを動かすこの場所にだけ許す。本体の CSP には足さない。

import type { ContentConfig } from './config'
import { PDFJS_BASE, pdfjsContentType } from './pdf/files'
import { FONTS_BASE } from './slide/fonts'

/**
 * 機能を全部空にする（Chromium だけが見る。Firefox はこのヘッダーを見ない）。Chromium が知らない
 * `ambient-light-sensor`・`battery`・`web-share` は書かない（TP-0 の 7章。コンソールに「知らない項目」と出るため）。
 */
export const PERMISSIONS_POLICY = [
  'accelerometer',
  'autoplay',
  'bluetooth',
  'camera',
  'clipboard-read',
  'clipboard-write',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'geolocation',
  'gyroscope',
  'hid',
  'idle-detection',
  'local-fonts',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'picture-in-picture',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'screen-wake-lock',
  'serial',
  'storage-access',
  'usb',
  'window-management',
  'xr-spatial-tracking',
]
  .map((name) => `${name}=()`)
  .join(', ')

/** runner の CSP（4.2 の並びのまま）。 */
export function runnerCsp(config: ContentConfig): string {
  const c = config.contentOrigin
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${c}/lib/`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    `font-src ${c}/fonts/`,
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${config.appOrigins.join(' ')}`,
  ].join('; ')
}

/**
 * PDF の枠（/pdf.html）の CSP（SPEC_files_v02 の 8.3 を、TD-0 (1) の報告の 2章で確定した並び）。runner より狭い:
 * - `'unsafe-eval'` も inline のスクリプトも許さない。スクリプトは中身のオリジンの /lib/ の束だけ（classic の `<script src>`）。
 * - `'wasm-unsafe-eval'` は絵の復号（JPEG 2000・JBIG2 の wasm）のため。JS の eval は許さない（blob: の Worker にも効く）。
 * - `font-src 'none'`。標準の書体は配らない（Liberation の許諾が束の決まりに合わない。src/pdf/files.ts・NOTICE の 3.5）。
 *   8.3 の代わりの案。pdf.js に `standardFontDataUrl` を渡さないので、`FontFace` の url() は作られない（埋め込みの書体は
 *   ArrayBuffer から入れるので、font-src に掛からない。埋め込みでない標準の書体は、システムの書体の local() で描く）。
 * - `connect-src` は自分の /pdfjs/ だけ（cMap・wasm の取り寄せ。**枠は PDF を取りに行かない**。本体が渡す）。
 * - `worker-src blob:` だけ（枠が自分で作る blob: の classic Worker が、/lib/ の Worker の束を importScripts する）。
 * - 画像の要素は使わない（注釈の層を入れない）ので、`img-src` は書かない（`default-src 'none'`）。
 */
export function pdfCsp(config: ContentConfig): string {
  const c = config.contentOrigin
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${c}/lib/ 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    "font-src 'none'",
    `connect-src ${c}${PDFJS_BASE}`,
    'worker-src blob:',
    `frame-ancestors ${config.appOrigins.join(' ')}`,
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
}

/**
 * スライドの枠（/slide.html）の CSP（SPEC_slides_ext_v02 の 8.2。並びも文字も、そのまま）。runner より狭い:
 * - スクリプトは中身のオリジンの /lib/ の束だけ。`'unsafe-inline'`・`'unsafe-eval'` を付けない。これで、ソースの中の
 *   スクリプト・イベントの属性・`javascript:` は、ブラウザーが止める（枠の糸が外すのは、見た目を安定させるため）。
 * - 画像は `data:` と `blob:` だけ（本体がバイトで渡す）。書体は中身のオリジンの /fonts/ だけ。ほかの読み込みは none。
 * - **v02: meta refresh は CSP では止まらない**（9.2 の H13）。枠の糸が `<meta>` を外し、本体の `frame-src` と
 *   「2回目の読み込みを捨てる」で守る。
 */
export function slideCsp(config: ContentConfig): string {
  const c = config.contentOrigin
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${c}/lib/`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    `font-src ${c}${FONTS_BASE}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${config.appOrigins.join(' ')}`,
  ].join('; ')
}

/** runner 以外（束、404、断り）の CSP。どこにも入れさせず、何も読ませない。 */
export const PLAIN_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'"

/** どの応答にも付ける。 */
export const COMMON_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // 要る（Firefox は、外すと枠の中から外の名前を引いた。TP-0 の 4.4 の 10）。
  'X-DNS-Prefetch-Control': 'off',
  'Permissions-Policy': PERMISSIONS_POLICY,
  // 枠の中では効かない。直に開いたときだけ（TP-0 の 7章。害は無いので残す）。
  'Cross-Origin-Opener-Policy': 'same-origin',
  // 検索に出さない（中身のホストは、人の書いたものを動かす場所。紹介ページの仕様 SPEC_LP_v01 の 7.2・TW-4）。
  // robots.txt で止めると、このヘッダーを読んでもらえないので、止めない。
  'X-Robots-Tag': 'noindex, nofollow',
}

export function runnerHeaders(config: ContentConfig): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', runnerCsp(config))
  h.set('Content-Type', 'text/html; charset=utf-8')
  // 中の束の道（版の印つき）が変わりうるので、毎回確かめさせる（変わっていなければ 304）。
  h.set('Cache-Control', 'no-cache')
  return h
}

export function libHeaders(): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', PLAIN_CSP)
  h.set('Content-Type', 'text/javascript; charset=utf-8')
  // 道に中身の印が入っている（中身が変われば道が変わる）ので、長く覚えさせる（4.8 の P7）。
  h.set('Cache-Control', 'public, max-age=31536000, immutable')
  // 枠は不透明なオリジンなので、束の読み込みは、いつも別のサイトからの依頼になる。読ませる相手を明示する。
  h.set('Cross-Origin-Resource-Policy', 'cross-origin')
  return h
}

export function plainHeaders(): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', PLAIN_CSP)
  h.set('Content-Type', 'text/plain; charset=utf-8')
  h.set('Cache-Control', 'no-store')
  return h
}

export function pdfHeaders(config: ContentConfig): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', pdfCsp(config))
  h.set('Content-Type', 'text/html; charset=utf-8')
  // 中の束の道（版の印つき）が変わりうるので、毎回確かめさせる（変わっていなければ 304）。
  h.set('Cache-Control', 'no-cache')
  return h
}

/**
 * pdf.js の付属のファイル（/pdfjs/…）のヘッダー。枠（と、枠が作る blob: の Worker）は不透明なオリジンなので、cMap・wasm の
 * 取り寄せは `Origin: null` の CORS の依頼になる。**`Access-Control-Allow-Origin: *` が無いと、日本語が1字も描けない**
 * （静かに空になる。TD-0 (1) の報告の 1.2・8章の 3）。中身は pdf.js の付属のファイルだけで、利用者のデータも cookie も無い。
 * 道に版の印が無いので、覚えさせるのは1日（pdf.js の版を上げても、1日で入れ替わる）。
 */
export function pdfjsAssetHeaders(path: string): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', PLAIN_CSP)
  h.set('Content-Type', pdfjsContentType(path))
  h.set('Cache-Control', 'public, max-age=86400')
  h.set('Cross-Origin-Resource-Policy', 'cross-origin')
  h.set('Access-Control-Allow-Origin', '*')
  return h
}

export function slideHeaders(config: ContentConfig): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', slideCsp(config))
  h.set('Content-Type', 'text/html; charset=utf-8')
  // 中の束の道（版の印つき）が変わりうるので、毎回確かめさせる（変わっていなければ 304）。
  h.set('Cache-Control', 'no-cache')
  return h
}

/**
 * 書体（/fonts/v<番号>/…）のヘッダー（8.2。v02 の D2）。束と同じ（長く覚えさせる・`Cross-Origin-Resource-Policy: cross-origin`）に、
 * **`Access-Control-Allow-Origin: *` を足す**。書体は、いつも CORS で取りに来る（閉じた枠からは `Origin: null`）。このヘッダーが
 * 無いと、Chromium と Firefox は 200 で取れても書体を捨て、見る人の機械の書体で描く（TG-0）。中身は、だれにでも配っている
 * 書体のファイルだけ（利用者のデータも cookie も無い）。版のフォルダ（`v<番号>`）の中身は書き換えない決まり
 * （packages/web/FONTS.md）なので、長く覚えさせてよい。付けるのは /fonts/ だけ（/slide.html・/lib/ には付けない）。
 */
export function fontHeaders(path: string): Headers {
  const h = new Headers(COMMON_HEADERS)
  h.set('Content-Security-Policy', PLAIN_CSP)
  h.set('Content-Type', path.endsWith('.woff2') ? 'font/woff2' : 'text/plain; charset=utf-8')
  h.set('Cache-Control', 'public, max-age=31536000, immutable')
  h.set('Cross-Origin-Resource-Policy', 'cross-origin')
  h.set('Access-Control-Allow-Origin', '*')
  return h
}
