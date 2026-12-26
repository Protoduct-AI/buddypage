import type { Context } from 'hono'
import { limitsFromConfig } from '../lib/limits'
import { getCookie } from 'hono/cookie'
import { type AdmitNew, type Identity, ensureUser } from '../db/ensure-user'
import type { AppEnv, PersonResult } from '../types'
import { checkAccessJwt } from './access'
import { type AccessConfig, type SlotLoginConfig, loginConfig } from './config'
import { loginConfigurationUnavailable } from './config-error'
import { hasAuthorizationHeader } from './request'
import { normalizeEmail } from '../db/bootstrap-owner'
import { moderationSlot, signupGateSlot } from '../slots'
import { syncVerifiedEmail } from './verified-email'
import { pendingDeletionOf } from '../lib/account-deletion'

// 「今ログインしているのは誰か」を決める、ただ1つの関数（SPEC 6.1）。画面から来た人（セッション）の道。
// 本体が持つのは Access（セルフホスト）だけ。クラウド版のログインは、差し込み口（slots.ts）から来て、
// ここは `identify` を呼ぶだけ（docs/SLOTS.md の 8章）。
//
// - 「誰か」と結果の型（Person、PersonResult）は src/types.ts にある。**型は変えない**（SPEC 10.2）。
// - API キーの形の Bearer は、ログインの門（app.ts）が先に lib/api-key.ts へ回す。ここには来ない。
// - OAuth（/mcp）は、OAuth の層（oauth/provider.ts。T1-8a1）が確かめる。ここには来ない。
//
// 決まり:
//   1. **1つの配置では、片方だけを見る**（`LOGIN_PROVIDER`）。もう片方の印（Access の配置でのクラウド版の Cookie、
//      クラウド版の配置での Access の JWT）は、読まない。
//   2. **確かめられないときは、通さない（503）。** 設定が無い・仮の値のまま・秘密が空や短い、公開鍵を取れない、
//      D1 に聞けない、のどれでも。理由は、短い印で記録に出す（トークン・メール・設定の値は出さない）。
//   3. **毎回確かめる。** 自前のセッションの Cookie は作らない（だから、署名鍵も、失効の遅れも無い）。
//      Access は JWT を、クラウド版はそのログインのトークンを、要求のたびに確かめる。
//   4. **`Authorization` ヘッダーが付いた要求は、ブラウザーが勝手に付ける印では通さない**（auth/request.ts）。
//      Access の配置では、そういう要求は断る。クラウド版の配置では、差し込んだ側が Bearer だけを見る（Cookie は見ない）。
//   5. 確かめた人は、T1-3 の `ensureUser` で利用者と組織に入れる。**無効にされた人（is_active = 0）は通さない。**
//      組織から外された人は、通す（何ができるかは、権限の判定が決める。判定は、何もさせない）。

/** Access の JWT を、要求から読む。Cloudflare が足すヘッダーを先に見る（公式の勧め）。無ければ Cookie。 */
function accessTokenFrom(c: Context<AppEnv>): string | null {
  const header = c.req.header('Cf-Access-Jwt-Assertion')
  // ヘッダーがあれば、それだけを見る（正しくなくても、Cookie には落ちない）。
  if (header !== undefined) return header
  return getCookie(c, 'CF_Authorization') ?? null
}

type Found =
  | { ok: true; identity: Identity }
  | { ok: false; status: 401; reason: string }
  | { ok: false; status: 503; reason: string }

async function accessIdentity(c: Context<AppEnv>, config: AccessConfig): Promise<Found> {
  // Access の配置で、Authorization が付いた要求に、人の印は無い（API キーは、門が先に回している）。
  if (hasAuthorizationHeader(c)) return { ok: false, status: 401, reason: 'authorization_header' }
  const result = await checkAccessJwt(config, accessTokenFrom(c))
  if (!result.ok) {
    return { ok: false, status: result.reason === 'keys_unavailable' ? 503 : 401, reason: result.reason }
  }
  return {
    ok: true,
    identity: {
      loginProvider: 'access',
      externalId: result.claims.sub,
      // Access の JWT の email。配置ではメールを確認する IdP のみを許可する。
      verifiedEmail: result.claims.email,
      name: result.claims.name ?? null,
    },
  }
}

async function slotIdentity(c: Context<AppEnv>, config: SlotLoginConfig): Promise<Found> {
  let result: Awaited<ReturnType<SlotLoginConfig['slot']['identify']>>
  try {
    result = await config.slot.identify(c, config.config)
  } catch {
    return { ok: false, status: 503, reason: 'check_failed' }
  }
  if (!result.ok) return result
  // 出どころの名前は、差し込んだ側に言わせない（ほかの出どころの人として入る道を作らない）。
  return { ok: true, identity: { ...result.identity, loginProvider: config.provider } }
}

/** 答えの後に続ける仕事を、Worker に預ける。預けられない（テストなど）なら false。 */
function later(c: Context<AppEnv>, work: Promise<unknown>): boolean {
  try {
    c.executionCtx.waitUntil(work)
    return true
  } catch {
    return false
  }
}

/**
 * 申し込みの門（TK-7。差し込んだ門があるときだけ）に、まだ利用者でない人を入れてよいかを聞く。
 * メールは、印にあればそれ、無ければログインの提供元に聞く（確かめ済みのメールだけ。TM-4 の決まり）。
 * 聞けなければ、入れない側（503）。門に渡すメールは小文字にしたもの。メールを記録に出さない。
 */
function admitNewWith(
  c: Context<AppEnv>,
  config: SlotLoginConfig,
  identity: Identity,
): (() => Promise<AdmitNew>) | undefined {
  const gate = signupGateSlot()
  if (!gate) return undefined
  /** 確かめ済みのメール（小文字）。印にあればそれ、無ければ提供元に聞く。聞けなければ投げる。1回だけ聞く。 */
  let asked: Promise<string | null> | null = null
  const verifiedEmail = (): Promise<string | null> => {
    asked ??= (async () => {
      const fromToken = normalizeEmail(identity.verifiedEmail)
      if (fromToken !== null || typeof config.slot.readVerifiedEmail !== 'function') return fromToken
      let read: Awaited<ReturnType<NonNullable<SlotLoginConfig['slot']['readVerifiedEmail']>>>
      try {
        read = await config.slot.readVerifiedEmail(config.config, identity.externalId)
      } catch {
        read = { ok: false, reason: 'check_failed' }
      }
      if (!read.ok) {
        console.warn(`signup gate: verified email unavailable: ${config.provider}:${read.reason}`)
        throw new Error('verified email unavailable')
      }
      return normalizeEmail(read.email)
    })()
    return asked
  }
  return async () => {
    try {
      const env = c.env as unknown as Readonly<Record<string, unknown>>
      const admit = await gate.admit({
        env,
        db: c.get('db'),
        email: verifiedEmail,
        // Cloudflare が入れる値だけ（送る側が書ける X-Forwarded-For などは見ない）。
        client: c.req.header('CF-Connecting-IP') ?? null,
        person: `${config.provider}:${identity.externalId}`,
        now: Date.now(),
      })
      if (admit === 'limited') return { limited: true }
      if (admit !== true) return { admit: false }
      // 門が聞いたメールがあれば、新しい行のメールにする（聞いていなければ、今までどおり後で聞く）。
      return { admit: true, verifiedEmail: asked ? await asked : null }
    } catch {
      console.warn(`signup gate: check failed: ${config.provider}`)
      return { unavailable: true }
    }
  }
}

const unavailable = (detail: string): PersonResult => ({ ok: false, reason: 'unavailable', detail })

/** 印が無いだけの要求（ログイン前の人）は、記録に出さない。ほかの「断った理由」は、短い印で出す。 */
function refuse(provider: string, reason: string): PersonResult {
  if (reason !== 'no_token') console.warn(`login refused: ${provider}:${reason}`)
  return { ok: false, reason: 'anonymous' }
}

export async function currentPerson(c: Context<AppEnv>): Promise<PersonResult> {
  // 1. 設定。使えなければ、誰も通さない（D1 にも、公開鍵にも、触らない）。
  const checked = await loginConfig(c.env)
  if (!checked.ok) return loginConfigurationUnavailable(c, checked.problem)
  const config = checked.config

  // 2. その配置のログインの提供元だけで、印を確かめる。
  const found = config.provider === 'access' ? await accessIdentity(c, config) : await slotIdentity(c, config)
  if (!found.ok) {
    if (found.status === 503) return unavailable(`${config.provider}:${found.reason}`)
    return refuse(config.provider, found.reason)
  }

  // 3. 確かめた人を、利用者と組織に入れる（もう居れば、読むだけ）。
  let ensured: Awaited<ReturnType<typeof ensureUser>>
  try {
    ensured = await ensureUser(
      c.get('db'),
      found.identity,
      config.provider === 'access'
        ? {
            orgMode: 'single',
            bootstrapOwnerEmail: config.bootstrapOwnerEmail,
            // メンバーの上限（TC-4）。セルフホストは差し込み口を使わない（配置の設定だけ）。
            memberMax: limitsFromConfig(c.env as unknown as Readonly<Record<string, unknown>>).members,
            writeFrozen: c.env.WRITE_FREEZE === '1',
          }
        : // 差し込んだログインは、いつも人ごとの組織（slots.ts の決まり 3、db/ensure-user.ts の orgModeFor）。
          // 申し込みの門（TK-7。クラウド版の招待制）は、まだ利用者でない人にだけ効く。
          {
            orgMode: 'personal',
            writeFrozen: c.env.WRITE_FREEZE === '1',
            admitNew: admitNewWith(c, config, found.identity),
          },
    )
  } catch {
    // D1 のエラーには問い合わせの値が入ることがある。固定の印だけを返す。
    return unavailable('user_lookup_failed')
  }
  if (!ensured.ok) {
    // 書き込み止めの間に、初めての人が来た（利用者の行を作れない）。保守の後に入り直してもらう。
    if (ensured.reason === 'write_frozen') return { ok: false, reason: 'maintenance' }
    // 申し込みの門が入れなかった（利用者の行は作っていない）。記録には、決まった印だけ。
    if (ensured.reason === 'not_admitted') {
      console.warn(`login refused: ${config.provider}:not_admitted`)
      return { ok: false, reason: 'not_admitted' }
    }
    // 短い間に、同じ所からの登録が多すぎる（TU-6）。
    if (ensured.reason === 'signup_limited') {
      console.warn(`login refused: ${config.provider}:signup_limited`)
      return { ok: false, reason: 'signup_limited' }
    }
    if (ensured.reason === 'admission_unavailable') return unavailable(`${config.provider}:signup_gate_unavailable`)
    return loginConfigurationUnavailable(c, { setting: 'BOOTSTRAP_OWNER_EMAIL', reason: ensured.detail })
  }

  // 4. 無効にされた人は、通さない。ただし、退会の猶予の間の人（クラウド版。TK-5）には、そうと分かる答えを返す
  //    （門は、取り消しと状態を読む道だけを通す。app.ts）。
  if (!ensured.user.isActive) {
    // 運営が無効にした人（TU-2）。止めを先に見る（止めが効いている間は、退会の取り消しの道も通さない）。
    // 差し込み口の無い配置（Access・OSS 版）は呼ばない（今までどおり）。聞けなければ入れない側（503）。
    const accountHold = moderationSlot()?.accountHold
    if (accountHold) {
      let hold: Awaited<ReturnType<typeof accountHold>>
      try {
        hold = await accountHold({
          env: c.env as unknown as Readonly<Record<string, unknown>>,
          db: c.get('db'),
          userId: ensured.user.id,
        })
      } catch {
        return unavailable('suspension_lookup_failed')
      }
      if (hold) {
        console.warn(`login refused: ${config.provider}:account_suspended`)
        return { ok: false, reason: 'account_suspended', hold: { reason: hold.reason, appeal: hold.appeal } }
      }
    }
    if (config.provider !== 'access') {
      let pending: Awaited<ReturnType<typeof pendingDeletionOf>>
      try {
        pending = await pendingDeletionOf(c.get('db'), ensured.user.id)
      } catch {
        return unavailable('deletion_lookup_failed')
      }
      if (pending) return { ok: false, reason: 'deletion_pending', userId: ensured.user.id, ...pending }
    }
    return refuse(config.provider, 'user_inactive')
  }

  // 5. 印にメールが無いログイン（クラウド版）は、確かめ済みのメールを提供元に聞いて持つ（TM-4。auth/verified-email.ts）。
  //    初めては待つ。2回目からは、答えを待たずに後で（聞けなくても、ログインは止めない）。
  if (config.provider !== 'access') {
    const sync = syncVerifiedEmail(
      c.env,
      c.get('db'),
      { ...ensured.user, emailCheckedAt: ensured.emailCheckedAt },
      { force: false, now: Date.now() },
    ).catch(() => {
      console.warn(`verified email sync failed: ${config.provider}`)
    })
    if (ensured.emailCheckedAt === null || !later(c, sync)) await sync
  }

  const nameFromLogin = typeof found.identity.name === 'string' && found.identity.name.trim() !== ''
  return {
    ok: true,
    // 名前を渡すログインのときだけ付ける（無ければ、画面で決められる。TV-2）。
    person: {
      via: 'session',
      userId: ensured.user.id,
      loginProvider: config.provider,
      ...(nameFromLogin ? { nameFromLogin: true } : {}),
    },
  }
}
