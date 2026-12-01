// メンション（T2b-7。SPEC v08 3章の T2b-7 の行）の経路。芯は db/mentions.ts。
//
// 経路（app.ts が `/api` の下に付ける）:
//   GET  /api/artifacts/:id/mentionable?q=&in=body|comment   `@` の候補（その文書を今見られる人。ID と表示名だけ）
//   GET  /api/artifacts/:id/people?ids=a,b                   チップの名前（今見られる人の分だけ。ほかは答えに入らない）
//   POST /api/artifacts/:id/mentions  { people: [...] }      本文にチップを入れた人が、知らせを頼む
//
// 決まり:
// - **人だけ**（セッション）。エージェントは MCP の道具（find_people、doc_create・doc_edit）を使う。
// - 候補を見られるのは、そこにメンションを書ける人だけ: 本文は `content.edit`、コメントは `comment.write`。
//   名前を引けるのは、その文書を読める人（`artifact.read`）。どれも、できない人には、無い文書と同じ答え。
// - 答えは ID と表示名だけ（メールは出さない）。見られない人は、候補にも名前にも出ない（`people` の答えに入らない）。
// - 知らせを頼む口は、**部屋の今の中身に、その人のチップがあること**を確かめる（チップの無い知らせは出さない）。
//   知らせるのは、今見られる人で、自分でない人。同じ文書の読んでいない知らせは1つにまとまる（何度頼んでも増えない）。
//   **共有は広げない**（この経路は、共有の表を読むだけ）。

import { API_STATUS, apiError } from '@app/shared'
import { mentionedPeople, isPersonId } from '@app/editor'
import { eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { type AccessDecision, authorizeWith, denyResponse } from '../authz'
import { actorOf } from '../db/actor'
import { MENTION_LIMITS, type MentionPlace, mentionCandidates, notifyMentions, viewersAmong } from '../db/mentions'
import { artifacts } from '../db/schema'
import { readRoom } from '../doc/read/room'
import { writeLimit } from '../lib/write-limit'
import type { AppEnv } from '../types'

export const mentionRoutes = new Hono<AppEnv>()

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** 部屋を読む口（テストが差し替える）。 */
export const MENTION_ROOM: { read: typeof readRoom } = { read: readRoom }

const noStore = createMiddleware<AppEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  await next()
})

const peopleOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('person').via !== 'session') {
    return c.json(
      apiError(
        'people_only',
        'Only people use this. Agents: use the find_people tool, and write @[name](person:ID) in Markdown.',
      ),
      API_STATUS.forbidden,
    )
  }
  await next()
})

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

/** 役割が足りない人には、無いのと同じ答え（その文書があることも、だれが見られるかも教えない）。 */
function refuse(c: Context<AppEnv>, decision: Exclude<AccessDecision, { ok: true }>) {
  if (decision.outcome === 'deny' && decision.reason === 'role_insufficient') return notFound(c)
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

async function gate(c: Context<AppEnv>, action: 'content.edit' | 'comment.write' | 'artifact.read', now: number) {
  const id = c.req.param('id') ?? ''
  if (!ID_RE.test(id)) return { response: notFound(c) }
  const db = c.get('db')
  const { decision, extras } = await authorizeWith(
    db,
    c.get('person'),
    id,
    action,
    now,
    db.select({ kind: artifacts.kind }).from(artifacts).where(eq(artifacts.id, id)).limit(1),
  )
  if (!decision.ok) return { response: refuse(c, decision) }
  const kind = extras[0][0]?.kind
  if (!kind) return { response: notFound(c) }
  return { id, kind }
}

mentionRoutes.get('/artifacts/:id/mentionable', noStore, peopleOnly, async (c) => {
  const now = Date.now()
  const place: MentionPlace = c.req.query('in') === 'comment' ? 'comment' : 'body'
  const g = await gate(c, place === 'body' ? 'content.edit' : 'comment.write', now)
  if ('response' in g) return g.response
  const query = (c.req.query('q') ?? '').slice(0, MENTION_LIMITS.queryMax)
  const people = await mentionCandidates(c.get('db'), {
    artifactId: g.id,
    callerId: c.get('person').userId,
    query,
    place,
    now,
  })
  return c.json({ people })
})

mentionRoutes.get('/artifacts/:id/people', noStore, peopleOnly, async (c) => {
  const now = Date.now()
  const g = await gate(c, 'artifact.read', now)
  if ('response' in g) return g.response
  const ids = (c.req.query('ids') ?? '')
    .split(',')
    .filter((x) => isPersonId(x))
    .slice(0, MENTION_LIMITS.namesMax)
  const place: MentionPlace = c.req.query('in') === 'comment' ? 'comment' : 'body'
  const viewers = await viewersAmong(c.get('db'), g.id, ids, place, now)
  return c.json({ people: [...viewers].map(([id, name]) => ({ id, name })) })
})

mentionRoutes.post('/artifacts/:id/mentions', noStore, peopleOnly, writeLimit, async (c) => {
  const now = Date.now()
  const g = await gate(c, 'content.edit', now)
  if ('response' in g) return g.response
  const raw = (await c.req.json().catch(() => null)) as unknown
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return c.json(apiError('invalid_json', 'Send { "people": ["…"] }.'), API_STATUS.unprocessable)
  }
  const extra = Object.keys(raw).filter((k) => k !== 'people')
  if (extra.length) {
    return c.json(apiError('unknown_field', `Unknown field: ${extra[0]!.slice(0, 40)}.`), API_STATUS.unprocessable)
  }
  const people = (raw as { people?: unknown }).people
  if (
    !Array.isArray(people) ||
    people.length === 0 ||
    people.length > MENTION_LIMITS.notifyMax ||
    !people.every((p) => isPersonId(p))
  ) {
    return c.json(
      apiError('invalid_people', `Send 1 to ${MENTION_LIMITS.notifyMax} person ids in "people".`),
      API_STATUS.unprocessable,
    )
  }
  if (g.kind !== 'doc') return c.json({ notified: 0 })
  const person = c.get('person')
  // 部屋の今の中身に、その人のチップがあるか（無いチップの知らせは出さない）。
  const read = await MENTION_ROOM.read(c.env, g.id, { userId: person.userId, kind: 'doc' })
  if (!read.ok) {
    return c.json(
      apiError('room_unavailable', 'Could not read the document now.', 'Try again.'),
      API_STATUS.unavailable,
    )
  }
  const inDoc = new Set(mentionedPeople((read.tabs ?? []).flatMap((t) => t.nodes)))
  const wanted = (people as string[]).filter((p) => inDoc.has(p))
  const notified = await notifyMentions(c.get('db'), {
    artifactId: g.id,
    actor: actorOf(person),
    people: wanted,
    place: 'body',
    now,
  })
  // 知らせた数だけを返す（だれに届いたか・だれが見られないかは、答えから分からない）。
  return c.json({ notified: notified.length })
})
