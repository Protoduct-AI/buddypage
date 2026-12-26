// エージェントの上げる券（TD-6。SPEC_files_v02 の 5.1・6.4・9.2 の F6）。表は `upload_tickets`（移行 0020）。
//
// `upload_file`（mcp/tools/upload-file.ts）が、申告（中身の SHA-256・大きさ・名前）と、出したエージェントと、文書に
// 結び付けて出す。エージェントは、返った `curl` で `PUT /mcp/upload` に本文を送る（mcp/upload.ts）。
//
// 決まり:
// - 券の形は `bpu_` ＋ 32 バイトのでたらめな値（CSPRNG）の base64url。D1 には SHA-256 だけを置く（元の値は置かない）。
// - 使えるのは 30 分の間に1回だけ。使う印（`used_at`）は、照合つきの1文で付ける（同時に2回使っても、1回だけが通る）。
//   印を付けてから本文を読むので、上げるのに失敗した券も使ったことになる（もう一度 `upload_file` を呼ぶ）。
// - 券を使う時に、出したエージェントの「誰か」を作り直して、権限を確かめ直す（mcp/upload.ts）。
// - 券・名前・ハッシュは記録（console）に出さない。
// - 期限の切れた行は、毎時の定期実行が消す（`sweepUploadTickets`）。

import { and, eq, gt, inArray, isNull, lte } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { actorOf } from '../db/actor'
import { sha256Hex } from '../db/hash'
import { uploadTickets } from '../db/schema'
import type { ApiKeyPerson, OAuthPerson } from '../types'
import { D1_MAX_IN } from './d1'
import { b64urlEncode } from './hmac'

/** 券の頭（API キーの `appk_` と見分ける）。 */
export const UPLOAD_TICKET_PREFIX = 'bpu_'
/** 券のでたらめな部分のバイト数。 */
export const UPLOAD_TICKET_RANDOM_BYTES = 32
/** 券の寿命（ミリ秒）。 */
export const UPLOAD_TICKET_TTL_MS = 30 * 60 * 1000
/** 券の形（頭と、43 字の base64url）。 */
export const UPLOAD_TICKET_RE = /^bpu_[A-Za-z0-9_-]{43}$/

/** 券を出したエージェント（API キーか OAuth）。 */
export type TicketAgent = ApiKeyPerson | OAuthPerson

export interface TicketClaim {
  /** 掃除した後の名前。 */
  fileName: string
  /** 中身の SHA-256（16進64字、小文字）。 */
  contentHash: string
  sizeBytes: number
}

export interface IssuedTicket {
  token: string
  expiresAt: number
}

/** 新しい券の元の値（返すのは1回だけ。D1 にはハッシュだけ）。 */
export function generateUploadTicket(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(UPLOAD_TICKET_RANDOM_BYTES))
  return UPLOAD_TICKET_PREFIX + b64urlEncode(bytes.buffer as ArrayBuffer)
}

/** 券を出して、行を足す。 */
export async function issueUploadTicket(
  db: DrizzleD1Database,
  agent: TicketAgent,
  artifactId: string,
  claim: TicketClaim,
  now: number,
): Promise<IssuedTicket> {
  const token = generateUploadTicket()
  const expiresAt = now + UPLOAD_TICKET_TTL_MS
  await db.insert(uploadTickets).values({
    tokenHash: await sha256Hex(token),
    artifactId,
    ...actorOf(agent),
    clientId: agent.via === 'oauth' ? agent.clientId : null,
    contentHash: claim.contentHash,
    sizeBytes: claim.sizeBytes,
    fileName: claim.fileName,
    expiresAt,
    usedAt: null,
    createdAt: now,
  })
  return { token, expiresAt }
}

/** 使う前に読んだ券。 */
export interface TicketRow {
  id: string
  artifactId: string
  agent: TicketAgent
  contentHash: string
  sizeBytes: number
  fileName: string
  expiresAt: number
  usedAt: number | null
}

/**
 * 使う時に「誰か」を作り直す。範囲は、書くのに要る2つだけを持ってくる（判定が、保存してある鍵・許可の範囲と重ねる
 * ので、出した時より広くはならない）。
 */
function agentOf(row: {
  actorVia: string
  actorUserId: string | null
  actorCredentialId: string | null
  clientId: string | null
}): TicketAgent | null {
  if (row.actorUserId === null || row.actorCredentialId === null) return null
  if (row.actorVia === 'api_key') {
    return {
      via: 'api_key',
      userId: row.actorUserId,
      credentialId: row.actorCredentialId,
      scopes: ['artifacts:read', 'artifacts:write'],
    }
  }
  if (row.actorVia === 'oauth' && row.clientId !== null) {
    return {
      via: 'oauth',
      userId: row.actorUserId,
      credentialId: row.actorCredentialId,
      clientId: row.clientId,
      scopes: ['artifacts:read', 'artifacts:write'],
    }
  }
  return null
}

/** 券の元の値から行を読む（無い・形が違うは null）。まだ印は付けない。 */
export async function findUploadTicket(db: DrizzleD1Database, token: string): Promise<TicketRow | null> {
  if (!UPLOAD_TICKET_RE.test(token)) return null
  const [row] = await db
    .select()
    .from(uploadTickets)
    .where(eq(uploadTickets.tokenHash, await sha256Hex(token)))
    .limit(1)
  if (!row) return null
  const agent = agentOf(row)
  if (!agent) return null
  return {
    id: row.id,
    artifactId: row.artifactId,
    agent,
    contentHash: row.contentHash,
    sizeBytes: row.sizeBytes,
    fileName: row.fileName,
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
  }
}

/**
 * 券に「使った」の印を付ける（照合つきの1文: まだ使っておらず、期限の前のときだけ）。付けられたら true。
 * 同時に2回使われても、true になるのは1回だけ。
 */
export async function claimUploadTicket(db: DrizzleD1Database, id: string, now: number): Promise<boolean> {
  const done = await db
    .update(uploadTickets)
    .set({ usedAt: now })
    .where(and(eq(uploadTickets.id, id), isNull(uploadTickets.usedAt), gt(uploadTickets.expiresAt, now)))
    .returning({ id: uploadTickets.id })
  return done.length === 1
}

/** 片づけの1回（1文）で消す行の数。 */
export const UPLOAD_TICKET_SWEEP_BATCH = D1_MAX_IN
/** 片づけの1回の実行で流す、いちばん多い文の数（D1 を呼ぶのは多くてもこの回数。残りは次の回）。 */
export const UPLOAD_TICKET_SWEEP_ROUNDS = 50

/**
 * 片づけの1文: 期限の切れた行を、`UPLOAD_TICKET_SWEEP_BATCH` 行まで消す
 * （`DELETE … WHERE id IN (SELECT id … WHERE expires_at <= ? LIMIT ?)`。ID の一覧を束ねないので、束ねる値は2つだけ）。
 */
export function uploadTicketSweepStatement(db: DrizzleD1Database, now: number) {
  const expired = db
    .select({ id: uploadTickets.id })
    .from(uploadTickets)
    .where(lte(uploadTickets.expiresAt, now))
    .limit(UPLOAD_TICKET_SWEEP_BATCH)
  return db.delete(uploadTickets).where(inArray(uploadTickets.id, expired)).returning({ id: uploadTickets.id })
}

/**
 * 期限の切れた券を消す（毎時の定期実行）。少しずつ（1文で `UPLOAD_TICKET_SWEEP_BATCH` 行まで、
 * `UPLOAD_TICKET_SWEEP_ROUNDS` 文まで）消す（1つの文で表の全部を消さない）。消した数を返す。
 * 1文で消えた数が `UPLOAD_TICKET_SWEEP_BATCH` より少なければ、残りは無いので止める。
 */
export async function sweepUploadTickets(db: DrizzleD1Database, now: number): Promise<number> {
  let removed = 0
  for (let round = 0; round < UPLOAD_TICKET_SWEEP_ROUNDS; round++) {
    const done = await uploadTicketSweepStatement(db, now)
    removed += done.length
    if (done.length < UPLOAD_TICKET_SWEEP_BATCH) break
  }
  return removed
}
