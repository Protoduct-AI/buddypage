// 質問のカードの、人の側の経路（T2a-10。SPEC v05 の T2a-10 の行と6章）: 見えて答えられるのは、その文書を編集できる
// 人だけ（閲覧・コメントの人には、無いのと同じ答え）。答えるのは人だけ。答えた人を残す。1回だけ。合図を送る。
import { describe, expect, test } from 'bun:test'
import { API_STATUS, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { type AgentPerson, askQuestion, cleanAsk, isAskProblem } from '../db/questions'
import { auditLog, questions, users } from '../db/schema'
import { seedApiKey, seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { QUESTION_PUSH, questionRoutes } from './questions'

const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db)
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', async (c, next) => {
    c.set('db', db)
    const header = c.req.header('x-test-person')
    if (!header) return c.json(apiError('unauthorized', 'Sign in.'), API_STATUS.unauthorized)
    c.set('person', JSON.parse(header) as Person)
    await next()
  })
  app.route('/api', questionRoutes)
  const nudges: string[] = []
  QUESTION_PUSH.nudge = async (_env, artifactId) => {
    nudges.push(artifactId)
    return true
  }
  const env = { RL_WRITE: { limit: async () => ({ success: true }) } } as unknown as AppEnv['Bindings']
  const call = (person: Person, path: string, body?: unknown) =>
    Promise.resolve(
      app.request(
        `https://app.example.com${path}`,
        {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            'x-test-person': JSON.stringify(person),
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        },
        env,
      ),
    )
  const keyId = await seedApiKey(db, { userId: cast.owner, name: 'owner notes' })
  const agent: AgentPerson = {
    via: 'api_key',
    userId: cast.owner,
    credentialId: keyId,
    scopes: ['artifacts:read', 'artifacts:write'],
  }
  const ask = async (o: { allowOther?: boolean; prompt?: string } = {}) => {
    const clean = cleanAsk({
      prompt: o.prompt ?? 'Which <b>layout</b>?',
      options: ['<img src=x onerror=alert(1)>', 'Plain'],
      allow_other: o.allowOther,
    })
    if (isAskProblem(clean)) throw new Error(clean.error)
    const r = await askQuestion(
      db,
      agent,
      { artifactId: cast.doc, ask: clean, timeoutMinutes: 10, idempotencyKey: null },
      Date.now(),
    )
    if (!r.ok) throw new Error(r.reason)
    return r.question.id
  }
  return { db, cast, call, nudges, ask, agent }
}

const list = (id: string) => `/api/artifacts/${id}/questions`
const answerPath = (id: string) => `/api/questions/${id}/answer`

describe('GET /api/artifacts/:id/questions — only people who can edit see the cards', () => {
  test('owner, editor and a guest editor see the open card (text as kept, plus who asked)', async () => {
    const { cast, call, ask, db } = await setup()
    await db.update(users).set({ name: 'Olive Owner' }).where(eq(users.id, cast.owner))
    await ask()
    for (const who of [cast.owner, cast.editor, cast.guestEditor]) {
      const res = await call(session(who), list(cast.doc))
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('private, no-store')
      const body = (await res.json()) as {
        questions: { prompt: string; options: { label: string }[]; askedBy: unknown }[]
      }
      expect(body.questions.length).toBe(1)
      expect(body.questions[0]?.prompt).toBe('Which <b>layout</b>?')
      expect(body.questions[0]?.options.map((o) => o.label)).toEqual(['<img src=x onerror=alert(1)>', 'Plain'])
      expect(body.questions[0]?.askedBy).toEqual({
        kind: 'agent',
        userId: cast.owner,
        name: 'Olive Owner',
        agentName: who === cast.guestEditor ? null : 'owner notes',
      })
    }
  })

  test('commenters, viewers, guests without edit, outsiders and removed people get "not found"', async () => {
    const { cast, call, ask } = await setup()
    await ask()
    for (const who of [
      cast.commenter,
      cast.viewer,
      cast.guestCommenter,
      cast.guestViewer,
      cast.outsider,
      cast.removed,
    ]) {
      const res = await call(session(who), list(cast.doc))
      expect(`${who}:${res.status}`).toBe(`${who}:404`)
    }
  })

  test('agents cannot list cards (people only)', async () => {
    const { cast, call, agent } = await setup()
    const res = await call(agent, list(cast.doc))
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe('people_only')
  })
})

describe('POST /api/questions/:id/answer', () => {
  test('an editor answers once: who and when are kept, an audit row is added, the room is told', async () => {
    const { db, cast, call, ask, nudges } = await setup()
    const id = await ask()
    const res = await call(session(cast.editor), answerPath(id), { choice: 1 })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { status: string }).status).toBe('answered')
    const [row] = await db.select().from(questions).where(eq(questions.id, id))
    expect([row?.answerIndex, row?.answeredBy]).toEqual([1, cast.editor])
    expect((await db.select().from(auditLog).where(eq(auditLog.targetId, id))).map((a) => a.actorUserId)).toEqual([
      cast.editor,
    ])
    expect(nudges).toEqual([cast.doc])
    // 2回目（ほかの人でも）は 409。
    const again = await call(session(cast.owner), answerPath(id), { choice: 0 })
    expect(again.status).toBe(409)
    expect(((await again.json()) as { error: string }).error).toBe('question_closed')
    expect(nudges).toEqual([cast.doc])
  })

  test('commenters, viewers and outsiders cannot answer (not found); agents cannot answer (people only)', async () => {
    const { db, cast, call, ask, agent, nudges } = await setup()
    const id = await ask()
    for (const who of [cast.commenter, cast.viewer, cast.guestViewer, cast.outsider]) {
      expect((await call(session(who), answerPath(id), { choice: 0 })).status).toBe(404)
    }
    expect((await call(agent, answerPath(id), { choice: 0 })).status).toBe(403)
    const [row] = await db.select().from(questions).where(eq(questions.id, id))
    expect(row?.status).toBe('pending')
    expect(nudges).toEqual([])
  })

  test('bad bodies are refused: two kinds at once, a wrong option, text when not allowed, an unknown id', async () => {
    const { cast, call, ask } = await setup()
    const id = await ask()
    const editor = session(cast.editor)
    expect((await call(editor, answerPath(id), { choice: 0, text: 'x' })).status).toBe(422)
    expect((await call(editor, answerPath(id), 'not json')).status).toBe(422)
    expect((await call(editor, answerPath(id), { choice: 5 })).status).toBe(422)
    expect((await call(editor, answerPath(id), { choice: -1 })).status).toBe(422)
    const text = await call(editor, answerPath(id), { text: 'my own' })
    expect(((await text.json()) as { error: string }).error).toBe('text_not_allowed')
    expect((await call(editor, answerPath('no-such-question'), { choice: 0 })).status).toBe(404)
    expect((await call(editor, answerPath(id), 'x'.repeat(9000))).status).toBe(413)
  })

  test('a written answer (when allowed) and closing without answering', async () => {
    const { db, cast, call, ask } = await setup()
    const a = await ask({ allowOther: true, prompt: 'a' })
    const b = await ask({ prompt: 'b' })
    expect((await call(session(cast.editor), answerPath(a), { text: 'Use both' })).status).toBe(200)
    expect((await call(session(cast.owner), answerPath(b), { decline: true })).status).toBe(200)
    const rows = await db.select().from(questions)
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect([byId.get(a)?.answerText, byId.get(a)?.answeredBy]).toEqual(['Use both', cast.editor])
    expect([byId.get(b)?.status, byId.get(b)?.answeredBy]).toEqual(['declined', cast.owner])
  })

  test('an expired card cannot be answered and is not listed', async () => {
    const { db, cast, call, ask } = await setup()
    const id = await ask()
    await db
      .update(questions)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(questions.id, id))
    expect((await call(session(cast.editor), answerPath(id), { choice: 0 })).status).toBe(409)
    const res = await call(session(cast.editor), list(cast.doc))
    expect(((await res.json()) as { questions: unknown[] }).questions).toEqual([])
  })
})
