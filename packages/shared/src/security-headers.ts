// 安全のヘッダー（SPEC 8.1）。値は Glance の今の値を引き継いだもの。
// 本体の Worker（packages/api/src/app.ts）と、画面の静的ファイル用の `_headers`
// （packages/web の vite の設定が、ここからビルドのときに作る）が、同じ定義を使う。
//
// Glance から変えた所（どれも、許す先を減らした。増やしていない）:
// - script-src: 行内スクリプトのハッシュと、アクセス解析（cloudflareinsights）を外した。
// - style-src / font-src: 外の書体の配布元（fonts.googleapis.com、fonts.gstatic.com）を外した。
// - media-src / frame-src: 中身の Worker のオリジン（段5）を外した。frame-src は、中身のオリジンを設定した配置だけ、
//   それ1つに替える（T2b-12。buildCsp の contentOrigin）。
// - connect-src: アクセス解析を外した。
// - frame-ancestors 'none' を足した（X-Frame-Options: DENY と同じ向き）。
//
// シートで足した2つ（SPEC v07 S13。TS-4。殻の全体に。厳しい上書きの道には足さない）:
// - script-src に 'wasm-unsafe-eval': シートの計算（IronCalc の wasm）を組み立てるためだけ。JS の eval は許さない
//   （'unsafe-eval' は足さない）。これが無いと、Chromium は CSP の下で wasm を動かさない。スクリプトを読めるのは、
//   自分の所だけのまま。画面の中の移動（文書からシートへ）があるので、シートの道だけには絞れない（V4）。
// - worker-src 'self': 自分の所の Web Worker だけ（計算の Worker）。blob:・外の配布元は足さない（クラウド版のログインの
//   部品が blob: を足すのは、配置の足し。下の ALLOWED_KEYWORDS）。

/** 土台に必ずある指示。 */
export type BaseCspDirective =
  | 'defaultSrc'
  | 'scriptSrc'
  | 'styleSrc'
  | 'imgSrc'
  | 'mediaSrc'
  | 'fontSrc'
  | 'connectSrc'
  | 'frameSrc'
  | 'frameAncestors'
  | 'objectSrc'
  | 'baseUri'
  | 'formAction'

/**
 * 最後に付く指示（土台の後）。
 * - workerSrc: いつも `'self'`（シートの計算の Worker。S13）。クラウド版のログインは、その部品が blob: の Web Worker を
 *   作るため、配置の足しで blob: を足す（直し K。T1-2b で、script-src に止められているのを見つけた）。
 */
export type OptionalCspDirective = 'workerSrc'

export type CspDirective = BaseCspDirective | OptionalCspDirective

export type CspDirectives = Record<BaseCspDirective, string[]> & Partial<Record<OptionalCspDirective, string[]>>

/** 土台の CSP。順番は、出力の順番になる。足した指示（workerSrc）は、最後に付く。 */
export const BASE_CSP: Readonly<Record<BaseCspDirective, string[]>> = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
  // 'unsafe-inline' は、React と Radix が要素に付ける style 属性のためだけ。スクリプトは 'self' のまま。
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:'],
  mediaSrc: ["'self'", 'blob:'],
  fontSrc: ["'self'"],
  connectSrc: ["'self'"],
  frameSrc: ["'self'"],
  frameAncestors: ["'none'"],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
}

/** 土台の worker-src（S13。最後に付く）。 */
export const BASE_WORKER_SRC: readonly string[] = ["'self'"]

/** 配置ごとに足す先（例: クラウド版のログインの提供元）。足せるのは https の出どころと、下の決まった値だけ。 */
export type CspExtras = Partial<Record<CspDirective, readonly string[]>>

/**
 * 足してよい https の出どころ。ホストは、名前の並び（2つ以上）。`*` は、頭の `*.` だけ（下の HTTPS_WILDCARD_ORIGIN。
 * `https://*`・`https://*.com`・`https://*.workers.dev` は受けない）。ポートは数字か、`:*`（connect-src だけ。下の PORT_WILDCARD_DIRECTIVES）。
 */
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:(\d{1,5}|\*))?$/i
/**
 * `*.` の付いた出どころ: 後ろに名前が3つ以上。だれでも下の名前を取れる共有の接尾辞（`*.workers.dev`・`*.pages.dev`・
 * `*.co.uk` など、2つの名前）の `*` を足させない（レビュー1回目の気づき）。
 */
const HTTPS_WILDCARD_ORIGIN = /^https:\/\/\*\.[a-z0-9-]+(\.[a-z0-9-]+){2,}(:(\d{1,5}|\*))?$/i

/**
 * ポートの `*` を足してよい指示。クラウド版のログインの提供元の資料が、connect-src にだけ要ると書いている
 * （出典は、差し込んだ側の CSP のファイル。SPEC v08 の G1）。ほかの指示には足させない。
 */
const PORT_WILDCARD_DIRECTIVES: readonly CspDirective[] = ['connectSrc']

const OPTIONAL_DIRECTIVES: readonly OptionalCspDirective[] = ['workerSrc']

/**
 * https の出どころのほかに、指示ごとに足してよい値。worker-src の blob: は、ページの中で既に動いているスクリプトが
 * 作った中身にしか当たらない（外からスクリプトを持ち込む道は増えない）。script-src などには足させない。
 */
const ALLOWED_KEYWORDS: Partial<Record<CspDirective, readonly string[]>> = {
  workerSrc: ["'self'", 'blob:'],
}

/** 手元の名前（http を許すのは、ここだけ。中身の Worker の config.ts と同じ決まり）。 */
const LOCAL_HTTP_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/

/**
 * 中身のオリジン（ページの枠と文書の図の枠を配る Worker。SPEC v07 4.2、v08 の T2b-12）の設定の値を確かめる。
 * `https://ホスト[:番号]`（名前は2つ以上）か、手元の `http://localhost`・`127.0.0.1`・`[::1]` だけ。道・`*`・空白などは
 * だめ。本体と同じオリジンもだめ（v07 4.2「本体と同じオリジンを設定したら断る」）。だめなら null（枠を出さない）。
 * **直さずに断る**（前後の空白・大文字も断る）。中身の Worker の確かめ（packages/content の config.ts）と同じ向きにして、
 * 片方だけが通る値（本体は枠を出すのに、中身の Worker は全部 503）を作らないため（レビュー1回目の2）。
 */
export function parseContentOrigin(raw: unknown, appOrigin?: string): string | null {
  if (typeof raw !== 'string') return null
  const value = raw
  if (value === '' || (!HTTPS_ORIGIN.test(value) && !LOCAL_HTTP_ORIGIN.test(value))) return null
  if (value.endsWith(':*')) return null
  let origin: string
  try {
    origin = new URL(value).origin
  } catch {
    return null
  }
  if (origin !== value) return null
  if (appOrigin) {
    try {
      if (new URL(appOrigin).origin === origin) return null
    } catch {
      return null
    }
  }
  return origin
}

/**
 * 土台に、配置ごとの先を足した CSP を返す。'unsafe-eval' や `*` のような、守りを外す値は受けない。
 *
 * `contentOrigin`（`parseContentOrigin` を通した値）があるときは、`frame-src` を、**中身のオリジン1つ**（と、配置が
 * 足した先）にする。`'self'` は外す（v07 4.8 の P5、4.4 の9: 枠が本体の URL へ移動して、ログインつきの GET を本体へ
 * 出せないように）。無いときは、今までと同じ。
 */
export function buildCsp(extras: CspExtras = {}, contentOrigin: string | null = null): CspDirectives {
  const out = {} as CspDirectives
  for (const key of Object.keys(BASE_CSP) as BaseCspDirective[]) out[key] = [...BASE_CSP[key]]
  out.workerSrc = [...BASE_WORKER_SRC]
  if (contentOrigin !== null) {
    if (parseContentOrigin(contentOrigin) !== contentOrigin) throw new Error(`bad content origin: ${contentOrigin}`)
    out.frameSrc = [contentOrigin]
  }
  for (const [key, sources] of Object.entries(extras) as [CspDirective, readonly string[]][]) {
    const optional = (OPTIONAL_DIRECTIVES as readonly string[]).includes(key)
    if (!(key in out) && !optional) throw new Error(`unknown CSP directive: ${key}`)
    if (sources.length === 0) continue
    const list = out[key] ?? []
    for (const source of sources) {
      const keyword = ALLOWED_KEYWORDS[key]?.includes(source) ?? false
      if (!keyword && !HTTPS_ORIGIN.test(source) && !HTTPS_WILDCARD_ORIGIN.test(source))
        throw new Error(`CSP source must be an https origin: ${source}`)
      if (!keyword && source.endsWith(':*') && !PORT_WILDCARD_DIRECTIVES.includes(key))
        throw new Error(`CSP source may not use a port wildcard here: ${key} ${source}`)
      if (!list.includes(source)) list.push(source)
    }
    out[key] = list
  }
  return out
}

const kebab = (key: string): string => key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)

/** `Content-Security-Policy` ヘッダーの値にする。 */
export function serializeCsp(directives: CspDirectives): string {
  return (Object.entries(directives) as [CspDirective, string[] | undefined][])
    .filter((entry): entry is [CspDirective, string[]] => entry[1] !== undefined)
    .map(([key, sources]) => `${kebab(key)} ${sources.join(' ')}`)
    .join('; ')
}

/** CSP のほかの安全のヘッダー。Glance の値のまま。 */
export const STATIC_SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const

/** 中身が変わらない道（/assets と /fonts）に付ける、長く効くキャッシュ。 */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'

/** 画面の静的ファイルに付ける `_headers`（Cloudflare の静的アセットの書式）を作る。 */
export function buildHeadersFile(extras: CspExtras = {}, contentOrigin: string | null = null): string {
  const lines = ['/*']
  for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) lines.push(`  ${name}: ${value}`)
  lines.push(`  Content-Security-Policy: ${serializeCsp(buildCsp(extras, contentOrigin))}`)
  lines.push('')
  // Vite は /assets の下の全ファイルに中身のハッシュを付ける。新しいビルドは新しい URL になるので、ずっと覚えてよい。
  lines.push('/assets/*')
  lines.push(`  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`)
  lines.push('')
  // 書体のファイル名にはハッシュが無い。かわりに全部を版のフォルダ（/fonts/v<番号>/）に置き、替えるときは新しい
  // フォルダにする決まり（packages/web/FONTS.md）。だから、ずっと覚えてよい。
  // /fonts/* は Worker が先に受ける（wrangler.jsonc。直しの一覧の 63）。Worker も同じ値を付け、無い書体の道には
  // 画面の殻（index.html）を返さず、キャッシュなしの 404 にする。この行は、静的ファイルとして直接返るときの守り。
  lines.push('/fonts/*')
  lines.push(`  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`)
  return `${lines.join('\n')}\n`
}
