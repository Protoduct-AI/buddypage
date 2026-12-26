// OAuth の台帳（SPEC 7.3）。`@cloudflare/workers-oauth-provider` が出したもの（許可・コード・アクセス券・
// 更新券）の全部を、D1 に記録する。
//
// 元にしたもの: 試作D の auth/src/lib/ledger.ts（社内）。表は T1-3 の db/schema.ts（oauth_*）に合わせ、
// 時刻をミリ秒にした（ライブラリの秒は、ここに入れる前に 1000 を掛ける）。試作D の3回目のレビューの条件を入れた:
//   - 更新の予約に番号（reservation_id）を付け、確定と解除は「番号」と「許可が生きていること」を同じ文・同じ
//     取引で照らす（遅れて戻った古い要求が、新しい要求の予約を解除・確定できない）。
//   - 何世代前の使用済みの更新券でも、出した人が券の持ち主のクライアントなら、許可ごと止める
//     （`endGrantOfUsedRefresh`。ライブラリが先に断る古い世代のため）。
//   - 再同意・全部の取り消しで止めた許可の ID を返す（KV の掃除は、D1 で止めたと確定した ID だけにする）。
//   - `/mcp` の券の確かめは、券・許可・利用者の有効性を1つの文で読む（主のデータベースの1回の読み）。
//
// 決まり（試作D と同じ）:
//   - ライブラリ（KV）と台帳（D1）の両方が「よい」と言ったときだけ通す。食い違ったら断る。
//   - 台帳を変えてよいのは、ライブラリが要求を確かめた後だけ（provider.ts の順番）。
//   - 1回きりのもの（同意の画面、コード、更新券）は、1文の条件つきの UPDATE・DELETE で決める。

import { type OAuthScope, isOAuthScope } from '@app/shared'
import {
  CODE_TTL_MS,
  CONSENT_TTL_MS,
  KEEP_ENDED_GRANTS_MS,
  KEEP_USED_CODES_MS,
  KEEP_USED_REFRESH_TOKENS_MS,
  REFRESH_TAKEOVER_MS,
} from './constants'
import type { Sql, Statement } from './sql'
import { isLoginProvider } from '../login-providers'
import type { LoginProvider } from '../types'

/** 同意の画面の記録（照合して消したときに返るもの）。 */
export interface ConsentRecord {
  userId: string
  loginProvider: LoginProvider
  orgId: string | null
  clientId: string
  shownScopes: OAuthScope[]
  authorizeUrl: string
  expiresAt: number
}

export type CodeClaim = 'claimed' | 'used' | 'expired' | 'revoked' | 'unknown'
export type RefreshClaim =
  | { kind: 'claimed'; reservationId: string }
  | { kind: 'busy' }
  /** 直前の世代の券が、同じクライアントから、世代が進んで猶予の内に来た（SPEC v03 7.3）。止めずに「待って」。 */
  | { kind: 'grace' }
  | { kind: 'reused' }
  | { kind: 'revoked' }
  /**
   * 許可は生きているが、利用者が無効（退会の猶予の間、運営が止めた）。SPEC v08 2g.10 の D4: 券を出さず、期限も
   * 延ばさず、許可は止めない（予約もしない）。戻れば、期限の内なら、また更新できる。
   */
  | { kind: 'inactive' }
  | { kind: 'unknown' }

/**
 * 更新券の猶予（SPEC v03 7.3）: 直前の世代（今の1つ前）の使用済みの券が、同じクライアントから、世代が進んで
 * この時間の内に来たら、許可を止めずに「待って」（503）で断る。**新しい券は出さない。** 公式の MCP の client SDK が、
 * 券の期限切れの後に並べて呼ぶと、同じ更新券を2回送るため。30秒を過ぎた直前の世代、2世代以上前、別のクライアント
 * からの券は、今までどおり許可ごと止める（RFC 9700 4.14.2）。
 */
export const REFRESH_GRACE_MS = 30_000

/** `alias` の更新券の行が、猶予に当たるか（1 か 0）。`now`・`graceMs` は SQL の置き場所。 */
const REFRESH_GRACE_SQL = (alias: string, now: string, graceMs: string) =>
  `(${alias}.state = 'used' AND ${alias}.used_at IS NOT NULL AND ${alias}.used_at > ${now} - ${graceMs}
    AND ${alias}.generation = (SELECT MAX(x.generation) FROM oauth_refresh_tokens x WHERE x.grant_id = ${alias}.grant_id) - 1)`

/** `/mcp` の券の確かめで読む、許可の行。 */
export interface LiveGrant {
  grantId: string
  userId: string
  clientId: string
  scopes: OAuthScope[]
  lastUsedAt: number | null
}

/** 設定の画面に出す、許可の行。 */
export interface GrantListItem {
  id: string
  clientId: string
  clientName: string | null
  scopes: OAuthScope[]
  redirectUri: string
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
}

/** 許可が生きている条件（`g` は oauth_grants）。`?N` は今の時刻。 */
const liveGrant = (now: string) => `g.revoked_at IS NULL AND g.expires_at >= ${now}`

/** 許可の持ち主が有効か（`g` は oauth_grants。`/mcp` の liveAccess と同じ `users.is_active`）。 */
const activeOwner = `EXISTS (SELECT 1 FROM users u WHERE u.id = g.user_id AND u.is_active = 1)`

/** CIMD のクライアント（ID が URL）。1つのアプリの、全部の入れ物が同じ ID を使う。 */
const isCimdClient = (clientId: string) => clientId.startsWith('https://')

/** 保存した権限の言葉の並びを読む。1つでも読めなければ null（読める分だけで通さない）。 */
export function readScopes(text: unknown): OAuthScope[] | null {
  if (typeof text !== 'string') return null
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(value) || !value.every(isOAuthScope)) return null
  return [...new Set(value)]
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

export function ledger(sql: Sql) {
  return {
    // ── 同意の画面 ─────────────────────────────────────────────────────────────

    async putConsent(row: {
      handleHash: string
      browserCookie: string
      browserValueHash: string
      userId: string
      loginProvider: LoginProvider
      orgId: string | null
      clientId: string
      shownScopes: readonly OAuthScope[]
      authorizeUrl: string
      now: number
    }): Promise<void> {
      await sql.all(
        `INSERT INTO oauth_consents (handle_hash, browser_cookie, browser_value_hash, user_id, login_provider, org_id,
           client_id, shown_scopes, authorize_url, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
        row.handleHash,
        row.browserCookie,
        row.browserValueHash,
        row.userId,
        row.loginProvider,
        row.orgId,
        row.clientId,
        JSON.stringify(row.shownScopes),
        row.authorizeUrl,
        row.now + CONSENT_TTL_MS,
        row.now,
      )
    },

    /** どの Cookie がブラウザーの印か。読むだけで、何も消さない。 */
    async consentCookieName(handleHash: string): Promise<string | null> {
      const rows = await sql.all<{ browser_cookie: unknown }>(
        'SELECT browser_cookie FROM oauth_consents WHERE handle_hash = ?1',
        handleHash,
      )
      const name = rows[0]?.browser_cookie
      return isText(name) ? name : null
    },

    /**
     * ブラウザーの照合と消費を、1つの文で。Cookie の値（のハッシュ）が合わなければ、何も消さない（印だけを知る
     * 人が、ほかの人の画面を使い切れない）。読めない欄が1つでもあれば、通さない。
     */
    async takeConsent(handleHash: string, browserValueHash: string): Promise<ConsentRecord | null> {
      const rows = await sql.all<Record<string, unknown>>(
        `DELETE FROM oauth_consents WHERE handle_hash = ?1 AND browser_value_hash = ?2
         RETURNING user_id, login_provider, org_id, client_id, shown_scopes, authorize_url, expires_at`,
        handleHash,
        browserValueHash,
      )
      const r = rows[0]
      if (!r) return null
      const shownScopes = readScopes(r.shown_scopes)
      if (
        !isText(r.user_id) ||
        !isLoginProvider(r.login_provider) ||
        !(r.org_id === null || isText(r.org_id)) ||
        !isText(r.client_id) ||
        !shownScopes ||
        !isText(r.authorize_url) ||
        !r.authorize_url.startsWith('/oauth/authorize?') ||
        !isTime(r.expires_at)
      ) {
        return null
      }
      return {
        userId: r.user_id,
        loginProvider: r.login_provider,
        orgId: r.org_id as string | null,
        clientId: r.client_id,
        shownScopes,
        authorizeUrl: r.authorize_url,
        expiresAt: r.expires_at,
      }
    },

    // ── 許可とコード ───────────────────────────────────────────────────────────

    /**
     * 同意があった: 許可、そのコード、置き換える古い許可の取り消しを、1つの取引で。止めた古い許可の ID を返す
     * （KV の掃除は、この ID だけにする）。「置き換える」はライブラリと同じ: 同じ人・同じクライアント・同じ宛先
     * （CIMD のクライアントは、同じ送り先も。1つの入れ物が、別の入れ物の許可を止めないため）。
     */
    async recordGrant(g: {
      grantId: string
      userId: string
      orgId: string | null
      clientId: string
      clientName: string | null
      scopes: readonly OAuthScope[]
      resource: string
      redirectUri: string
      codeHash: string
      now: number
    }): Promise<{ replacedGrantIds: string[] }> {
      const replace: Statement = {
        sql: `UPDATE oauth_grants SET revoked_at = ?1, revoke_reason = 'replaced_by_new_consent'
              WHERE user_id = ?2 AND client_id = ?3 AND resource = ?4 AND id != ?5 AND revoked_at IS NULL
                ${isCimdClient(g.clientId) ? 'AND redirect_uri = ?6' : 'AND ?6 IS NOT NULL'}
              RETURNING id`,
        params: [g.now, g.userId, g.clientId, g.resource, g.grantId, g.redirectUri],
      }
      const [, , replaced] = await sql.batch([
        {
          // コードを交換するまでは、許可はコードと同じだけ生きる。
          sql: `INSERT INTO oauth_grants (id, user_id, org_id, client_id, client_name, scopes, resource, redirect_uri,
                  created_at, expires_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
          params: [
            g.grantId,
            g.userId,
            g.orgId,
            g.clientId,
            g.clientName,
            JSON.stringify(g.scopes),
            g.resource,
            g.redirectUri,
            g.now,
            g.now + CODE_TTL_MS,
          ],
        },
        {
          sql: 'INSERT INTO oauth_auth_codes (code_hash, grant_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)',
          params: [g.codeHash, g.grantId, g.now + CODE_TTL_MS, g.now],
        },
        replace,
      ])
      return { replacedGrantIds: (replaced ?? []).map((r) => String(r.id)) }
    },

    /**
     * コードを交換する。1つの UPDATE が決める: 同時に何個来ても、変えられるのは1つだけ。出されたコードで、
     * ライブラリが確かめた許可のもので、許可が生きていて、そのクライアントのものに限る。
     */
    async claimCode(codeHash: string, grantId: string, clientId: string, now: number): Promise<CodeClaim> {
      const claimed = await sql.all(
        `UPDATE oauth_auth_codes SET used_at = ?4
         WHERE code_hash = ?1 AND grant_id = ?2 AND used_at IS NULL AND expires_at >= ?4
           AND EXISTS (SELECT 1 FROM oauth_grants g WHERE g.id = ?2 AND g.client_id = ?3 AND g.revoked_at IS NULL)
         RETURNING code_hash`,
        codeHash,
        grantId,
        clientId,
        now,
      )
      if (claimed.length === 1) return 'claimed'
      const row = (
        await sql.all<{ used_at: unknown; revoked_at: unknown; client_id: unknown }>(
          `SELECT c.used_at, g.revoked_at, g.client_id FROM oauth_auth_codes c JOIN oauth_grants g ON g.id = c.grant_id
           WHERE c.code_hash = ?1 AND c.grant_id = ?2`,
          codeHash,
          grantId,
        )
      )[0]
      if (!row || row.client_id !== clientId) return 'unknown'
      if (row.used_at !== null) return 'used'
      if (row.revoked_at !== null) return 'revoked'
      return 'expired'
    },

    /**
     * 使い終わったコードが、持ち主のクライアントから、もう一度出された（ライブラリが「再利用」と確かめた後に
     * 呼ぶ）。本物のコード（のハッシュ）と、その許可の ID が要る。止めた数を返す。
     */
    async endGrantOfReplayedCode(codeHash: string, grantId: string, now: number): Promise<number> {
      const rows = await sql.all(
        `UPDATE oauth_grants SET revoked_at = ?3, revoke_reason = 'code_replayed'
         WHERE id = ?2 AND revoked_at IS NULL
           AND id IN (SELECT grant_id FROM oauth_auth_codes WHERE code_hash = ?1 AND used_at IS NOT NULL)
         RETURNING id`,
        codeHash,
        grantId,
        now,
      )
      return rows.length
    },

    // ── 券 ─────────────────────────────────────────────────────────────────────

    /**
     * コードの交換の後: アクセス券、最初の更新券（あれば）、許可の寿命を、1つの取引で。許可が生きていて、
     * そのコードを交換済みのときだけ書く。書けたら true。
     */
    async recordFirstTokens(t: {
      grantId: string
      codeHash: string
      accessHash: string
      accessExpiresAt: number
      refreshHash: string | null
      grantExpiresAt: number
      now: number
    }): Promise<boolean> {
      const ready = `EXISTS (SELECT 1 FROM oauth_grants g WHERE g.id = ?1 AND g.revoked_at IS NULL)
        AND EXISTS (SELECT 1 FROM oauth_auth_codes c WHERE c.code_hash = ?2 AND c.grant_id = ?1 AND c.used_at IS NOT NULL)`
      const statements: Statement[] = [
        {
          sql: `INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at, created_at)
                SELECT ?3, ?1, ?4, ?5 WHERE ${ready} RETURNING token_hash`,
          params: [t.grantId, t.codeHash, t.accessHash, t.accessExpiresAt, t.now],
        },
        {
          sql: `UPDATE oauth_grants SET expires_at = ?3 WHERE id = ?1 AND revoked_at IS NULL AND ?2 IS NOT NULL RETURNING id`,
          params: [t.grantId, t.codeHash, t.grantExpiresAt],
        },
      ]
      if (t.refreshHash) {
        statements.push({
          sql: `INSERT INTO oauth_refresh_tokens (token_hash, grant_id, generation, state, created_at)
                SELECT ?3, ?1, 1, 'current', ?4 WHERE ${ready} RETURNING token_hash`,
          params: [t.grantId, t.codeHash, t.refreshHash, t.now],
        })
      }
      const results = await sql.batch(statements)
      return results.every((rows) => rows.length === 1)
    },

    /**
     * 更新券を使い始める（予約する）。1つの UPDATE: 生きている許可の、そのクライアントの、今の券（か、引き継ぎ
     * の時間を過ぎて放っておかれた予約）だけ。**持ち主が有効なときだけ**（SPEC v08 2g.10 の D4）。予約の番号を
     * 返す。だめなら理由を返す。使用済みの券の再利用は、持ち主が無効でも、今までどおり見分ける（D3）。
     */
    async claimRefresh(tokenHash: string, grantId: string, clientId: string, now: number): Promise<RefreshClaim> {
      const reservationId = crypto.randomUUID()
      const claimed = await sql.all(
        `UPDATE oauth_refresh_tokens SET state = 'pending', reservation_id = ?4, claimed_at = ?5
         WHERE token_hash = ?1 AND grant_id = ?2
           AND (state = 'current' OR (state = 'pending' AND claimed_at <= ?6))
           AND EXISTS (SELECT 1 FROM oauth_grants g
                       WHERE g.id = ?2 AND g.client_id = ?3 AND ${liveGrant('?5')} AND ${activeOwner})
         RETURNING token_hash`,
        tokenHash,
        grantId,
        clientId,
        reservationId,
        now,
        now - REFRESH_TAKEOVER_MS,
      )
      if (claimed.length === 1) return { kind: 'claimed', reservationId }
      const row = (
        await sql.all<{ state: unknown; live: unknown; grace: unknown; active: unknown }>(
          `SELECT r.state, (g.client_id = ?3 AND ${liveGrant('?4')}) AS live, ${REFRESH_GRACE_SQL('r', '?4', '?5')} AS grace,
                  ${activeOwner} AS active
           FROM oauth_refresh_tokens r JOIN oauth_grants g ON g.id = r.grant_id
           WHERE r.token_hash = ?1 AND r.grant_id = ?2`,
          tokenHash,
          grantId,
          clientId,
          now,
          REFRESH_GRACE_MS,
        )
      )[0]
      if (!row) return { kind: 'unknown' }
      if (!row.live) return { kind: 'revoked' }
      if (row.state === 'used') return Number(row.grace) === 1 ? { kind: 'grace' } : { kind: 'reused' }
      if (Number(row.active) !== 1) return { kind: 'inactive' }
      return { kind: 'busy' }
    },

    /** ライブラリが出さなかった: 自分の予約だけを戻す（許可が生きているときだけ）。戻せたら true。 */
    async releaseRefresh(tokenHash: string, reservationId: string, now: number): Promise<boolean> {
      const rows = await sql.all(
        `UPDATE oauth_refresh_tokens SET state = 'current', reservation_id = NULL, claimed_at = NULL
         WHERE token_hash = ?1 AND state = 'pending' AND reservation_id = ?2
           AND EXISTS (SELECT 1 FROM oauth_grants g WHERE g.id = oauth_refresh_tokens.grant_id AND ${liveGrant('?3')})
         RETURNING token_hash`,
        tokenHash,
        reservationId,
        now,
      )
      return rows.length === 1
    },

    /**
     * ライブラリが後継を出した: 古い券を使用済みに、新しい券を今の券に、新しいアクセス券を記録、**許可の期限を
     * `grantExpiresAt` に延ばす**（SPEC v08 2g.10 の D2。ライブラリの `refreshTokenIdleTTL` と同じ「今から」）、を
     * 1つの取引で。**自分の予約の番号のままで、許可が生きていて、持ち主が有効なときだけ**。だめなら何も書かず
     * false（券は渡さない。期限も変わらない）。期限は縮めない（遅れて来た要求が、先の延長を戻さないため）。
     */
    async completeRefresh(t: {
      oldHash: string
      reservationId: string
      newRefreshHash: string
      accessHash: string
      accessExpiresAt: number
      grantExpiresAt: number
      now: number
    }): Promise<boolean> {
      const mine = `token_hash = ?1 AND state = 'rotating' AND reservation_id = ?2`
      const results = await sql.batch([
        {
          sql: `UPDATE oauth_refresh_tokens SET state = 'rotating'
                WHERE token_hash = ?1 AND state = 'pending' AND reservation_id = ?2
                  AND EXISTS (SELECT 1 FROM oauth_grants g
                              WHERE g.id = oauth_refresh_tokens.grant_id AND ${liveGrant('?3')} AND ${activeOwner})
                RETURNING token_hash`,
          params: [t.oldHash, t.reservationId, t.now],
        },
        {
          sql: `UPDATE oauth_grants SET expires_at = MAX(expires_at, ?3)
                WHERE revoked_at IS NULL AND id IN (SELECT grant_id FROM oauth_refresh_tokens WHERE ${mine})
                RETURNING id`,
          params: [t.oldHash, t.reservationId, t.grantExpiresAt],
        },
        {
          sql: `INSERT INTO oauth_refresh_tokens (token_hash, grant_id, generation, state, created_at)
                SELECT ?3, grant_id, generation + 1, 'current', ?4 FROM oauth_refresh_tokens WHERE ${mine}
                RETURNING token_hash`,
          params: [t.oldHash, t.reservationId, t.newRefreshHash, t.now],
        },
        {
          sql: `INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at, created_at)
                SELECT ?3, grant_id, ?4, ?5 FROM oauth_refresh_tokens WHERE ${mine}
                RETURNING token_hash`,
          params: [t.oldHash, t.reservationId, t.accessHash, t.accessExpiresAt, t.now],
        },
        {
          sql: `UPDATE oauth_refresh_tokens SET state = 'used', used_at = ?3 WHERE ${mine} RETURNING token_hash`,
          params: [t.oldHash, t.reservationId, t.now],
        },
      ])
      return results.every((rows) => rows.length === 1)
    },

    /**
     * ライブラリが更新券を先に断った（今と直前の世代しか見ないため）。出されたのが、そのクライアントに出した
     * **使用済み**の券なら、何世代前でも、許可ごと止める（RFC 9700 4.14.2。SPEC 7.3）。止めた数を返す。
     * 今の券（ライブラリと台帳の食い違い）や知らない券では、何も変えない。
     */
    async endGrantOfUsedRefresh(tokenHash: string, clientId: string, now: number): Promise<number> {
      const rows = await sql.all(
        `UPDATE oauth_grants SET revoked_at = ?3, revoke_reason = 'refresh_token_reused'
         WHERE revoked_at IS NULL AND client_id = ?2
           AND id IN (SELECT r.grant_id FROM oauth_refresh_tokens r
                      WHERE r.token_hash = ?1 AND r.state = 'used' AND NOT ${REFRESH_GRACE_SQL('r', '?3', '?4')})
         RETURNING id`,
        tokenHash,
        clientId,
        now,
        REFRESH_GRACE_MS,
      )
      return rows.length
    },

    // ── 取り消し ───────────────────────────────────────────────────────────────

    async revokeGrant(grantId: string, reason: string, now: number): Promise<number> {
      const rows = await sql.all(
        'UPDATE oauth_grants SET revoked_at = ?2, revoke_reason = ?3 WHERE id = ?1 AND revoked_at IS NULL RETURNING id',
        grantId,
        now,
        reason,
      )
      return rows.length
    },

    /**
     * 人が取り消す（1つ、または全部）。1つの取引で: 自分の許可を止め、止めたものごとに監査の行を足す。
     * KV の一覧に頼らない。止めた許可の ID を返す（KV の掃除は、この ID だけ）。
     */
    async revokeByPerson(o: { userId: string; grantId?: string; now: number }): Promise<string[]> {
      const target = o.grantId === undefined ? 'AND ?3 IS NULL' : 'AND id = ?3'
      const targetG = o.grantId === undefined ? 'AND ?3 IS NULL' : 'AND g.id = ?3'
      const params = [o.userId, o.now, o.grantId ?? null]
      const [stopped] = await sql.batch([
        {
          sql: `UPDATE oauth_grants SET revoked_at = ?2, revoke_reason = 'revoked_by_person'
                WHERE user_id = ?1 AND revoked_at IS NULL ${target} RETURNING id`,
          params,
        },
        {
          // 監査は、この取引で止めた許可だけ（同じ人が同時に2回押しても、行は1つ）。本人の操作として残す。
          sql: `INSERT INTO audit_log (id, org_id, actor_via, actor_user_id, actor_credential_id, requested_by,
                  action, target_type, target_id, created_at)
                SELECT lower(hex(randomblob(16))), NULL, 'session', ?1, NULL, NULL, 'oauth_grant.revoke', 'oauth_grant',
                  g.id, ?2
                FROM oauth_grants g
                WHERE g.user_id = ?1 AND g.revoked_at = ?2 AND g.revoke_reason = 'revoked_by_person' ${targetG}
                  AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'oauth_grant.revoke' AND a.target_id = g.id)`,
          params,
        },
      ])
      return (stopped ?? []).map((r) => String(r.id))
    },

    /**
     * RFC 7009。ライブラリがクライアントを確かめた後に呼ぶ。台帳が知っていて、そのクライアントのものだけに効く。
     * 知らない券では、何も変えず、行も足さない。アクセス券はそれだけを、更新券（どの世代でも）は許可ごと止める。
     */
    async revokePresentedToken(
      tokenHash: string,
      clientId: string,
      now: number,
    ): Promise<{ kind: 'access_token' } | { kind: 'grant'; grantId: string } | { kind: 'nothing' }> {
      const access = await sql.all(
        `UPDATE oauth_access_tokens SET revoked_at = ?3
         WHERE token_hash = ?1 AND revoked_at IS NULL
           AND grant_id IN (SELECT id FROM oauth_grants WHERE client_id = ?2)
         RETURNING token_hash`,
        tokenHash,
        clientId,
        now,
      )
      if (access.length > 0) return { kind: 'access_token' }
      const grant = await sql.all<{ id: unknown }>(
        `UPDATE oauth_grants SET revoked_at = ?3, revoke_reason = 'revoked_by_client'
         WHERE revoked_at IS NULL AND client_id = ?2
           AND id IN (SELECT grant_id FROM oauth_refresh_tokens WHERE token_hash = ?1)
         RETURNING id`,
        tokenHash,
        clientId,
        now,
      )
      return grant[0] ? { kind: 'grant', grantId: String(grant[0].id) } : { kind: 'nothing' }
    },

    // ── 読む ───────────────────────────────────────────────────────────────────

    /**
     * `/mcp` の要求ごとに1回: この券が出されたもので、取り消されておらず、期限の内で、許可が生きていて、
     * 利用者が有効か。**1つの文**（主のデータベースの1回の読みで、全部を同じ時点で見る）。
     */
    async liveAccess(tokenHash: string, now: number): Promise<LiveGrant | null> {
      const rows = await sql.all<Record<string, unknown>>(
        `SELECT g.id AS grant_id, g.user_id AS user_id, g.client_id AS client_id, g.scopes AS scopes,
                g.last_used_at AS last_used_at
         FROM oauth_access_tokens t
           JOIN oauth_grants g ON g.id = t.grant_id
           JOIN users u ON u.id = g.user_id
         WHERE t.token_hash = ?1 AND t.revoked_at IS NULL AND t.expires_at >= ?2 AND ${liveGrant('?2')}
           AND u.is_active = 1`,
        tokenHash,
        now,
      )
      const r = rows[0]
      if (!r || rows.length > 1) return null
      const scopes = readScopes(r.scopes)
      if (!isText(r.grant_id) || !isText(r.user_id) || !isText(r.client_id) || !scopes) return null
      if (!(r.last_used_at === null || isTime(r.last_used_at))) return null
      return {
        grantId: r.grant_id,
        userId: r.user_id,
        clientId: r.client_id,
        scopes,
        lastUsedAt: r.last_used_at as number | null,
      }
    },

    /** 最後に使った時刻（間を空けて書く。書き込み止めの間は呼ばない）。 */
    async touchGrant(grantId: string, now: number): Promise<void> {
      await sql.all(
        'UPDATE oauth_grants SET last_used_at = ?2 WHERE id = ?1 AND (last_used_at IS NULL OR last_used_at < ?2) RETURNING id',
        grantId,
        now,
      )
    },

    /** 人の、生きている許可（設定の画面の「つないだエージェント」）。新しい順。読めない行は出さない。 */
    async listLiveGrants(userId: string, now: number, limit: number): Promise<GrantListItem[]> {
      const rows = await sql.all<Record<string, unknown>>(
        `SELECT g.id, g.client_id, g.client_name, g.scopes, g.redirect_uri, g.created_at, g.expires_at, g.last_used_at
         FROM oauth_grants g
         WHERE g.user_id = ?1 AND ${liveGrant('?2')}
           AND EXISTS (SELECT 1 FROM oauth_access_tokens t WHERE t.grant_id = g.id)
         ORDER BY g.created_at DESC, g.id DESC LIMIT ?3`,
        userId,
        now,
        limit,
      )
      const items: GrantListItem[] = []
      for (const r of rows) {
        const scopes = readScopes(r.scopes)
        if (
          !isText(r.id) ||
          !isText(r.client_id) ||
          !(r.client_name === null || typeof r.client_name === 'string') ||
          !scopes ||
          !isText(r.redirect_uri) ||
          !isTime(r.created_at) ||
          !isTime(r.expires_at) ||
          !(r.last_used_at === null || isTime(r.last_used_at))
        ) {
          continue
        }
        items.push({
          id: r.id,
          clientId: r.client_id,
          clientName: r.client_name as string | null,
          scopes,
          redirectUri: r.redirect_uri,
          createdAt: r.created_at,
          expiresAt: r.expires_at,
          lastUsedAt: r.last_used_at as number | null,
        })
      }
      return items
    },

    // ── 掃除 ───────────────────────────────────────────────────────────────────

    /**
     * もう意味の無い行を消す（1時間ごと。SPEC 7.3）。許可は、終わって（取り消し・期限切れ）から30日後。
     * 使っている許可は、コードの期限が過ぎても消さない。許可を消すと、そのコードと券も消える（外部キーの CASCADE）。
     * 使用済みの更新券は、使ってから30日で消す（SPEC v08 2g.10 の D5）。今の券・予約中の券は消さない。
     */
    async purge(now: number) {
      const [consents, codes, access, usedRefresh, grants] = await sql.batch([
        { sql: 'DELETE FROM oauth_consents WHERE expires_at < ?1 RETURNING handle_hash', params: [now] },
        {
          sql: 'DELETE FROM oauth_auth_codes WHERE expires_at < ?1 RETURNING code_hash',
          params: [now - KEEP_USED_CODES_MS],
        },
        { sql: 'DELETE FROM oauth_access_tokens WHERE expires_at < ?1 RETURNING token_hash', params: [now] },
        {
          sql: `DELETE FROM oauth_refresh_tokens WHERE state = 'used' AND used_at IS NOT NULL AND used_at < ?1
                RETURNING token_hash`,
          params: [now - KEEP_USED_REFRESH_TOKENS_MS],
        },
        {
          sql: `DELETE FROM oauth_grants WHERE (revoked_at IS NOT NULL AND revoked_at < ?1) OR expires_at < ?1
                RETURNING id`,
          params: [now - KEEP_ENDED_GRANTS_MS],
        },
      ])
      return {
        consents: consents?.length ?? 0,
        codes: codes?.length ?? 0,
        accessTokens: access?.length ?? 0,
        usedRefreshTokens: usedRefresh?.length ?? 0,
        grants: grants?.length ?? 0,
      }
    },
  }
}

export type Ledger = ReturnType<typeof ledger>
