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
// 出力の言語: --lang=ja|en → 環境変数（LC_ALL・LANG が ja で始まれば日本語）→ 英語。文は scripts/lib/messages/{ja,en}.ts。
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
import { registrableDomain } from '../packages/shared/src/registrable-domain'
import { ROOT } from './lib/files'
import { getLang, list, resolveLang, setLang, t } from './lib/messages'
import { readDeployedVersion, type VersionSchemeMark, versionSchemeMark } from './lib/release'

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
  if (!NAME_RE.test(inp.name)) p.push(t('setup.input.name'))
  // 本体の起きるときの確かめ（PUBLIC_ORIGIN）と同じ形: https://ホスト だけ。道・末尾の /・問い・# は断る。
  const pub = checkOrigin(inp.publicOrigin)
  if (pub === null || !inp.publicOrigin.startsWith('https://') || inp.publicOrigin.includes('REPLACE_WITH_'))
    p.push(t('setup.input.publicOrigin'))
  else {
    const label = workersDevLabel(inp.publicOrigin)
    if (label !== null && label !== n.api) p.push(t('setup.input.publicOriginWorkersDev', { worker: n.api }))
  }
  if (!TEAM_RE.test(inp.accessTeamDomain)) p.push(t('setup.input.team'))
  const email = checkBootstrapOwnerEmail(inp.ownerEmail)
  if (!email.ok) p.push(t('setup.input.email'))
  if (inp.accessAud !== undefined && !AUD_RE.test(inp.accessAud)) p.push(t('setup.input.aud'))
  if (inp.contentOrigin !== null) {
    const c = readContentConfig({ CONTENT_ORIGIN: inp.contentOrigin, APP_ORIGINS: inp.publicOrigin })
    if (!c.ok || !inp.contentOrigin.startsWith('https://')) p.push(t('setup.input.contentOrigin'))
    else {
      const label = workersDevLabel(inp.contentOrigin)
      if (label !== null && label !== n.content) p.push(t('setup.input.contentOriginWorkersDev', { worker: n.content }))
    }
  }
  if (!Number.isInteger(inp.ratelimitBase) || inp.ratelimitBase < 1 || inp.ratelimitBase > 2 ** 31 - 20)
    p.push(t('setup.input.ratelimit'))
  return p
}

// 登録ドメインの荒い見方は packages/shared/src/registrable-domain.ts（クラウド版の出し方の確かめと共通）。
export { registrableDomain }

/** 中身と本体が、同じ登録ドメインらしいか。 */
export function sameSiteGuess(a: string, b: string): boolean {
  return registrableDomain(new URL(a).hostname) === registrableDomain(new URL(b).hostname)
}

// ---------------------------------------------------------------------------------------------
// 設定のファイルを作る（ひな形 → 配置の設定）。純粋な関数。
// ---------------------------------------------------------------------------------------------

type Cfg = Record<string, unknown>
/** まだ作っていない置き場の ID の代わり（--dry-run だけ。ファイルには書かない）。 */
export const pendingId = () => t('setup.pendingId')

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
  if (d1.length !== 1) throw new Error(t('setup.template.d1'))
  d1[0].database_name = n.d1
  d1[0].database_id = ids.d1Id ?? pendingId()
  const r2 = cfg.r2_buckets as Cfg[]
  if (r2.length !== 1) throw new Error(t('setup.template.r2'))
  r2[0].bucket_name = n.r2
  for (const kv of cfg.kv_namespaces as Cfg[]) {
    if (kv.binding === 'SESSIONS') kv.id = ids.kvSessionsId ?? pendingId()
    else if (kv.binding === 'OAUTH_KV') kv.id = ids.kvOauthId ?? pendingId()
    else throw new Error(t('setup.template.kv', { binding: String(kv.binding) }))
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
  if (inp.contentOrigin === null) throw new Error(t('setup.template.noContent'))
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
    [t('setup.worker.api'), api],
    [t('setup.worker.content'), content],
    [t('setup.worker.calc'), calc],
  ] as const)
    if (cfg) for (const path of leftoverPlaceholders(cfg)) p.push(t('setup.rendered.leftover', { what, path }))
  if (calc) {
    p.push(...checkCalcConfig(calc))
    p.push(...checkMainBinding(api, String(calc.name)))
  }
  if (content) {
    const v = content.vars as Record<string, string>
    const c = readContentConfig(v)
    if (!c.ok) p.push(t('setup.rendered.content', { problem: c.problem }))
    if ((content.observability as { enabled?: boolean })?.enabled !== false || content.logpush !== false)
      p.push(t('setup.rendered.contentLogs'))
    const apiVars = api.vars as Record<string, string>
    if (apiVars.CONTENT_ORIGIN !== v.CONTENT_ORIGIN) p.push(t('setup.rendered.contentOrigin'))
  }
  return p
}

export function toFileText(cfg: Cfg, example: string): string {
  return `${t('setup.file.header', { example })}\n${JSON.stringify(cfg, null, 2)}\n`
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

/** 切り替え `PROJECTS_MODE`（R2）の所。 */
export const PROJECTS_PATH = 'vars.PROJECTS_MODE'

/**
 * 前の版（0.3.0 より前）で置いた配置か（切り替え `PROJECTS_MODE` を足さない配置か。R2）。新しく置く配置は、ひな形の `"on"` で
 * 置く。前の版で置いた配置（今の設定ファイルか、前に作った控えがあり、どちらにも `PROJECTS_MODE` が無い）は、上げても足さない
 * （コードの既定の `off` のまま。使うかどうかは利用者が決めて、自分で足す。docs/upgrade.md の「プロジェクトの切り替え」）。
 * 控えに `PROJECTS_MODE` があれば、この版で置いた配置（手で消していれば、消したことを引き継ぐ。carryOver の決まり）。
 */
export function keepsProjectsOff(current: Cfg | null, base: Fingerprints | undefined): boolean {
  if (current === null && base === undefined) return false
  if (base !== undefined && PROJECTS_PATH in base) return false
  return current === null || getPath(current, PROJECTS_PATH) === undefined
}

/** 設定の `PROJECTS_MODE` を、本体と同じ決まりで読む（`on` の前後の空白と大文字小文字は問わない。ほかは off）。 */
export function projectsModeOf(cfg: Cfg | null): 'on' | 'off' {
  const raw = cfg ? getPath(cfg, PROJECTS_PATH) : undefined
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'on' ? 'on' : 'off'
}

/** 今の設定ファイルを読む。無ければ null。読めない形なら、理由（引き継げないので止める）。 */
export function readCurrentConfig(text: string | null): { cfg: Cfg | null; problem?: string } {
  if (text === null) return { cfg: null }
  let v: unknown
  try {
    v = parseJsonc(text)
  } catch {
    return { cfg: null, problem: t('setup.current.jsonc') }
  }
  if (!isPlainObject(v)) return { cfg: null, problem: t('setup.current.notObject') }
  if (v.vars !== undefined && !isPlainObject(v.vars)) return { cfg: null, problem: t('setup.current.varsNotObject') }
  return { cfg: v }
}

/** 今の設定ファイルの中身と、前に作ったときの指紋（makePlan に渡す）。 */
export interface CurrentConfigs {
  texts: Record<DeployKind, string | null>
  base?: State['rendered']
  /**
   * この回で作らず、前からあった D1 を使うか（作ったことを状態のファイルが覚えていれば false）。控えも本体の設定のファイルも
   * 無いのに D1 が前からあれば、`.setup/` を失くしたか別の機械で流している、前に置いた配置かもしれない。そのときは
   * `PROJECTS_MODE` を足さない（レビュー R2 の2。動いている配置を黙って on にしない）。
   */
  reusedD1?: boolean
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
  /** この setup が D1 を作ったか（作った配置は新しい配置。前からあった D1 と見分ける。R2）。 */
  createdD1?: boolean
  /** 置き終えた版（根の package.json の version。TO-5。`bun run upgrade` が読む）。TO-5 より前の setup では無い。 */
  version?: string
  /**
   * `version` を新番号（2026-12-20 に付け直した 0.x）で書いた印。無い状態の `version` は旧番号として読み替える
   * （scripts/lib/release.ts の LEGACY_VERSIONS）。0.3.0 から後のコードが、版と一緒に書く。
   */
  versionScheme?: VersionSchemeMark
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
  const text = deps.readFile('package.json')
  if (text === null) return null
  const v = (JSON.parse(text) as { version?: unknown }).version
  return typeof v === 'string' ? v : null
}

/** 置いた版とコードの版が違うときの、setup を止める理由（上げる・戻すは `bun run upgrade`）。同じか、まだ置いていなければ null。 */
export function setupVersionProblem(state: State | null, codeVersion: string | null): string | null {
  if (!state?.version || codeVersion === null) return null
  // 旧番号は新番号に読み替えて比べる（旧 3.0.0 と 0.3.0 は同じ版）。
  const d = readDeployedVersion(state.version, state.versionScheme)
  if (d.version === codeVersion) return null
  const deployed = d.legacy ? t('upgrade.legacyVersion', { legacy: d.legacy, version: d.version ?? '' }) : state.version
  return t('setup.versionMismatch', { deployed, code: codeVersion })
}

/** 移行の一覧（drizzle の記録 meta/_journal.json から。読めなければ null）。 */
export function readMigrationNames(deps: Pick<Deps, 'readFile'>): string[] | null {
  const text = deps.readFile('packages/api/drizzle/meta/_journal.json')
  if (text === null) return null
  return (JSON.parse(text) as { entries: { tag: string }[] }).entries.map((e) => `${e.tag}.sql`)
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
  for (const s of secrets) if (s.length > 0) out = out.split(s).join(t('setup.redacted'))
  return out
}

const fp = (...parts: string[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16)

function parseJsonArray(text: string, what: string): Cfg[] {
  const start = text.indexOf('[')
  try {
    const v = JSON.parse(text.slice(start))
    if (Array.isArray(v)) return v
  } catch {}
  throw new SetupError(t('setup.listUnreadable', { what }))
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
  /** 前の版で置いた配置なので、切り替え `PROJECTS_MODE` を足さなかったか（R2）。 */
  projectsKeptOff: boolean
  /** off のままにした訳が、控えも設定のファイルも無いのに D1 が前からあったことか（R2。知らせの文を替える）。 */
  projectsReusedD1?: boolean
  /** 引き継ぐ前の、ひな形と入れた値だけから作ったものの指紋（置き終えたら状態のファイルに控える）。 */
  base: Partial<Record<DeployKind, Fingerprints>>
  problems: string[]
  warnings: string[]
}

export function readExamples(deps: Pick<Deps, 'readFile'>) {
  const read = (rel: string) => {
    const text = deps.readFile(rel)
    if (text === null) throw new SetupError(t('setup.missingFile', { path: rel }))
    return parseJsonc(text)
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
  projectsKeptOff: boolean
  projectsReusedD1: boolean
  problems: string[]
} {
  const configs: Record<DeployKind, Cfg | null> = { api: null, content: null, calc: null }
  const carry: Plan['carry'] = {}
  const base: Plan['base'] = {}
  const problems: string[] = []
  let projectsKeptOff = false
  let projectsReusedD1 = false
  for (const k of DEPLOY_KINDS) {
    const r = rendered[k]
    if (r === null) continue
    base[k] = fingerprintsOf(r)
    configs[k] = r
    if (current === null) continue
    const cur = readCurrentConfig(current.texts[k])
    if (cur.problem) {
      problems.push(t('setup.carry.unreadable', { file: DEPLOY[k], problem: cur.problem }))
      continue
    }
    if (k === 'api' && keepsProjectsOff(cur.cfg, current.base?.api)) projectsKeptOff = true
    if (!projectsKeptOff && k === 'api' && current.reusedD1 && cur.cfg === null && current.base?.api === undefined) {
      projectsKeptOff = true
      projectsReusedD1 = true
    }
    if (cur.cfg === null) {
      if (projectsKeptOff && k === 'api') setPath(r, PROJECTS_PATH, undefined)
      continue
    }
    const curName = cur.cfg.name
    if (typeof curName === 'string' && !curName.startsWith('REPLACE_WITH_') && curName !== r.name) {
      problems.push(t('setup.carry.foreign', { file: DEPLOY[k], worker: curName }))
      continue
    }
    // 前の版で置いた配置（控えに PROJECTS_MODE が無い）は、ひな形の on を比べずに引き継ぐ（レビュー R2 の1）。控えは「無い」なので、
    // 手で書いた off も on も、ひな形の on とぶつけない。行が無ければ無いまま（off）、書いてあればその値。
    const legacyProjects =
      k === 'api' &&
      !(current.base?.api !== undefined && PROJECTS_PATH in current.base.api) &&
      canonical(getPath(cur.cfg, PROJECTS_PATH)) !== canonical(getPath(r, PROJECTS_PATH))
    const target = legacyProjects ? structuredClone(r) : r
    if (legacyProjects) setPath(target, PROJECTS_PATH, undefined)
    const c = carryOver(target, cur.cfg, current.base?.[k], MANAGED[k])
    if (k === 'api' && projectsKeptOff) setPath(c.cfg, PROJECTS_PATH, undefined)
    configs[k] = c.cfg
    carry[k] = { carried: c.carried, overwritten: c.overwritten, unsure: c.unsure, conflicts: c.conflicts }
    if (c.conflicts.length)
      problems.push(
        t('setup.carry.conflict', {
          file: DEPLOY[k],
          paths: list(c.conflicts),
          why: t(current.base?.[k] ? 'setup.carry.whyBoth' : 'setup.carry.whyUnknown'),
        }),
      )
  }
  return { configs, carry, base, projectsKeptOff, projectsReusedD1, problems }
}

/** 引き継ぎの知らせ（所の名前だけ。値は出さない。秘密を vars に書いていても出ない）。 */
export function formatCarry(
  plan: Pick<Plan, 'carry' | 'configs'> & Partial<Pick<Plan, 'projectsKeptOff' | 'projectsReusedD1'>>,
): string[] {
  const out: string[] = []
  for (const k of DEPLOY_KINDS) {
    const c = plan.carry[k]
    if (!c) continue
    if (c.carried.length) out.push(`  - ${t('setup.carry.carried', { file: DEPLOY[k], paths: list(c.carried) })}`)
    if (c.unsure.length) out.push(`  - ${t('setup.carry.unsure', { file: DEPLOY[k], paths: list(c.unsure) })}`)
    if (c.overwritten.length)
      out.push(`  - ${t('setup.carry.overwritten', { file: DEPLOY[k], paths: list(c.overwritten) })}`)
  }
  for (const k of limitProblemsOf(plan.configs.api))
    out.push(`  - ${t('setup.carry.limit', { file: DEPLOY.api, key: k })}`)
  const freeze = (plan.configs.api.vars as Record<string, unknown> | undefined)?.WRITE_FREEZE
  if (freeze !== undefined && freeze !== '0' && freeze !== 0) out.push(`  - ${t('setup.carry.freeze')}`)
  if (plan.projectsKeptOff)
    out.push(
      `  - ${t(plan.projectsReusedD1 ? 'setup.carry.projectsReusedD1' : 'setup.carry.projectsKeptOff', { file: DEPLOY.api })}`,
    )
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
      site.endsWith('.workers.dev') ? t('setup.warn.sameSiteWorkersDev', { site }) : t('setup.warn.sameSite'),
    )
  }
  if (inp.accessAud === undefined) warnings.push(t('setup.warn.noAud'))
  for (const o of [inp.publicOrigin, inp.contentOrigin])
    if (o !== null && workersDevLabel(o) === null)
      warnings.push(t('setup.warn.customDomain', { host: new URL(o).hostname }))
  return {
    resources: [
      { kind: 'D1', name: n.d1, binding: 'DB', note: t('setup.res.d1Note') },
      { kind: 'R2', name: n.r2, binding: 'FILES' },
      { kind: 'KV', name: n.kvSessions, binding: 'SESSIONS' },
      { kind: 'KV', name: n.kvOauth, binding: 'OAUTH_KV' },
      ...dos.map((d) => ({
        kind: 'Durable Objects',
        name: d.class_name,
        binding: d.name,
        note: t('setup.res.doNote'),
      })),
      {
        kind: t('setup.res.cron'),
        name: crons.join(' / '),
        binding: '',
        note: t('setup.res.cfCreates'),
      },
      {
        kind: t('setup.res.ratelimit'),
        name: t('setup.res.range', { from: rls[0].namespace_id, to: rls[rls.length - 1].namespace_id }),
        binding: rls.map((r) => r.name).join(', '),
        note: t('setup.res.ratelimitNote'),
      },
    ],
    workers: [
      ...(calc
        ? [{ name: n.calc, config: DEPLOY.calc, url: t('setup.workers.noUrl'), note: t('setup.workers.calcNote') }]
        : []),
      ...(content
        ? [
            {
              name: n.content,
              config: DEPLOY.content,
              url: inp.contentOrigin as string,
              note: t('setup.workers.contentNote'),
            },
          ]
        : []),
      { name: n.api, config: DEPLOY.api, url: inp.publicOrigin, note: t('setup.workers.apiNote') },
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
    projectsKeptOff: carried.projectsKeptOff,
    projectsReusedD1: carried.projectsReusedD1,
    base: carried.base,
    problems: [...checkInputs(inp), ...carried.problems, ...checkRendered(api, content, calc)],
    warnings,
  }
}

export function formatPlan(plan: Plan, inp: Inputs): string[] {
  const out: string[] = []
  out.push(t('setup.plan.name', { name: inp.name }))
  out.push('', t('setup.plan.resources'))
  for (const r of plan.resources)
    out.push(
      `  - ${r.kind}: ${r.name}${r.binding ? t('setup.plan.binding', { binding: r.binding }) : ''}${r.note ? ` … ${r.note}` : ''}`,
    )
  out.push('', t('setup.plan.workers'))
  for (const w of plan.workers)
    out.push(`  - ${w.name} ${w.url} … ${w.note}${t('setup.plan.workerConfig', { config: w.config })}`)
  out.push('', t('setup.plan.secrets'))
  for (const s of plan.secrets) out.push(`  - ${s.worker}: ${s.name}`)
  out.push('', t('setup.plan.files'))
  for (const f of plan.files) out.push(`  - ${f}`)
  const mode = projectsModeOf(plan.configs.api)
  out.push(
    '',
    t('setup.plan.projects', { mode: t(mode === 'on' ? 'setup.plan.projectsOn' : 'setup.plan.projectsOff') }),
  )
  const carry = formatCarry(plan)
  if (carry.length) out.push('', t('setup.plan.carry'), ...carry)
  if (plan.warnings.length) {
    out.push('', t('setup.plan.warnings'))
    for (const w of plan.warnings) out.push(`  - ${w}`)
  }
  if (plan.problems.length) {
    out.push('', t('setup.plan.problems'))
    for (const p of plan.problems) out.push(`  - ${p}`)
  }
  return out
}

/** Access の設定の手順（この配置の値を入れた形）。 */
export function accessSteps(inp: Inputs): string[] {
  const host = new URL(inp.publicOrigin).hostname
  const out = [
    t('setup.access.title'),
    `  ${t('setup.access.protect', { host, email: inp.ownerEmail })}`,
    `     ${t('setup.access.protectCookie')}`,
    `  ${t('setup.access.bypass', { host })}`,
    ...BYPASS_PATHS.map((p) => `       ${host}${p}`),
    `     ${t('setup.access.bypassNot')}`,
  ]
  if (inp.contentOrigin !== null)
    out.push(`  ${t('setup.access.content', { host: new URL(inp.contentOrigin).hostname })}`)
  if (inp.accessAud === undefined)
    out.push('', `  ${t('setup.access.audThen')}`, `    bun run setup --name ${inp.name} --access-aud <AUD>`)
  const toAccess = t('setup.access.toAccess')
  out.push(
    '',
    t('setup.access.check'),
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/            # ${toAccess}`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/oauth/authorize  # 302`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/mcp          # 401`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/.well-known/oauth-authorization-server  # 200`,
    `  curl -s -o /dev/null -w '%{http_code}\\n' ${inp.publicOrigin}/api/health   # ${toAccess}`,
    t('setup.access.firstOwner', { email: inp.ownerEmail, origin: inp.publicOrigin }),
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
      `${t('setup.failed', { what, cmd: args.slice(0, 3).join(' ') })}\n${(r.stderr || r.stdout).slice(-2000)}`,
    )
  return r
}

async function ensureD1(deps: Deps, name: string): Promise<{ id: string; created: boolean }> {
  const find = async () =>
    parseJsonArray((await must(deps, ['d1', 'list', '--json'], t('setup.what.d1List'))).stdout, 'D1').find(
      (d) => d.name === name,
    )
  let db = await find()
  const created = !db
  if (!db) {
    deps.log(`  ${t('setup.log.create', { what: `D1 ${name}` })}`)
    await must(deps, ['d1', 'create', name], t('setup.what.d1Create', { name }))
    db = await find()
  } else deps.log(`  ${t('setup.log.exists', { what: `D1 ${name}` })}`)
  if (!db || typeof db.uuid !== 'string') throw new SetupError(t('setup.idUnreadable', { what: `D1 ${name}` }))
  return { id: db.uuid, created }
}

async function ensureKv(deps: Deps, title: string): Promise<string> {
  const find = async () =>
    parseJsonArray((await must(deps, ['kv', 'namespace', 'list'], t('setup.what.kvList'))).stdout, 'KV').find(
      (k) => k.title === title,
    )
  let ns = await find()
  if (!ns) {
    deps.log(`  ${t('setup.log.create', { what: `KV ${title}` })}`)
    await must(deps, ['kv', 'namespace', 'create', title], t('setup.what.kvCreate', { name: title }))
    ns = await find()
  } else deps.log(`  ${t('setup.log.exists', { what: `KV ${title}` })}`)
  if (!ns || typeof ns.id !== 'string') throw new SetupError(t('setup.idUnreadable', { what: `KV ${title}` }))
  return ns.id
}

export function parseR2Names(text: string): string[] {
  return [...text.matchAll(/^name:\s*(\S+)\s*$/gm)].map((m) => m[1])
}

async function ensureR2(deps: Deps, name: string): Promise<void> {
  const list = parseR2Names((await must(deps, ['r2', 'bucket', 'list'], t('setup.what.r2List'))).stdout)
  if (list.includes(name)) {
    deps.log(`  ${t('setup.log.exists', { what: `R2 ${name}` })}`)
    return
  }
  deps.log(`  ${t('setup.log.create', { what: `R2 ${name}` })}`)
  await must(deps, ['r2', 'bucket', 'create', name], t('setup.what.r2Create', { name }))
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
  if (inputProblems.length) throw new SetupError(`${t('setup.fixInputs')}\n- ${inputProblems.join('\n- ')}`)

  deps.log(t('setup.step.login'))
  const who = await deps.wrangler(['whoami'])
  if (who.code !== 0 || /not authenticated/i.test(who.stdout)) throw new SetupError(t('setup.notLoggedIn'))

  deps.log(t('setup.step.resources'))
  const d1 = await ensureD1(deps, n.d1)
  state.ids.d1Id = d1.id
  if (d1.created) state.createdD1 = true
  save(state)
  await ensureR2(deps, n.r2)
  state.ids.kvSessionsId = await ensureKv(deps, n.kvSessions)
  save(state)
  state.ids.kvOauthId = await ensureKv(deps, n.kvOauth)
  save(state)

  deps.log(t('setup.step.config'))
  const plan = makePlan(inp, state.ids, ex, { ...readCurrent(deps, state), reusedD1: state.createdD1 !== true })
  if (plan.problems.length) throw new SetupError(`${t('setup.fixRendered')}\n- ${plan.problems.join('\n- ')}`)
  for (const line of formatCarry(plan)) deps.log(line)
  const texts = {
    api: toFileText(plan.configs.api, EXAMPLE.api),
    content: plan.configs.content ? toFileText(plan.configs.content, EXAMPLE.content) : null,
    calc: plan.configs.calc ? toFileText(plan.configs.calc, EXAMPLE.calc) : null,
  }
  // 済んだ印は、設定の JSON から取る（頭の注記は言語で変わるので入れない。言語を替えても置き直さない）。
  const marks = {
    api: JSON.stringify(plan.configs.api),
    content: plan.configs.content ? JSON.stringify(plan.configs.content) : null,
    calc: plan.configs.calc ? JSON.stringify(plan.configs.calc) : null,
  }
  for (const k of ['api', 'content', 'calc'] as const) {
    const text = texts[k]
    if (text === null) continue
    if (deps.readFile(DEPLOY[k]) !== text) {
      deps.writeFile(DEPLOY[k], text)
      deps.log(`  ${t('setup.log.wrote', { file: DEPLOY[k] })}`)
    } else deps.log(`  ${t('setup.log.same', { file: DEPLOY[k] })}`)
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
  if (opts.skipMigrations) deps.log(t('setup.step.migrationsSkip'))
  else {
    deps.log(t('setup.step.migrations'))
    await must(
      deps,
      ['d1', 'migrations', 'apply', 'DB', '--remote', '--config', DEPLOY.api],
      t('setup.what.migrations'),
      {
        show: true,
      },
    )
  }

  deps.log(t('setup.step.deploy'))
  if (marks.calc) {
    // 本体の設定は、束ね CALC の先（計算の Worker の名前）だけを見る（本体の値が変わっても、計算の Worker は置き直さない）。
    const mark = fp('calc', marks.calc, n.calc, version ?? '')
    if (await skip('deploy-calc', mark, n.calc)) deps.log(`  ${t('setup.log.done', { name: n.calc })}`)
    else {
      const r = await deps.exec([
        'bun',
        'packages/calc/scripts/deploy.ts',
        '--config',
        DEPLOY.calc,
        '--main-config',
        DEPLOY.api,
        `--lang=${getLang()}`,
      ])
      if (r.code !== 0) throw new SetupError(t('setup.calcFailed', { name: n.calc }))
      finish('deploy-calc', mark)
    }
  }
  if (marks.content) {
    const mark = fp('content', marks.content, version ?? '')
    if (await skip('deploy-content', mark, n.content)) deps.log(`  ${t('setup.log.done', { name: n.content })}`)
    else {
      const b = await deps.exec(['bun', 'run', '--filter', '@app/content', 'build'])
      if (b.code !== 0) throw new SetupError(t('setup.contentBuildFailed'))
      await must(deps, ['deploy', '--config', DEPLOY.content], t('setup.what.deployContent', { name: n.content }), {
        show: true,
      })
      finish('deploy-content', mark)
    }
  }
  {
    const mark = fp('api', marks.api, version ?? '')
    if (await skip('deploy-api', mark, n.api)) deps.log(`  ${t('setup.log.done', { name: n.api })}`)
    else {
      const env: Record<string, string> = { PUBLIC_ORIGIN: inp.publicOrigin }
      if (inp.contentOrigin !== null) env.CONTENT_ORIGIN = inp.contentOrigin
      const b = await deps.exec(['bun', 'run', 'build:web'], { env })
      if (b.code !== 0) throw new SetupError(t('setup.webBuildFailed'))
      await must(deps, ['deploy', '--config', DEPLOY.api], t('setup.what.deployApi', { name: n.api }), { show: true })
      finish('deploy-api', mark)
    }
  }

  deps.log(t('setup.step.secrets'))
  const listed = await must(
    deps,
    ['secret', 'list', '--config', DEPLOY.api, '--format', 'json'],
    t('setup.what.secretList'),
  )
  const have = new Set(parseJsonArray(listed.stdout, t('setup.what.secrets')).map((s) => String(s.name)))
  for (const name of SECRET_NAMES) {
    if (have.has(name)) {
      deps.log(`  ${t('setup.log.secretExists', { name })}`)
      continue
    }
    let value = generateSecret()
    if (!/^[0-9a-f]{64}$/.test(value)) throw new SetupError(t('setup.secretShape'))
    const r = await deps.wrangler(['secret', 'put', name, '--config', DEPLOY.api], { stdin: value })
    const detail = redact((r.stderr || r.stdout).slice(-2000), [value])
    value = ''
    if (r.code !== 0) throw new SetupError(`${t('setup.secretFailed', { name })}\n${detail}`)
    deps.log(`  ${t('setup.log.secretPut', { name })}`)
  }

  // 置き終えた版と移行を覚える（`bun run upgrade` が読む。TO-5）。
  const pv = readPackageVersion(deps)
  if (pv !== null) {
    state.version = pv
    state.versionScheme = versionSchemeMark(pv)
  }
  const migs = readMigrationNames(deps)
  if (migs !== null && !opts.skipMigrations) state.migrations = migs
  save(state)

  if (opts.quiet) return
  deps.log(t('setup.step.next'))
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
  if (!NAME_RE.test(name)) throw new SetupError(t('setup.input.nameShort'))
  const text = deps.readFile(statePath(name))
  return text === null ? null : (JSON.parse(text) as State)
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
  const name = get('--name', t('setup.ask.name'), saved?.name)
  const publicOrigin = get('--public-origin', t('setup.ask.publicOrigin'), saved?.publicOrigin)
  const accessTeamDomain = get('--access-team-domain', t('setup.ask.team'), saved?.accessTeamDomain)
  const ownerEmail = get('--owner-email', t('setup.ask.owner'), saved?.ownerEmail)
  let contentOrigin: string | null
  if (argv.includes('--no-content')) contentOrigin = null
  else if (arg(argv, '--content-origin')) contentOrigin = arg(argv, '--content-origin') as string
  else if (saved) contentOrigin = saved.contentOrigin
  else {
    const v = ask ? (ask(t('setup.ask.content')) ?? '').trim() : ''
    if (!ask) missing.push(t('setup.missing.content'))
    contentOrigin = v === '' ? null : v
  }
  const calc = argv.includes('--no-calc') ? false : argv.includes('--calc') ? true : (saved?.calc ?? true)
  const aud = arg(argv, '--access-aud') ?? saved?.accessAud
  const rlArg = arg(argv, '--ratelimit-base')
  const ratelimitBase = rlArg !== undefined ? Number(rlArg) : (saved?.ratelimitBase ?? ratelimitBaseFor(name))
  if (missing.length) throw new SetupError(t('setup.missing', { list: missing.join(', ') }))
  if (saved && saved.name !== name) throw new SetupError(t('setup.nameMismatch'))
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
  const lang = resolveLang(argv, process.env)
  setLang(lang.lang)
  if (!lang.ok) {
    console.error(t('common.langInvalid'))
    process.exit(2)
  }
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
      console.log(t('setup.dryRunDone'))
      process.exit(plan.problems.length ? 1 : 0)
    }
    if (plan.problems.length) process.exit(1)
    if (tty) {
      const ok = prompt(`${t('setup.confirm')}:`)
      if (ok?.trim() !== 'yes') {
        console.log(t('common.aborted'))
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
      console.error(t('common.stopped', { message: e.message }))
      console.error(t('setup.retry'))
      process.exit(1)
    }
    throw e
  }
}
