import { expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { SYSTEM_ACTOR } from '../db/actor'
import { artifacts, events, shares } from '../db/schema'
import { seedArtifact, seedLinkShare, seedShare } from '../db/seed'
import { json, makeWorld } from './comments-kit.test'
import { ALL_EVENTS_SETTLE_MS, appendEvent, readAllEvents } from './events'

const eventPath = (id: string, query = '') => `/api/artifacts/${id}/events${query}`
const past = () => Date.now() - ALL_EVENTS_SETTLE_MS - 1000

const readMatrix = {
  owner: 200,
  editor: 200,
  commenter: 404,
  viewer: 404,
  admin: 404,
  orgOwner: 404,
  member: 404,
  outsider: 404,
  guestEditor: 200,
  guestCommenter: 404,
  guestViewer: 404,
  guestNoShare: 404,
  removed: 404,
  inactive: 403,
  keyCommenter: 404,
  keyEditor: 200,
  keyViewer: 404,
  keyMember: 404,
  keyReadOnly: 404,
  keyRevoked: 401,
  keyExpired: 401,
  oauthCommenter: 404,
  oauthEditor: 200,
  oauthViewer: 404,
  oauthReadOnly: 404,
  oauthRevoked: 401,
} as const

test('the document and cross-document feeds both apply the event permission for each role and credential', async () => {
  const { as, cast, db, people } = await makeWorld()
  const foreignDoc = await seedArtifact(db, { orgId: cast.otherOrgId, ownerId: cast.outsider })
  const now = past()
  await db.insert(events).values([
    {
      artifactId: cast.doc,
      seq: 1,
      type: 'thread.created',
      payload: { sentinel: 'visible' },
      ...SYSTEM_ACTOR,
      createdAt: now,
    },
    {
      artifactId: foreignDoc,
      seq: 1,
      type: 'thread.created',
      payload: { sentinel: 'foreign' },
      ...SYSTEM_ACTOR,
      createdAt: now,
    },
    {
      artifactId: cast.trashed,
      seq: 1,
      type: 'thread.created',
      payload: { sentinel: 'trashed' },
      ...SYSTEM_ACTOR,
      createdAt: now,
    },
  ])
  for (const [who, status] of Object.entries(readMatrix)) {
    const actor = as(people[who])
    const response = await actor.get(eventPath(cast.doc))
    expect(response.status).toBe(status)
    if (status === 200) expect((await json(response)).events.map((e) => e.payload.sentinel)).toEqual(['visible'])
    else {
      const missing = await actor.get(eventPath('missing'))
      expect(missing.status).toBe(status)
      expect(await json(missing)).toEqual(await json(response))
    }
    const all = await json(await actor.get('/api/events'))
    const expected = status === 200 ? ['visible'] : who === 'outsider' ? ['foreign'] : []
    expect(all.events.map((e) => e.payload.sentinel)).toEqual(expected)
  }
  const link = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
  const anonymous = as(null)
  expect((await anonymous.get(eventPath(cast.doc, `?token=${link.token}`))).status).toBe(401)
  expect((await anonymous.get('/api/events')).status).toBe(401)
})

test('one-artifact feed walks the sequence without missing or repeating a committed write', async () => {
  const { as, cast, db, people } = await makeWorld()
  const owner = as(people.owner)
  const writes = Array.from({ length: 31 }, (_, number) =>
    appendEvent(db, { artifactId: cast.doc, type: 'version.created', payload: { number }, actor: SYSTEM_ACTOR }),
  )
  await Promise.all(writes)
  let after = 0
  const walked: number[] = []
  for (;;) {
    const response = await owner.get(eventPath(cast.doc, `?limit=7&after=${after}`))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const page = await json(response)
    walked.push(...page.events.map((e) => e.seq))
    after = page.next
    if (!page.more) break
  }
  expect(walked).toEqual(Array.from({ length: 31 }, (_, index) => index + 1))
  expect(await json(await owner.get(eventPath(cast.doc, `?after=${after}`)))).toEqual({
    events: [],
    next: 31,
    more: false,
  })
})

test('global cursor breaks ties by artifact and seq, then resumes with fresh access checks', async () => {
  const { as, cast, db, people } = await makeWorld()
  const firstDoc = await seedArtifact(db, { id: 'a-test', orgId: cast.orgId, ownerId: cast.owner })
  const secondDoc = await seedArtifact(db, { id: 'b-test', orgId: cast.orgId, ownerId: cast.owner })
  const share = await seedShare(db, {
    artifactId: secondDoc,
    userId: cast.editor,
    role: 'editor',
    createdBy: cast.owner,
  })
  await seedShare(db, { artifactId: firstDoc, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  const now = past()
  for (const artifactId of [secondDoc, firstDoc]) {
    for (const seq of [2, 1]) {
      await db
        .insert(events)
        .values({ artifactId, seq, type: 'version.created', payload: {}, ...SYSTEM_ACTOR, createdAt: now })
    }
  }
  const editor = as(people.editor)
  const one = await json(await editor.get('/api/events?limit=1'))
  const two = await json(await editor.get(`/api/events?limit=2&cursor=${one.next}`))
  expect(one.events.map((e) => [e.artifactId, e.seq])).toEqual([[firstDoc, 1]])
  expect(one.more).toBe(true)
  expect(two.events.map((e) => [e.artifactId, e.seq])).toEqual([
    [firstDoc, 2],
    [secondDoc, 1],
  ])
  expect(two.more).toBe(true)
  await db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.id, share))
  expect(await json(await editor.get(`/api/events?cursor=${two.next}`))).toEqual({
    events: [],
    next: two.next,
    more: false,
  })
  expect((await editor.get(eventPath(secondDoc))).status).toBe(404)
  await db.update(artifacts).set({ deletedAt: Date.now(), deletedBy: cast.owner }).where(eq(artifacts.id, firstDoc))
  expect((await editor.get(eventPath(firstDoc))).status).toBe(404)
})

test('the global feed holds new rows until the clock window passes, while the per-document feed does not', async () => {
  const { as, cast, db, people } = await makeWorld()
  const owner = as(people.owner)
  const empty = await json(await owner.get('/api/events'))
  expect(empty).toEqual({ events: [], next: '0', more: false })
  const cursor = (await json(await owner.get('/api/events?cursor=now'))).next
  await appendEvent(db, { artifactId: cast.doc, type: 'version.created', payload: { id: 1 }, actor: SYSTEM_ACTOR })
  expect((await json(await owner.get(eventPath(cast.doc)))).events).toHaveLength(1)
  expect((await json(await owner.get(`/api/events?cursor=${cursor}`))).events).toEqual([])
  const ready = await readAllEvents(db, people.owner, { cursor, settleMs: 0 })
  expect(ready).toMatchObject({ events: [{ seq: 1, payload: { id: 1 } }], more: false })
})

test('invalid pagination is refused after authorization on a single artifact', async () => {
  const { as, cast, people } = await makeWorld()
  for (const query of ['?after=-1', '?after=9007199254740992', '?limit=0', '?limit=501', '?limit=1.5']) {
    expect((await as(people.owner).get(eventPath(cast.doc, query))).status).toBe(422)
    expect((await as(people.viewer).get(eventPath(cast.doc, query))).status).toBe(404)
  }
  for (const query of ['?cursor=', '?cursor=not-a-cursor', '?cursor=9007199254740992', '?limit=0']) {
    expect((await as(people.owner).get(`/api/events${query}`)).status).toBe(422)
  }
})
