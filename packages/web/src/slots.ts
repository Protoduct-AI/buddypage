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
  /** プランの、画面に出す名前（`free` → 「無料」）。知らないプランは null（本体は ID をそのまま出す）。 */
  planName(plan: string, locale: 'ja' | 'en'): string | null
  /** プランの短い説明（1〜2文）。無ければ null。 */
  planNote?(plan: string, locale: 'ja' | 'en'): string | null
}

export interface WebSlots {
  login?: WebLoginSlot
  usage?: WebUsageSlot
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
  installed = Object.freeze({
    ...slots,
    ...(login ? { login: Object.freeze({ ...login }) } : {}),
    ...(usage ? { usage: Object.freeze({ ...usage }) } : {}),
  })
}

/** 差し込み口を読む（最初に読んだら閉じる）。 */
export function webSlots(): WebSlots {
  closed = true
  return installed ?? NONE
}
