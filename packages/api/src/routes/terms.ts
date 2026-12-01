// 規約などへの同意（TK-6。SPEC v08 の 7.5、規約などの下書き v01 の K5〜K8）。差し込み口 `TermsSlot` があるときだけ開く。
//
// 経路（app.ts が `/api` の下に付ける）:
//   GET  /api/terms         その人がまだ同意していない、今の版の文（`{ pending: [...] }`。同意済みなら空）
//   POST /api/terms/accept  同意を記録する（本文 `{ accepted: [{ kind, version }] }`）。答えは記録した後の `{ pending }`
//
// 門（`requireTerms`。app.ts が、ログインの門の後ろ、経路の前に置く）:
//   - 画面のセッションの人だけ。`first`（一度も同意していない文）が1つでもあれば、上の2つのほかの `/api/*` を
//     403 `terms_required` で断る（K5・K11。殻も API も使えない。鍵や許可も作れない）。
//   - `updated`（版が上がっただけ）は止めない。画面が起動のときに `GET /api/terms` を読み、同意の画面を出す（K7）。
//   - API キー・OAuth の券では聞かない（K7）。Access（セルフホストのログイン）の人にも聞かない。差し込みが無い配置（OSS 版）では何もしない。
//   - 確かめられない（投げた・読めない答え）ときは 503 `terms_unavailable`（閉じる側）。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { pendingTerms, readAccepted } from '../lib/terms'
import { type TermsSlot, termsSlot as installedTermsSlot } from '../slots'
import type { AppEnv } from '../types'

/** 本文の大きさの上限（バイト）。 */
export const MAX_TERMS_BODY_BYTES = 2 * 1024

/** 門を通さずに答える道（同意の前に要る2つだけ）。 */
export const TERMS_OPEN_PATHS = ['/api/terms', '/api/terms/accept'] as const

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const unavailable = (c: Context<AppEnv>) =>
  c.json(
    apiError('terms_unavailable', 'We could not check the terms you agreed to.', 'Try again in a moment.'),
    API_STATUS.unavailable,
  )

export const termsRequired = (c: Context<AppEnv>) =>
  c.json(
    apiError(
      'terms_required',
      'Agree to the terms of service and the privacy policy to continue.',
      'Open the app in your browser and agree to them first.',
    ),
    API_STATUS.forbidden,
  )

/** 門と経路が読む差し込み（テストが差し替える）。 */
export interface TermsDeps {
  slot(): TermsSlot | null
  now(): number
}

/** 聞く人か: 画面のセッションの人で、差し込んだログイン（Access でない）の人だけ。 */
export const asksTerms = (person: AppEnv['Variables']['person']): boolean =>
  person.via === 'session' && person.loginProvider !== 'access'

const DEFAULT_DEPS: TermsDeps = { slot: installedTermsSlot, now: () => Date.now() }

/** 門（ログインの門の後ろ）。 */
export function createTermsGate(deps: TermsDeps = DEFAULT_DEPS): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const slot = deps.slot()
    const person = c.get('person')
    // 退会の猶予の間の人の、状態を読む・取り消す道（ログインの門が `account.pending` だけを入れて、`person` 無しで通す。TK-5）。
    // 取り消すまで何も使えないので、同意は聞かない（取り消した後の次の要求で聞く）。印があるときだけ通す（狭める）。
    if (!person && c.get('account.pending')) return next()
    if (!slot || !asksTerms(person)) return next()
    if ((TERMS_OPEN_PATHS as readonly string[]).includes(c.req.path)) return next()
    const checked = await pendingTerms(c, slot, person.userId)
    if (!checked.ok) return unavailable(c)
    if (checked.pending.some((d) => d.state === 'first')) return termsRequired(c)
    return next()
  }
}

export const requireTerms = createTermsGate()

export function createTermsRoutes(deps: TermsDeps = DEFAULT_DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.get('/terms', async (c) => {
    const slot = deps.slot()
    const person = c.get('person')
    // 同意は人（画面）だけのもの。エージェントには道が無いのと同じ答え。
    if (!slot || !asksTerms(person)) return notFound(c)
    const checked = await pendingTerms(c, slot, person.userId)
    if (!checked.ok) return unavailable(c)
    return c.json({ pending: checked.pending }, 200, { 'Cache-Control': 'no-store' })
  })

  app.post(
    '/terms/accept',
    bodyLimit({
      maxSize: MAX_TERMS_BODY_BYTES,
      onError: (c) => c.json(apiError('too_large', 'The request is too large.', 'Send only the fields needed.'), 413),
    }),
    async (c) => {
      const slot = deps.slot()
      const person = c.get('person')
      if (!slot || !asksTerms(person)) return notFound(c)
      const accepted = readAccepted(await c.req.json().catch(() => null))
      if (!accepted)
        return c.json(
          apiError(
            'invalid_body',
            'The request is not in the expected shape.',
            'Send { accepted: [{ kind, version }] }.',
          ),
          API_STATUS.unprocessable,
        )
      let result: unknown
      try {
        const env = c.env as unknown as Readonly<Record<string, unknown>>
        result = await slot.accept({ env, db: c.get('db'), userId: person.userId, accepted, now: deps.now() })
      } catch {
        console.warn('terms: accept failed')
        return unavailable(c)
      }
      if (result === 'outdated')
        return c.json(
          apiError(
            'terms_outdated',
            'The terms changed while this page was open.',
            'Read the new version, then agree again.',
          ),
          API_STATUS.conflict,
        )
      if (result !== 'ok') {
        console.warn('terms: unreadable accept answer')
        return unavailable(c)
      }
      const checked = await pendingTerms(c, slot, person.userId)
      if (!checked.ok) return unavailable(c)
      return c.json({ pending: checked.pending }, 200, { 'Cache-Control': 'no-store' })
    },
  )

  return app
}

export const termsRoutes = createTermsRoutes()
