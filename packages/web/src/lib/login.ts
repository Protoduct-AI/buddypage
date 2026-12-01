// ログインとログアウトの導線（T1-2a の追加の直し。SPEC v03 10.2 の T1-2a の行。TO-1b で差し込み口に分けた）。
//
// 本製品は、自前のログインの画面を持たない。行き先は、配置のログインの提供元（`/api/config` の loginProvider）で決まる。
//
// - Cloudflare Access（本体。セルフホスト）:
//   - ログアウトは、Access のログアウトの道 `/cdn-cgi/access/logout`（アプリのホスト名の上）へ送る。
//     出典: https://developers.cloudflare.com/cloudflare-one/identity/users/session-management/
//     （「To log out of Access, the end user can visit either of the following URLs:
//       `<your-application-domain>/cdn-cgi/access/logout` …」。2026-11-25 確認）
//   - ログインは、守られた道を開き直すだけ（Access が自分のログインの画面を出し、終わったら同じ道へ戻す）。
// - ほかの提供元: 画面の差し込み口（../slots.ts。docs/SLOTS.md の 8.2）に差し込んだログインが受け持つ。
//   本体は、その部品を読み込み、ログインの状態を聞き、ログイン・ログアウトを頼むだけ。
//   読み込めない・合う差し込みが無いときは、描かずに「ログインの準備ができませんでした」（SPEC v08 の G2 (c)）。
//
// 道の外へは出さない: 戻り先は、同じオリジンの道だけ（ほかのオリジンなら `/`）。

import {
  type LoginConfig,
  LoginUnavailableError,
  SignupClosedError,
  type WebLoginSession,
  type WebLoginSlot,
  webSlots,
} from '../slots'
import { type TermsDocument, TermsRequiredError, readPendingTerms } from './terms-gate'

export type { LoginConfig } from '../slots'
export { LoginUnavailableError, SignupClosedError } from '../slots'

export const ACCESS_LOGOUT_PATH = '/cdn-cgi/access/logout'

/**
 * ログインはできたが、このアカウントは退会の猶予の間（TK-5。API の 403 `account_deletion_pending`）。画面は
 * 「退会の手続き中です」と消える日を出し、一覧の殻を描かない（取り消すか、ログアウトするか）。
 */
export class DeletionPendingError extends Error {
  constructor(readonly purgeAt: number) {
    super('the account is scheduled for deletion')
    this.name = 'DeletionPendingError'
  }
}

/** 申し込みの門と退会の猶予の答え（`GET /api/me`）。 */
export type Admission = 'ok' | 'closed' | { pending: number }

/** ログインが要らない画面（公開リンク）。ここではログインの画面へ送らない。 */
const PUBLIC_PATHS = [/^\/s(\/|$)/]

export interface LoginDeps {
  config(): Promise<LoginConfig>
  /** 差し込んだログイン（無ければ undefined）。 */
  slot(): WebLoginSlot | undefined
  /** その道へ、画面ごと移る。 */
  go(url: string): void
  /** 今の画面の URL（道・問い・#）。 */
  here(): URL
  /**
   * 差し込んだログインでログイン済みのとき、この配置に利用者として入れたか（申し込みの門。TK-7）。
   * `closed` は、API が 403 `signup_closed` と答えた。`{ pending }` は退会の猶予の間（TK-5。消える時刻）。
   * 分からないとき（つながらない等）は `ok`（各画面が案内を出す）。
   */
  admission?(): Promise<Admission>
  /**
   * 差し込んだログインでログイン済みのとき、まだ同意していない規約などの文（TK-6。`GET /api/terms`）。
   * 差し込みの無い配置・分からないときは空（各画面が案内を出す）。
   */
  terms?(): Promise<TermsDocument[]>
}

export function createLogin(deps: LoginDeps) {
  let configOnce: Promise<LoginConfig> | null = null
  const config = () => {
    configOnce ??= deps.config().catch((error) => {
      configOnce = null
      throw error
    })
    return configOnce
  }

  let sessionOnce: Promise<WebLoginSession> | null = null
  /** 差し込んだログインの部品。提供元が合わない・読めないときは LoginUnavailableError。 */
  const session = async (value: LoginConfig): Promise<WebLoginSession> => {
    const slot = deps.slot()
    if (!slot || slot.provider !== value.loginProvider) throw new LoginUnavailableError('unknown_provider')
    sessionOnce ??= slot.load(value).catch((error) => {
      sessionOnce = null
      throw error instanceof LoginUnavailableError ? error : new LoginUnavailableError('load_failed')
    })
    return sessionOnce
  }

  /** 戻り先: 同じオリジンの道だけ。ほかは `/`。 */
  const sameOrigin = (target: string | undefined): string => {
    const here = deps.here()
    if (target === undefined) return here.href
    try {
      const url = new URL(target, here.origin)
      return url.origin === here.origin ? url.href : new URL('/', here.origin).href
    } catch {
      return new URL('/', here.origin).href
    }
  }

  return {
    config,

    /** ログインの画面へ送る。終わったら returnTo（既定は今の道）へ戻る。 */
    async signIn(returnTo?: string): Promise<void> {
      const target = sameOrigin(returnTo)
      const value = await config()
      if (value.loginProvider === 'access') {
        // Access は、守られた道を開くとログインの画面を出し、終わると同じ道へ戻す。
        deps.go(target)
        return
      }
      await (await session(value)).signIn(target)
    },

    /** ログアウトする。終わったら returnTo（同じオリジンの道だけ。既定は一覧）へ戻る（差し込んだログインのとき）。 */
    async signOut(returnTo?: string): Promise<void> {
      const value = await config()
      if (value.loginProvider === 'access') {
        deps.go(ACCESS_LOGOUT_PATH)
        return
      }
      const home = new URL('/', deps.here().origin).href
      await (await session(value)).signOut(returnTo === undefined ? home : sameOrigin(returnTo))
    },

    /**
     * 画面を描く前に呼ぶ。差し込んだログインで未ログインなら、そのログインの画面へ送って false を返す（描かない）。
     * Access、公開リンク、設定を読めないときは true（画面を描く。API が 401 なら、各画面が案内を出す）。
     * 差し込んだログインの部品を読めない・合う差し込みが無い・ログインの画面へ送れないときは、
     * LoginUnavailableError を投げる（画面は「ログインの準備ができませんでした」を出し、一覧の殻を描かない。G2 (c)）。
     */
    async ensureSignedIn(): Promise<boolean> {
      const here = deps.here()
      if (PUBLIC_PATHS.some((pattern) => pattern.test(here.pathname))) return true
      let value: LoginConfig
      try {
        value = await config()
      } catch {
        return true
      }
      if (value.loginProvider === 'access') return true
      const instance = await session(value)
      if (instance.isSignedIn) {
        // 申し込みの門（TK-7）。入れなかった人には、殻を描かずに「いまは招待制です」を出す。
        const admitted: Admission = deps.admission ? await deps.admission().catch(() => 'ok' as const) : 'ok'
        if (admitted === 'closed') throw new SignupClosedError()
        // 退会の猶予の間（TK-5）。殻を描かずに「退会の手続き中」を出す（規約の同意より先。取り消すまで何も使えないため）。
        if (typeof admitted === 'object') throw new DeletionPendingError(admitted.pending)
        // 規約などへの同意（TK-6）。まだ同意していない文があれば、殻を描かずに同意の画面を出す（startup.ts）。
        if (deps.terms) {
          const pending = await deps.terms().catch(() => [] as TermsDocument[])
          if (pending.length > 0) throw new TermsRequiredError(pending)
        }
        return true
      }
      try {
        await instance.signIn(here.href)
      } catch {
        throw new LoginUnavailableError('sign_in_redirect')
      }
      return false
    },
  }
}

export type Login = ReturnType<typeof createLogin>

async function readConfig(): Promise<LoginConfig> {
  const res = await fetch('/api/config', { credentials: 'same-origin' })
  if (!res.ok) throw new LoginUnavailableError(`config_${res.status}`)
  return (await res.json()) as LoginConfig
}

/** 自分（`GET /api/me`）を1回読んで、申し込みの門に断られたか・退会の猶予の間かを見る。 */
export async function readAdmission(fetcher: typeof fetch = fetch): Promise<Admission> {
  const res = await fetcher('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
  if (res.status !== 403) return 'ok'
  const body = (await res.json().catch(() => null)) as { error?: unknown; purgeAt?: unknown } | null
  if (body?.error === 'signup_closed') return 'closed'
  if (body?.error === 'account_deletion_pending' && typeof body.purgeAt === 'number' && Number.isFinite(body.purgeAt)) {
    return { pending: body.purgeAt }
  }
  return 'ok'
}

/** 退会を取り消す（TK-5。猶予の間の人が通れる、ただ2つの道の1つ）。取り消せたら true。 */
export async function cancelDeletion(fetcher: typeof fetch = fetch): Promise<boolean> {
  const res = await fetcher('/api/account/deletion', {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
  return res.ok
}

export const login: Login = createLogin({
  config: readConfig,
  admission: readAdmission,
  terms: () => readPendingTerms(),
  slot: () => webSlots().login,
  go: (url) => window.location.assign(url),
  here: () => new URL(window.location.href),
})
