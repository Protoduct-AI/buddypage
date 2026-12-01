import { checkBootstrapOwnerEmail, isPlaceholderValue } from '../db/bootstrap-owner'
import { type LoginSlot, type SlotConfigProblem, loginSlotFor } from '../slots'
import type { Bindings, LoginProvider } from '../types'

// ログインの設定の確かめ（SPEC 6.1「確かめられないとき」、docs/SLOTS.md 7章の 2）。
//
// 設定が無い・置き換え前の値（`REPLACE_WITH_…`）のまま・形がおかしい・秘密が空や短いときは、**誰も通さない**。
// 診断に含めるのは設定名と固定の理由だけ。設定値は含めない。
//
// 1つの配置では、ログインの提供元は片方だけ（`LOGIN_PROVIDER`）。もう片方の設定は、読まない。
// 本体が知っているのは Access だけ。ほかの値は、差し込んだログイン（slots.ts）があるときだけ使える。
// 無ければ `unknown` で、誰も通さない（OSS 版の入口に、クラウド版の設定のまま出したとき）。

/** ここで読む設定。値は、実行時には文字とは限らないので、使う前に確かめる。差し込んだログインは、ほかの設定も読む。 */
export type LoginEnv = Partial<
  Pick<
    Bindings,
    | 'PUBLIC_ORIGIN'
    | 'LOGIN_PROVIDER'
    | 'ACCESS_TEAM_DOMAIN'
    | 'ACCESS_AUD'
    | 'BOOTSTRAP_OWNER_EMAIL'
    | 'SESSION_SECRET'
  >
>

export interface AccessConfig {
  provider: 'access'
  /** 本体のオリジン（例: `https://app.example.com`）。 */
  publicOrigin: string
  /** Access の JWT の発行元（`https://<チーム>.cloudflareaccess.com`）。 */
  issuer: string
  /** 公開鍵（JWKS）の場所。発行元から作る。ほかの場所には、取りに行かない。 */
  certsUrl: string
  /** Access のアプリの AUD。 */
  audience: string
  /** 組織の owner になる人のメール（確かめ済み。そのまま `ensureUser` に渡す）。 */
  bootstrapOwnerEmail: string
}

/** 差し込んだログイン（slots.ts）の設定。中身は、差し込んだ側だけが読む。 */
export interface SlotLoginConfig {
  provider: Exclude<LoginProvider, 'access'>
  publicOrigin: string
  slot: LoginSlot
  config: unknown
}

export type LoginConfig = AccessConfig | SlotLoginConfig

/** 本体が確かめる設定の、決まった理由。 */
export type LoginConfigReason =
  | 'missing'
  | 'placeholder'
  | 'malformed'
  | 'too_short'
  | 'not_https'
  | 'not_an_email'
  | 'unknown'

/**
 * 使えない設定。本体の設定なら `setting` は `LoginEnv` の名前、`reason` は上の理由。差し込んだログインの設定なら、
 * その側が決めた名前と理由（`text` に答えの文）。どちらも、値は入れない。
 */
export type LoginConfigProblem =
  | { setting: keyof LoginEnv; reason: LoginConfigReason; text?: undefined }
  | SlotConfigProblem

export type LoginConfigResult = { ok: true; config: LoginConfig } | { ok: false; problem: LoginConfigProblem }

export type Setting = { ok: true; value: string } | { ok: false; detail: 'missing' | 'placeholder' }

/** 設定の値を読む。無い・空・文字でない → `missing`。置き換え前の値のまま → `placeholder`。 */
export function readSetting(value: unknown): Setting {
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, detail: 'missing' }
  if (isPlaceholderValue(value)) return { ok: false, detail: 'placeholder' }
  return { ok: true, value: value.trim() }
}

/** 署名に使う秘密の、いちばん短い長さ（文字）。`openssl rand -hex 32` は 64文字。 */
const MIN_SECRET_LENGTH = 32

type SecretCheck = { ok: true; value: string } | { ok: false; detail: 'missing' | 'placeholder' | 'too_short' }

/**
 * 秘密の値（署名鍵など）を確かめる。無い・空・置き換え前の値のまま・短すぎる（既定は 32文字より短い）なら使わない。
 * 接続券の署名鍵（`ROOM_TICKET_SECRET`）のように、ほかの作業が読む秘密にも使える。
 * **使えないときは、その入口を 503 で断り、`detail` を記録に出す（値は出さない）。**
 */
export function checkSecret(value: unknown, minLength: number = MIN_SECRET_LENGTH): SecretCheck {
  const setting = readSetting(value)
  if (!setting.ok) return setting
  if (setting.value.length < minLength) return { ok: false, detail: 'too_short' }
  return setting
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export type PublicOriginCheck =
  | { ok: true; origin: string }
  | { ok: false; detail: 'missing' | 'placeholder' | 'malformed' | 'not_https' }

/**
 * 本体の URL（`PUBLIC_ORIGIN`）を確かめて、オリジンにする。https だけ（手元の localhost・127.0.0.1 は http でよい）。
 * 道・問い合わせ・利用者の名前が付いた値は、オリジンではないので使わない。Host ヘッダーからは作らない（SPEC 6.1）。
 */
export function checkPublicOrigin(value: unknown): PublicOriginCheck {
  const setting = readSetting(value)
  if (!setting.ok) return setting
  let url: URL
  try {
    url = new URL(setting.value)
  } catch {
    return { ok: false, detail: 'malformed' }
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return { ok: false, detail: 'malformed' }
  }
  if (url.pathname !== '/' && url.pathname !== '') return { ok: false, detail: 'malformed' }
  if (url.protocol === 'https:') return { ok: true, origin: url.origin }
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return { ok: true, origin: url.origin }
  return { ok: false, detail: url.protocol === 'http:' ? 'not_https' : 'malformed' }
}

/** `myteam.cloudflareaccess.com` か `https://myteam.cloudflareaccess.com`。ホストの名前だけを受ける。 */
function accessTeamHost(value: string): string | null {
  const host = value.replace(/^https:\/\//i, '').replace(/\/+$/, '')
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/i.test(host) ? host.toLowerCase() : null
}

/** Access のアプリの AUD。英数字の長い印（Cloudflare の画面に出る値）。 */
const ACCESS_AUD = /^[0-9a-z]{32,128}$/i

const no = (setting: keyof LoginEnv, reason: LoginConfigReason): LoginConfigResult => ({
  ok: false,
  problem: { setting, reason },
})

async function readLoginConfig(env: LoginEnv): Promise<LoginConfigResult> {
  // 1. ログインの提供元。知らない値は、どちらにも倒さない。
  const provider = env.LOGIN_PROVIDER
  const slot = provider === 'access' ? null : loginSlotFor(provider)
  if (provider !== 'access' && slot === null) {
    return no('LOGIN_PROVIDER', typeof provider === 'string' && provider.trim() !== '' ? 'unknown' : 'missing')
  }

  // 2. 本体の URL。
  const origin = checkPublicOrigin(env.PUBLIC_ORIGIN)
  if (!origin.ok) return no('PUBLIC_ORIGIN', origin.detail)

  if (env.SESSION_SECRET !== undefined) {
    const sessionSecret = checkSecret(env.SESSION_SECRET)
    if (!sessionSecret.ok) return no('SESSION_SECRET', sessionSecret.detail)
  }

  if (provider === 'access') {
    const team = readSetting(env.ACCESS_TEAM_DOMAIN)
    if (!team.ok) return no('ACCESS_TEAM_DOMAIN', team.detail)
    const host = accessTeamHost(team.value)
    if (host === null) return no('ACCESS_TEAM_DOMAIN', 'malformed')

    const aud = readSetting(env.ACCESS_AUD)
    if (!aud.ok) return no('ACCESS_AUD', aud.detail)
    if (!ACCESS_AUD.test(aud.value)) return no('ACCESS_AUD', 'malformed')

    // owner の設定の確かめは、T1-3 の関数（同じ決まりを2か所に書かない）。
    const owner = checkBootstrapOwnerEmail(env.BOOTSTRAP_OWNER_EMAIL)
    if (!owner.ok) return no('BOOTSTRAP_OWNER_EMAIL', owner.detail)

    const issuer = `https://${host}`
    return {
      ok: true,
      config: {
        provider: 'access',
        publicOrigin: origin.origin,
        issuer,
        certsUrl: `${issuer}/cdn-cgi/access/certs`,
        audience: aud.value,
        bootstrapOwnerEmail: owner.email,
      },
    }
  }

  // 3. 差し込んだログインの設定（読み方は、差し込んだ側が決める）。投げたら、確かめられないとして断る。
  if (slot === null) return no('LOGIN_PROVIDER', 'unknown')
  let read: Awaited<ReturnType<LoginSlot['readConfig']>>
  try {
    read = await slot.readConfig(env as Readonly<Record<string, unknown>>, origin.origin)
  } catch {
    return no('LOGIN_PROVIDER', 'malformed')
  }
  if (!read.ok) return { ok: false, problem: read.problem }
  return { ok: true, config: { provider: slot.provider, publicOrigin: origin.origin, slot, config: read.config } }
}

const known = new WeakMap<object, Promise<LoginConfigResult>>()

/**
 * ログインの設定を読んで、確かめる。使えないときは設定名と理由を返す（呼ぶ側は 503 で断る）。
 * 設定（`env`）は、実行環境の中で変わらないので、結果を覚える。
 */
export function loginConfig(env: LoginEnv | null | undefined): Promise<LoginConfigResult> {
  if (env === null || typeof env !== 'object') return Promise.resolve(no('LOGIN_PROVIDER', 'missing'))
  let result = known.get(env)
  if (!result) {
    result = readLoginConfig(env)
    known.set(env, result)
  }
  return result
}
