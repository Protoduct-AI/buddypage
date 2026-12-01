// 中身の Worker の応答のヘッダー（SPEC v07 4.2 と 4.8 の P5）。
//
// runner の守りは、枠の `sandbox` 属性だけに頼らない。**枠の外で直に開かれても同じ守りになるように、ヘッダーにも書く**
// （CSP の `sandbox allow-scripts` で、直に開いても不透明なオリジンになる）。
// `'unsafe-inline'`・`'unsafe-eval'` は、人の書いたコードを動かすこの場所にだけ許す。本体の CSP には足さない。

import type { ContentConfig } from './config'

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
