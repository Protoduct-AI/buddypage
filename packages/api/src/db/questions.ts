// エージェントの質問のカード（T2a-10。SPEC v05 の T2a-10 の行と6章「質問のカード」）。表は `questions`（移行 0005）。
//
// MCP の `ask_user`（mcp/tools/ask-user.ts）が出し、人が文書の画面のカードで答える（routes/questions.ts）。
// ここは、その2つが使う芯: 受けた文字を無害にする、上限を数えて出す、答える、読む。
//
// 決まり:
// - **出せるのはエージェントだけ**（表の CHECK も同じ）。どの文書に出せるかの判定は、道具の側（エージェントが
//   書ける文書だけ）。ここは判定の済んだ値を受ける。
// - **問いと選択肢は、出す前に無害にする**（`cleanAsk`）: 見えない字（方向を変える字・幅の無い字・制御文字など。
//   lib/invisible.ts の決まり1つ）を取り除き、選択肢は1行にして、長さを限る。空や重なりは断る。画面は文字として
//   だけ出す（HTML・Markdown・リンクにしない）。人が書いた答えの文も、同じく無害にしてから入れる。
// - **出せる数に上限**（`QUESTION_LIMITS`。仮の値）: 1つの文書で待っているのは3つまで、1つの鍵（API キー・OAuth の
//   許可）で待っているのは10まで、1人の鍵が出せるのは1時間に30まで。数えるのと足すのは1つの文（取引）なので、
//   同時に出しても上限を越えない。期限を過ぎたものは、待っている数に入れない。
// - **答えた人を残す**（`answered_by`・`answered_at`。監査にも ID だけを残す）。答えられるのは、待っている間で期限の
//   前の1回だけ（照合つきの1文）。
// - 期限を過ぎて待っているものは「答えなし」（expired）にする（読むとき・数えるときに、その場で）。

import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { stripInvisible } from '../lib/invisible'
import { auditWhenStatement } from '../lib/audit'
import { batchAll } from '../lib/d1'
import { canonicalJson } from '../lib/idempotency'
import type { Person } from '../types'
import { actorOf } from './actor'
import { displayName } from './comments'
import { sha256Hex } from './hash'
import { type Question, questions, users } from './schema'

/** 上限と既定（仮の値。SPEC v05 の T2a-10 の行「既定の時間は、この作業で案を置く」）。 */
export const QUESTION_LIMITS = {
  promptChars: 1000,
  labelChars: 80,
  descriptionChars: 200,
  answerChars: 1000,
  minOptions: 2,
  maxOptions: 6,
  /** 答えを待つ既定の長さ（分）と、その幅。 */
  defaultTimeoutMinutes: 10,
  minTimeoutMinutes: 1,
  maxTimeoutMinutes: 60,
  /** 1つの文書で、同時に待っている数。 */
  pendingPerArtifact: 3,
  /** 1つの鍵（API キー・OAuth の許可）で、同時に待っている数。 */
  pendingPerCredential: 10,
  /** 1人の鍵（どの鍵でも）が、1時間に出せる数。 */
  perUserPerHour: 30,
} as const

const HOUR_MS = 60 * 60 * 1000

export type QuestionStatus = Question['status']

export interface QuestionOption {
  label: string
  description: string | null
}

export interface CleanAsk {
  prompt: string
  options: QuestionOption[]
  allowOther: boolean
}

export type AskProblem = { error: string; message: string; fix: string }

const problem = (error: string, message: string, fix: string): AskProblem => ({ error, message, fix })

/** 1行の文字（選択肢の名前、補足）: 見えない字を除き、改行やタブを含む空白の並びを1つの空白にする。 */
export function cleanLine(raw: string): string {
  return stripInvisible(raw).replace(/\s+/gu, ' ').trim()
}

/** 何行かの文字（問い、書いて答えた文）: 見えない字を除き、改行を LF にそろえ、3つ以上の改行を2つにする。 */
export function cleanText(raw: string): string {
  const unified = raw.replace(/\r\n?/g, '\n')
  return stripInvisible(unified)
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 長さは、見た目の字の数ではなく、UTF-16 の単位で数える（表の CHECK と同じ数え方）。 */
const tooLong = (text: string, max: number) => text.length > max

/** 受けた問いと選択肢を、無害にして確かめる。 */
export function cleanAsk(input: {
  prompt: string
  options: readonly (string | { label: string; description?: string | null | undefined })[]
  allow_other?: boolean | undefined
}): CleanAsk | AskProblem {
  const L = QUESTION_LIMITS
  const prompt = cleanText(input.prompt)
  if (prompt.length === 0) return problem('question_empty', 'The question has no visible text.', 'Write the question.')
  if (tooLong(prompt, L.promptChars)) {
    return problem(
      'question_too_long',
      `The question is longer than ${L.promptChars} characters.`,
      'Ask a shorter question; put details in the document instead.',
    )
  }
  if (input.options.length < L.minOptions || input.options.length > L.maxOptions) {
    return problem(
      'options_count',
      `Give ${L.minOptions} to ${L.maxOptions} options.`,
      'Change the number of options. Set "allow_other" to let the person write their own answer.',
    )
  }
  const options: QuestionOption[] = []
  const seen = new Set<string>()
  for (const [i, raw] of input.options.entries()) {
    const label = cleanLine(typeof raw === 'string' ? raw : raw.label)
    const description = typeof raw === 'string' || raw.description == null ? '' : cleanLine(raw.description)
    if (label.length === 0) {
      return problem('option_empty', `Option ${i + 1} has no visible text.`, 'Give every option a short label.')
    }
    if (tooLong(label, L.labelChars) || tooLong(description, L.descriptionChars)) {
      return problem(
        'option_too_long',
        `Option ${i + 1} is too long (label up to ${L.labelChars}, description up to ${L.descriptionChars} characters).`,
        'Shorten the option.',
      )
    }
    const key = label.toLowerCase()
    if (seen.has(key)) {
      return problem(
        'option_duplicate',
        `Option ${i + 1} repeats another option.`,
        'Give each option a different label.',
      )
    }
    seen.add(key)
    options.push({ label, description: description.length > 0 ? description : null })
  }
  return { prompt, options, allowOther: input.allow_other === true }
}

export const isAskProblem = (value: CleanAsk | AskProblem): value is AskProblem => 'error' in value

/** 表から読んだ選択肢（形が崩れていれば空。表の CHECK が配列であることは守る）。 */
export function optionsOf(value: unknown): QuestionOption[] {
  if (!Array.isArray(value)) return []
  return value.map((o) => {
    const v = (o ?? {}) as Record<string, unknown>
    return {
      label: typeof v.label === 'string' ? v.label : '',
      description: typeof v.description === 'string' ? v.description : null,
    }
  })
}

// ---------------------------------------------------------------------------------------------
// 出す
// ---------------------------------------------------------------------------------------------

export type AgentPerson = Extract<Person, { via: 'api_key' | 'oauth' }>

export interface AskInput {
  artifactId: string
  ask: CleanAsk
  timeoutMinutes: number
  /** 呼ぶ側が決めたキー（無ければ null）。 */
  idempotencyKey: string | null
}

export type AskResult =
  | { ok: true; question: Question; replayed: boolean }
  | { ok: false; reason: 'limit_artifact' | 'limit_credential' | 'limit_hourly' | 'key_reused' }

/** 冪等の印（鍵ごと。ほかの鍵・ほかの人のキーとは、ぶつからない）と、中身の印。 */
async function idemMarks(person: AgentPerson, input: AskInput) {
  if (input.idempotencyKey === null) return null
  const idemHash = await sha256Hex(
    canonicalJson({ q: 1, via: person.via, credentialId: person.credentialId, key: input.idempotencyKey }),
  )
  const requestHash = await sha256Hex(
    canonicalJson({
      artifactId: input.artifactId,
      prompt: input.ask.prompt,
      options: input.ask.options,
      allowOther: input.ask.allowOther,
      timeoutMinutes: input.timeoutMinutes,
    }),
  )
  return { idemHash, requestHash }
}

/** 待っている（期限の前の）ものの条件。 */
const live = (now: number) => and(eq(questions.status, 'pending'), gt(questions.expiresAt, now))

/** 期限を過ぎて待っているものを「答えなし」にする文（条件で絞る）。 */
export function expireStatement(db: DrizzleD1Database, now: number, where: ReturnType<typeof eq>) {
  return db
    .update(questions)
    .set({ status: 'expired' })
    .where(and(eq(questions.status, 'pending'), lte(questions.expiresAt, now), where))
}

/**
 * 質問を出す。上限を数えるのと足すのは1つの文（INSERT … SELECT … WHERE 数 < 上限）。足せなかったら、どの上限かを
 * 読み直して返す。同じ冪等キーの2回目は、1回目の質問をそのまま返す（中身が違えば `key_reused`）。
 */
export async function askQuestion(
  db: DrizzleD1Database,
  person: AgentPerson,
  input: AskInput,
  now: number,
): Promise<AskResult> {
  const marks = await idemMarks(person, input)
  if (marks) {
    const found = await byIdem(db, marks.idemHash)
    if (found) return replay(found, marks.requestHash)
  }
  const L = QUESTION_LIMITS
  const id = crypto.randomUUID()
  const actor = actorOf(person)
  const expiresAt = now + input.timeoutMinutes * 60_000
  const optionsJson = JSON.stringify(input.ask.options)
  const pendingHere = sql`(SELECT count(*) FROM "questions" q WHERE q."artifact_id" = ${input.artifactId}
    AND q."status" = 'pending' AND q."expires_at" > ${now})`
  const pendingKey = sql`(SELECT count(*) FROM "questions" q WHERE q."actor_credential_id" = ${person.credentialId}
    AND q."status" = 'pending' AND q."expires_at" > ${now})`
  const lastHour = sql`(SELECT count(*) FROM "questions" q WHERE q."actor_user_id" = ${person.userId}
    AND q."created_at" > ${now - HOUR_MS})`
  try {
    await db.run(sql`INSERT INTO "questions" ("id", "artifact_id", "actor_via", "actor_user_id",
      "actor_credential_id", "requested_by", "prompt", "options", "allow_other", "status", "expires_at", "idem_hash",
      "request_hash", "created_at")
      SELECT ${id}, ${input.artifactId}, ${actor.actorVia}, ${actor.actorUserId}, ${actor.actorCredentialId},
        ${actor.requestedBy}, ${input.ask.prompt}, ${optionsJson}, ${input.ask.allowOther ? 1 : 0}, 'pending',
        ${expiresAt}, ${marks?.idemHash ?? null}, ${marks?.requestHash ?? null}, ${now}
      WHERE ${pendingHere} < ${L.pendingPerArtifact} AND ${pendingKey} < ${L.pendingPerCredential}
        AND ${lastHour} < ${L.perUserPerHour}`)
    // 入ったかは、ID で読み直して確かめる（ID はここで作った乱数なので、ほかの行とは重ならない）。
    const [row] = await db.select().from(questions).where(eq(questions.id, id)).limit(1)
    if (row) return { ok: true, question: row, replayed: false }
  } catch (error) {
    // 同じキーが同時に来て、先に入った（ただ1つの索引）。1回目を読む。
    if (marks && /UNIQUE/i.test(messagesOf(error))) {
      const found = await byIdem(db, marks.idemHash)
      if (found) return replay(found, marks.requestHash)
    }
    throw error
  }
  // 足せなかった: どの上限か。
  const [counts] = await db
    .select({ here: sql<number>`${pendingHere}`, key: sql<number>`${pendingKey}`, hour: sql<number>`${lastHour}` })
    .from(sql`(SELECT 1)`)
  if (Number(counts?.here) >= L.pendingPerArtifact) return { ok: false, reason: 'limit_artifact' }
  if (Number(counts?.key) >= L.pendingPerCredential) return { ok: false, reason: 'limit_credential' }
  return { ok: false, reason: 'limit_hourly' }
}

function replay(found: Question, requestHash: string): AskResult {
  if (found.requestHash !== requestHash) return { ok: false, reason: 'key_reused' }
  return { ok: true, question: found, replayed: true }
}

async function byIdem(db: DrizzleD1Database, idemHash: string): Promise<Question | null> {
  const [row] = await db.select().from(questions).where(eq(questions.idemHash, idemHash)).limit(1)
  return row ?? null
}

function messagesOf(error: unknown): string {
  const out: string[] = []
  for (let e: unknown = error; e instanceof Error; e = e.cause) out.push(e.message)
  return out.join(' | ')
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

/** 1つ読む（期限を過ぎて待っていれば、先に「答えなし」にする）。 */
export async function readQuestion(db: DrizzleD1Database, id: string, now: number): Promise<Question | null> {
  const [, rows] = await batchAll(db, [
    expireStatement(db, now, eq(questions.id, id)),
    db.select().from(questions).where(eq(questions.id, id)).limit(1),
  ] as const)
  return rows[0] ?? null
}

/** 答えた人の表示名（エージェントへの答えに入れる。メールは出さない）。 */
export async function answererName(db: DrizzleD1Database, userId: string | null): Promise<string | null> {
  if (!userId) return null
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1)
  return displayName(row?.name ?? null)
}

/** カードに出す1つ（画面の答え）。人の書いた文字は、無害にしてある。 */
export interface QuestionCardView {
  id: string
  prompt: string
  options: QuestionOption[]
  allowOther: boolean
  status: QuestionStatus
  createdAt: number
  expiresAt: number
  /** 出したエージェント（SPEC v05 5章の決まり: 印「エージェント」と頼んだ人。名前は見る人によって出し分ける）。 */
  askedBy: { kind: 'agent'; userId: string | null; name: string | null; agentName: string | null }
}

/** エージェントの名前の長さ（つなぐ側が名乗った文字。無害にして、長さを切る）。 */
export const AGENT_NAME_CHARS = 80

export const shownAgentName = (raw: string | null): string | null => {
  if (raw === null) return null
  const clean = cleanLine(raw)
  if (clean.length === 0) return null
  return clean.length > AGENT_NAME_CHARS ? `${clean.slice(0, AGENT_NAME_CHARS - 1)}…` : clean
}

/**
 * 文書の待っているカード（期限の前のものだけ。古い順）。見る人の判定（編集できるか）は、呼ぶ側が済ませる。
 * エージェントの名前: OAuth のクライアントの名前はだれにでも。API キーの名前は、その組織の今のメンバー以上にだけ
 * （ゲストには null。画面は「エージェント」とだけ出す。一覧・版の一覧と同じ決まり）。
 */
export async function listPendingCards(
  db: DrizzleD1Database,
  artifactId: string,
  viewerId: string,
  now: number,
): Promise<QuestionCardView[]> {
  const isMember = sql`EXISTS (SELECT 1 FROM "org_members" om JOIN "artifacts" qa ON qa."org_id" = om."org_id"
    WHERE qa."id" = ${questions.artifactId} AND om."user_id" = ${viewerId}
      AND om."removed_at" IS NULL AND om."role" IN ('member', 'admin', 'owner'))`
  const rows = await db
    .select({
      q: questions,
      requesterName: sql<string | null>`(SELECT u."name" FROM "users" u
        WHERE u."id" = COALESCE(${questions.requestedBy}, ${questions.actorUserId}))`,
      agentName: sql<string | null>`CASE ${questions.actorVia}
        WHEN 'api_key' THEN CASE WHEN ${isMember}
          THEN (SELECT k."name" FROM "api_keys" k WHERE k."id" = ${questions.actorCredentialId}) ELSE NULL END
        WHEN 'oauth' THEN (SELECT g."client_name" FROM "oauth_grants" g WHERE g."id" = ${questions.actorCredentialId})
        ELSE NULL END`,
    })
    .from(questions)
    .where(and(eq(questions.artifactId, artifactId), live(now)))
    .orderBy(questions.createdAt, questions.id)
  return rows.map(({ q, requesterName, agentName }) => ({
    id: q.id,
    prompt: q.prompt,
    options: optionsOf(q.options),
    allowOther: q.allowOther,
    status: q.status,
    createdAt: q.createdAt,
    expiresAt: q.expiresAt,
    askedBy: {
      kind: 'agent',
      userId: q.requestedBy ?? q.actorUserId,
      name: displayName(requesterName),
      agentName: shownAgentName(agentName),
    },
  }))
}

// ---------------------------------------------------------------------------------------------
// 答える
// ---------------------------------------------------------------------------------------------

export type HumanAnswer = { kind: 'choice'; index: number } | { kind: 'text'; text: string } | { kind: 'decline' }

export type AnswerResult =
  | { ok: true; question: Question }
  | { ok: false; reason: 'not_found' | 'closed' | 'bad_choice' | 'text_not_allowed' | 'text_invalid' }

/**
 * 人が答える。待っていて期限の前のときだけ、1回だけ通る（照合つきの1文）。監査（ID だけ）を同じ取引に入れる。
 * 権限（その文書を編集できるか）の判定は、呼ぶ側が済ませる。`orgId` は監査の組織。
 */
export async function answerQuestion(
  db: DrizzleD1Database,
  input: { id: string; artifactId: string; orgId: string; userId: string; answer: HumanAnswer },
  now: number,
): Promise<AnswerResult> {
  const [current] = await db
    .select()
    .from(questions)
    .where(and(eq(questions.id, input.id), eq(questions.artifactId, input.artifactId)))
    .limit(1)
  if (!current) return { ok: false, reason: 'not_found' }
  if (current.status !== 'pending' || current.expiresAt <= now) return { ok: false, reason: 'closed' }
  let set: { status: 'answered' | 'declined'; answerIndex: number | null; answerText: string | null }
  const { answer } = input
  if (answer.kind === 'choice') {
    if (!Number.isSafeInteger(answer.index) || answer.index < 0 || answer.index >= optionsOf(current.options).length) {
      return { ok: false, reason: 'bad_choice' }
    }
    set = { status: 'answered', answerIndex: answer.index, answerText: null }
  } else if (answer.kind === 'text') {
    if (!current.allowOther) return { ok: false, reason: 'text_not_allowed' }
    const text = cleanText(answer.text)
    if (text.length === 0 || text.length > QUESTION_LIMITS.answerChars) return { ok: false, reason: 'text_invalid' }
    set = { status: 'answered', answerIndex: null, answerText: text }
  } else {
    set = { status: 'declined', answerIndex: null, answerText: null }
  }
  const where = and(eq(questions.id, input.id), eq(questions.status, 'pending'), gt(questions.expiresAt, now))
  const actor = { actorVia: 'session', actorUserId: input.userId, actorCredentialId: null, requestedBy: null } as const
  const [, changed] = await batchAll(db, [
    auditWhenStatement(
      db,
      {
        orgId: input.orgId,
        actor,
        action: set.status === 'declined' ? 'question.decline' : 'question.answer',
        targetType: 'question',
        targetId: input.id,
        artifactId: input.artifactId,
        detail: set.answerIndex === null ? { written: set.answerText !== null } : { choice: set.answerIndex },
        now,
      },
      questions,
      where,
    ),
    db
      .update(questions)
      .set({ ...set, answeredBy: input.userId, answeredAt: now })
      .where(where)
      .returning(),
  ] as const)
  // 照合に当たらなかった（同時にだれかが答えた・期限が来た）。
  const after = changed[0]
  if (!after) return { ok: false, reason: 'closed' }
  return { ok: true, question: after }
}

/** 定期の片づけ: 期限を過ぎて待っているものを「答えなし」にし、終わってから30日たったものを消す。 */
export const QUESTION_KEEP_MS = 30 * 24 * HOUR_MS

export async function sweepQuestions(db: DrizzleD1Database, now: number): Promise<void> {
  await batchAll(db, [
    db
      .update(questions)
      .set({ status: 'expired' })
      .where(and(eq(questions.status, 'pending'), lte(questions.expiresAt, now))),
    db
      .delete(questions)
      .where(
        and(
          inArray(questions.status, ['answered', 'declined', 'expired']),
          lte(questions.expiresAt, now - QUESTION_KEEP_MS),
        ),
      ),
  ] as const)
}
