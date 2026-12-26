// 接続券と部屋（WebSocket）（SPEC 6.2「つなぐとき」、6.3）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   POST /api/artifacts/:id/room-ticket   接続券を出す（期限60秒・1回きり。役割は入れない）
//   GET  /api/artifacts/:id/room?ticket=  WebSocket。券とセッションの人を確かめて、部屋へ渡す
//   POST /api/artifacts/:id/compact       「軽くする」（世代替え。TC-2）。編集の人だけ。部屋が今の中身だけの文書に入れ替える
//
// 決まり:
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - **部屋につなげるのは、セッションの人だけ**（画面から来た人）。API キーと OAuth（エージェント）には、券を出さない。
//   エージェントの書き込みは、部屋が作る更新として入る（段2a）。
// - **どちらの経路も、Origin が本体の URL（`PUBLIC_ORIGIN`）と同じことを確かめる**（SPEC 6.1。WebSocket の
//   接続は CORS の外なので、よそのサイトが、ログイン中の人のブラウザーにつながせられる）。
// - 権限は、authz の1つの関数で決める。券を出すときに1回、部屋がつなぐときにもう1回（役割は券に入れない）。
// - **本体が「セッションの人 ＝ 券の人」を確かめる**（拾った券を、別の人が使えない）。
// - 部屋には「だれか」と券の番号（と、券に入れた種類・決まりの版）だけを渡す。URL のクエリと、外から来た
//   ヘッダーは渡さない（部屋への要求は、ここで新しく作る）。
// - 確かめられないときは断る（503）: 鍵が無い・短い、頻度の制限の束ねが無い。理由を記録する（券は記録しない）。
//
// 元にしたもの: 段0 試作A の src/index.ts。

import { API_STATUS, LIMITS, ROOM_RULES_VERSION, apiError, isArtifactKind } from '@app/shared'
import { eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { authorizeWith, denyResponse } from '../authz'
import { artifacts } from '../db/schema'
import { writeLimit } from '../lib/write-limit'
import {
  type TicketFailure,
  isClientClaim,
  isGenerationClaim,
  isUsableSecret,
  signRoomTicket,
  verifyRoomTicket,
} from '../room/ticket'
import { ARTIFACT_ID_PATTERN, ROOM_HEADER, ROOM_PATH, roomRequest, roomStub } from '../room/wire'
import type { AppEnv } from '../types'

export interface RoomRouteOptions {
  /** 接続券の期限（ミリ秒）。既定は `LIMITS.roomTicketTtlSeconds`（60秒）。 */
  ticketTtlMs?: number
  /** 今の時刻。 */
  now?: () => number
}

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const unavailable = (c: Context<AppEnv>) =>
  c.json(
    apiError('room_unavailable', 'Live editing is not available right now.', 'Try again in a moment.'),
    API_STATUS.unavailable,
  )

/** Origin が、本体の URL と同じか。無い・違う・読めないは、どれも断る。 */
function sameOrigin(c: Context<AppEnv>): boolean {
  const origin = c.req.header('Origin')
  if (!origin) return false
  try {
    return origin === new URL(c.env.PUBLIC_ORIGIN).origin
  } catch {
    return false
  }
}

const originRefused = (c: Context<AppEnv>) =>
  c.json(
    apiError('origin_mismatch', 'This request did not come from the app.', 'Open the app and try again.'),
    API_STATUS.forbidden,
  )

const sessionRequired = (c: Context<AppEnv>) =>
  c.json(
    apiError('session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.'),
    API_STATUS.forbidden,
  )

const TICKET_ERRORS: Record<TicketFailure, string> = {
  malformed: 'ticket_malformed',
  'bad-signature': 'ticket_bad_signature',
  expired: 'ticket_expired',
  'wrong-artifact': 'ticket_wrong_artifact',
}

/** 部屋へ渡してよい、接続の握手のヘッダー。ほかのヘッダー（Cookie、Authorization、外から来た `x-room-…`）は渡さない。 */
const HANDSHAKE_HEADERS = ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version'] as const

export function createRoomRoutes(options: RoomRouteOptions = {}): Hono<AppEnv> {
  const ttlMs = options.ticketTtlMs ?? LIMITS.roomTicketTtlSeconds * 1000
  const now = options.now ?? Date.now
  const room = new Hono<AppEnv>()

  room.post('/artifacts/:id/room-ticket', async (c) => {
    const id = c.req.param('id')
    if (!ARTIFACT_ID_PATTERN.test(id)) return notFound(c)
    if (!sameOrigin(c)) return originRefused(c)
    const person = c.get('person')
    if (person.via !== 'session') return sessionRequired(c)
    const secret = c.env.ROOM_TICKET_SECRET
    if (!isUsableSecret(secret)) {
      console.warn('room ticket refused: ROOM_TICKET_SECRET is missing, too short or still a placeholder')
      return unavailable(c)
    }
    // 入口の頻度の制限。束ねが無ければ断る（SPEC 6.1「確かめられないとき」）。
    const limiter = c.env.RL_ROOM_TICKET
    if (!limiter) {
      console.warn('room ticket refused: the RL_ROOM_TICKET binding is missing')
      return unavailable(c)
    }
    const { success } = await limiter.limit({ key: person.userId })
    if (!success) {
      return c.json(
        apiError('rate_limited', 'Too many connection attempts.', 'Wait a minute, then try again.'),
        API_STATUS.tooMany,
      )
    }

    // 画面が名乗る、決まりの版（本文は無くてもよい。名乗らなければ、部屋は「違う」として扱う）。
    let rulesVersion: number | null = null
    // 部屋の世代と、文書のクライアント番号（TC-2）。形が合わなければ、名乗らなかったことにする。
    let generation: number | undefined
    let clientId: number | undefined
    // まとめて送る画面か（TY-1 の S9）。`true` のときだけ名乗ったことにする。
    let batches = false
    // 回数の上限の断り（`rate`）を知る画面か（TY-2）。`true` のときだけ名乗ったことにする。
    let knowsRate = false
    try {
      const body: unknown = await c.req.json()
      const claimed = (body as { rulesVersion?: unknown } | null)?.rulesVersion
      if (typeof claimed === 'number' && Number.isInteger(claimed)) rulesVersion = claimed
      const g = (body as { generation?: unknown } | null)?.generation
      if (isGenerationClaim(g)) generation = g
      const cid = (body as { clientId?: unknown } | null)?.clientId
      if (isClientClaim(cid)) clientId = cid
      batches = (body as { batches?: unknown } | null)?.batches === true
      knowsRate = (body as { knowsRate?: unknown } | null)?.knowsRate === true
    } catch {
      // 本文が無い・JSON でない。
    }

    // 権限と種類を、1回の問い合わせで読む。
    const db = c.get('db')
    const at = now()
    const { decision, extras } = await authorizeWith(
      db,
      person,
      id,
      'room.connect',
      at,
      db.select({ kind: artifacts.kind }).from(artifacts).where(eq(artifacts.id, id)),
    )
    if (!decision.ok) {
      const { status, body } = denyResponse(decision)
      return c.json(body, status)
    }
    const kind = extras[0][0]?.kind
    // 部屋があるのは、文書とボードだけ（`page` は段5）。
    if (!isArtifactKind(kind) || decision.role === null) return notFound(c)

    const { ticket, claims } = await signRoomTicket(
      secret,
      { artifactId: id, userId: person.userId, kind, rulesVersion, generation, clientId, batches, knowsRate },
      at,
      ttlMs,
    )
    c.header('Cache-Control', 'no-store')
    return c.json({
      ticket,
      expiresAt: claims.exp,
      // 画面の表示のための目安。部屋は使わない（部屋が、つなぐたびに聞く）。
      role: decision.role,
      kind,
      // 部屋の決まりの版。画面の版と違えば、画面は編集を止めて、読み込み直しを促す。
      rulesVersion: ROOM_RULES_VERSION,
    })
  })

  // 「軽くする」（TC-2。SPEC v07 6.5「持ち主・編集者の『軽くする』」）。画面の人だけ（Origin も確かめる）。権限は、ここで1回
  // （編集）と、部屋がもう1回（今の権限）。種類（ボード・シート・スライド）と、続けて頼む間は、部屋が決める。
  // 書き換えの経路と同じ頻度の制限（writeLimit）も掛ける（入れ替えのたびに全員がつなぎ直し、版も1つ写すため。レビュー 1往復め）。
  room.post('/artifacts/:id/compact', writeLimit, async (c) => {
    const id = c.req.param('id')
    if (!ARTIFACT_ID_PATTERN.test(id)) return notFound(c)
    if (!sameOrigin(c)) return originRefused(c)
    const person = c.get('person')
    if (person.via !== 'session') return sessionRequired(c)
    const db = c.get('db')
    const { decision, extras } = await authorizeWith(
      db,
      person,
      id,
      'content.edit',
      now(),
      db.select({ kind: artifacts.kind }).from(artifacts).where(eq(artifacts.id, id)),
    )
    if (!decision.ok) {
      const { status, body } = denyResponse(decision)
      return c.json(body, status)
    }
    const kind = extras[0][0]?.kind
    if (!isArtifactKind(kind)) return notFound(c)
    const headers = new Headers({ [ROOM_HEADER.user]: person.userId, [ROOM_HEADER.kind]: kind })
    const res = await roomStub(c.env, id).fetch(roomRequest(id, ROOM_PATH.compact, { method: 'POST', headers }))
    return new Response(res.body, {
      status: res.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  })

  room.get('/artifacts/:id/room', async (c) => {
    const id = c.req.param('id')
    if (!ARTIFACT_ID_PATTERN.test(id)) return notFound(c)
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
      return c.json(apiError('upgrade_required', 'This address accepts WebSocket connections only.'), 426)
    }
    if (!sameOrigin(c)) return originRefused(c)
    const person = c.get('person')
    if (person.via !== 'session') return sessionRequired(c)
    const secret = c.env.ROOM_TICKET_SECRET
    if (!isUsableSecret(secret)) {
      console.warn('room connection refused: ROOM_TICKET_SECRET is missing, too short or still a placeholder')
      return unavailable(c)
    }
    const verified = await verifyRoomTicket(secret, c.req.query('ticket') ?? '', id, now())
    if (!verified.ok) {
      return c.json(
        apiError(TICKET_ERRORS[verified.reason], 'This connection ticket is not valid.', 'Request a new one.'),
        API_STATUS.unauthorized,
      )
    }
    // セッションの人 ＝ 券の人（SPEC 6.2、9.2「接続券の横取り」）。
    if (verified.claims.sub !== person.userId) {
      return c.json(
        apiError('ticket_person_mismatch', 'This connection ticket belongs to someone else.', 'Request a new one.'),
        API_STATUS.forbidden,
      )
    }

    // 部屋への要求は、新しく作る。渡すのは、握手のヘッダーと、ここで確かめた値だけ。
    const headers = new Headers()
    for (const name of HANDSHAKE_HEADERS) {
      const value = c.req.header(name)
      if (value !== undefined) headers.set(name, value)
    }
    headers.set(ROOM_HEADER.user, verified.claims.sub)
    headers.set(ROOM_HEADER.jti, verified.claims.jti)
    headers.set(ROOM_HEADER.ticketExp, String(verified.claims.exp))
    headers.set(ROOM_HEADER.kind, verified.claims.kind)
    headers.set(ROOM_HEADER.rules, verified.claims.rv === null ? '' : String(verified.claims.rv))
    headers.set(ROOM_HEADER.generation, verified.claims.g === undefined ? '' : String(verified.claims.g))
    headers.set(ROOM_HEADER.clientId, verified.claims.c === undefined ? '' : String(verified.claims.c))
    headers.set(ROOM_HEADER.batches, verified.claims.b === 1 ? '1' : '')
    headers.set(ROOM_HEADER.knowsRate, verified.claims.r === 1 ? '1' : '')
    const res = await roomStub(c.env, id).fetch(roomRequest(id, ROOM_PATH.connect, { headers }))
    // 部屋の応答は、ヘッダーを書き換えられない。安全のヘッダーを付けられるように、写しを返す。
    if (res.webSocket) return new Response(null, { status: 101, webSocket: res.webSocket })
    return new Response(res.body, res)
  })

  return room
}

export const room = createRoomRoutes()
