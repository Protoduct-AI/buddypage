import type { Page, Route } from '@playwright/test'
import type { Person, SharedArtifact } from './doc-api'

// 質問のカードの API の代わり（T2a-10。e2e/doc-ask）。本物の決まりは packages/api の routes/questions.ts と
// そのテスト。ここは、画面の動きを見るための小さな代わり: 編集できる人（持ち主・編集）だけに一覧と答えを通し、ほかは
// 404。答えたら、本体と同じく部屋に合図を送る（room-relay の `questions()`）。中身は架空の例。
//
// `openAs`（doc-api.ts）の後に呼ぶ。Playwright は、後に足した route を先に使うので、ここで答えない道は `fallback` で
// doc-api.ts に回す。

export interface FakeQuestion {
  id: string
  prompt: string
  options: { label: string; description: string | null }[]
  allowOther: boolean
  status: 'pending' | 'answered' | 'declined'
  createdAt: number
  expiresAt: number
  askedBy: { kind: 'agent'; userId: string; name: string; agentName: string | null }
  answer?: unknown
  answeredBy?: string
}

export interface QuestionServer {
  questions: FakeQuestion[]
  /** 一覧を読んだ人（読めない人が読みに来ていないかを見る）。 */
  reads: string[]
}

export const questionServer = (): QuestionServer => ({ questions: [], reads: [] })

/** エージェントが質問を出した（本体の ask_user と同じく、部屋に合図を送る）。 */
export function agentAsks(shared: SharedArtifact, server: QuestionServer, q: Partial<FakeQuestion> & { id: string }) {
  const now = Date.now()
  server.questions.push({
    prompt: '質問',
    options: [
      { label: 'はい', description: null },
      { label: 'いいえ', description: null },
    ],
    allowOther: false,
    status: 'pending',
    createdAt: now,
    expiresAt: now + 10 * 60_000,
    askedBy: { kind: 'agent', userId: 'u-ume', name: 'うめ', agentName: 'Writer App' },
    ...q,
  })
  return shared.relay.questions()
}

export async function answerQuestions(page: Page, shared: SharedArtifact, server: QuestionServer, person: Person) {
  const role =
    person.id === shared.artifact.owner.id
      ? 'owner'
      : (shared.members.find((m) => m.person.id === person.id)?.role ?? 'viewer')
  const canEdit = role === 'owner' || role === 'editor'
  await page.route('**/api/**', async (route: Route) => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body })
    if (url.pathname === `/api/artifacts/${shared.artifact.id}/questions` && method === 'GET') {
      server.reads.push(person.id)
      if (!canEdit) return json({ error: 'not_found', message: '', fix: '' }, 404)
      return json({ questions: server.questions.filter((q) => q.status === 'pending') })
    }
    const m = /^\/api\/questions\/([^/]+)\/answer$/.exec(url.pathname)
    if (m && method === 'POST') {
      if (!canEdit) return json({ error: 'not_found', message: '', fix: '' }, 404)
      const q = server.questions.find((x) => x.id === m[1])
      if (!q) return json({ error: 'not_found', message: '', fix: '' }, 404)
      if (q.status !== 'pending') return json({ error: 'question_closed', message: '', fix: '' }, 409)
      const body = JSON.parse(route.request().postData() ?? '{}')
      q.status = body.decline === true ? 'declined' : 'answered'
      q.answer = body
      q.answeredBy = person.id
      await json({ id: q.id, status: q.status, answeredAt: Date.now() })
      shared.relay.questions()
      return
    }
    return route.fallback()
  })
}
