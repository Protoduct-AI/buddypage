// 最初の設定（セルフホスト。TO-3。SPEC v08 の 8.3）。
//
//   bun run setup --dry-run [--name …]      作るもの・入れる秘密の名前・書くファイル・手順を出すだけ（Cloudflare に触らない。
//                                           ログインも要らない。ファイルも書かない）
//   bun run setup [--name …] [--yes]        本当に置く（`wrangler login` の後）
//
// 聞くこと（無ければ端末で聞く。端末でなければ止まる）: --name（配置の名前）、--public-origin（本体の URL）、
// --access-team-domain（<チーム>.cloudflareaccess.com）、--owner-email（最初の owner）、--content-origin（中身の Worker の URL。
// --no-content で置かない）。任意: --access-aud（Access の「守る」アプリを作った後）、--no-calc、--ratelimit-base、--account-id。
//
// 順（どこで止まっても、もう一度流せば続きから。どの段も、今あるものを先に見て、無いものだけを作る）:
//   1. ログインを確かめる（wrangler whoami）
//   2. 置き場を作る: D1・R2・KV 2つ（同じ名前があれば、それを使う）
//   3. 設定のファイルを作る: packages/{api,content,calc}/wrangler.deploy.jsonc（ひな形 wrangler.example.jsonc から。git に入れない）
//   4. D1 の移行を流す（流した分は、wrangler が飛ばす）
//   5. 置く: 計算 → 中身 → 本体（Durable Objects・定期実行・頻度の制限は、本体を置くときに Cloudflare が作る）
//   6. 秘密を入れる: 本体に無い名前だけ、32 バイトの乱数（64 字の 16 進）を作って、標準入力で `wrangler secret put` に渡す。
//      **値は画面・ログ・ファイル・状態のファイルに出さない。** 今ある秘密は作り直さない（作り直すと、ログインや公開リンクが切れる）。
//   7. Cloudflare Access の設定の手順を、この配置の値を入れて出す（Access は手で作る。このスクリプトは Access を変えない）
//
// 状態（入れた値・作った置き場の ID・済んだ段）は `.setup/<名前>.json`（git に入れない。秘密は入らない）。

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkBootstrapOwnerEmail } from '../packages/api/src/db/bootstrap-owner'
import { checkCalcConfig, checkMainBinding, parseJsonc } from '../packages/calc/scripts/deploy'
import { checkOrigin, readConfig as readContentConfig } from '../packages/content/src/config'
import { ROOT } from './lib/files'

// ---------------------------------------------------------------------------------------------
// 決まり（テストが見る）
// ---------------------------------------------------------------------------------------------

/** 本体に入れる秘密の名前。どれも 32 バイトの乱数。ほかの Worker は秘密を持たない。 */
export const SECRET_NAMES = ['SESSION_SECRET', 'ROOM_TICKET_SECRET', 'LINK_TOKEN_KEY'] as const
export type SecretName = (typeof SECRET_NAMES)[number]
/** 秘密の乱数のバイト数（16 進で 64 字。本体の下限 32 字の2倍）。 */
export const SECRET_BYTES = 32

export const EXAMPLE = {
  api: 'packages/api/wrangler.example.jsonc',
  content: 'packages/content/wrangler.example.jsonc',
  calc: 'packages/calc/wrangler.example.jsonc',
} as const
export const DEPLOY = {
  api: 'packages/api/wrangler.deploy.jsonc',
  content: 'packages/content/wrangler.deploy.jsonc',
  calc: 'packages/calc/wrangler.deploy.jsonc',
} as const
export const STATE_DIR = '.setup'

/** Access の「通す」アプリに入れる道（docs/self-host.md の 3）。`/oauth/authorize` と `/api` は入れない。 */
export const BYPASS_PATHS = [
  '/mcp',
  '/.well-known',
  '/s',
  '/oauth/token',
  '/oauth/register',
  '/oauth/revoke',
  '/assets',
  '/fonts',
  '/favicon.svg',
  '/apple-touch-icon.png',
] as const

/** 秘密を作る。32 バイトの暗号の乱数を 16 進にする。 */
export function generateSecret(): string {
  const bytes = new Uint8Array(SECRET_BYTES)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------------------------------------------------------------------------------------------
// 入れる値
// ---------------------------------------------------------------------------------------------

export interface Inputs {
  /** 配置の名前。Worker・置き場の名前の頭になる。 */
  name: string
  publicOrigin: string
  accessTeamDomain: string
  ownerEmail: string
  /** Access の「守る」アプリの AUD。まだ無ければ undefined（ログインは 503 のまま）。 */
  accessAud?: string
  /** 中身の Worker のオリジン。null なら置かない。 */
  contentOrigin: string | null
  /** 計算の Worker を置くか。 */
  calc: boolean
  /** 頻度の制限の namespace_id の頭（10 個続けて使う）。 */
  ratelimitBase: number
}

/** 作った置き場の ID（秘密ではない）。 */
export interface CloudIds {
  d1Id?: string
  kvSessionsId?: string
  kvOauthId?: string
}

export const names = (n: string) => ({
  api: n,
  content: `${n}-content`,
  calc: `${n}-calc`,
  d1: `${n}-db`,
  r2: `${n}-files`,
  kvSessions: `${n}-sessions`,
  kvOauth: `${n}-oauth`,
})

const NAME_RE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/
const TEAM_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/
const AUD_RE = /^[0-9a-f]{64}$/

/** 名前から、頻度の制限の番号の頭を決める（同じ名前なら同じ番号。100000〜999990 の 10 の倍数）。 */
export function ratelimitBaseFor(name: string): number {
  let h = 0x811c9dc5
  for (const ch of name) {
    h ^= ch.codePointAt(0) ?? 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return 100000 + (h % 90000) * 10
}

/** URL のホストが workers.dev なら、その Worker の名前（頭のラベル）を返す。 */
function workersDevLabel(origin: string): string | null {
  const host = new URL(origin).hostname
  if (!host.endsWith('.workers.dev')) return null
  return host.split('.').length === 4 ? host.split('.')[0] : ''
}

/** 入れた値を確かめる（問題の一覧。無ければ空）。本体・中身の Worker が起きるときと同じ確かめを使う。 */
export function checkInputs(inp: Inputs): string[] {
  const p: string[] = []
  const n = names(inp.name)
  if (!NAME_RE.test(inp.name))
    p.push('--name: 英小文字・数字・- の 3〜40 字（頭は英字、尻は - 以外）。Worker と置き場の名前の頭になる')
  // 本体の起きるときの確かめ（PUBLIC_ORIGIN）と同じ形: https://ホスト だけ。道・末尾の /・問い・# は断る。
  const pub = checkOrigin(inp.publicOrigin)
  if (pub === null || !inp.publicOrigin.startsWith('https://') || inp.publicOrigin.includes('REPLACE_WITH_'))
    p.push('--public-origin: https://ホスト だけ（道・末尾の / は書かない）')
  else {
    const label = workersDevLabel(inp.publicOrigin)
    if (label !== null && label !== n.api)
      p.push(`--public-origin: workers.dev のときは https://${n.api}.<サブドメイン>.workers.dev（頭が Worker の名前）`)
  }
  if (!TEAM_RE.test(inp.accessTeamDomain)) p.push('--access-team-domain: <チーム>.cloudflareaccess.com の形')
  const email = checkBootstrapOwnerEmail(inp.ownerEmail)
  if (!email.ok) p.push('--owner-email: メールの形でない')
  if (inp.accessAud !== undefined && !AUD_RE.test(inp.accessAud))
    p.push('--access-aud: Access のアプリの AUD（64 字の 16 進）')
  if (inp.contentOrigin !== null) {
    const c = readContentConfig({ CONTENT_ORIGIN: inp.contentOrigin, APP_ORIGINS: inp.publicOrigin })
    if (!c.ok || !inp.contentOrigin.startsWith('https://'))
      p.push('--content-origin: https://ホスト だけで、本体と違うオリジン（置かないなら --no-content）')
    else {
      const label = workersDevLabel(inp.contentOrigin)
      if (label !== null && label !== n.content)
        p.push(
          `--content-origin: workers.dev のときは https://${n.content}.<サブドメイン>.workers.dev（頭が Worker の名前）`,
        )
    }
  }
  if (!Number.isInteger(inp.ratelimitBase) || inp.ratelimitBase < 1 || inp.ratelimitBase > 2 ** 31 - 20)
    p.push('--ratelimit-base: 正の整数')
  return p
}

/** 2段の接尾辞（Public Suffix List にあるもののうち、よく使うもの）。この下は、後ろの3つのラベルが登録ドメイン。
 *  workers.dev もここに入る: 同じアカウントの `<名前>.<アカウント>.workers.dev` どうしは、同じサイト（SPEC v07 の V5）。 */
const TWO_LEVEL_SUFFIXES = new Set([
  'workers.dev',
  'pages.dev',
  'r2.dev',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'go.jp',
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'co.nz',
  'com.br',
  'com.cn',
  'com.tw',
  'co.kr',
])

/** ホストの登録ドメイン（荒い見方。上の一覧の下は後ろの3つ、ほかは後ろの2つのラベル）。 */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split('.')
  const n = TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2
  return labels.slice(-n).join('.')
}

/** 中身と本体が、同じ登録ドメインらしいか。 */
export function sameSiteGuess(a: string, b: string): boolean {
  return registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname)
}

// ---------------------------------------------------------------------------------------------
// 設定のファイルを作る（ひな形 → 配置の設定）。純粋な関数。
// ---------------------------------------------------------------------------------------------

type Cfg = Record<string, unknown>
/** まだ作っていない置き場の ID の代わり（--dry-run だけ。ファイルには書かない）。 */
export const PENDING_ID = '(作った後に入る)'

function routing(cfg: Cfg, origin: string) {
  if (workersDevLabel(origin) !== null) {
    cfg.workers_dev = true
    delete cfg.routes
  } else {
    cfg.workers_dev = false
    cfg.routes = [{ pattern: new URL(origin).hostname, custom_domain: true }]
  }
}

/**
 * 組織の上限 `LIMIT_*`（TC-4。docs/self-host.md の 7d）のうち、本体が読めない形のもの（文字でも 0 以上の整数でもない）の名前。
 * 引き継ぎ（TO-3b）はそのまま残し、本体は読めない値を閉じる側（0・不可）に倒すので、ここでは名前だけを知らせる（値は出さない）。
 */
export function limitProblemsOf(cfg: Cfg | null): string[] {
  const vars = (cfg?.vars ?? {}) as Record<string, unknown>
  return Object.entries(vars)
    .filter(
      ([k, v]) =>
        /^LIMIT_/.test(k) && typeof v !== 'string' && !(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0),
    )
    .map(([k]) => k)
}

export function renderApi(example: Cfg, inp: Inputs, ids: CloudIds): Cfg {
  const cfg: Cfg = structuredClone(example)
  const n = names(inp.name)
  cfg.name = n.api
  delete cfg.$schema
  routing(cfg, inp.publicOrigin)
  const vars = { ...(cfg.vars as Record<string, string>) }
  vars.PUBLIC_ORIGIN = inp.publicOrigin
  vars.LOGIN_PROVIDER = 'access'
  vars.ACCESS_TEAM_DOMAIN = inp.accessTeamDomain
  vars.ACCESS_AUD = inp.accessAud ?? 'REPLACE_WITH_ACCESS_AUD'
  vars.BOOTSTRAP_OWNER_EMAIL = inp.ownerEmail
  if (inp.contentOrigin === null) delete vars.CONTENT_ORIGIN
  else vars.CONTENT_ORIGIN = inp.contentOrigin
  cfg.vars = vars
  const d1 = cfg.d1_databases as Cfg[]
  if (d1.length !== 1) throw new Error('ひな形の D1 が1つでない')
  d1[0].database_name = n.d1
  d1[0].database_id = ids.d1Id ?? PENDING_ID
  const r2 = cfg.r2_buckets as Cfg[]
  if (r2.length !== 1) throw new Error('ひな形の R2 が1つでない')
  r2[0].bucket_name = n.r2
  for (const kv of cfg.kv_namespaces as Cfg[]) {
    if (kv.binding === 'SESSIONS') kv.id = ids.kvSessionsId ?? PENDING_ID
    else if (kv.binding === 'OAUTH_KV') kv.id = ids.kvOauthId ?? PENDING_ID
    else throw new Error(`ひな形に知らない KV（${String(kv.binding)}）がある。scripts/setup.ts に足す`)
  }
  if (inp.calc) {
    for (const s of cfg.services as Cfg[]) if (s.binding === 'CALC') s.service = n.calc
  } else {
    cfg.services = (cfg.services as Cfg[]).filter((s) => s.binding !== 'CALC')
    if ((cfg.services as Cfg[]).length === 0) delete cfg.services
  }
  ;(cfg.ratelimits as Cfg[]).forEach((rl, i) => {
    rl.namespace_id = String(inp.ratelimitBase + i)
  })
  return cfg
}

export function renderContent(example: Cfg, inp: Inputs): Cfg {
  if (inp.contentOrigin === null) throw new Error('中身の Worker を置かない')
  const cfg: Cfg = structuredClone(example)
  cfg.name = names(inp.name).content
  delete cfg.$schema
  routing(cfg, inp.contentOrigin)
  cfg.vars = { CONTENT_ORIGIN: inp.contentOrigin, APP_ORIGINS: inp.publicOrigin }
  return cfg
}

export function renderCalc(example: Cfg, inp: Inputs): Cfg {
  const cfg: Cfg = structuredClone(example)
  cfg.name = names(inp.name).calc
  return cfg
}

/** 作った設定に、置き換え前の値が残っていないか（ACCESS_AUD は、後から入れるので許す）。 */
export function leftoverPlaceholders(cfg: Cfg): string[] {
  const found: string[] = []
  const walk = (v: unknown, path: string) => {
    if (typeof v === 'string') {
      if (v.includes('REPLACE_WITH_') && path !== 'vars.ACCESS_AUD') found.push(path)
    } else if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) walk(x, `${path}[${i}]`)
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k)
  }
  walk(cfg, '')
  return found
}

/** 作った3つの設定を、Worker が起きるときと同じ決まりで確かめる。 */
export function checkRendered(api: Cfg, content: Cfg | null, calc: Cfg | null): string[] {
  const p: string[] = []
  for (const [what, cfg] of [
    ['本体', api],
    ['中身', content],
    ['計算', calc],
  ] as const)
    if (cfg) for (const path of leftoverPlaceholders(cfg)) p.push(`${what}の設定に置き換え前の値: ${path}`)
  if (calc) {
    p.push(...checkCalcConfig(calc))
    p.push(...checkMainBinding(api, String(calc.name)))
  }
  if (content) {
    const v = content.vars as Record<string, string>
    const c = readContentConfig(v)
    if (!c.ok) p.push(`中身の設定: ${c.problem}`)
    if ((content.observability as { enabled?: boolean })?.enabled !== false || content.logpush !== false)
      p.push('中身の設定: observability と logpush は切ったまま')
    const apiVars = api.vars as Record<string, string>
    if (apiVars.CONTENT_ORIGIN !== v.CONTENT_ORIGIN) p.push('本体の CONTENT_ORIGIN と、中身の CONTENT_ORIGIN が違う')
  }
  return p
}

export function toFileText(cfg: Cfg, example: string): string {
  return `// bun run setup が ${example} から作った配置の設定。git に入れない（アカウントの置き場の ID を含む）。\n// 項目の説明はひな形と wrangler.jsonc。手で足した値・変えた値は、次の bun run setup・upgrade でも引き継ぐ\n// （名前・オリジン・置き場・頻度の制限など setup が入れる値は、入れた値で書き直す。scripts/setup.ts の MANAGED）。\n${JSON.stringify(cfg, null, 2)}\n`
}

// ---------------------------------------------------------------------------------------------
// 手で足した・変えた設定を引き継ぐ（TO-3b）。純粋な関数。
//
// 流し直すたびに、ひな形から作り直す（新しい版のひな形の変更を入れるため）。そのとき、今の設定ファイルにある
// 「ひな形に無い値・利用者が変えた値」（WRITE_FREEZE、MAIL_*・send_email、LIMIT_* など）を引き継ぐ。
// 見分けるため、前に作った設定（ひな形と入れた値だけから作ったもの）の、所ごとの指紋を状態のファイルに控える
// （値は控えない）。所ごとに、今のファイル（利用者）・前に作ったもの（指紋）・今作ったもの（ひな形）の3つを比べる:
//   - 利用者が前のまま → 今作ったもの（ひな形・入れた値の変更が入る）
//   - ひな形が前のまま → 利用者の値（引き継ぐ）
//   - 両方が変わり、違う値 → 引き継げない。止めて、所の名前を出す
// 所は、上の段のキーごと（vars だけは、その中のキーごと）。setup が入れる所（MANAGED）は、いつも入れた値で書く。
// ---------------------------------------------------------------------------------------------

export type DeployKind = keyof typeof DEPLOY
export const DEPLOY_KINDS = ['api', 'content', 'calc'] as const satisfies readonly DeployKind[]

/** setup が入れた値で決める所（手で変えても、入れた値で書き直して知らせる。変えるときは setup の引数で）。 */
export const MANAGED: Readonly<Record<DeployKind, readonly string[]>> = {
  api: [
    '$schema',
    'name',
    'workers_dev',
    'routes',
    'vars.PUBLIC_ORIGIN',
    'vars.LOGIN_PROVIDER',
    'vars.ACCESS_TEAM_DOMAIN',
    'vars.ACCESS_AUD',
    'vars.BOOTSTRAP_OWNER_EMAIL',
    'vars.CONTENT_ORIGIN',
    'd1_databases',
    'r2_buckets',
    'kv_namespaces',
    'services',
    'ratelimits',
  ],
  content: ['$schema', 'name', 'workers_dev', 'routes', 'vars.CONTENT_ORIGIN', 'vars.APP_ORIGINS'],
  calc: ['$schema', 'name'],
}

/** 所ごとの指紋（値は入らない）。 */
export type Fingerprints = Record<string, string>

const ABSENT = '\0absent'
/** 並びの順に左右されない JSON（オブジェクトのキーを並べる）。 */
function canonical(v: unknown): string {
  if (v === undefined) return ABSENT
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Cfg)[k])}`)
      .join(',')}}`
  return JSON.stringify(v)
}
const fingerprint = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex').slice(0, 16)

const isPlainObject = (v: unknown): v is Cfg => v !== null && typeof v === 'object' && !Array.isArray(v)

/** 設定の所の名前の一覧（上の段のキー。vars はその中のキー）。 */
function pathsOf(cfg: Cfg): string[] {
  const out: string[] = []
  for (const k of Object.keys(cfg)) {
    if (k === 'vars' && isPlainObject(cfg.vars)) for (const v of Object.keys(cfg.vars)) out.push(`vars.${v}`)
    else out.push(k)
  }
  return out
}
function getPath(cfg: Cfg, path: string): unknown {
  if (path.startsWith('vars.')) return isPlainObject(cfg.vars) ? cfg.vars[path.slice(5)] : undefined
  return cfg[path]
}
function setPath(cfg: Cfg, path: string, value: unknown) {
  if (path.startsWith('vars.')) {
    const vars = isPlainObject(cfg.vars) ? cfg.vars : {}
    if (value === undefined) delete vars[path.slice(5)]
    else vars[path.slice(5)] = value
    cfg.vars = vars
  } else if (value === undefined) delete cfg[path]
  else cfg[path] = value
}

/** 作った設定の、所ごとの指紋（状態のファイルに控える）。 */
export function fingerprintsOf(cfg: Cfg): Fingerprints {
  const out: Fingerprints = {}
  for (const p of pathsOf(cfg)) out[p] = fingerprint(getPath(cfg, p))
  return out
}

export interface Carry {
  /** 引き継いだ所（利用者が足した・変えた・消した）。 */
  carried: string[]
  /** 手で変えていたが、setup が入れる所なので、入れた値で書き直した所。 */
  overwritten: string[]
  /** 前の控えが無く、ひな形の変更か手の変更か見分けられないので、今のファイルの値を残した vars（レビュー1の1）。 */
  unsure: string[]
  /** 引き継げない所（利用者とひな形の両方が変えた・前の控えが無くて見分けられない上の段のキー）。 */
  conflicts: string[]
}

/**
 * 今作った設定 `rendered` に、今のファイル `current` から利用者の値を引き継ぐ。`base` は前に作ったときの指紋
 * （無ければ、TO-3b より前の setup か、手で写した設定か、控えが古い。そのときは: 今のファイルに無い所は今作ったもの
 * （消したことは引き継がない。新しい版で足した値を落とさない）、ひな形に無い所は今のファイルの値、両方にあって違う vars は
 * 今のファイルの値を残して unsure に名前を出す、両方にあって違う上の段のキーは止める）。
 */
export function carryOver(
  rendered: Cfg,
  current: Cfg | null,
  base: Fingerprints | undefined,
  managed: readonly string[],
): { cfg: Cfg } & Carry {
  const cfg = structuredClone(rendered)
  const carry: Carry = { carried: [], overwritten: [], unsure: [], conflicts: [] }
  if (current === null) return { cfg, ...carry }
  const paths = [...new Set([...pathsOf(rendered), ...pathsOf(current), ...Object.keys(base ?? {})])]
  for (const p of paths) {
    const r = getPath(rendered, p)
    const u = getPath(current, p)
    const same = canonical(u) === canonical(r)
    const b = base ? (base[p] ?? fingerprint(undefined)) : undefined
    if (managed.includes(p)) {
      if (!same && b !== undefined && fingerprint(u) !== b) carry.overwritten.push(p)
      continue
    }
    if (same) continue
    if (b !== undefined) {
      if (fingerprint(u) === b) continue // 利用者は前のまま。ひな形・入れた値の変更を入れる。
      if (fingerprint(r) === b) {
        setPath(cfg, p, structuredClone(u))
        carry.carried.push(p)
      } else carry.conflicts.push(p)
    } else if (u === undefined) {
      // 控えが無いと、利用者が消したのか、ひな形が足したのか分からない。今作ったもの（ひな形）を残す。
    } else if (r === undefined) {
      setPath(cfg, p, structuredClone(u))
      carry.carried.push(p)
    } else if (p.startsWith('vars.')) {
      setPath(cfg, p, structuredClone(u))
      carry.unsure.push(p)
    } else carry.conflicts.push(p)
  }
  return { cfg, ...carry }
}

/** 今の設定ファイルを読む。無ければ null。読めない形なら、理由（引き継げないので止める）。 */
export function readCurrentConfig(text: string | null): { cfg: Cfg | null; problem?: string } {
  if (text === null) return { cfg: null }
  let v: unknown
  try {
    v = parseJsonc(text)
  } catch {
    return { cfg: null, problem: 'JSONC として読めない' }
  }
  if (!isPlainObject(v)) return { cfg: null, problem: '上の段がオブジェクトでない' }
  if (v.vars !== undefined && !isPlainObject(v.vars)) return { cfg: null, problem: 'vars がオブジェクトでない' }
  return { cfg: v }
}

/** 今の設定ファイルの中身と、前に作ったときの指紋（makePlan に渡す）。 */
export interface CurrentConfigs {
  texts: Record<DeployKind, string | null>
  base?: State['rendered']
}

/**
 * 控えが古いか（レビュー1の2）。控えを書いた後に、上げる・戻すの記録が「済んだ」で足されていれば、控えを書かない別のコード
 * （TO-3b より前の版）が設定を作り直している。そのときは控えを無いものとして扱う。同じ回の止まった・続きの記録（済んでいない）は数えない。
 */
export function renderedIsStale(state: State | null): boolean {
  if (!state?.rendered) return false
  const after = state.renderedAt?.upgrades
  if (after === undefined) return true
  return (state.upgrades ?? []).slice(after).some((u) => u.finished)
}

export function readCurrent(deps: Pick<Deps, 'readFile'>, state: State | null): CurrentConfigs {
  return {
    texts: { api: deps.readFile(DEPLOY.api), content: deps.readFile(DEPLOY.content), calc: deps.readFile(DEPLOY.calc) },
    base: renderedIsStale(state) ? undefined : state?.rendered,
  }
}

// ---------------------------------------------------------------------------------------------
// 状態（.setup/<名前>.json）。秘密は入れない。
// ---------------------------------------------------------------------------------------------

export interface State {
  inputs: Inputs
  ids: CloudIds
  /** 済んだ段と、そのときの指紋（設定や版が変われば、やり直す）。 */
  done: Record<string, string>
  /** 置き終えた版（根の package.json の version。TO-5。`bun run upgrade` が読む）。TO-5 より前の setup では無い。 */
  version?: string
  /** 置き終えたときの移行の一覧（`bun run upgrade --dry-run` が、当てる移行を見積もる）。 */
  migrations?: string[]
  /** 上げた・戻した記録（TO-5）。D1 の戻せる時点（Time Travel）を含む。秘密は入らない。 */
  upgrades?: UpgradeRecord[]
  /** 前に作った設定（ひな形と入れた値だけから作ったもの）の、所ごとの指紋（TO-3b。値は入らない）。手で足した・変えた値を見分ける。 */
  rendered?: Partial<Record<DeployKind, Fingerprints>>
  /** 控えを書いたときの、上げる・戻すの記録の数（これより後に「済んだ」記録があれば、控えは古い）。 */
  renderedAt?: { upgrades: number }
}

export interface UpgradeRecord {
  from: string | null
  to: string
  /** 'upgrade'（上げる・流し直す）か 'rollback'（コードだけを前の版に戻す）。 */
  kind: 'upgrade' | 'rollback'
  /** 始めた時刻（ISO 8601）。 */
  at: string
  /** 上げる前の D1 の Time Travel の印（戻すときに `wrangler d1 time-travel restore --bookmark`）。 */
  bookmark: string | null
  /** 置き終えたか（途中で止まったら false のまま）。 */
  finished: boolean
}

/** 根の package.json の version（読めなければ null）。 */
export function readPackageVersion(deps: Pick<Deps, 'readFile'>): string | null {
  const t = deps.readFile('package.json')
  if (t === null) return null
  const v = (JSON.parse(t) as { version?: unknown }).version
  return typeof v === 'string' ? v : null
}

/** 置いた版とコードの版が違うときの、setup を止める理由（上げる・戻すは `bun run upgrade`）。同じか、まだ置いていなければ null。 */
export function setupVersionProblem(state: State | null, codeVersion: string | null): string | null {
  if (!state?.version || codeVersion === null || state.version === codeVersion) return null
  return `置いた版（${state.version}）と、このコードの版（${codeVersion}）が違う。版を替えるときは \`bun run upgrade\`（戻すときは \`bun run upgrade --rollback\`）`
}

/** 移行の一覧（drizzle の記録 meta/_journal.json から。読めなければ null）。 */
export function readMigrationNames(deps: Pick<Deps, 'readFile'>): string[] | null {
  const t = deps.readFile('packages/api/drizzle/meta/_journal.json')
  if (t === null) return null
  return (JSON.parse(t) as { entries: { tag: string }[] }).entries.map((e) => `${e.tag}.sql`)
}

/** runSetup の差し込み（`bun run upgrade` が使う）。 */
export interface RunOptions {
  /** 移行の前に1回（D1 の戻せる時点を控える）。 */
  beforeMigrations?: () => Promise<void>
  /** 移行を流さない（コードだけを前の版に戻すとき）。 */
  skipMigrations?: boolean
  /** 最後の Access の手順を出さない（上げるときは、もう済んでいる）。 */
  quiet?: boolean
}

// ---------------------------------------------------------------------------------------------
// 外との口（テストでは、まねに替える）
// ---------------------------------------------------------------------------------------------

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
}
export interface Deps {
  /** wrangler を動かす。`stdin` は秘密を渡すときだけ。`show` なら出力を端末に流す（秘密の段では使わない）。 */
  wrangler(args: string[], opts?: { stdin?: string; show?: boolean }): Promise<ExecResult>
  /** wrangler 以外の命令（画面の組み立て、計算の Worker の配置）。出力は端末に流す。 */
  exec(cmd: string[], opts?: { env?: Record<string, string> }): Promise<ExecResult>
  readFile(rel: string): string | null
  writeFile(rel: string, text: string): void
  log(line: string): void
  /** 今のコードの版（変わっていれば、置く段をやり直す）。手元に直しがあれば null（毎回置く）。 */
  codeVersion(): string | null
}

export class SetupError extends Error {}

/** 出力から秘密の値を消す（念のため。wrangler は秘密を出さないが、出したときに画面とログに残さない）。 */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text
  for (const s of secrets) if (s.length > 0) out = out.split(s).join('[伏せた]')
  return out
}

const fp = (...parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)

function parseJsonArray(text: string, what: string): Cfg[] {
  const start = text.indexOf('[')
  try {
    const v = JSON.parse(text.slice(start))
    if (Array.isArray(v)) return v
  } catch {}
  throw new SetupError(`${what} の一覧を読めなかった`)
}

// ---------------------------------------------------------------------------------------------
// 計画（--dry-run が出すもの）
// ---------------------------------------------------------------------------------------------

export interface Plan {
  resources: { kind: string; name: string; binding: string; note?: string }[]
  workers: { name: string; config: string; url: string; note: string }[]
  secrets: { worker: string; name: SecretName }[]
  files: string[]
  configs: { api: Cfg; content: Cfg | null; calc: Cfg | null }
  /** 引き継いだ所・書き直した所（TO-3b。値は入らない）。 */
  carry: Partial<Record<DeployKind, Carry>>
  /** 引き継ぐ前の、ひな形と入れた値だけから作ったものの指紋（置き終えたら状態のファイルに控える）。 */
  base: Partial<Record<DeployKind, Fingerprints>>
  problems: string[]
  warnings: string[]
}

export function readExamples(deps: Pick<Deps, 'readFile'>) {
  const read = (rel: string) => {
    const t = deps.readFile(rel)
    if (t === null) throw new SetupError(`${rel} が無い`)
    return parseJsonc(t)
  }
  return { api: read(EXAMPLE.api), content: read(EXAMPLE.content), calc: read(EXAMPLE.calc) }
}

/** 3つの設定に、今のファイルから引き継ぐ（TO-3b）。引き継げなければ problems に理由。 */
function carryAll(
  rendered: Record<DeployKind, Cfg | null>,
  current: CurrentConfigs | null,
): {
  configs: Record<DeployKind, Cfg | null>
  carry: Plan['carry']
  base: Plan['base']
  problems: string[]
} {
  const configs: Record<DeployKind, Cfg | null> = { api: null, content: null, calc: null }
  const carry: Plan['carry'] = {}
  const base: Plan['base'] = {}
  const problems: string[] = []
  for (const k of DEPLOY_KINDS) {
    const r = rendered[k]
    if (r === null) continue
    base[k] = fingerprintsOf(r)
    configs[k] = r
    if (current === null) continue
    const cur = readCurrentConfig(current.texts[k])
    if (cur.problem) {
      problems.push(
        `${DEPLOY[k]} を${cur.problem}ので、手で足した設定を引き継げない。直すか、控えてから消して流す（消すと、手で足した設定は無くなる）`,
      )
      continue
    }
    if (cur.cfg === null) continue
    const curName = cur.cfg.name
    if (typeof curName === 'string' && !curName.startsWith('REPLACE_WITH_') && curName !== r.name) {
      problems.push(
        `${DEPLOY[k]} は別の配置（Worker ${curName}）の設定。その設定を引き継がないよう止めた。別の所へ控えてから消して流す`,
      )
      continue
    }
    const c = carryOver(r, cur.cfg, current.base?.[k], MANAGED[k])
    configs[k] = c.cfg
    carry[k] = { carried: c.carried, overwritten: c.overwritten, unsure: c.unsure, conflicts: c.conflicts }
    if (c.conflicts.length)
      problems.push(
        `${DEPLOY[k]} の ${c.conflicts.join('、')} は、手で変えた値と、ひな形の値の${current.base?.[k] ? '両方が変わっている' : 'どちらか見分けられない（前に作った控えが無い）'}ので、引き継げない。` +
          'ひな形（wrangler.example.jsonc）の値にそろえて流し、その後にもう一度手で変えて流す（次からは引き継ぐ）',
      )
  }
  return { configs, carry, base, problems }
}

/** 引き継ぎの知らせ（所の名前だけ。値は出さない。秘密を vars に書いていても出ない）。 */
export function formatCarry(plan: Pick<Plan, 'carry' | 'configs'>): string[] {
  const out: string[] = []
  for (const k of DEPLOY_KINDS) {
    const c = plan.carry[k]
    if (!c) continue
    if (c.carried.length) out.push(`  - 引き継ぐ（手で足した・変えた）: ${DEPLOY[k]} の ${c.carried.join('、')}`)
    if (c.unsure.length)
      out.push(
        `  - 前に作った控えが無く、ひな形の変更か手の変更か見分けられないので、今のファイルの値を残す（新しい版の値にするなら手で直す）: ${DEPLOY[k]} の ${c.unsure.join('、')}`,
      )
    if (c.overwritten.length)
      out.push(
        `  - 入れた値で書き直す（setup が決める所。変えるときは setup の引数で）: ${DEPLOY[k]} の ${c.overwritten.join('、')}`,
      )
  }
  for (const k of limitProblemsOf(plan.configs.api))
    out.push(
      `  - ${DEPLOY.api} の ${k} は文字か 0 以上の整数でない。そのまま置くが、本体は読めない値として閉じる側（0・不可）に倒す（設定を直す）`,
    )
  const freeze = (plan.configs.api.vars as Record<string, unknown> | undefined)?.WRITE_FREEZE
  if (freeze !== undefined && freeze !== '0' && freeze !== 0)
    out.push('  - 書き込み止め（WRITE_FREEZE）は入ったまま置く。外すときは、設定ファイルで "0" にして流す')
  return out
}

export function makePlan(
  inp: Inputs,
  ids: CloudIds,
  ex: ReturnType<typeof readExamples>,
  current: CurrentConfigs | null = null,
): Plan {
  const n = names(inp.name)
  const carried = carryAll(
    {
      api: renderApi(ex.api, inp, ids),
      content: inp.contentOrigin === null ? null : renderContent(ex.content, inp),
      calc: inp.calc ? renderCalc(ex.calc, inp) : null,
    },
    current,
  )
  const api = carried.configs.api as Cfg
  const { content, calc } = carried.configs
  const rls = api.ratelimits as { name: string; namespace_id: string }[]
  const crons = (api.triggers as { crons: string[] }).crons
  const dos = (api.durable_objects as { bindings: { name: string; class_name: string }[] }).bindings
  const warnings: string[] = []
  if (inp.contentOrigin !== null && sameSiteGuess(inp.contentOrigin, inp.publicOrigin)) {
    const site = registrableDomain(new URL(inp.publicOrigin).hostname)
    warnings.push(
      site.endsWith('.workers.dev')
        ? `中身の Worker と本体が、同じ ${site} の下（同じ登録ドメイン）。別にするには、本体を自分のドメインに置くか、中身を別のアカウントの workers.dev に置く（packages/content/README.md）`
        : '中身の Worker が、本体と同じ登録ドメインらしい。別の登録ドメインに置く（本体が自分のドメインなら、中身は workers.dev のホスト名でよい。packages/content/README.md）',
    )
  }
  if (inp.accessAud === undefined)
    warnings.push(
      'ACCESS_AUD がまだ無い。置いた後、Access のアプリを作り、--access-aud を付けてもう一度流す（それまでログインは 503）',
    )
  for (const o of [inp.publicOrigin, inp.contentOrigin])
    if (o !== null && workersDevLabel(o) === null)
      warnings.push(
        `${new URL(o).hostname} は独自のドメイン。そのゾーンが同じアカウントに要る（置くときに DNS の行ができる）`,
      )
  return {
    resources: [
      { kind: 'D1', name: n.d1, binding: 'DB', note: '移行 packages/api/drizzle を流す' },
      { kind: 'R2', name: n.r2, binding: 'FILES' },
      { kind: 'KV', name: n.kvSessions, binding: 'SESSIONS' },
      { kind: 'KV', name: n.kvOauth, binding: 'OAUTH_KV' },
      ...dos.map((d) => ({
        kind: 'Durable Objects',
        name: d.class_name,
        binding: d.name,
        note: 'SQLite つき。本体を置くときに Cloudflare が作る',
      })),
      {
        kind: '定期実行',
        name: crons.join(' / '),
        binding: '',
        note: '本体を置くときに Cloudflare が作る',
      },
      {
        kind: '頻度の制限',
        name: `${rls[0].namespace_id}〜${rls[rls.length - 1].namespace_id}`,
        binding: rls.map((r) => r.name).join(', '),
        note: 'namespace_id。本体を置くときに Cloudflare が作る',
      },
    ],
    workers: [
      ...(calc
        ? [{ name: n.calc, config: DEPLOY.calc, url: '(外からの道なし)', note: '計算。本体の束ね CALC だけが呼ぶ' }]
        : []),
      ...(content
        ? [
            {
              name: n.content,
              config: DEPLOY.content,
              url: inp.contentOrigin as string,
              note: '中身（ページの枠）。Access の後ろに置かない',
            },
          ]
        : []),
      { name: n.api, config: DEPLOY.api, url: inp.publicOrigin, note: '本体（画面・API・MCP・部屋）。Access で守る' },
    ],
    secrets: SECRET_NAMES.map((name) => ({ worker: n.api, name })),
    files: [
      DEPLOY.api,
      ...(content ? [DEPLOY.content] : []),
      ...(calc ? [DEPLOY.calc] : []),
      `${STATE_DIR}/${inp.name}.json`,
    ],
    configs: { api, content, calc },
    carry: carried.carry,
    base: carried.base,
    problems: [...checkInputs(inp), ...carried.problems, ...checkRendered(api, content, calc)],
    warnings,
  }
}

export function formatPlan(plan: Plan, inp: Inputs): string[] {
  const out: string[] = []
  out.push(`配置の名前: ${inp.name}`)
  out.push('', '作る置き場（同じ名前があれば、それを使う）:')
  for (const r of plan.resources)
    out.push(`  - ${r.kind}: ${r.name}${r.binding ? `（束ね ${r.binding}）` : ''}${r.note ? ` … ${r.note}` : ''}`)
  out.push('', '置く Worker（この順）:')
  for (const w of plan.workers) out.push(`  - ${w.name} ${w.url} … ${w.note}（設定 ${w.config}）`)
  out.push('', '入れる秘密（値は 32 バイトの乱数。画面・ログ・ファイルに出さない。今ある名前は作り直さない）:')
  for (const s of plan.secrets) out.push(`  - ${s.worker}: ${s.name}`)
  out.push('', '書くファイル（git に入れない）:')
  for (const f of plan.files) out.push(`  - ${f}`)
  const carry = formatCarry(plan)
  if (carry.length) out.push('', '今の設定ファイルから（値は出さない）:', ...carry)
  if (plan.warnings.length) {
    out.push('', '気をつけること:')
    for (const w of plan.warnings) out.push(`  - ${w}`)
  }
  if (plan.problems.length) {
    out.push('', '直すこと（このままでは置けない）:')
    for (const p of plan.problems) out.push(`  - ${p}`)
  }
  return out
}

/** Access の設定の手順（この配置の値を入れた形）。 */
export function accessSteps(inp: Inputs): string[] {
  const host = new URL(inp.publicOrigin).hostname
  const out = [
    'Cloudflare Access の設定（手で。Zero Trust → Access → Applications。docs/self-host.md の 3）:',
    `  1. 「守る」アプリ（Self-hosted）: 宛先 ${host}（道なし＝全体）。ポリシーは入れてよい人のメールだけ（${inp.ownerEmail} を含める）。`,
    '     Cookie の設定で HTTP Only をオン。メールを確かめない IdP を付けない。',
    `  2. 「通す」アプリ（Bypass・Everyone）: 宛先 ${host} の次の道だけ:`,
    ...BYPASS_PATHS.map((p) => `       ${host}${p}`),
    '     /oauth/authorize と /api は入れない。',
  ]
  if (inp.contentOrigin !== null)
    out.push(`  3. 中身の Worker（${new URL(inp.contentOrigin).hostname}）は、Access の後ろに置かない。`)
  if (inp.accessAud === undefined)
    out.push(
      '',
      '  そのあと、1 のアプリの AUD（Application Audience (AUD) Tag）を入れて、もう一度流す:',
      `    bun run setup --name ${inp.name} --access-aud <AUD>`,
    )
  out.push(
    '',
    '確かめ（ログインなしで）:',
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/            # 302（Access へ）`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/oauth/authorize  # 302`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/mcp          # 401`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/.well-known/oauth-authorization-server  # 200`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/api/health   # 302（Access へ）`,
    `最初に ${inp.ownerEmail} の人が ${inp.publicOrigin} を開いて入る（その人が owner になる）。`,
  )
  return out
}

// ---------------------------------------------------------------------------------------------
// 本当に置く
// ---------------------------------------------------------------------------------------------

async function must(deps: Deps, args: string[], what: string, opts?: { show?: boolean }): Promise<ExecResult> {
  const r = await deps.wrangler(args, opts)
  if (r.code !== 0)
    throw new SetupError(
      `${what} に失敗した（wrangler ${args.slice(0, 3).join(' ')}）\n${(r.stderr || r.stdout).slice(-2000)}`,
    )
  return r
}

async function ensureD1(deps: Deps, name: string): Promise<string> {
  const find = async () =>
    parseJsonArray((await must(deps, ['d1', 'list', '--json'], 'D1 の一覧')).stdout, 'D1').find((d) => d.name === name)
  let db = await find()
  if (!db) {
    deps.log(`  作る: D1 ${name}`)
    await must(deps, ['d1', 'create', name], `D1 ${name} を作る`)
    db = await find()
  } else deps.log(`  ある: D1 ${name}`)
  if (!db || typeof db.uuid !== 'string') throw new SetupError(`D1 ${name} の ID を読めなかった`)
  return db.uuid
}

async function ensureKv(deps: Deps, title: string): Promise<string> {
  const find = async () =>
    parseJsonArray((await must(deps, ['kv', 'namespace', 'list'], 'KV の一覧')).stdout, 'KV').find(
      (k) => k.title === title,
    )
  let ns = await find()
  if (!ns) {
    deps.log(`  作る: KV ${title}`)
    await must(deps, ['kv', 'namespace', 'create', title], `KV ${title} を作る`)
    ns = await find()
  } else deps.log(`  ある: KV ${title}`)
  if (!ns || typeof ns.id !== 'string') throw new SetupError(`KV ${title} の ID を読めなかった`)
  return ns.id
}

export function parseR2Names(text: string): string[] {
  return [...text.matchAll(/^name:\s*(\S+)\s*$/gm)].map((m) => m[1])
}

async function ensureR2(deps: Deps, name: string): Promise<void> {
  const list = parseR2Names((await must(deps, ['r2', 'bucket', 'list'], 'R2 の一覧')).stdout)
  if (list.includes(name)) {
    deps.log(`  ある: R2 ${name}`)
    return
  }
  deps.log(`  作る: R2 ${name}`)
  await must(deps, ['r2', 'bucket', 'create', name], `R2 ${name} を作る`)
}

/** 本当に置く。どの段も、今あるものを先に見る（止まっても、もう一度流せば続きから）。 */
export async function runSetup(
  inp: Inputs,
  deps: Deps,
  state: State,
  save: (s: State) => void,
  opts: RunOptions = {},
): Promise<void> {
  const n = names(inp.name)
  const ex = readExamples(deps)
  const inputProblems = checkInputs(inp)
  if (inputProblems.length) throw new SetupError(`入れた値を直す:\n- ${inputProblems.join('\n- ')}`)

  deps.log('1. ログインを確かめる')
  const who = await deps.wrangler(['whoami'])
  if (who.code !== 0 || /not authenticated/i.test(who.stdout))
    throw new SetupError('wrangler にログインしていない。`bunx wrangler login` の後に、もう一度流す')

  deps.log('2. 置き場')
  state.ids.d1Id = await ensureD1(deps, n.d1)
  save(state)
  await ensureR2(deps, n.r2)
  state.ids.kvSessionsId = await ensureKv(deps, n.kvSessions)
  save(state)
  state.ids.kvOauthId = await ensureKv(deps, n.kvOauth)
  save(state)

  deps.log('3. 設定のファイル')
  const plan = makePlan(inp, state.ids, ex, readCurrent(deps, state))
  if (plan.problems.length) throw new SetupError(`作った設定を直す:\n- ${plan.problems.join('\n- ')}`)
  for (const line of formatCarry(plan)) deps.log(line)
  const texts = {
    api: toFileText(plan.configs.api, EXAMPLE.api),
    content: plan.configs.content ? toFileText(plan.configs.content, EXAMPLE.content) : null,
    calc: plan.configs.calc ? toFileText(plan.configs.calc, EXAMPLE.calc) : null,
  }
  for (const k of ['api', 'content', 'calc'] as const) {
    const t = texts[k]
    if (t === null) continue
    if (deps.readFile(DEPLOY[k]) !== t) {
      deps.writeFile(DEPLOY[k], t)
      deps.log(`  書いた: ${DEPLOY[k]}`)
    } else deps.log(`  同じ: ${DEPLOY[k]}`)
  }
  // 次に流すときに、手で足した・変えた値を見分ける控え（値は入らない。TO-3b）。
  state.rendered = { ...(renderedIsStale(state) ? {} : state.rendered), ...plan.base }
  state.renderedAt = { upgrades: (state.upgrades ?? []).length }
  save(state)

  const version = deps.codeVersion()
  // 済んだ印が同じでも、その Worker が Cloudflare に今あることを確かめてから飛ばす（画面から消された場合に、置き直す）。
  const skip = async (step: string, mark: string, worker: string) =>
    version !== null &&
    state.done[step] === mark &&
    (await deps.wrangler(['deployments', 'list', '--name', worker, '--json'])).code === 0
  const finish = (step: string, mark: string) => {
    state.done[step] = mark
    save(state)
  }

  if (opts.beforeMigrations) await opts.beforeMigrations()
  if (opts.skipMigrations) deps.log('4. D1 の移行（流さない。コードだけを前の版に戻す）')
  else {
    deps.log('4. D1 の移行')
    await must(deps, ['d1', 'migrations', 'apply', 'DB', '--remote', '--config', DEPLOY.api], 'D1 の移行', {
      show: true,
    })
  }

  deps.log('5. 置く')
  if (texts.calc) {
    // 本体の設定は、束ね CALC の先（計算の Worker の名前）だけを見る（本体の値が変わっても、計算の Worker は置き直さない）。
    const mark = fp('calc', texts.calc, n.calc, version ?? '')
    if (await skip('deploy-calc', mark, n.calc)) deps.log(`  済み: ${n.calc}`)
    else {
      const r = await deps.exec([
        'bun',
        'packages/calc/scripts/deploy.ts',
        '--config',
        DEPLOY.calc,
        '--main-config',
        DEPLOY.api,
      ])
      if (r.code !== 0) throw new SetupError(`計算の Worker（${n.calc}）を置けなかった`)
      finish('deploy-calc', mark)
    }
  }
  if (texts.content) {
    const mark = fp('content', texts.content, version ?? '')
    if (await skip('deploy-content', mark, n.content)) deps.log(`  済み: ${n.content}`)
    else {
      const b = await deps.exec(['bun', 'run', '--filter', '@app/content', 'build'])
      if (b.code !== 0) throw new SetupError('中身の Worker の束を作れなかった')
      await must(deps, ['deploy', '--config', DEPLOY.content], `中身の Worker（${n.content}）を置く`, { show: true })
      finish('deploy-content', mark)
    }
  }
  {
    const mark = fp('api', texts.api, version ?? '')
    if (await skip('deploy-api', mark, n.api)) deps.log(`  済み: ${n.api}`)
    else {
      const env: Record<string, string> = { PUBLIC_ORIGIN: inp.publicOrigin }
      if (inp.contentOrigin !== null) env.CONTENT_ORIGIN = inp.contentOrigin
      const b = await deps.exec(['bun', 'run', 'build:web'], { env })
      if (b.code !== 0) throw new SetupError('画面を組めなかった')
      await must(deps, ['deploy', '--config', DEPLOY.api], `本体（${n.api}）を置く`, { show: true })
      finish('deploy-api', mark)
    }
  }

  deps.log('6. 秘密')
  const listed = await must(deps, ['secret', 'list', '--config', DEPLOY.api, '--format', 'json'], '秘密の一覧')
  const have = new Set(parseJsonArray(listed.stdout, '秘密').map((s) => String(s.name)))
  for (const name of SECRET_NAMES) {
    if (have.has(name)) {
      deps.log(`  ある（作り直さない）: ${name}`)
      continue
    }
    let value = generateSecret()
    if (!/^[0-9a-f]{64}$/.test(value)) throw new SetupError('作った秘密の形が違う')
    const r = await deps.wrangler(['secret', 'put', name, '--config', DEPLOY.api], { stdin: value })
    const detail = redact((r.stderr || r.stdout).slice(-2000), [value])
    value = ''
    if (r.code !== 0) throw new SetupError(`秘密 ${name} を入れられなかった\n${detail}`)
    deps.log(`  入れた: ${name}`)
  }

  // 置き終えた版と移行を覚える（`bun run upgrade` が読む。TO-5）。
  const pv = readPackageVersion(deps)
  if (pv !== null) state.version = pv
  const migs = readMigrationNames(deps)
  if (migs !== null && !opts.skipMigrations) state.migrations = migs
  save(state)

  if (opts.quiet) return
  deps.log('7. 次に手ですること')
  for (const line of accessSteps(inp)) deps.log(line)
}

// ---------------------------------------------------------------------------------------------
// 命令の口
// ---------------------------------------------------------------------------------------------

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

export function statePath(name: string) {
  return join(STATE_DIR, `${name}.json`)
}

export function loadState(deps: Pick<Deps, 'readFile'>, name: string): State | null {
  // 名前を確かめてから読む（`../` などで、.setup の外を読ませない）。
  if (!NAME_RE.test(name)) throw new SetupError('--name: 英小文字・数字・- の 3〜40 字（頭は英字、尻は - 以外）')
  const t = deps.readFile(statePath(name))
  return t === null ? null : (JSON.parse(t) as State)
}

/** 引数と状態から、入れる値を決める。足りないものは ask で聞く（聞けなければ、足りない名前の一覧で止まる）。 */
export function resolveInputs(
  argv: string[],
  saved: Inputs | null,
  ask: ((q: string) => string | null) | null,
): Inputs {
  const missing: string[] = []
  const get = (flag: string, q: string, prev: string | undefined): string => {
    const v = arg(argv, flag) ?? prev ?? (ask ? (ask(q) ?? '').trim() : undefined)
    if (!v) {
      missing.push(flag)
      return ''
    }
    return v
  }
  const name = get('--name', '配置の名前（英小文字・数字・-。例 pages）', saved?.name)
  const publicOrigin = get('--public-origin', '本体の URL（例 https://pages.example.com）', saved?.publicOrigin)
  const accessTeamDomain = get(
    '--access-team-domain',
    'Access のチームのドメイン（<チーム>.cloudflareaccess.com）',
    saved?.accessTeamDomain,
  )
  const ownerEmail = get('--owner-email', '最初の owner のメール', saved?.ownerEmail)
  let contentOrigin: string | null
  if (argv.includes('--no-content')) contentOrigin = null
  else if (arg(argv, '--content-origin')) contentOrigin = arg(argv, '--content-origin') as string
  else if (saved) contentOrigin = saved.contentOrigin
  else {
    const v = ask
      ? (
          ask('中身の Worker の URL（例 https://<名前>-content.<サブドメイン>.workers.dev。置かないなら空）') ?? ''
        ).trim()
      : ''
    if (!ask) missing.push('--content-origin か --no-content')
    contentOrigin = v === '' ? null : v
  }
  const calc = argv.includes('--no-calc') ? false : argv.includes('--calc') ? true : (saved?.calc ?? true)
  const aud = arg(argv, '--access-aud') ?? saved?.accessAud
  const rlArg = arg(argv, '--ratelimit-base')
  const ratelimitBase = rlArg !== undefined ? Number(rlArg) : (saved?.ratelimitBase ?? ratelimitBaseFor(name))
  if (missing.length) throw new SetupError(`足りない値: ${missing.join(', ')}`)
  if (saved && saved.name !== name) throw new SetupError('状態のファイルと名前が違う')
  return {
    name,
    publicOrigin,
    accessTeamDomain,
    ownerEmail: ownerEmail.trim().toLowerCase(),
    ...(aud ? { accessAud: aud.toLowerCase() } : {}),
    contentOrigin,
    calc,
    ratelimitBase,
  }
}

export function realDeps(accountId: string | undefined): Deps {
  const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler')
  const env = (extra?: Record<string, string>) => ({
    ...process.env,
    ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}),
    ...extra,
  })
  return {
    async wrangler(args, opts) {
      const p = Bun.spawn([WRANGLER, ...args], {
        cwd: ROOT,
        env: env(),
        stdin: opts?.stdin !== undefined ? new TextEncoder().encode(opts.stdin) : 'ignore',
        stdout: opts?.show ? 'inherit' : 'pipe',
        stderr: opts?.show ? 'inherit' : 'pipe',
      })
      const [stdout, stderr] = await Promise.all([
        opts?.show ? '' : new Response(p.stdout as ReadableStream).text(),
        opts?.show ? '' : new Response(p.stderr as ReadableStream).text(),
      ])
      return { code: await p.exited, stdout, stderr }
    },
    async exec(cmd, opts) {
      const p = Bun.spawn(cmd, { cwd: ROOT, env: env(opts?.env), stdout: 'inherit', stderr: 'inherit' })
      return { code: await p.exited, stdout: '', stderr: '' }
    },
    readFile: (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : null),
    writeFile(rel, text) {
      mkdirSync(join(ROOT, rel, '..'), { recursive: true })
      writeFileSync(join(ROOT, rel), text)
    },
    log: (line) => console.log(line),
    codeVersion() {
      const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: ROOT })
      const dirty = Bun.spawnSync(['git', 'status', '--porcelain', '--', 'packages', 'package.json', 'bun.lock'], {
        cwd: ROOT,
      })
      if (head.exitCode !== 0 || dirty.stdout.toString().trim() !== '') return null
      return head.stdout.toString().trim()
    },
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const dryRun = argv.includes('--dry-run')
  const deps = realDeps(arg(argv, '--account-id'))
  try {
    let name = arg(argv, '--name')
    if (!name && existsSync(join(ROOT, STATE_DIR))) {
      const saved = readdirSync(join(ROOT, STATE_DIR)).filter((f) => f.endsWith('.json'))
      if (saved.length === 1) name = saved[0].slice(0, -'.json'.length)
    }
    const state = name ? loadState(deps, name) : null
    const versionProblem = setupVersionProblem(state, readPackageVersion(deps))
    if (versionProblem) throw new SetupError(versionProblem)
    const tty = process.stdin.isTTY === true && !argv.includes('--yes')
    const inp = resolveInputs(argv, state?.inputs ?? null, tty ? (q) => prompt(`${q}:`) : null)
    const plan = makePlan(inp, state?.ids ?? {}, readExamples(deps), readCurrent(deps, state))
    for (const line of formatPlan(plan, inp)) console.log(line)
    if (dryRun) {
      console.log('')
      for (const line of accessSteps(inp)) console.log(line)
      console.log('')
      console.log('--dry-run: Cloudflare には何も作っていない。ファイルも書いていない。')
      process.exit(plan.problems.length ? 1 : 0)
    }
    if (plan.problems.length) process.exit(1)
    if (tty) {
      const ok = prompt('この形で置く？ (yes/no):')
      if (ok?.trim() !== 'yes') {
        console.log('止めた（何もしていない）。')
        process.exit(1)
      }
    }
    const st: State = state ?? { inputs: inp, ids: {}, done: {} }
    st.inputs = inp
    const save = (s: State) => deps.writeFile(statePath(inp.name), `${JSON.stringify(s, null, 2)}\n`)
    save(st)
    console.log('')
    await runSetup(inp, deps, st, save)
  } catch (e) {
    if (e instanceof SetupError) {
      console.error(`止めた: ${e.message}`)
      console.error('直してから、もう一度 `bun run setup` を流す（済んだ所は飛ばす）。')
      process.exit(1)
    }
    throw e
  }
}
