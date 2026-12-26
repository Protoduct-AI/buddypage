// コメント（T1-7b。SPEC 4.1、5.2、6.3、9.1）。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/artifacts/:id/threads                              一覧（スレッドと、その中のコメント・反応）
//   POST   /api/artifacts/:id/threads                              スレッドを作る（最初のコメントつき）
//   POST   /api/threads/:threadId/replies                          返信
//   PATCH  /api/threads/:threadId                                  解決にする・開き直す
//   PATCH  /api/threads/:threadId/comments/:commentId              直す（書いた本人だけ）
//   DELETE /api/threads/:threadId/comments/:commentId              消す（書いた本人と、持ち主（人だけ）。T2a-8）
//   POST   /api/threads/:threadId/send-to-agent                    エージェントに送る（人だけ。T2a-9）
//   DELETE /api/threads/:threadId/send-to-agent                    送ったのを取りやめる（送った本人と、持ち主。人だけ）
//   PUT・DELETE /api/threads/:threadId/comments/:commentId/reactions  絵文字の反応を付ける・外す
//
// 元にしたもの: Glance の packages/api/src/routes/comments.ts（MIT。NOTICE の 1.1）。権限の材料と中身の読みを
// 1回の batch にまとめる形、消し方の3通り、反応の付け外しを引き継いだ。持ってこなかったもの: 音声のコメント、
// 指名（メンション）と通知、Slack、コメント用の WebSocket（代わりに、出来事の連番。routes/events.ts）。
//
// その場の配信（T2a-8。SPEC v05 6章）: 書けたら、文書・ボードの部屋に「コメントが変わった」の合図を1回送る
// （`COMMENT_PUSH.nudge`。中身は送らない）。部屋は、受け取る人ごとにコメントを読む権限を聞き直してから、読める
// 接続にだけ合図を配る（room.ts の `comments-changed`）。画面は合図を受けて、この一覧の経路で読み直す（権限は、
// ここでも確かめる）。合図は答えを待たずに送る（届かなくても、書いたことは取り消さない）。
//
// 決まり:
// - ログインは app.ts が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - 権限は、authz の判定だけで決める。見る＝`comment.read`、返信・解決＝`comment.answer`（T2b-2。`comment.write` と同じ
//   決まりで、範囲は `artifacts:write` か `comments:reply`）、書く・開き直す・直す・消す・反応＝`comment.write`
//   （どちらも、コメントの役割から。**閲覧の人は、見られず、書けない。** 公開リンクの人は「誰か」を持たないので、
//   ここまで来ない）。
// - **スレッドの ID だけの道**（`/threads/:threadId…`）は、コメントを見られない人には、無いスレッドと同じ答え（404）
//   を返す。スレッドがあるかどうかを、見られない人に教えない。
// - 位置（anchor）は、文書では中身を見ない。大きさだけを確かめて、そのまま持つ。**ボードでは形を確かめる**（T3b-1。要素の
//   ID か、キャンバスの点。要素は、作る時にそのボードに今あるものだけ。`boardPosition`）。v06 R9 の断りは T3b-1 で外した。
// - **このファイルは、本文（部屋、版、artifacts の行）に触らない。** コメントの役割の人が何を書いても、本文は変わらない。
// - 書いた人は、「だれがしたか」の4列（db/actor.ts）で残す。
// - エージェント（API キー・OAuth）が返信・解決できるのは、人が「エージェントに送る」をしたスレッドだけ（SPEC 7.2）。
// - **送られたスレッドでエージェントが答えるときの権限は、3つの重なる所だけ**（T2a-9。SPEC v04 7.4）: (1) 送った人
//   （頼んだ人）の今の権限、(2) 鍵・許可の範囲、(3) 鍵・許可を出した人の今の権限。(2)(3) は authz の判定（エージェント
//   の「誰か」）、(1) は送った人を人として判定する。門で確かめ、書く文の条件にも入れる（確かめた後に送った人の共有が
//   取り消された・送った人が替わった・取りやめた、なら何も書かない）。
// - エージェントは、ほかの人のコメントを消せない（持ち主の鍵・許可でも。`comment.moderate` は人だけ。T2a-8）。

import { type BoardCommentAnchor, parseBoardAnchor } from '@app/board'
import { API_STATUS, type ApiErrorBody, apiError } from '@app/shared'
import { type SQL, and, eq, isNull, sql } from 'drizzle-orm'
import type { BatchItem, BatchResponse } from 'drizzle-orm/batch'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import {
  type AccessDecision,
  type AccessFacts,
  type Principal,
  collectFacts,
  decideAccount,
  decideArtifact,
  denyResponse,
  visibleArtifacts,
} from '../authz'
import { actorOf } from '../db/actor'
import {
  type AuthorName,
  DB_NOW_MS,
  type ReactionRow,
  addComment,
  assembleThreadViews,
  authorNameStmt,
  commentByIdStmt,
  commentsWithAuthorsStmt,
  createThread,
  editComment,
  latestEventSeqStmt,
  reactionsByComment,
  reactionsByCommentStmt,
  reactionsStmt,
  removeComment,
  reopenThread,
  resolveThread,
  threadByIdStmt,
  threadsWithUsersStmt,
} from '../db/comments'
import { type Comment, type CommentThread, artifacts, commentReactions, comments as commentsTable } from '../db/schema'
import { setSentToAgent } from '../db/comments'
import { replyNoticeStatements } from '../db/notifications'
import {
  commentMentions,
  notifyMentions,
  stripCommentMentionNames,
  unknownMentions,
  viewersAmong,
} from '../db/mentions'
import { batchAll } from '../lib/d1'
import { idempotent } from '../lib/idempotency'
import { UNKNOWN_FIELDS_STATUS, unknownFieldsBody, unknownTopFields } from '../lib/unknown-fields'
import { writeLimit } from '../lib/write-limit'
import { readRoom } from '../doc/read/room'
import { nudgeComments } from '../room/notify'
import type { AppEnv, Person } from '../types'

// --- 上限 -----------------------------------------------------------------------------------------

/** コメントの本文（文字）。 */
export const MAX_COMMENT_BODY = 10_000
/** 付けたときの文の写し（文字）。 */
export const MAX_QUOTE = 8_000
/** 位置の JSON（文字にしたときの長さ）。中身は見ないので、大きさだけを限る。 */
export const MAX_ANCHOR_CHARS = 8_192
/** 要求の本文の全体（バイト）。上の3つと、少しの余りが入る大きさ。 */
export const MAX_REQUEST_BYTES = 64 * 1024
/** 絵文字は、いくつかの符号の組でできている（家族の絵文字は 11 単位）ので、UTF-16 の単位で、ゆるめに限る。 */
export const MAX_EMOJI_LENGTH = 32
/** 1人が、1つのコメントに付けられる絵文字の種類。 */
export const MAX_REACTIONS_PER_COMMENT = 20
/** タブとブロックの ID に使える文字（SPEC 7.2。エージェントが読む文章に、そのまま出るため）。 */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

// --- 答えの部品 -----------------------------------------------------------------------------------

/** 「無い」。authz の `denyResponse` が返す 404 と、同じ本文（テストが、同じであることを見張る）。 */
const notFoundBody = (): ApiErrorBody => apiError('not_found', 'There is nothing at this address.')
const notFound = (c: Context<AppEnv>) => c.json(notFoundBody(), API_STATUS.notFound)

/** 文書・ボードの種類を読む文（T3a-4。T3b-1: ボードなら、位置の形を確かめる）。 */
const kindStmt = (db: AppEnv['Variables']['db'], artifactId: string) =>
  db.select({ kind: artifacts.kind }).from(artifacts).where(eq(artifacts.id, artifactId)).limit(1)

/**
 * ボードのスレッドの位置（T3b-1。SPEC v08 4章 T3b-1、X17）。位置は、要素の ID か、キャンバスの点（`@app/board` の
 * `parseBoardAnchor` の形）か、無し（ボード全体）。タブとブロックは無い。**要素の ID は、そのボードに今ある要素だけ**
 * （作る時に部屋を読んで確かめる。別のボードの要素・無い要素は断る）。読んだ後に消されたら、そのスレッドは「位置の無い
 * コメント」として出る（読む側で決める。ここでは書き直さない）。通れば、保存する形の位置（整えた写し）。
 */
async function boardPosition(
  c: Context<AppEnv>,
  artifactId: string,
  fields: ThreadFields,
): Promise<{ anchor: BoardCommentAnchor | null } | Response> {
  if (fields.tabId !== null || fields.blockId !== null) {
    return unprocessable(
      c,
      'invalid_position',
      'A board has no tabs or blocks. Nothing was written.',
      'Leave tabId and blockId out. Send anchor { "board": 1, "element": "<id>" } or { "board": 1, "point": { "x": 0, "y": 0 } }.',
    )
  }
  if (fields.anchor === null) return { anchor: null }
  const anchor = parseBoardAnchor(fields.anchor)
  if (!anchor) {
    return unprocessable(
      c,
      'invalid_position',
      'On a board, anchor must be { "board": 1, "element": "<element id>" } or { "board": 1, "point": { "x": <number>, "y": <number> } }. Nothing was written.',
      'Use an element id from board_read, or a point on the canvas, or leave anchor out to comment on the whole board.',
    )
  }
  if ('point' in anchor) return { anchor }
  const read = await readRoom(c.env, artifactId, { userId: c.get('person').userId, kind: 'board' })
  if (!read.ok) {
    if (read.status === API_STATUS.notFound) return notFound(c)
    return c.json(
      apiError(
        'room_unavailable',
        'The board could not be opened right now. Nothing was written.',
        'Try again in a moment.',
      ),
      API_STATUS.unavailable,
    )
  }
  const elements = (read as unknown as { elements?: { id?: unknown }[] }).elements
  const exists = Array.isArray(elements) && elements.some((e) => e?.id === anchor.element)
  if (!exists) {
    return unprocessable(
      c,
      'element_not_found',
      'This board has no element with that id. Nothing was written.',
      'Read the board again (board_read) and use an element id from it, or comment on a point instead.',
    )
  }
  return { anchor }
}

const unprocessable = (c: Context<AppEnv>, error: string, message: string, fix: string) =>
  c.json(apiError(error, message, fix), API_STATUS.unprocessable)

const forbidden = (c: Context<AppEnv>, error: string, message: string, fix: string) =>
  c.json(apiError(error, message, fix), API_STATUS.forbidden)

function refuse(c: Context<AppEnv>, decision: Exclude<AccessDecision, { ok: true }>) {
  if (decision.outcome === 'deny' && decision.reason === 'role_insufficient') return notFound(c)
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

// --- その場の配信の合図 ---------------------------------------------------------------------------

/** 合図の送り先（テストが差し替える）。 */
export const COMMENT_PUSH: { nudge: (env: AppEnv['Bindings'], artifactId: string) => Promise<boolean> } = {
  nudge: (env, artifactId) => nudgeComments(env, artifactId),
}

/** 書けた後に、部屋へ合図を送る。答えは待たない（Workers では waitUntil で、要求の後も送り切る）。 */
function signalComments(c: Context<AppEnv>, artifactId: string): void {
  const task = COMMENT_PUSH.nudge(c.env, artifactId).catch(() => false)
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    // 実行の文脈が無い（テスト）。送るのは上で始めてある。
  }
}

// --- 頻度の制限 -----------------------------------------------------------------------------------

/**
 * 書き換えの入口: 答えを覚えさせない印と、頻度の制限（fix 8: T1-5a の `lib/write-limit.ts` を使う。束ねが無い・
 * 確かめられないときは 503、多すぎれば 429。数えるのは利用者ごと。ほかの書き換えと同じ鍵の名前）。
 */
const noStore = createMiddleware<AppEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  await next()
})

// --- 受け取った値の確かめ --------------------------------------------------------------------------

/**
 * 制御文字を取り除く（改行とタブは残す）。コメントは、CLI やエージェントの読む文章にも出るので、
 * 端末の制御の並びや、見えない文字（方向を変える文字など。SPEC 7.2）を、入口で落とす。
 */
function stripControlChars(s: string): string {
  return (
    s
      // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を探すのが目的
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
      // 方向を変える文字、幅の無い文字。
      .replace(/[​-‏‪-‮⁠-⁩﻿]/g, '')
  )
}

/** 本文: 文字で、制御文字を除いて、前後の空白を詰めて、1〜上限の長さ。だめなら null。 */
function cleanBody(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const body = stripControlChars(v).trim()
  if (!body || body.length > MAX_COMMENT_BODY) return null
  return body
}

function cleanEmoji(v: unknown): string | null {
  if (typeof v !== 'string') return null
  // 幅の無いつなぎ（U+200D）は、絵文字の一部なので残す。ここでは、制御文字だけを除く。
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を探すのが目的
  const emoji = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  if (!emoji || emoji.length > MAX_EMOJI_LENGTH) return null
  return emoji
}

const INVALID_BODY = [
  'invalid_body',
  `A comment needs 1 to ${MAX_COMMENT_BODY} characters of text.`,
  'Send { "body": "…" } with some text, within the limit.',
] as const

/**
 * コメントの本文の中のメンション（T2b-7）。その文書のコメントを今見られない人の ID があれば、断る答え（何も書く前）。
 * 通れば、名前を空にした、保存する形の本文（名前は表に残さない。読むときに入れる）。`keep` は、直す前の本文に
 * もうあった人（共有を外された人のチップを、直しで消さずに残せる）。エージェントも同じ（頼んだ人の範囲は、その文書の
 * コメントを見られる人。頼んだ人がそこにコメントできることは、門で確かめてある）。
 */
async function mentionGate(
  c: Context<AppEnv>,
  artifactId: string,
  body: string,
  keep: readonly string[] = [],
): Promise<{ body: string; people: string[] } | Response> {
  const people = commentMentions(body)
  if (people.length === 0) return { body, people }
  const bad = await unknownMentions(c.get('db'), { artifactId, people, place: 'comment', now: Date.now(), keep })
  if (bad.length > 0) {
    return unprocessable(
      c,
      'mention_not_allowed',
      'You can only mention people who can see the comments on this document. Nothing was written.',
      'Mention only people from the suggestions (or find_people). Mentioning someone does not share the document with them.',
    )
  }
  const keepSet = new Set(keep)
  return { body: stripCommentMentionNames(body), people: people.filter((p) => !keepSet.has(p)) }
}

/** メンションの知らせ（書いた後）。失敗しても、書いたことは取り消さない（記録だけ）。 */
async function noticeMentions(
  c: Context<AppEnv>,
  input: {
    artifactId: string
    people: string[]
    actor: ReturnType<typeof actorOf>
    threadId: string
    commentId: string
  },
): Promise<void> {
  if (input.people.length === 0) return
  try {
    await notifyMentions(c.get('db'), { ...input, place: 'comment', now: Date.now() })
  } catch (err) {
    console.warn('mention notice failed', String(err).slice(0, 120))
  }
}

/** 知らない項目があれば断る（TC-5。何も書く前）。無ければ null。 */
function refuseUnknown(c: Context<AppEnv>, raw: Record<string, unknown>, allowed: readonly string[]): Response | null {
  const unknown = unknownTopFields(raw, allowed)
  return unknown ? c.json(unknownFieldsBody(unknown, 'route'), UNKNOWN_FIELDS_STATUS) : null
}

/** 要求の本文を JSON のオブジェクトとして読む。大きすぎれば 413、形が違えば 422。 */
async function readJsonObject(c: Context<AppEnv>): Promise<Record<string, unknown> | Response> {
  const tooLarge = () =>
    c.json(
      apiError('too_large', 'The request is too large.', `Keep it under ${MAX_REQUEST_BYTES} bytes.`),
      API_STATUS.tooLarge,
    )
  const declared = Number(c.req.header('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return tooLarge()
  const reader = c.req.raw.body?.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  if (reader) {
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > MAX_REQUEST_BYTES) {
          await reader.cancel()
          return tooLarge()
        }
        text += decoder.decode(chunk.value, { stream: true })
      }
      text += decoder.decode()
    } finally {
      reader.releaseLock()
    }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    value = null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return unprocessable(c, 'invalid_json', 'The request body is not a JSON object.', 'Send a JSON object.')
  }
  return value as Record<string, unknown>
}

type ThreadFields = { anchor: unknown; tabId: string | null; blockId: string | null; quote: string | null }

/**
 * スレッドの位置の項目。**anchor の中身は見ない**（JSON の値。大きさだけを限る）。
 * タブとブロックの ID は、使える文字を限る。文の写しは、制御文字を除いて、長さを限る。
 */
function parseThreadFields(
  raw: Record<string, unknown>,
): ThreadFields | { error: string; message: string; fix: string } {
  const id = (name: 'tabId' | 'blockId') => {
    const v = raw[name]
    if (v === undefined || v === null) return { ok: true as const, value: null }
    return typeof v === 'string' && ID_RE.test(v) ? { ok: true as const, value: v } : { ok: false as const }
  }
  const tabId = id('tabId')
  const blockId = id('blockId')
  if (!tabId.ok || !blockId.ok) {
    return {
      error: 'invalid_position',
      message: 'tabId and blockId must be 1 to 64 letters, digits, "_" or "-".',
      fix: 'Send the ids exactly as the document gives them, or leave them out.',
    }
  }
  let quote: string | null = null
  if (raw.quote !== undefined && raw.quote !== null) {
    if (typeof raw.quote !== 'string') {
      return { error: 'invalid_quote', message: 'quote must be text.', fix: 'Send the quoted text, or leave it out.' }
    }
    quote = stripControlChars(raw.quote)
    if (quote.length > MAX_QUOTE) {
      return {
        error: 'invalid_quote',
        message: `quote must be at most ${MAX_QUOTE} characters.`,
        fix: 'Send a shorter quote.',
      }
    }
    if (quote === '') quote = null
  }
  const anchor = raw.anchor ?? null
  if (anchor !== null) {
    if (JSON.stringify(anchor).length > MAX_ANCHOR_CHARS) {
      return {
        error: 'invalid_position',
        message: `anchor must be at most ${MAX_ANCHOR_CHARS} characters as JSON.`,
        fix: 'Send a smaller anchor.',
      }
    }
  }
  return { anchor, tabId: tabId.value, blockId: blockId.value, quote }
}

// --- 権限の門 -------------------------------------------------------------------------------------

type Stmts = readonly BatchItem<'sqlite'>[]

/**
 * 文書・ボードの ID が道にある入口の門。権限の材料と、自分の文（`extras`）を、**1回の batch** で読む。
 * `extras` の中身は、`decision.ok` を確かめるまで、外に出さない。
 */
async function gateArtifact<T extends Stmts>(
  c: Context<AppEnv>,
  artifactId: string,
  action: 'comment.read' | 'comment.write' | 'comment.answer' | 'comment.moderate' | 'comment.send_to_agent',
  ...extras: [...T]
): Promise<{ decision: AccessDecision; facts: AccessFacts; extras: BatchResponse<T>; now: number }> {
  const person = c.get('person')
  const now = Date.now()
  const collected = await collectFacts(c.get('db'), { principals: [person], artifactIds: [artifactId] }, ...extras)
  return {
    decision: decideArtifact(collected.facts, person, artifactId, action, now),
    facts: collected.facts,
    extras: collected.extras,
    now,
  }
}

/** スレッドが無かったとき。鍵・許可が死んでいる人には 401（どの道でも同じ）、ほかは「無い」。 */
async function missingThread(c: Context<AppEnv>): Promise<Response> {
  const person = c.get('person')
  const { facts } = await collectFacts(c.get('db'), { principals: [person] })
  const who = decideAccount(facts, person, 'account.read', Date.now())
  if (!who.ok && who.outcome === 'deny' && who.status === API_STATUS.unauthorized) return refuse(c, who)
  return notFound(c)
}

/**
 * スレッドの ID だけの入口の門。スレッドから文書・ボードを引いて、その権限を確かめる。
 * **コメントを見られない人には、無いスレッドと同じ答え**（スレッドがあることを教えない）。
 * 見られるが、この操作はできない人（範囲の足りない鍵など）には、理由つきの 403。
 */
async function gateThread<T extends Stmts>(
  c: Context<AppEnv>,
  thread: CommentThread | undefined,
  ...extras: [...T]
): Promise<{ thread: CommentThread; extras: BatchResponse<T>; facts: AccessFacts; now: number } | Response> {
  return gateThreadFor(c, thread, 'comment.write', ...extras)
}

async function gateThreadFor<T extends Stmts>(
  c: Context<AppEnv>,
  thread: CommentThread | undefined,
  action: 'comment.write' | 'comment.answer' | 'comment.send_to_agent',
  ...extras: [...T]
): Promise<{ thread: CommentThread; extras: BatchResponse<T>; facts: AccessFacts; now: number } | Response> {
  if (!thread) return missingThread(c)
  const person = c.get('person')
  const gate = await gateArtifact(c, thread.artifactId, action, ...extras)
  if (gate.decision.ok) return { thread, extras: gate.extras, facts: gate.facts, now: gate.now }
  const decision = gate.decision
  if (decision.outcome === 'deny' && decision.status === API_STATUS.unauthorized) return refuse(c, decision)
  const canRead = decideArtifact(gate.facts, person, thread.artifactId, 'comment.read', gate.now)
  return canRead.ok ? refuse(c, decision) : notFound(c)
}

/** スレッドとコメントの ID の入口の門。コメントがそのスレッドのものでなければ「無い」。消したコメントも「無い」。 */
async function gateComment<T extends Stmts>(
  c: Context<AppEnv>,
  ...extras: [...T]
): Promise<{ thread: CommentThread; comment: Comment; extras: BatchResponse<T> } | Response> {
  const db = c.get('db')
  const threadId = c.req.param('threadId') ?? ''
  const commentId = c.req.param('commentId') ?? ''
  const [threadRows, commentRows] = await batchAll(db, [
    threadByIdStmt(db, threadId),
    commentByIdStmt(db, commentId),
  ] as const)
  const gate = await gateThread(c, threadRows[0], ...extras)
  if (gate instanceof Response) return gate
  const comment = commentRows[0]
  if (!comment || comment.threadId !== gate.thread.id) return notFound(c)
  // 消したコメントは、もう無い（直す・もう1度消す・反応する、のどれも「無い」）。
  if (comment.deletedAt !== null) return notFound(c)
  return { thread: gate.thread, comment, extras: gate.extras }
}

/** 名前を読む文の結果（1行か、0行）を、名前の形にする。 */
const nameOf = (rows: { authorName: string | null; authorEmail: string | null }[]): AuthorName => ({
  name: rows[0]?.authorName ?? null,
  email: rows[0]?.authorEmail ?? null,
})

/**
 * エージェント（API キー・OAuth）が返信・解決できるのは、人が「エージェントに送る」をしたスレッドだけ（SPEC 7.2）。
 * 送る操作は段2a で作る。それまで、エージェントは、スレッドを作ることと、自分のコメントを直す・消すことだけができる。
 */
function agentMayAnswer(person: Person, thread: CommentThread): boolean {
  return person.via === 'session' || thread.sentToAgentAt !== null
}

const agentNotInvited = (c: Context<AppEnv>) =>
  forbidden(
    c,
    'thread_not_sent_to_agent',
    'An agent can answer only a thread that a person sent to it.',
    'Ask a person to send this thread to the agent.',
  )

/**
 * 直すことができるのは、書いた本人だけ（持ち主も、管理者も、ほかの人のコメントは直せない）。消すのは、本人と、
 * 持ち主（人だけ。T2a-8。下の DELETE の経路）。
 * - 人（セッション）は、自分の名前で書かれたものを直せる・消せる（自分の鍵・許可でエージェントが書いたものを含む）。
 * - エージェントは、**同じ鍵・同じ許可で書いたものだけ**。人が自分で書いたものや、別の鍵で書いたものには触れない。
 */
function isOwnComment(person: Person, comment: Comment): boolean {
  if (comment.actorUserId !== person.userId) return false
  if (person.via === 'session') return true
  return comment.actorVia === person.via && comment.actorCredentialId === person.credentialId
}

const notAuthor = (c: Context<AppEnv>) =>
  forbidden(
    c,
    'not_author',
    'Only the person who wrote a comment can change it; only they or the owner can delete it.',
    'Ask the author or the owner.',
  )

/**
 * 書く時点の権限（fix 7）: 書く文に入れる「この人が、今もこの文書・ボードにコメントを書ける」条件。
 * 門（authz の判定）と同じ決まり（`visibleArtifacts` の `comment.write`）を、文書・ボードの行に掛ける。
 */
const writeAllowed = (person: Principal, now = Date.now()) => visibleArtifacts(person, now, 'comment.write').where

/**
 * 返信・解決は `comment.answer`（T2b-2。範囲は `artifacts:write` か `comments:reply`）、開き直すは `comment.write`。
 * 人（セッション）には、どちらも同じ（範囲を持たない）。
 */
type AnswerAction = 'comment.answer' | 'comment.write'

/**
 * エージェントの返信・解決の、書く時点の条件（fix 56）: `writeAllowed` に「このスレッドが、今もエージェントに
 * 送られている」を足す。門の `agentMayAnswer` で確かめてから書くまでの間に、送るのを取りやめても、何も書かない。
 * 人（セッション）には足さない（`agentMayAnswer` と同じ決まり）。
 */
function answerAllowed(person: Person, thread: CommentThread, action: AnswerAction = 'comment.answer'): SQL {
  const allowed = visibleArtifacts(person, Date.now(), action).where
  if (person.via === 'session') return allowed
  const requester = requesterOf(thread)
  // 送った人が分からない（送っていない）スレッドには、エージェントは書けない（門でも断っている）。
  if (requester === null) return sql`0`
  return and(
    allowed,
    // 門で確かめた時と同じ人が、今も送っている（取りやめた・別の人が送り直した、なら書かない）。
    sql`EXISTS (SELECT 1 FROM "comment_threads" sent WHERE sent."id" = ${thread.id} AND sent."sent_to_agent_at" IS NOT NULL AND sent."sent_to_agent_by" = ${requester.userId})`,
    // 送った人が、今もコメントを書ける（SPEC v04 7.4 の (1)。T2a-9）。
    writeAllowed(requester),
  ) as SQL
}

/** 「エージェントに送る」をした人（頼んだ人）を、人として（T2a-9）。送っていなければ null。 */
export function requesterOf(thread: Pick<CommentThread, 'sentToAgentAt' | 'sentToAgentBy'>): Principal | null {
  if (thread.sentToAgentAt === null || thread.sentToAgentBy === null) return null
  return { via: 'session', userId: thread.sentToAgentBy }
}

/** 送った人が、もうコメントを書けない（T2a-9。SPEC v04 7.4 の (1)）。 */
const requesterCannotComment = (c: Context<AppEnv>) =>
  forbidden(
    c,
    'requester_cannot_comment',
    'The person who sent this thread to agents can no longer comment on this item, so an agent cannot answer for them.',
    'Ask a person who can comment here to send the thread again.',
  )

/** エージェントの返信の上限（SPEC v04 7.2「自動の返信は1時間に60件まで」。鍵・許可ごと）。 */
export const AGENT_REPLIES_PER_HOUR = 60
const HOUR_MS = 60 * 60 * 1000

const agentReplyLimit = (c: Context<AppEnv>) =>
  c.json(
    apiError(
      'agent_reply_limit',
      `An agent can write up to ${AGENT_REPLIES_PER_HOUR} comments an hour.`,
      'Wait, then try again. Write fewer, longer replies.',
    ),
    API_STATUS.tooMany,
    { 'Retry-After': '600' },
  )

/**
 * エージェントが送られたスレッドに答える前の確かめ（T2a-9）: 送ってある、送った人が今もコメントを書ける、1時間の
 * 上限の内。人（セッション）は、どれも見ない。通すなら null。
 */
async function agentAnswerProblem(
  c: Context<AppEnv>,
  gate: { thread: CommentThread; facts: AccessFacts; now: number },
): Promise<Response | null> {
  const person = c.get('person')
  if (person.via === 'session') return null
  if (!agentMayAnswer(person, gate.thread)) return agentNotInvited(c)
  const requester = requesterOf(gate.thread) as Principal
  const db = c.get('db')
  const [{ facts }, counted] = await Promise.all([
    collectFacts(db, { principals: [requester], artifactIds: [gate.thread.artifactId] }),
    db
      .select({ n: sql<number>`COUNT(*)`.as('n') })
      .from(commentsTable)
      .where(
        and(
          eq(commentsTable.actorUserId, person.userId),
          eq(commentsTable.actorCredentialId, person.credentialId),
          sql`${commentsTable.createdAt} > ${gate.now - HOUR_MS}`,
        ),
      ),
  ])
  if (!decideArtifact(facts, requester, gate.thread.artifactId, 'comment.write', gate.now).ok) {
    return requesterCannotComment(c)
  }
  if ((counted[0]?.n ?? 0) >= AGENT_REPLIES_PER_HOUR) return agentReplyLimit(c)
  return null
}

/** エージェントの返信・解決が、書く時点で断られた。送るのを取りやめていたら、その理由（403）で答える。 */
async function refusedAtAnswer(
  c: Context<AppEnv>,
  thread: CommentThread,
  action: AnswerAction = 'comment.answer',
): Promise<Response> {
  const db = c.get('db')
  if (c.get('person').via !== 'session') {
    const [now] = await threadByIdStmt(db, thread.id)
    if (now && !agentMayAnswer(c.get('person'), now)) return agentNotInvited(c)
    // 送った人が替わった・送った人がコメントを書けなくなった（T2a-9）。
    if (now && now.sentToAgentBy !== thread.sentToAgentBy) return agentNotInvited(c)
    const requester = requesterOf(thread)
    if (now && requester) {
      const { facts } = await collectFacts(db, { principals: [requester], artifactIds: [thread.artifactId] })
      if (!decideArtifact(facts, requester, thread.artifactId, 'comment.write', Date.now()).ok) {
        return requesterCannotComment(c)
      }
    }
  }
  return refusedAtWrite(c, thread.artifactId, action)
}

/** 書く時点で断られた（確かめた後に、権限が無くなった・対象が消えた）。理由を読み直して答える。 */
async function refusedAtWrite(
  c: Context<AppEnv>,
  artifactId: string,
  action: AnswerAction = 'comment.write',
): Promise<Response> {
  const again = await gateArtifact(c, artifactId, action)
  if (again.decision.ok) return notFound(c)
  const canRead = decideArtifact(again.facts, c.get('person'), artifactId, 'comment.read', again.now)
  const decision = again.decision
  if (decision.outcome === 'deny' && decision.status === API_STATUS.unauthorized) return refuse(c, decision)
  return canRead.ok ? refuse(c, decision) : notFound(c)
}

// --- 経路 -----------------------------------------------------------------------------------------

export const comments = new Hono<AppEnv>()

// 一覧。権限の材料・スレッド・コメント・反応・いちばん新しい出来事の番号を、1回の batch で読む。
comments.get('/artifacts/:id/threads', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  const db = c.get('db')
  const person = c.get('person')
  const artifactId = c.req.param('id')
  const gate = await gateArtifact(
    c,
    artifactId,
    'comment.read',
    threadsWithUsersStmt(db, artifactId),
    commentsWithAuthorsStmt(db, artifactId, person.userId),
    reactionsStmt(db, artifactId),
    latestEventSeqStmt(db, artifactId),
  )
  if (!gate.decision.ok) return refuse(c, gate.decision)
  const [threadRows, commentRows, reactionRows, seqRows] = gate.extras
  // 出来事を読めない人（コメントの役割）には、番号も渡さない。
  const mayReadEvents = decideArtifact(gate.facts, person, artifactId, 'events.read', gate.now).ok
  const threads = assembleThreadViews(threadRows, commentRows, reactionRows, person.userId)
  // メンションの名前（T2b-7）: 本文には ID だけ。今コメントを見られる人の名前だけを返す（ほかは答えに入らない）。
  const mentioned = [...new Set(threads.flatMap((t) => t.comments.flatMap((cm) => commentMentions(cm.body ?? ''))))]
  const viewers = await viewersAmong(db, artifactId, mentioned, 'comment', gate.now)
  return c.json({
    threads,
    eventSeq: mayReadEvents ? (seqRows[0]?.eventSeq ?? 0) : null,
    people: [...viewers].map(([id, name]) => ({ id, name })),
  })
})

// スレッドを作る（最初のコメントつき）。
// 頻度の制限 → 冪等キー（fix 8。`Idempotency-Key` があれば、同じキーの2回目は1回目の答え）→ 権限 → 検め → 書く。
comments.post('/artifacts/:id/threads', noStore, writeLimit, async (c) => {
  const artifactId = c.req.param('id')
  // 本文は先に読む（冪等キーの入力に使う）。形が悪くても、答えるのは権限を確かめた後。
  const raw = await readJsonObject(c)
  return idempotent(
    c,
    { operation: `POST /api/artifacts/${artifactId}/threads`, payload: raw instanceof Response ? null : raw },
    async (idem) => {
      const db = c.get('db')
      const person = c.get('person')
      const gate = await gateArtifact(
        c,
        artifactId,
        'comment.write',
        authorNameStmt(db, person.userId),
        kindStmt(db, artifactId),
      )
      if (!gate.decision.ok) return refuse(c, gate.decision)
      const onBoard = gate.extras[1][0]?.kind === 'board'

      if (raw instanceof Response) return raw
      const extra = refuseUnknown(c, raw, ['body', 'anchor', 'tabId', 'blockId', 'quote'])
      if (extra) return extra
      const cleaned = cleanBody(raw.body)
      if (!cleaned) return unprocessable(c, ...INVALID_BODY)
      const parsed = parseThreadFields(raw)
      if ('error' in parsed) return unprocessable(c, parsed.error, parsed.message, parsed.fix)
      let fields = parsed
      if (onBoard) {
        const place = await boardPosition(c, artifactId, parsed)
        if (place instanceof Response) return place
        fields = { ...parsed, anchor: place.anchor }
      }
      const mention = await mentionGate(c, artifactId, cleaned)
      if (mention instanceof Response) return mention
      const body = mention.body

      const answer = (out: { threadId: string; openingCommentId: string; view: unknown }) => ({
        threadId: out.threadId,
        openingCommentId: out.openingCommentId,
        thread: out.view,
      })
      const out = await createThread(
        db,
        {
          artifactId,
          actor: actorOf(person),
          author: nameOf(gate.extras[0]),
          body,
          ...fields,
          allowed: writeAllowed(person),
        },
        {
          before: idem.guard(),
          after: (written, result) => idem.commit(201, answer(result), { artifactId, action: 'comment.read' }, written),
        },
      )
      if (!out) return refusedAtWrite(c, artifactId)
      signalComments(c, artifactId)
      await noticeMentions(c, {
        artifactId,
        people: mention.people,
        actor: actorOf(person),
        threadId: out.threadId,
        commentId: out.openingCommentId,
      })
      return c.json(answer(out), 201)
    },
  )
})

// 返信。
comments.post('/threads/:threadId/replies', noStore, writeLimit, async (c) => {
  const threadId = c.req.param('threadId')
  const raw = await readJsonObject(c)
  return idempotent(
    c,
    { operation: `POST /api/threads/${threadId}/replies`, payload: raw instanceof Response ? null : raw },
    async (idem) => {
      const db = c.get('db')
      const person = c.get('person')
      const [thread] = await threadByIdStmt(db, threadId)
      // 返信は `comment.answer`（返信だけの範囲でも通る。T2b-2）。
      const gate = await gateThreadFor(
        c,
        thread,
        'comment.answer',
        authorNameStmt(db, person.userId),
        authorNameStmt(db, thread?.sentToAgentBy ?? ''),
      )
      if (gate instanceof Response) return gate
      // 知らない項目は、エージェントの返信の数（D1 を読む）を見る前に断る（TC-5。形の断りを先に）。
      const extra = raw instanceof Response ? null : refuseUnknown(c, raw, ['body'])
      if (extra) return extra
      const problem = await agentAnswerProblem(c, gate)
      if (problem) return problem

      if (raw instanceof Response) return raw
      const cleaned = cleanBody(raw.body)
      if (!cleaned) return unprocessable(c, ...INVALID_BODY)

      const artifactId = gate.thread.artifactId
      const mention = await mentionGate(c, artifactId, cleaned)
      if (mention instanceof Response) return mention
      const body = mention.body
      const answer = (added: { comment: { id: string }; view: unknown }) => ({
        id: added.comment.id,
        comment: added.view,
      })
      const added = await addComment(
        db,
        {
          thread: gate.thread,
          // エージェントの返信の「頼んだ人」は、そのスレッドをエージェントに送った人。
          actor: actorOf(person, gate.thread.sentToAgentBy ?? undefined),
          author: nameOf(gate.extras[0]),
          requesterName: person.via === 'session' ? null : nameOf(gate.extras[1]).name,
          body,
          allowed: answerAllowed(person, gate.thread),
        },
        {
          before: idem.guard(),
          after: (written, result) => [
            ...idem.commit(201, answer(result), { artifactId, action: 'comment.read' }, written),
            // エージェントが、送られたスレッドに返信した: 送った人に知らせる（T2b-1。中身は入れない）。
            ...(person.via !== 'session' && gate.thread.sentToAgentBy
              ? replyNoticeStatements(db, {
                  threadId: gate.thread.id,
                  commentId: result.comment.id,
                  now: result.comment.createdAt,
                  when: written,
                })
              : []),
          ],
        },
      )
      if (!added) return refusedAtAnswer(c, gate.thread)
      signalComments(c, artifactId)
      await noticeMentions(c, {
        artifactId,
        people: mention.people,
        actor: actorOf(person, gate.thread.sentToAgentBy ?? undefined),
        threadId: gate.thread.id,
        commentId: added.comment.id,
      })
      return c.json(answer(added), 201)
    },
  )
})

// 解決にする・開き直す（コメントを書ける人なら、だれでも）。
comments.patch('/threads/:threadId', noStore, writeLimit, async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  const [thread] = await threadByIdStmt(db, c.req.param('threadId'))
  // 門は `comment.answer`（解決は返信だけの範囲でも通る。T2b-2）。開き直すは、体を読んだ後で `comment.write` を見る。
  const gate = await gateThreadFor(c, thread, 'comment.answer', authorNameStmt(db, person.userId))
  if (gate instanceof Response) return gate
  if (person.via !== 'session') {
    if (!agentMayAnswer(person, gate.thread)) return agentNotInvited(c)
    // 解決・開き直しは数えない（コメントを足さない）。送った人の今の権限だけを見る（T2a-9）。
    const requester = requesterOf(gate.thread) as Principal
    const { facts } = await collectFacts(db, { principals: [requester], artifactIds: [gate.thread.artifactId] })
    if (!decideArtifact(facts, requester, gate.thread.artifactId, 'comment.write', gate.now).ok) {
      return requesterCannotComment(c)
    }
  }

  const raw = await readJsonObject(c)
  if (raw instanceof Response) return raw
  const extraStatus = refuseUnknown(c, raw, ['status'])
  if (extraStatus) return extraStatus
  const actor = actorOf(person, gate.thread.sentToAgentBy ?? undefined)
  if (raw.status !== 'resolved' && raw.status !== 'open') {
    return unprocessable(
      c,
      'invalid_status',
      'status must be "resolved" or "open".',
      'Send { "status": "resolved" } or { "status": "open" }.',
    )
  }
  // 開き直すのは `comment.write`（返信だけの範囲では断る。SPEC v06 R1 の「通すもの」に無い）。`artifacts:write` の
  // 鍵と許可では、`comment.answer` が通れば `comment.write` も通る（同じ決まり）ので、前と変わらない。
  const action: AnswerAction = raw.status === 'resolved' ? 'comment.answer' : 'comment.write'
  if (action === 'comment.write') {
    const reopen = decideArtifact(gate.facts, person, gate.thread.artifactId, 'comment.write', gate.now)
    if (!reopen.ok) return refuse(c, reopen)
  }
  const allowed = answerAllowed(person, gate.thread, action)
  const changed =
    raw.status === 'resolved'
      ? await resolveThread(db, gate.thread, actor, nameOf(gate.extras[0]), allowed)
      : await reopenThread(db, gate.thread, actor, allowed)
  if (!changed) return refusedAtAnswer(c, gate.thread, action)
  signalComments(c, gate.thread.artifactId)
  return c.json({ ok: true })
})

// 直す（書いた本人だけ）。
comments.patch('/threads/:threadId/comments/:commentId', noStore, writeLimit, async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  // 出来事に入れる名前は、そのコメントを書いた人のもの（直せるのは本人だけなので、いまの人と同じ）。
  const gate = await gateComment(c, authorNameStmt(db, person.userId))
  if (gate instanceof Response) return gate
  if (!isOwnComment(person, gate.comment)) return notAuthor(c)

  const raw = await readJsonObject(c)
  if (raw instanceof Response) return raw
  const extraEdit = refuseUnknown(c, raw, ['body'])
  if (extraEdit) return extraEdit
  const cleaned = cleanBody(raw.body)
  if (!cleaned) return unprocessable(c, ...INVALID_BODY)
  const mention = await mentionGate(c, gate.thread.artifactId, cleaned, commentMentions(gate.comment.body ?? ''))
  if (mention instanceof Response) return mention
  const body = mention.body

  const changed = await editComment(db, {
    thread: gate.thread,
    comment: gate.comment,
    body,
    actor: actorOf(person),
    author: nameOf(gate.extras[0]),
    allowed: writeAllowed(person),
  })
  if (!changed) return refusedAtWrite(c, gate.thread.artifactId)
  signalComments(c, gate.thread.artifactId)
  await noticeMentions(c, {
    artifactId: gate.thread.artifactId,
    people: mention.people,
    actor: actorOf(person),
    threadId: gate.thread.id,
    commentId: gate.comment.id,
  })
  return c.json({ ok: true })
})

// 消す（書いた本人と、持ち主）。消し方は3通り（Glance の決まりを引き継いだ）:
//   - 意味のあるコメントが1つも残らない → スレッドごと消す（最初のコメントだけのスレッド、または、
//     最初のコメントがもう消してあって、最後の返信を消すとき）
//   - 返信が残っているスレッドの、最初のコメント → 行を残して、本文だけを空にする（残った返信が、何の話か分かるように）
//   - それ以外（返信）→ 行ごと消す
comments.delete('/threads/:threadId/comments/:commentId', noStore, writeLimit, async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  const gate = await gateComment(c)
  if (gate instanceof Response) return gate
  const artifactId = gate.thread.artifactId
  if (isOwnComment(person, gate.comment)) {
    const removed = await removeComment(db, gate.thread, gate.comment.id, actorOf(person), writeAllowed(person))
    if (removed === null) return refusedAtWrite(c, artifactId)
    signalComments(c, artifactId)
    return c.json({ ok: true, removed })
  }
  // ほかの人のコメント（T2a-8）: 持ち主（人だけ。`comment.moderate`）なら消せる。直すことはできない（PATCH は本人だけ）。
  // 監査と出来事に残す（db/comments.ts の `Moderation`）。書く時点の条件も `comment.moderate` で掛ける（確かめた後に
  // 持ち主でなくなった・ごみ箱に入った、なら消さない）。
  const mod = await gateArtifact(c, artifactId, 'comment.moderate')
  if (!mod.decision.ok) return notAuthor(c)
  const removed = await removeComment(
    db,
    gate.thread,
    gate.comment.id,
    actorOf(person),
    visibleArtifacts(person, mod.now, 'comment.moderate').where,
    { authorId: gate.comment.actorUserId as string, orgId: mod.facts.artifacts.get(artifactId)?.orgId ?? null },
  )
  if (removed === null) return refusedAtWrite(c, artifactId)
  signalComments(c, artifactId)
  return c.json({ ok: true, removed, byOwner: true })
})

// --- エージェントに送る（T2a-9。SPEC v05 3章 T2a-9、v04 7.2・7.4） -------------------------------------------
//
// - 送るのは人だけ（エージェントがエージェントに送ると、頼んだ人がいない輪ができる）。要る権限は
//   `comment.send_to_agent`（コメントの役割から。閲覧の人は、スレッドがあることも分からない）。
// - 送った人が「頼んだ人」になる。ほかの人が送り直すと、頼んだ人はその人に替わる（後から送った人の権限で動く）。
// - 解決済みのスレッドは送れない（開き直してから送る）。
// - 取りやめは、送った本人か、持ち主（`comment.moderate`。人だけ）。
// - 送っても、エージェントには何も届かない（外のエージェントは、MCP の `list_comments` か出来事で見つける）。

const threadResolvedRefusal = (c: Context<AppEnv>) =>
  unprocessable(
    c,
    'thread_resolved',
    'A resolved thread cannot be sent to agents.',
    'Reopen the thread first, then send it.',
  )

const peopleOnly = (c: Context<AppEnv>) =>
  forbidden(c, 'session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.')

comments.post('/threads/:threadId/send-to-agent', noStore, writeLimit, async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  const [thread] = await threadByIdStmt(db, c.req.param('threadId'))
  const gate = await gateThreadFor(c, thread, 'comment.send_to_agent', authorNameStmt(db, person.userId))
  if (gate instanceof Response) return gate
  if (person.via !== 'session') return peopleOnly(c)
  if (gate.thread.status !== 'open') return threadResolvedRefusal(c)
  const sent = { at: Date.now(), by: person.userId, byName: nameOf(gate.extras[0]).name }
  const done = await setSentToAgent(
    db,
    gate.thread,
    actorOf(person),
    sent,
    visibleArtifacts(person, gate.now, 'comment.send_to_agent').where,
  )
  if (!done) {
    const [again] = await threadByIdStmt(db, gate.thread.id)
    if (again && again.status !== 'open') return threadResolvedRefusal(c)
    return refusedAtWrite(c, gate.thread.artifactId)
  }
  signalComments(c, gate.thread.artifactId)
  return c.json({ ok: true, sentToAgent: sent })
})

comments.delete('/threads/:threadId/send-to-agent', noStore, writeLimit, async (c) => {
  const db = c.get('db')
  const person = c.get('person')
  const [thread] = await threadByIdStmt(db, c.req.param('threadId'))
  const gate = await gateThread(c, thread)
  if (gate instanceof Response) return gate
  if (person.via !== 'session') return peopleOnly(c)
  // 送っていない（もう取りやめてある）。その状態なので、断らない。
  if (gate.thread.sentToAgentAt === null) return c.json({ ok: true, sentToAgent: null })
  const artifactId = gate.thread.artifactId
  let allowed: SQL
  let also: SQL | undefined
  if (gate.thread.sentToAgentBy === person.userId) {
    allowed = writeAllowed(person)
    also = sql`t."sent_to_agent_by" = ${person.userId}`
  } else {
    const mod = await gateArtifact(c, artifactId, 'comment.moderate')
    if (!mod.decision.ok) {
      return forbidden(
        c,
        'not_sender',
        'Only the person who sent this thread, or the owner, can take it back.',
        'Ask them to take it back.',
      )
    }
    allowed = visibleArtifacts(person, mod.now, 'comment.moderate').where
  }
  const done = await setSentToAgent(db, gate.thread, actorOf(person), null, allowed, also)
  if (!done) {
    const [again] = await threadByIdStmt(db, gate.thread.id)
    if (again && again.sentToAgentAt === null) return c.json({ ok: true, sentToAgent: null })
    if (again && again.sentToAgentBy !== gate.thread.sentToAgentBy) {
      return c.json(
        apiError('sent_again', 'Someone sent this thread again in the meantime.', 'Reload the comments.'),
        API_STATUS.conflict,
      )
    }
    return refusedAtWrite(c, artifactId)
  }
  signalComments(c, artifactId)
  return c.json({ ok: true, sentToAgent: null })
})

// --- 絵文字の反応。要る権限は、コメントを書くのと同じ。人（セッション）だけ（表に、鍵・許可を残す列が無い）。 ---

async function reactionTarget(
  c: Context<AppEnv>,
): Promise<{ comment: Comment; emoji: string; artifactId: string } | Response> {
  const gate = await gateComment(c)
  if (gate instanceof Response) return gate
  if (c.get('person').via !== 'session') {
    return forbidden(c, 'session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.')
  }
  const raw = await readJsonObject(c)
  if (raw instanceof Response) return raw
  const extraEmoji = refuseUnknown(c, raw, ['emoji'])
  if (extraEmoji) return extraEmoji
  const emoji = cleanEmoji(raw.emoji)
  if (!emoji) {
    return unprocessable(
      c,
      'invalid_emoji',
      `emoji must be 1 to ${MAX_EMOJI_LENGTH} UTF-16 units of text.`,
      'Send { "emoji": "👍" }.',
    )
  }
  return { comment: gate.comment, emoji, artifactId: gate.thread.artifactId }
}

/** 反応を付け外しする文の条件: 書く時点の権限（fix 7）。 */
const reactionAllowed = (c: Context<AppEnv>, artifactId: string) =>
  sql`EXISTS (SELECT 1 FROM "artifacts" WHERE "artifacts"."id" = ${artifactId} AND ${writeAllowed(c.get('person'))})`

/** そのコメントの反応の全部を、呼んだ人の目で（付け外しの答え。画面は、この答えで置き換える）。 */
const reactionsFor = (rows: ReactionRow[], commentId: string, viewerId: string) =>
  reactionsByComment(rows, viewerId).get(commentId) ?? []

const holds = (rows: ReactionRow[], userId: string, emoji: string) =>
  rows.some((r) => r.userId === userId && r.emoji === emoji)

// 同時に別の絵文字を付けても、上限は INSERT の中で守る。付け直しは 1 行のまま。
comments.put('/threads/:threadId/comments/:commentId/reactions', noStore, writeLimit, async (c) => {
  const target = await reactionTarget(c)
  if (target instanceof Response) return target
  const { comment, emoji, artifactId } = target
  const db = c.get('db')
  const userId = c.get('person').userId
  const source = db
    .select({
      commentId: sql<string>`${comment.id}`.as('comment_id'),
      userId: sql<string>`${userId}`.as('user_id'),
      emoji: sql<string>`${emoji}`.as('emoji'),
      createdAt: sql<number>`${DB_NOW_MS}`.as('created_at'),
    })
    .from(commentsTable)
    .where(
      and(
        eq(commentsTable.id, comment.id),
        isNull(commentsTable.deletedAt),
        sql`(SELECT COUNT(*) FROM comment_reactions WHERE comment_id = ${comment.id} AND user_id = ${userId}) < ${MAX_REACTIONS_PER_COMMENT}`,
        reactionAllowed(c, artifactId),
      ),
    )

  const [, fresh, targetRows, allowedRows] = await batchAll(db, [
    db.insert(commentReactions).select(source).onConflictDoNothing(),
    reactionsByCommentStmt(db, comment.id),
    commentByIdStmt(db, comment.id),
    db
      .select({ ok: sql<number>`1`.as('ok') })
      .from(commentsTable)
      .where(and(eq(commentsTable.id, comment.id), reactionAllowed(c, artifactId))),
  ] as const)
  if (!targetRows[0] || targetRows[0].deletedAt !== null) return notFound(c)
  if (allowedRows.length === 0) return refusedAtWrite(c, artifactId)
  if (!holds(fresh, userId, emoji)) {
    return unprocessable(
      c,
      'too_many_reactions',
      `At most ${MAX_REACTIONS_PER_COMMENT} different emojis per comment.`,
      'Remove one first.',
    )
  }
  signalComments(c, artifactId)
  return c.json(reactionsFor(fresh, comment.id, userId))
})

// 付けていない絵文字を外しても、エラーにしない（もう、その状態）。
comments.delete('/threads/:threadId/comments/:commentId/reactions', noStore, writeLimit, async (c) => {
  const target = await reactionTarget(c)
  if (target instanceof Response) return target
  const { comment, emoji, artifactId } = target
  const db = c.get('db')
  const userId = c.get('person').userId
  const [, fresh, targetRows, allowedRows] = await batchAll(db, [
    db
      .delete(commentReactions)
      .where(
        and(
          eq(commentReactions.commentId, comment.id),
          eq(commentReactions.userId, userId),
          eq(commentReactions.emoji, emoji),
          sql`EXISTS (SELECT 1 FROM comments WHERE id = ${comment.id} AND deleted_at IS NULL)`,
          reactionAllowed(c, artifactId),
        ),
      ),
    reactionsByCommentStmt(db, comment.id),
    commentByIdStmt(db, comment.id),
    db
      .select({ ok: sql<number>`1`.as('ok') })
      .from(commentsTable)
      .where(and(eq(commentsTable.id, comment.id), reactionAllowed(c, artifactId))),
  ] as const)
  if (!targetRows[0] || targetRows[0].deletedAt !== null) return notFound(c)
  if (allowedRows.length === 0) return refusedAtWrite(c, artifactId)
  signalComments(c, artifactId)
  return c.json(reactionsFor(fresh, comment.id, userId))
})
