// エージェントの質問のカード（T2a-10。SPEC v05 の T2a-10 の行と6章「質問のカード」）の、人の側の経路。
// カードを出すのは MCP の `ask_user`（mcp/tools/ask-user.ts）。芯は db/questions.ts。
//
// 経路（app.ts が `/api` の下に付ける）:
//   GET  /api/artifacts/:id/questions          待っているカードの一覧（期限の前のもの）
//   POST /api/questions/:questionId/answer     答える（`{ choice }` か `{ text }`）か、答えずに閉じる（`{ decline: true }`）
//
// 決まり:
// - **見えて答えられるのは、その文書を編集できる人だけ**（`content.edit`）。閲覧・コメントの人と、権限の無い人には、
//   無いのと同じ答え（404。カードがあることも知らせない）。公開リンクの人は「誰か」を持たないので、ここまで来ない。
// - **答えるのは人だけ**（セッション）。API キー・OAuth のエージェントは、一覧も答えも断る（403。エージェントが自分や
//   ほかのエージェントの問いに答えて、人の判断を飛ばすのを防ぐ）。
// - 答えた人と時刻を、行と監査（ID だけ）に残す。待っている間で期限の前の1回だけ通る（後から来たほうは 409）。
// - 答えたら、部屋に合図を送る（ほかの人の画面からも、そのカードが消える）。書き込み止めの間は、app.ts が断る。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { type AccessDecision, authorize, denyResponse } from '../authz'
import { type HumanAnswer, QUESTION_LIMITS, answerQuestion, listPendingCards, readQuestion } from '../db/questions'
import { artifacts } from '../db/schema'
import { writeLimit } from '../lib/write-limit'
import { nudgeQuestions } from '../room/notify'
import type { AppEnv } from '../types'
import { eq } from 'drizzle-orm'

export const questionRoutes = new Hono<AppEnv>()

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** 答えの本文（バイト）。書いて答える文の上限と、少しの余り。 */
export const MAX_ANSWER_BYTES = 8 * 1024

/** 合図の送り先（テストが差し替える）。 */
export const QUESTION_PUSH: { nudge: (env: AppEnv['Bindings'], artifactId: string) => Promise<boolean> } = {
  nudge: (env, artifactId) => nudgeQuestions(env, artifactId),
}

const noStore = createMiddleware<AppEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  await next()
})

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const peopleOnly = (c: Context<AppEnv>) =>
  c.json(
    apiError('people_only', 'Only people can see and answer questions from agents.', 'Open the document in the app.'),
    API_STATUS.forbidden,
  )

/** 編集できないなら、無いのと同じ答え（役割が足りない人にも、カードがあることを知らせない）。 */
function refuse(c: Context<AppEnv>, decision: Exclude<AccessDecision, { ok: true }>) {
  if (decision.outcome === 'deny' && decision.reason === 'role_insufficient') return notFound(c)
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

function signal(c: Context<AppEnv>, artifactId: string): void {
  const task = QUESTION_PUSH.nudge(c.env, artifactId).catch(() => false)
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    // 実行の文脈が無い（テスト）。送るのは上で始めてある。
  }
}

questionRoutes.get('/artifacts/:id/questions', noStore, async (c) => {
  const person = c.get('person')
  const artifactId = c.req.param('id')
  if (!ID_RE.test(artifactId)) return notFound(c)
  if (person.via !== 'session') return peopleOnly(c)
  const db = c.get('db')
  const now = Date.now()
  const decision = await authorize(db, person, artifactId, 'content.edit', now)
  if (!decision.ok) return refuse(c, decision)
  return c.json({ questions: await listPendingCards(db, artifactId, person.userId, now) })
})

/** 本文を答えの形に読む。形が違えば null。 */
function readAnswer(body: unknown): HumanAnswer | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const v = body as Record<string, unknown>
  const keys = Object.keys(v).filter((k) => v[k] !== undefined)
  if (keys.length !== 1) return null
  if (keys[0] === 'choice' && typeof v.choice === 'number') return { kind: 'choice', index: v.choice }
  if (keys[0] === 'text' && typeof v.text === 'string') return { kind: 'text', text: v.text }
  if (keys[0] === 'decline' && v.decline === true) return { kind: 'decline' }
  return null
}

questionRoutes.post('/questions/:questionId/answer', noStore, writeLimit, async (c) => {
  const person = c.get('person')
  const questionId = c.req.param('questionId')
  if (!ID_RE.test(questionId)) return notFound(c)
  if (person.via !== 'session') return peopleOnly(c)
  const raw = await c.req.text()
  if (new TextEncoder().encode(raw).length > MAX_ANSWER_BYTES) {
    return c.json(apiError('too_large', 'The answer is too large.', 'Write a shorter answer.'), API_STATUS.tooLarge)
  }
  let answer: HumanAnswer | null = null
  try {
    answer = readAnswer(JSON.parse(raw))
  } catch {
    answer = null
  }
  if (!answer) {
    return c.json(
      apiError('bad_answer', 'Send one of "choice", "text" or "decline".', 'Choose an option and try again.'),
      API_STATUS.unprocessable,
    )
  }
  const db = c.get('db')
  const now = Date.now()
  const question = await readQuestion(db, questionId, now)
  if (!question) return notFound(c)
  const decision = await authorize(db, person, question.artifactId, 'content.edit', now)
  if (!decision.ok) return refuse(c, decision)
  const [artifact] = await db
    .select({ orgId: artifacts.orgId })
    .from(artifacts)
    .where(eq(artifacts.id, question.artifactId))
    .limit(1)
  if (!artifact) return notFound(c)
  const result = await answerQuestion(
    db,
    { id: questionId, artifactId: question.artifactId, orgId: artifact.orgId, userId: person.userId, answer },
    now,
  )
  if (!result.ok) {
    if (result.reason === 'not_found') return notFound(c)
    if (result.reason === 'closed') {
      return c.json(
        apiError('question_closed', 'This question was already answered or has closed.', 'Reload the document.'),
        API_STATUS.conflict,
      )
    }
    const text = {
      bad_choice: ['That option is not in this question.', 'Choose one of the options shown.'],
      text_not_allowed: ['This question takes only one of its options.', 'Choose one of the options shown.'],
      text_invalid: [
        `Write an answer of 1 to ${QUESTION_LIMITS.answerChars} characters.`,
        'Change the answer and try again.',
      ],
    }[result.reason]
    return c.json(apiError(result.reason, text[0], text[1]), API_STATUS.unprocessable)
  }
  signal(c, question.artifactId)
  return c.json({ id: result.question.id, status: result.question.status, answeredAt: result.question.answeredAt })
})
