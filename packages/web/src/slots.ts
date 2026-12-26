// 画面の差し込み口（TO-1b。SPEC v08 の 8.1、2a 章の X2。docs/SLOTS.md の 8.2）。
//
// 本体の画面（OSS 版）が知っているログインは、Cloudflare Access だけ。ほかのログイン（外の ID の提供元）は、
// 別の画面の入口が、起動のときに1回だけ、ここへ差し込む。本体の画面は、差し込んだ側のコードを読まない。
//
// 決まり（API の差し込み口 packages/api/src/slots.ts と同じ形）:
//   1. 渡せるのは、画面のモジュールを読み込む間に1回だけ。最初に、だれかが差し込み口を読んだら閉じる（後から渡すと投げる）。
//      2回渡すのも投げる。
//   2. `'access'` は本体のもの。置き換えられない。
//   3. 差し込んだログインは、`/api/config` の `loginProvider` が同じ値のときだけ使う。値が合う差し込みが無ければ、
//      画面は「ログインの準備ができませんでした」を出し、一覧の殻を描かない（SPEC v08 の G2 (c)）。
//   4. 差し込んだログインに渡すのは、`/api/config` の答え（秘密は入らない）と、同じオリジンに直した戻り先だけ。
//
// このファイルは、画面の外（差し込む側）からも読む（`@app/web/slots`）。だから `@/` の道を使わない。

import type { Locale } from '@app/shared'

/** `/api/config` の答え（秘密は入らない）。差し込んだログインの値（公開キーなど）も、ここに入る。 */
export interface LoginConfig {
  loginProvider: string
  [key: string]: unknown
}

/** 読み込んだログインの部品（差し込んだ側が作る）。 */
export interface WebLoginSession {
  readonly isSignedIn: boolean
  /** ログインの画面へ送る。終わったら returnTo（同じオリジンの URL。本体が直したもの）へ戻す。 */
  signIn(returnTo: string): Promise<unknown>
  /**
   * 新しく登録する画面へ送る（任意。TV-1）。終わったら returnTo へ戻す。無い差し込みでは、本体は signIn を使う。
   * これがある差し込みでは、未ログインで招待のリンク（`/invite`）を開いた人に、本体が先に「初めて／もうある」を
   * 選ぶ画面を出す（提供元のログインの画面で「アカウントが無い」と言われて迷わないように）。
   */
  signUp?(returnTo: string): Promise<unknown>
  /** ログアウトする。終わったら home（このオリジンの一覧）へ戻す。 */
  signOut(home: string): Promise<void>
}

/** 差し込むログイン。 */
export interface WebLoginSlot {
  /** `/api/config` の `loginProvider` の値。`'access'` は置けない。 */
  readonly provider: string
  /** ログインの部品を読み込む。読めなければ投げる（本体が LoginUnavailableError に包む）。 */
  load(config: LoginConfig): Promise<WebLoginSession>
}

/**
 * 使用量の画面の、プランの言葉（TK-2。クラウド版が差し込む）。本体は数と上限を `/api/org/limits` から出し、
 * プランの名前と説明だけを、ここに聞く。返すのは文字だけ（本体が React の文字として出す。HTML にしない）。
 */
export interface WebUsageSlot {
  /**
   * プランの、画面に出す名前（`free` → 「無料」）。知らないプランは null（本体は ID をそのまま出す）。
   * `locale` は画面の言語（packages/shared/src/locales.ts の 10 個のどれか。SPEC_i18n_v01 の 8.1）。
   */
  planName(plan: string, locale: Locale): string | null
  /** プランの短い説明（1〜2文）。無ければ null。 */
  planNote?(plan: string, locale: Locale): string | null
  /**
   * 上限が 0 で、プロジェクトを作れない（`topFolders`）・メンバーと使えない（`sharedProjects`）ときの案内に足す1文
   * （どうすれば使えるか。T7）。無ければ null（本体は、使えないことと「使用量」への道だけを出す）。
   */
  limitNote?(limit: 'topFolders' | 'sharedProjects', locale: Locale): string | null
  /**
   * プランを下げる前に知っておくこと（1〜3文。T7）。支払いの契約がある組織の owner に、「プランと支払い」の中で出す。
   * `sharedProjects` は、いまメンバーと使っているプロジェクトの数。言うことが無ければ null。
   */
  downgradeNote?(facts: { sharedProjects: number }, locale: Locale): string | null
}

/** 設定の画面の、配置の外へのリンクの区切り（差し込んだ側が作る。文字は本体が React の文字として出す）。 */
export interface WebLinksSection {
  title: string
  lead?: string
  /** 「新しいタブで開きます」（読み上げ用。リンクは新しいタブで開く）。 */
  newTab: string
  /** 並びのまま出す。href は本体が `https:`（利用者名・パスワードなし）だけ通す。通らないものは出さない。 */
  links: readonly { label: string; help?: string; href: string }[]
}

/**
 * 設定の画面の、配置の外へのリンク（クラウド版が差し込む。運営のお知らせやコミュニティの入口など）。
 * 本体（OSS 版）は、自分ではどこへのリンクも持たない。差し込みが無い・null を返すなら、区切りを出さない。
 */
export interface WebLinksSlot {
  /** `config` は `/api/config` の答え、`locale` は画面の言語。出すものが無ければ null。 */
  settings(config: LoginConfig, locale: Locale): WebLinksSection | null
}

export interface WebSlots {
  login?: WebLoginSlot
  usage?: WebUsageSlot
  links?: WebLinksSlot
}

/** ログインの部品を読めない・合う差し込みが無い。画面は「ログインの準備ができませんでした」を出す。 */
export class LoginUnavailableError extends Error {
  constructor(detail: string) {
    super(`login is unavailable: ${detail}`)
    this.name = 'LoginUnavailableError'
  }
}

/**
 * ログインはできたが、この配置の申し込みの門（クラウド版の招待制。TK-7）が、まだ利用者でない人を入れなかった
 * （API の 403 `signup_closed`）。画面は「いまは招待制です」を出し、一覧の殻を描かない。
 */
export class SignupClosedError extends Error {
  constructor() {
    super('sign-ups are by invitation only')
    this.name = 'SignupClosedError'
  }
}

/**
 * ログインはできたが、同じ接続元からの新しい登録が多すぎて、まだ利用者でない人を今は入れなかった（クラウド版。TU-6。
 * API の 429 `signup_limited`）。画面は「いまは受け付けられません」と待つ目安を出し、一覧の殻を描かない。
 */
export class SignupLimitedError extends Error {
  constructor() {
    super('too many new sign-ups from this network')
    this.name = 'SignupLimitedError'
  }
}

const NONE: WebSlots = Object.freeze({})
let installed: WebSlots | null = null
let closed = false

/** 差し込み口を渡す（別の画面の入口から、モジュールを読み込む間に1回だけ）。 */
export function installWebSlots(slots: WebSlots): void {
  if (closed) throw new Error('web slots are closed: install them before the app reads them')
  if (installed) throw new Error('web slots are already installed')
  const login = slots.login
  if (login !== undefined) {
    if (typeof login.provider !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(login.provider))
      throw new Error('web login slot: provider must be a short lowercase name')
    if (login.provider === 'access') throw new Error('web login slot: access belongs to the core')
    if (typeof login.load !== 'function') throw new Error('web login slot: load is required')
  }
  const usage = slots.usage
  if (usage !== undefined) {
    if (typeof usage.planName !== 'function') throw new Error('web usage slot: planName is required')
    if (usage.planNote !== undefined && typeof usage.planNote !== 'function')
      throw new Error('web usage slot: planNote must be a function')
  }
  const links = slots.links
  if (links !== undefined && typeof links.settings !== 'function')
    throw new Error('web links slot: settings is required')
  installed = Object.freeze({
    ...slots,
    ...(login ? { login: Object.freeze({ ...login }) } : {}),
    ...(usage ? { usage: Object.freeze({ ...usage }) } : {}),
    ...(links ? { links: Object.freeze({ ...links }) } : {}),
  })
}

/** 差し込み口を読む（最初に読んだら閉じる）。 */
export function webSlots(): WebSlots {
  closed = true
  return installed ?? NONE
}
