// 質問のカードの芯（T2a-10。SPEC v05 の T2a-10 の行と6章）: 文字を無害にする、出せる数の上限、1回だけ答える、
// 答えた人を残す、時間で「答えなし」、片づけ、エージェントの名前の出し分け、表の CHECK。
import { describe, expect, test } from 'bun:test'
import { and, eq, sql } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import type { Person } from '../types'
import {
  type AgentPerson,
  QUESTION_KEEP_MS,
  QUESTION_LIMITS,
  answerQuestion,
  askQuestion,
  cleanAsk,
  isAskProblem,
  listPendingCards,
  readQuestion,
  sweepQuestions,
} from './questions'
import { auditLog, questions } from './schema'
import { seedApiKey, seedArtifact, seedCast, seedOAuthGrant, seedUser } from './seed'

const NOW = 1_800_000_000_000
const MIN = 60_000

const okAsk = (prompt = 'どちらの構成にしますか？', options: string[] = ['章ごと', '時系列']) => {
  const clean = cleanAsk({ prompt, options })
  if (isAskProblem(clean)) throw new Error(clean.error)
  return clean
}

async function world() {
  const db = makeDb()
  const cast = await seedCast(db)
  const agent = async (userId: string, via: 'api_key' | 'oauth' = 'api_key', name?: string) => {
    const credentialId =
      via === 'api_key'
        ? await seedApiKey(db, { userId, ...(name ? { name } : {}) })
        : await seedOAuthGrant(db, { userId, ...(name ? { clientName: name } : {}) })
    return { via, userId, credentialId, scopes: ['artifacts:read', 'artifacts:write'] } as AgentPerson
  }
  const ask = (
    person: AgentPerson,
    o: { artifactId?: string; key?: string | null; now?: number; prompt?: string } = {},
  ) =>
    askQuestion(
      db,
      person,
      {
        artifactId: o.artifactId ?? cast.doc,
        ask: okAsk(o.prompt),
        timeoutMinutes: 10,
        idempotencyKey: o.key ?? null,
      },
      o.now ?? NOW,
    )
  return { db, cast, agent, ask }
}

describe('cleanAsk — the question and the options are made harmless before they are kept', () => {
  test('characters you cannot see are removed: direction overrides, zero width, tags, control characters', () => {
    const clean = cleanAsk({
      prompt: 'Pick\u202E one\u200B\u0007 please\u{E0041}',
      options: ['A\u2066pprove\u2069', 'Re\u00ADject\u0000'],
    })
    if (isAskProblem(clean)) throw new Error(clean.error)
    expect(clean.prompt).toBe('Pick one please')
    expect(clean.options.map((o) => o.label)).toEqual(['Approve', 'Reject'])
  })

  test('labels become one line; the question keeps at most one blank line; CRLF becomes LF', () => {
    const clean = cleanAsk({
      prompt: 'Line one\r\n\r\n\r\n\r\nLine two\rthree   spaced',
      options: ['first\nline\tand more', { label: ' second ', description: 'why\nthis\r\none' }],
    })
    if (isAskProblem(clean)) throw new Error(clean.error)
    expect(clean.prompt).toBe('Line one\n\nLine two\nthree spaced')
    expect(clean.options).toEqual([
      { label: 'first line and more', description: null },
      { label: 'second', description: 'why this one' },
    ])
  })

  test('markup stays as plain characters (the screen shows it as text, never as HTML)', () => {
    const clean = cleanAsk({ prompt: '<b>bold</b>?', options: ['<script>alert(1)</script>', '[link](javascript:x)'] })
    if (isAskProblem(clean)) throw new Error(clean.error)
    expect(clean.options[0]?.label).toBe('<script>alert(1)</script>')
    expect(clean.options[1]?.label).toBe('[link](javascript:x)')
  })

  test('refuses an empty question, too few or too many options, empty, too long or repeated options', () => {
    const L = QUESTION_LIMITS
    const code = (input: Parameters<typeof cleanAsk>[0]) => {
      const r = cleanAsk(input)
      return isAskProblem(r) ? r.error : 'ok'
    }
    expect(code({ prompt: '\u200B \n', options: ['a', 'b'] })).toBe('question_empty')
    expect(code({ prompt: 'x'.repeat(L.promptChars + 1), options: ['a', 'b'] })).toBe('question_too_long')
    expect(code({ prompt: 'x'.repeat(L.promptChars), options: ['a', 'b'] })).toBe('ok')
    expect(code({ prompt: 'q', options: ['a'] })).toBe('options_count')
    expect(code({ prompt: 'q', options: ['1', '2', '3', '4', '5', '6', '7'] })).toBe('options_count')
    expect(code({ prompt: 'q', options: ['a', '\u202E\u200B'] })).toBe('option_empty')
    expect(code({ prompt: 'q', options: ['a', 'b'.repeat(L.labelChars + 1)] })).toBe('option_too_long')
    expect(code({ prompt: 'q', options: ['a', { label: 'b', description: 'd'.repeat(L.descriptionChars + 1) }] })).toBe(
      'option_too_long',
    )
    // 見えない字を除くと同じになる選択肢も、重なりとして断る（見た目で区別できない2つを出させない）。
    expect(code({ prompt: 'q', options: ['Yes', 'y\u200Bes'] })).toBe('option_duplicate')
  })
})

describe('askQuestion — limits on how many cards can be out', () => {
  test(`a document holds at most ${QUESTION_LIMITS.pendingPerArtifact} open questions; closed and expired ones do not count`, async () => {
    const { db, cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const made: string[] = []
    for (let i = 0; i < QUESTION_LIMITS.pendingPerArtifact; i++) {
      const r = await ask(a, { prompt: `q${i}` })
      expect(r.ok).toBe(true)
      if (r.ok) made.push(r.question.id)
    }
    expect(await ask(a)).toEqual({ ok: false, reason: 'limit_artifact' })
    // 1つ答えると、もう1つ出せる。
    expect((await answerQuestion(db, answerInput(cast, made[0] as string, cast.editor), NOW)).ok).toBe(true)
    expect((await ask(a)).ok).toBe(true)
    expect(await ask(a)).toEqual({ ok: false, reason: 'limit_artifact' })
    // 期限を過ぎたものは、待っている数に入らない。
    expect((await ask(a, { now: NOW + 11 * MIN })).ok).toBe(true)
  })

  test(`one connection holds at most ${QUESTION_LIMITS.pendingPerCredential} open questions across documents`, async () => {
    const { db, cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const docs = await Promise.all(
      Array.from({ length: 4 }, () => seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })),
    )
    let made = 0
    for (const d of docs) {
      for (let i = 0; i < QUESTION_LIMITS.pendingPerArtifact && made < QUESTION_LIMITS.pendingPerCredential; i++) {
        expect((await ask(a, { artifactId: d })).ok).toBe(true)
        made++
      }
    }
    expect(made).toBe(QUESTION_LIMITS.pendingPerCredential)
    expect(await ask(a, { artifactId: docs[3] })).toEqual({ ok: false, reason: 'limit_credential' })
    // ほかの鍵（同じ人）は、別に数える。
    expect((await ask(await agent(cast.owner), { artifactId: docs[3] })).ok).toBe(true)
  })

  test(`one person's keys can ask at most ${QUESTION_LIMITS.perUserPerHour} questions an hour`, async () => {
    const { db, cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const b = await agent(cast.owner, 'oauth')
    for (let i = 0; i < QUESTION_LIMITS.perUserPerHour; i++) {
      // 出しては時間切れにして、待っている数の上限に当たらないようにする。
      const r = await ask(i % 2 === 0 ? a : b, { now: NOW + i })
      expect(r.ok).toBe(true)
      if (r.ok)
        await db
          .update(questions)
          .set({ expiresAt: NOW + i })
          .where(eq(questions.id, r.question.id))
    }
    expect(await ask(a, { now: NOW + 100 })).toEqual({ ok: false, reason: 'limit_hourly' })
    expect((await ask(a, { now: NOW + 60 * MIN + 1 })).ok).toBe(true)
  })

  test('asking at the same time never goes past the limit (counting and adding are one statement)', async () => {
    const { db, cast, agent, ask } = await world()
    const people = await Promise.all(Array.from({ length: 8 }, () => agent(cast.owner)))
    const results = await Promise.all(people.map((p, i) => ask(p, { prompt: `q${i}` })))
    expect(results.filter((r) => r.ok).length).toBe(QUESTION_LIMITS.pendingPerArtifact)
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)` })
      .from(questions)
      .where(eq(questions.artifactId, cast.doc))
    expect(n).toBe(QUESTION_LIMITS.pendingPerArtifact)
  })

  test('the same idempotency key returns the first question; another question with it is refused', async () => {
    const { cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const first = await ask(a, { key: 'k-1' })
    const again = await ask(a, { key: 'k-1' })
    if (!first.ok || !again.ok) throw new Error('should be ok')
    expect(again.question.id).toBe(first.question.id)
    expect(again.replayed).toBe(true)
    expect(await ask(a, { key: 'k-1', prompt: 'something else?' })).toEqual({ ok: false, reason: 'key_reused' })
    // ほかの鍵の同じキーとは、ぶつからない。
    const other = await ask(await agent(cast.owner), { key: 'k-1' })
    expect(other.ok && other.question.id !== first.question.id).toBe(true)
  })
})

const answerInput = (
  cast: { doc: string; orgId: string },
  id: string,
  userId: string,
  answer: Parameters<typeof answerQuestion>[1]['answer'] = { kind: 'choice', index: 1 },
) => ({ id, artifactId: cast.doc, orgId: cast.orgId, userId, answer })

describe('answerQuestion — once, by a person, recorded', () => {
  test('keeps who answered and when, and an audit row with IDs only (no question or answer text)', async () => {
    const { db, cast, agent, ask } = await world()
    const r = await ask(await agent(cast.owner))
    if (!r.ok) throw new Error('ask failed')
    const answered = await answerQuestion(db, answerInput(cast, r.question.id, cast.editor), NOW + 5)
    expect(answered.ok).toBe(true)
    const row = await readQuestion(db, r.question.id, NOW + 6)
    expect(row?.status).toBe('answered')
    expect(row?.answerIndex).toBe(1)
    expect(row?.answeredBy).toBe(cast.editor)
    expect(row?.answeredAt).toBe(NOW + 5)
    const audit = await db.select().from(auditLog).where(eq(auditLog.targetId, r.question.id))
    expect(audit.length).toBe(1)
    expect(audit[0]?.action).toBe('question.answer')
    expect(audit[0]?.actorUserId).toBe(cast.editor)
    expect(audit[0]?.detail).toEqual({ choice: 1 })
    expect(JSON.stringify(audit[0])).not.toContain('構成')
  })

  test('a second answer, an answer after the time ran out, and a wrong option are refused', async () => {
    const { db, cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const r1 = await ask(a, { prompt: 'one' })
    const r2 = await ask(a, { prompt: 'two' })
    if (!r1.ok || !r2.ok) throw new Error('ask failed')
    expect((await answerQuestion(db, answerInput(cast, r1.question.id, cast.editor), NOW)).ok).toBe(true)
    expect(await answerQuestion(db, answerInput(cast, r1.question.id, cast.owner), NOW)).toEqual({
      ok: false,
      reason: 'closed',
    })
    expect(
      await answerQuestion(db, answerInput(cast, r2.question.id, cast.editor, { kind: 'choice', index: 2 }), NOW),
    ).toEqual({ ok: false, reason: 'bad_choice' })
    expect(
      await answerQuestion(db, answerInput(cast, r2.question.id, cast.editor, { kind: 'text', text: 'mine' }), NOW),
    ).toEqual({ ok: false, reason: 'text_not_allowed' })
    expect(await answerQuestion(db, answerInput(cast, r2.question.id, cast.editor), NOW + 10 * MIN)).toEqual({
      ok: false,
      reason: 'closed',
    })
    // その場で「答えなし」になっている。
    expect((await readQuestion(db, r2.question.id, NOW + 10 * MIN))?.status).toBe('expired')
    // 答えた人が残っているのは、1人目だけ。
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'question.answer'))
    expect(audits.map((a) => a.actorUserId)).toEqual([cast.editor])
  })

  test('two people answering at the same moment: exactly one wins', async () => {
    const { db, cast, agent, ask } = await world()
    const r = await ask(await agent(cast.owner))
    if (!r.ok) throw new Error('ask failed')
    const results = await Promise.all(
      [cast.editor, cast.owner, cast.guestEditor].map((who, i) =>
        answerQuestion(db, answerInput(cast, r.question.id, who, { kind: 'choice', index: i % 2 }), NOW),
      ),
    )
    expect(results.filter((x) => x.ok).length).toBe(1)
    const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, r.question.id))
    expect(audits.length).toBe(1)
  })

  test('a written answer is cleaned and only taken when the question allows it; declining keeps who closed it', async () => {
    const { db, cast, agent } = await world()
    const a = await agent(cast.owner)
    const allow = cleanAsk({ prompt: 'q', options: ['a', 'b'], allow_other: true })
    if (isAskProblem(allow)) throw new Error('bad')
    const r = await askQuestion(
      db,
      a,
      { artifactId: cast.doc, ask: allow, timeoutMinutes: 10, idempotencyKey: null },
      NOW,
    )
    const r2 = await askQuestion(
      db,
      a,
      { artifactId: cast.doc, ask: okAsk('declined?'), timeoutMinutes: 10, idempotencyKey: null },
      NOW,
    )
    if (!r.ok || !r2.ok) throw new Error('ask failed')
    expect(
      await answerQuestion(
        db,
        answerInput(cast, r.question.id, cast.editor, { kind: 'text', text: '\u202E\u200B ' }),
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'text_invalid' })
    const done = await answerQuestion(
      db,
      answerInput(cast, r.question.id, cast.editor, { kind: 'text', text: 'Neither\u202E, use\u200B both' }),
      NOW,
    )
    expect(done.ok && done.question.answerText).toBe('Neither, use both')
    const declined = await answerQuestion(db, answerInput(cast, r2.question.id, cast.owner, { kind: 'decline' }), NOW)
    expect(declined.ok && [declined.question.status, declined.question.answeredBy]).toEqual(['declined', cast.owner])
  })
})

describe('listPendingCards — who asked, shown by the one rule (SPEC v05 5)', () => {
  test('the agent mark and the person who asked; the API key name only to org members, the OAuth client name to all', async () => {
    const { db, cast, agent, ask } = await world()
    await db
      .update((await import('./schema')).users)
      .set({ name: 'Owner Person' })
      .where(eq((await import('./schema')).users.id, cast.owner))
    expect((await ask(await agent(cast.owner, 'api_key', 'my private key note'), { prompt: 'by key' })).ok).toBe(true)
    expect(
      (await ask(await agent(cast.owner, 'oauth', 'Writer\u202E App'), { prompt: 'by oauth', now: NOW + 1 })).ok,
    ).toBe(true)
    const forMember = await listPendingCards(db, cast.doc, cast.editor, NOW + 1)
    const forGuest = await listPendingCards(db, cast.doc, cast.guestEditor, NOW + 1)
    expect(forMember.map((c) => [c.prompt, c.askedBy])).toEqual([
      ['by key', { kind: 'agent', userId: cast.owner, name: 'Owner Person', agentName: 'my private key note' }],
      ['by oauth', { kind: 'agent', userId: cast.owner, name: 'Owner Person', agentName: 'Writer App' }],
    ])
    expect(forGuest.map((c) => c.askedBy.agentName)).toEqual([null, 'Writer App'])
  })

  test('closed and expired cards are not listed', async () => {
    const { db, cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const r1 = await ask(a, { prompt: 'answered' })
    await ask(a, { prompt: 'open' })
    if (!r1.ok) throw new Error('ask failed')
    await answerQuestion(db, answerInput(cast, r1.question.id, cast.editor), NOW)
    expect((await listPendingCards(db, cast.doc, cast.editor, NOW)).map((c) => c.prompt)).toEqual(['open'])
    expect(await listPendingCards(db, cast.doc, cast.editor, NOW + 10 * MIN)).toEqual([])
  })
})

describe('the table and the sweep', () => {
  test('only agents can be the asker; the answer columns must agree with the status', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    const cast = await seedCast(db)
    const base = {
      artifactId: cast.doc,
      prompt: 'q',
      options: [{ label: 'a' }, { label: 'b' }],
      expiresAt: NOW,
    }
    const person = { actorVia: 'session', actorUserId: user, actorCredentialId: null, requestedBy: null } as const
    const refused = async (run: PromiseLike<unknown>, because: RegExp) => {
      let error: unknown = null
      try {
        await run
      } catch (e) {
        error = e
      }
      const messages: string[] = []
      for (let e: unknown = error; e instanceof Error; e = e.cause) messages.push(e.message)
      expect(messages.join(' | ')).toMatch(because)
    }
    await refused(db.insert(questions).values({ ...base, ...person }), /questions_agent_chk/)
    const agentCols = { actorVia: 'api_key', actorUserId: user, actorCredentialId: 'k', requestedBy: user } as const
    await refused(
      db.insert(questions).values({ ...base, ...agentCols, status: 'answered', answeredBy: user, answeredAt: NOW }),
      /questions_answer_chk/,
    )
    await refused(
      db.insert(questions).values({ ...base, ...agentCols, options: [{ label: 'only one' }] }),
      /questions_options_chk/,
    )
    await refused(
      db.insert(questions).values({ ...base, ...agentCols, status: 'declined' }),
      /questions_answered_by_chk/,
    )
    await db.insert(questions).values({ ...base, ...agentCols })
  })

  test('the sweep closes overdue cards and removes finished ones after 30 days', async () => {
    const { db, cast, agent, ask } = await world()
    const a = await agent(cast.owner)
    const old = await ask(a, { prompt: 'old' })
    const fresh = await ask(a, { prompt: 'fresh', now: NOW + QUESTION_KEEP_MS + MIN })
    if (!old.ok || !fresh.ok) throw new Error('ask failed')
    await sweepQuestions(db, NOW + 11 * MIN)
    expect((await db.select().from(questions).where(eq(questions.id, old.question.id)))[0]?.status).toBe('expired')
    await sweepQuestions(db, NOW + 10 * MIN + QUESTION_KEEP_MS)
    const left = await db.select({ id: questions.id }).from(questions)
    expect(left.map((r) => r.id)).toEqual([fresh.question.id])
    expect(
      (
        await db
          .select()
          .from(questions)
          .where(and(eq(questions.id, fresh.question.id)))
      )[0]?.status,
    ).toBe('pending')
  })
})

// 型だけの確かめ: 人（セッション）は AgentPerson にならない。
const _sessionIsNotAgent = (p: Person) => (p.via === 'session' ? null : (p satisfies AgentPerson))
void _sessionIsNotAgent
