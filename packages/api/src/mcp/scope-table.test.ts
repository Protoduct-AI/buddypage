// T2b-2（SPEC v06 R1）: 前からの範囲の鍵と許可で、全部の道具の「通る・断る」が、返信だけの範囲 `comments:reply` を足す前と
// 1つも変わらないことを、表で確かめる。
//
// 表（`BEFORE`）は、範囲を足す前のコード（main cf4d010）で、このテストを `T2B2_PRINT=1` で回して取ったもの。行は「だれの・
// どの道の・どの範囲の鍵」、列は道具の呼び方、マスは `ok` か、断りの `error` の言葉。前からある範囲の組だけを並べる
// （`comments:reply` を含む行と、足した道具 `upload_image` の列は、下の describe）。表の中身を直すときは、なぜ変わったかを
// 仕様設計に言う。
//
// 本物の OAuth の層と `/mcp` の入口（mcp-kit）、本物の部屋（文書・ボード・スライド）、本物のコメントの経路。行ごとに、
// 新しい文書・ボード・デッキと、エージェントに送ったスレッド・送っていないスレッドを作る（前の行の書き込みが響かない）。
import { describe, expect, mock, test } from 'bun:test'
import type { ApiKeyScope } from '@app/shared'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { comments as commentRoutes } from '../routes/comments'
import { type SnapshotBucket, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import type { AppEnv, Person, SessionPerson } from '../types'

const Room = await loadRoomClass(mock.module)
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

/** 行: だれの（持ち主かコメントの人か）、どの道、どの範囲。前からある範囲の組だけ。 */
export const OLD_ROWS = [
  { who: 'owner', via: 'api_key', scopes: ['artifacts:read'] },
  { who: 'owner', via: 'api_key', scopes: ['artifacts:read', 'artifacts:write'] },
  { who: 'owner', via: 'api_key', scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'] },
  { who: 'owner', via: 'api_key', scopes: ['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'] },
  { who: 'owner', via: 'api_key', scopes: ['artifacts:write'] },
  { who: 'owner', via: 'api_key', scopes: ['artifacts:read', 'sharing:write'] },
  { who: 'owner', via: 'oauth', scopes: ['artifacts:read'] },
  { who: 'owner', via: 'oauth', scopes: ['artifacts:read', 'artifacts:write'] },
  { who: 'owner', via: 'oauth', scopes: ['artifacts:read', 'artifacts:write', 'sharing:write', 'offline_access'] },
  { who: 'owner', via: 'oauth', scopes: ['artifacts:read', 'sharing:write'] },
  { who: 'commenter', via: 'api_key', scopes: ['artifacts:read'] },
  { who: 'commenter', via: 'api_key', scopes: ['artifacts:read', 'artifacts:write'] },
  { who: 'commenter', via: 'oauth', scopes: ['artifacts:read', 'artifacts:write'] },
] as const

export type Row = { who: 'owner' | 'commenter'; via: 'api_key' | 'oauth'; scopes: readonly string[] }
export const rowName = (r: Row) => `${r.who} ${r.via} ${r.scopes.join(' ')}`

/** 列（道具の呼び方）。名前は表の列の名前。 */
export const COLUMNS = [
  'whoami',
  'get_guide',
  'list_artifacts',
  'get_artifact',
  'list_versions',
  'get_events',
  'set_sharing',
  'doc_create',
  'doc_read',
  'doc_edit',
  'restore_version',
  'board_create',
  'board_read',
  'board_edit',
  'slides_create',
  'slides_read',
  'slides_edit',
  'page_create',
  'page_read',
  'page_edit',
  'list_comments',
  'list_comments(inbox)',
  'reply_comment(sent)',
  'reply_comment(not sent)',
  'reply_comment(resolve sent)',
  'ask_user',
  'upload_image',
] as const

/** 小さな PNG（頭のバイトで種類が決まる。中身は確かめない）の base64。 */
export const PNG_BASE64 = Buffer.from(
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
).toString('base64')

/** 範囲を足す前（main cf4d010）の表。`T2B2_PRINT=1` で取った。 */
const BEFORE: Record<string, Record<string, string>> = {
  'owner api_key artifacts:read': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'scope_missing',
    doc_create: 'scope_missing',
    doc_read: 'ok',
    doc_edit: 'scope_missing',
    restore_version: 'scope_missing',
    board_create: 'scope_missing',
    board_read: 'ok',
    board_edit: 'scope_missing',
    slides_create: 'scope_missing',
    slides_read: 'ok',
    slides_edit: 'scope_missing',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'scope_missing',
    'reply_comment(not sent)': 'scope_missing',
    'reply_comment(resolve sent)': 'scope_missing',
    ask_user: 'scope_missing',
  },
  'owner api_key artifacts:read artifacts:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'scope_missing',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'ok',
    restore_version: 'not_found',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'ok',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'ok',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'ok',
  },
  'owner api_key artifacts:read artifacts:write sharing:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'ok',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'ok',
    restore_version: 'not_found',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'ok',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'ok',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'ok',
  },
  'owner api_key artifacts:read artifacts:write sharing:write artifacts:delete': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'ok',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'ok',
    restore_version: 'not_found',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'ok',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'ok',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'ok',
  },
  'owner api_key artifacts:write': {
    whoami: 'http:403',
    get_guide: 'http:403',
    list_artifacts: 'http:403',
    get_artifact: 'http:403',
    list_versions: 'http:403',
    get_events: 'http:403',
    set_sharing: 'http:403',
    doc_create: 'http:403',
    doc_read: 'http:403',
    doc_edit: 'http:403',
    restore_version: 'http:403',
    board_create: 'http:403',
    board_read: 'http:403',
    board_edit: 'http:403',
    slides_create: 'http:403',
    slides_read: 'http:403',
    slides_edit: 'http:403',
    list_comments: 'http:403',
    'list_comments(inbox)': 'http:403',
    'reply_comment(sent)': 'http:403',
    'reply_comment(not sent)': 'http:403',
    'reply_comment(resolve sent)': 'http:403',
    ask_user: 'http:403',
  },
  'owner api_key artifacts:read sharing:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'ok',
    doc_create: 'scope_missing',
    doc_read: 'ok',
    doc_edit: 'scope_missing',
    restore_version: 'scope_missing',
    board_create: 'scope_missing',
    board_read: 'ok',
    board_edit: 'scope_missing',
    slides_create: 'scope_missing',
    slides_read: 'ok',
    slides_edit: 'scope_missing',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'scope_missing',
    'reply_comment(not sent)': 'scope_missing',
    'reply_comment(resolve sent)': 'scope_missing',
    ask_user: 'scope_missing',
  },
  'owner oauth artifacts:read': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'scope_missing',
    doc_create: 'scope_missing',
    doc_read: 'ok',
    doc_edit: 'scope_missing',
    restore_version: 'scope_missing',
    board_create: 'scope_missing',
    board_read: 'ok',
    board_edit: 'scope_missing',
    slides_create: 'scope_missing',
    slides_read: 'ok',
    slides_edit: 'scope_missing',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'scope_missing',
    'reply_comment(not sent)': 'scope_missing',
    'reply_comment(resolve sent)': 'scope_missing',
    ask_user: 'scope_missing',
  },
  'owner oauth artifacts:read artifacts:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'scope_missing',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'ok',
    restore_version: 'not_found',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'ok',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'ok',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'ok',
  },
  'owner oauth artifacts:read artifacts:write sharing:write offline_access': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'ok',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'ok',
    restore_version: 'not_found',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'ok',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'ok',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'ok',
  },
  'owner oauth artifacts:read sharing:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'ok',
    set_sharing: 'ok',
    doc_create: 'scope_missing',
    doc_read: 'ok',
    doc_edit: 'scope_missing',
    restore_version: 'scope_missing',
    board_create: 'scope_missing',
    board_read: 'ok',
    board_edit: 'scope_missing',
    slides_create: 'scope_missing',
    slides_read: 'ok',
    slides_edit: 'scope_missing',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'scope_missing',
    'reply_comment(not sent)': 'scope_missing',
    'reply_comment(resolve sent)': 'scope_missing',
    ask_user: 'scope_missing',
  },
  'commenter api_key artifacts:read': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'not_found',
    set_sharing: 'scope_missing',
    doc_create: 'scope_missing',
    doc_read: 'ok',
    doc_edit: 'scope_missing',
    restore_version: 'scope_missing',
    board_create: 'scope_missing',
    board_read: 'ok',
    board_edit: 'scope_missing',
    slides_create: 'scope_missing',
    slides_read: 'ok',
    slides_edit: 'scope_missing',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'scope_missing',
    'reply_comment(not sent)': 'scope_missing',
    'reply_comment(resolve sent)': 'scope_missing',
    ask_user: 'scope_missing',
  },
  'commenter api_key artifacts:read artifacts:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'not_found',
    set_sharing: 'scope_missing',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'role_insufficient',
    restore_version: 'role_insufficient',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'role_insufficient',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'role_insufficient',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'role_insufficient',
  },
  'commenter oauth artifacts:read artifacts:write': {
    whoami: 'ok',
    get_guide: 'ok',
    list_artifacts: 'ok',
    get_artifact: 'ok',
    list_versions: 'ok',
    get_events: 'not_found',
    set_sharing: 'scope_missing',
    doc_create: 'ok',
    doc_read: 'ok',
    doc_edit: 'role_insufficient',
    restore_version: 'role_insufficient',
    board_create: 'ok',
    board_read: 'ok',
    board_edit: 'role_insufficient',
    slides_create: 'ok',
    slides_read: 'ok',
    slides_edit: 'role_insufficient',
    list_comments: 'ok',
    'list_comments(inbox)': 'ok',
    'reply_comment(sent)': 'ok',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    'reply_comment(resolve sent)': 'ok',
    ask_user: 'role_insufficient',
  },
}

export async function scopeWorld() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const env = {
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  }
  w.setEnv(env)
  const app = new Hono<AppEnv>()
  app.onError(onError)
  const people = new Map<string, Person>()
  app.use('/api/*', async (c, next) => {
    const who = people.get(c.req.header('x-who') ?? '')
    if (!who) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', w.db)
    c.set('person', who)
    return next()
  })
  app.route('/api', commentRoutes)
  /** コメントの経路を、人か、鍵・許可の「誰か」として呼ぶ。 */
  const callAs = async (who: Person, method: string, path: string, body: unknown = {}) => {
    const name = `p${people.size}`
    people.set(name, who)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      { method, headers: { 'x-who': name, 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      env as never,
    )
    return { status: res.status, body: (await res.json().catch(() => null)) as Loose }
  }
  const asPerson = (userId: string, method: string, path: string, body: unknown = {}) =>
    callAs(session(userId), method, path, body)
  /** 持ち主の全部の鍵（下ごしらえと、版の番号を読むため）。 */
  const admin = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])

  /** 1行分の材料: 新しい文書・ボード・デッキ（コメントの人に共有）と、送ったスレッド・送っていないスレッド。 */
  async function fixtures() {
    const doc = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, title: '文書' })
    const board = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board', title: 'ボード' })
    const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: 'デッキ' })
    const page = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page', title: 'ページ' })
    for (const id of [doc, board, deck, page]) {
      await seedShare(w.db, { artifactId: id, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
    }
    const made = async (body: string) => {
      const r = await asPerson(cast.commenter, 'POST', `/artifacts/${doc}/threads`, { body })
      if (r.status !== 201) throw new Error(`thread: ${r.status} ${JSON.stringify(r.body)}`)
      return String(r.body.threadId)
    }
    const sent = await made('ここを直してください')
    const notSent = await made('メモ')
    const s = await asPerson(cast.commenter, 'POST', `/threads/${sent}/send-to-agent`)
    if (s.status !== 200) throw new Error(`send: ${s.status} ${JSON.stringify(s.body)}`)
    return { doc, board, deck, page, sent, notSent }
  }

  async function bearerFor(row: Row): Promise<string> {
    const userId = row.who === 'owner' ? cast.owner : cast.commenter
    if (row.via === 'api_key') return w.key(userId, row.scopes as readonly ApiKeyScope[])
    // 画面で、頼んだ範囲だけに印を付ける（更新の方式を名乗るクライアントには、画面が offline_access を足して見せる）。
    const tokens = await w.connect({ userId, scope: row.scopes.join(' '), scopes: [...row.scopes] })
    const granted = tokens.scope.split(' ').sort()
    // 同意の画面は、読む権限を外せない（足して見せる）。頼んだとおりに付いたことを確かめる。
    const wanted = [...new Set(['artifacts:read', ...row.scopes])].sort()
    if (granted.join(' ') !== wanted.join(' ')) throw new Error(`granted ${granted.join(' ')} for ${rowName(row)}`)
    return tokens.access_token
  }

  /** マスの値: `ok`、道具の断りの言葉、または入口の断り（`http:<状態>`）。 */
  const outcome = (r: { status: number; isError: boolean; error: { error: string } | null; raw: unknown }) =>
    r.isError || r.status !== 200 ? (r.error?.error ?? `http:${r.status}`) : 'ok'

  /** 1行を回して、列ごとの答えを返す。 */
  async function run(row: Row): Promise<Record<string, string>> {
    const f = await fixtures()
    const bearer = await bearerFor(row)
    const version = async (tool: 'doc_read' | 'board_read' | 'slides_read' | 'page_read', id: string) =>
      ((await w.callTool(admin, tool, { id })).data as Loose)?.version as number
    const call = async (name: string, args: Record<string, unknown>) => outcome(await w.callTool(bearer, name, args))
    const out: Record<string, string> = {}
    out.whoami = await call('whoami', {})
    out.get_guide = await call('get_guide', {})
    out.list_artifacts = await call('list_artifacts', {})
    out.get_artifact = await call('get_artifact', { id: f.doc })
    out.list_versions = await call('list_versions', { id: f.doc })
    out.get_events = await call('get_events', { artifactId: f.doc })
    const metaRev = ((await w.callTool(admin, 'get_artifact', { id: f.doc })).data as Loose)?.metaRev as number
    out.set_sharing = await call('set_sharing', {
      id: f.doc,
      metaRev,
      action: 'add',
      subject: { type: 'user', userId: cast.viewer },
      role: 'viewer',
    })
    out.doc_create = await call('doc_create', { title: '新しい', markdown: '本文' })
    out.doc_read = await call('doc_read', { id: f.doc })
    out.doc_edit = await call('doc_edit', {
      id: f.doc,
      base_version: await version('doc_read', f.doc),
      ops: [{ op: 'insert_after', after: null, markdown: '足す' }],
      stream: false,
    })
    out.restore_version = await call('restore_version', { id: f.doc, version: 1 })
    out.board_create = await call('board_create', {
      title: '新しいボード',
      units: [{ type: 'section', id: 'sec_a', title: '課題', notes: ['一つ目'] }],
    })
    out.board_read = await call('board_read', { id: f.board })
    out.board_edit = await call('board_edit', {
      id: f.board,
      base_version: await version('board_read', f.board),
      ops: [{ op: 'add_unit', unit: { type: 'section', id: 'sec_b', title: '案', notes: ['二つ目'] } }],
    })
    out.slides_create = await call('slides_create', {
      title: '新しいデッキ',
      slides: [{ layout: 'title', slots: { title: 'Plan', subtitle: '2027' } }],
    })
    out.slides_read = await call('slides_read', { id: f.deck })
    out.slides_edit = await call('slides_edit', {
      id: f.deck,
      base_version: await version('slides_read', f.deck),
      ops: [{ op: 'add_slide', layout: 'title', slots: { title: 'Next', subtitle: '2028' } }],
    })
    out.page_create = await call('page_create', { title: '新しいページ', format: 'html', source: '<p>Plan</p>' })
    out.page_read = await call('page_read', { id: f.page })
    out.page_edit = await call('page_edit', {
      id: f.page,
      base_version: await version('page_read', f.page),
      ops: [{ op: 'rewrite', source: '<p>Next</p>' }],
    })
    out.list_comments = await call('list_comments', { id: f.doc })
    out['list_comments(inbox)'] = await call('list_comments', {})
    out['reply_comment(sent)'] = await call('reply_comment', { thread_id: f.sent, body: '直しました' })
    out['reply_comment(not sent)'] = await call('reply_comment', { thread_id: f.notSent, body: '直しました' })
    out['reply_comment(resolve sent)'] = await call('reply_comment', { thread_id: f.sent, resolve: true })
    out.ask_user = await call('ask_user', { id: f.doc, question: 'どちら？', options: ['A', 'B'], wait_seconds: 0 })
    out.upload_image = await call('upload_image', { id: f.doc, data: PNG_BASE64 })
    return out
  }

  return { w, cast, run, fixtures, bearerFor, outcome, asPerson, callAs, admin }
}

describe('R1: old keys and grants pass and fail exactly as before comments:reply was added', () => {
  test(
    'every tool, every old scope set (API keys and OAuth, owner and commenter)',
    async () => {
      const s = await scopeWorld()
      const now: Record<string, Record<string, string>> = {}
      for (const row of OLD_ROWS) now[rowName(row)] = await s.run(row)
      if (process.env.T2B2_PRINT === '1') {
        console.log(`BEFORE_TABLE ${JSON.stringify(now)}`)
        return
      }
      expect(Object.keys(BEFORE).length).toBe(OLD_ROWS.length)
      for (const row of OLD_ROWS) {
        const name = rowName(row)
        // 前からある道具の列は、表と1つも変わらない。
        for (const column of Object.keys(BEFORE[name] ?? {})) {
          expect(`${name} | ${column} | ${now[name]?.[column]}`).toBe(`${name} | ${column} | ${BEFORE[name]?.[column]}`)
        }
        // TP-3 のページの道具は、スライドの道具と同じ答え（範囲の無い鍵・役割の足りない人は、同じに断られる）。
        for (const [page, slides] of [
          ['page_create', 'slides_create'],
          ['page_read', 'slides_read'],
          ['page_edit', 'slides_edit'],
        ] as const) {
          expect(`${name} | ${page} | ${now[name]?.[page]}`).toBe(`${name} | ${page} | ${BEFORE[name]?.[slides]}`)
        }
        // 足した道具 upload_image は、本文を書く道具と同じ（doc_edit の列と同じ答え。書ける鍵なら通る）。
        expect(`${name} | upload_image | ${now[name]?.upload_image}`).toBe(
          `${name} | upload_image | ${BEFORE[name]?.doc_edit}`,
        )
      }
    },
    { timeout: 120_000 },
  )
})

// ---------------------------------------------------------------------------------------------
// 返信だけの範囲（R1）
// ---------------------------------------------------------------------------------------------

/** 返信だけの範囲を含む行と、その答えの表。書いていないマスは `ok`。 */
const REPLY_ROWS: { row: Row; refused: Record<string, string> }[] = (() => {
  // 読む＋返信だけ: 読む道具と、送られたスレッドへの返信・解決だけが通る。書く道具は全部 scope_missing。
  const writes = {
    set_sharing: 'scope_missing',
    doc_create: 'scope_missing',
    doc_edit: 'scope_missing',
    restore_version: 'scope_missing',
    board_create: 'scope_missing',
    board_edit: 'scope_missing',
    slides_create: 'scope_missing',
    slides_edit: 'scope_missing',
    page_create: 'scope_missing',
    page_edit: 'scope_missing',
    'reply_comment(not sent)': 'thread_not_sent_to_agent',
    ask_user: 'scope_missing',
    upload_image: 'scope_missing',
  }
  const all403 = Object.fromEntries(COLUMNS.map((c) => [c, 'http:403']))
  return [
    { row: { who: 'owner', via: 'api_key', scopes: ['artifacts:read', 'comments:reply'] }, refused: writes },
    { row: { who: 'owner', via: 'oauth', scopes: ['artifacts:read', 'comments:reply'] }, refused: writes },
    {
      row: { who: 'commenter', via: 'api_key', scopes: ['artifacts:read', 'comments:reply'] },
      refused: { ...writes, get_events: 'not_found' },
    },
    {
      row: { who: 'commenter', via: 'oauth', scopes: ['artifacts:read', 'comments:reply'] },
      refused: { ...writes, get_events: 'not_found' },
    },
    // 返信だけ（読む範囲なし）: 何も読めない。/mcp は読む範囲の無い鍵を、入口で断る（403）。
    { row: { who: 'owner', via: 'api_key', scopes: ['comments:reply'] }, refused: all403 },
    // 書く＋返信: 書く鍵と同じ（返信だけの範囲は、何も広げない）。
    {
      row: { who: 'owner', via: 'api_key', scopes: ['artifacts:read', 'artifacts:write', 'comments:reply'] },
      refused: {
        set_sharing: 'scope_missing',
        restore_version: 'not_found',
        'reply_comment(not sent)': 'thread_not_sent_to_agent',
      },
    },
  ]
})()

describe('R1: comments:reply answers sent threads and nothing else', () => {
  test(
    'the tool table for keys and grants with comments:reply',
    async () => {
      const s = await scopeWorld()
      for (const { row, refused } of REPLY_ROWS) {
        const got = await s.run(row)
        for (const column of COLUMNS) {
          expect(`${rowName(row)} | ${column} | ${got[column]}`).toBe(
            `${rowName(row)} | ${column} | ${refused[column] ?? 'ok'}`,
          )
        }
      }
    },
    { timeout: 120_000 },
  )

  test('over HTTP, a reply-only key cannot start a thread, change or delete its own comment, reopen, or react', async () => {
    const s = await scopeWorld()
    const f = await s.fixtures()
    const scopes = ['artifacts:read', 'comments:reply'] as const
    const minted = await s.w.key(s.cast.owner, scopes)
    const listed = await s.w.callTool(minted, 'whoami', {})
    expect(listed.error).toBeNull()
    // HTTP の経路に渡す「誰か」（同じ鍵）。
    const { apiKeys } = await import('../db/schema')
    const { desc } = await import('drizzle-orm')
    const [row] = await s.w.db.select({ id: apiKeys.id }).from(apiKeys).orderBy(desc(apiKeys.createdAt)).limit(1)
    const key: Person = { via: 'api_key', userId: s.cast.owner, credentialId: String(row?.id), scopes: [...scopes] }

    // 返信と解決は、HTTP でも通る（送られたスレッド）。
    const reply = await s.callAs(key, 'POST', `/threads/${f.sent}/replies`, { body: '直しました' })
    expect(reply.status).toBe(201)
    const commentId = String(reply.body.id)
    expect((await s.callAs(key, 'PATCH', `/threads/${f.sent}`, { status: 'resolved' })).status).toBe(200)
    // 送られていないスレッドへの返信は断る。
    expect((await s.callAs(key, 'POST', `/threads/${f.notSent}/replies`, { body: 'x' })).body).toMatchObject({
      error: 'thread_not_sent_to_agent',
    })
    // 開き直す・新しいスレッド・自分のコメントを直す・消す・反応は、断る（403 scope_missing）。何も変わらない。
    for (const [method, path, body] of [
      ['PATCH', `/threads/${f.sent}`, { status: 'open' }],
      ['POST', `/artifacts/${f.doc}/threads`, { body: '新しい' }],
      ['PATCH', `/threads/${f.sent}/comments/${commentId}`, { body: '直した文' }],
      ['DELETE', `/threads/${f.sent}/comments/${commentId}`, {}],
      ['PUT', `/threads/${f.sent}/comments/${commentId}/reactions`, { emoji: '👍' }],
    ] as const) {
      const res = await s.callAs(key, method, path, body)
      expect(`${method} ${path} → ${res.status} ${res.body?.error}`).toBe(`${method} ${path} → 403 scope_missing`)
    }
    const after = await s.asPerson(s.cast.owner, 'GET', `/artifacts/${f.doc}/threads?status=all`)
    const thread = (after.body.threads as Loose[]).find((t) => t.id === f.sent)
    expect(thread.status).toBe('resolved')
    const mine = (thread.comments as Loose[]).find((c) => c.id === commentId)
    expect(mine.body).toBe('直しました')
    expect(mine.deleted ?? false).toBe(false)
    expect((after.body.threads as Loose[]).length).toBe(2)
  })

  test('list_comments tells a reply-only agent it can reply but not edit; the sender rule still applies', async () => {
    const s = await scopeWorld()
    const f = await s.fixtures()
    const bearer = await s.w.key(s.cast.owner, ['artifacts:read', 'comments:reply'])
    const listed = await s.w.callTool(bearer, 'list_comments', { id: f.doc, sent_to_agent_only: true })
    expect((listed.data as Loose).threads[0].sent_to_agent.you_can).toEqual({ reply: true, edit_document: false })
    // 送った人がコメントを書けなくなると、返信だけの鍵でも答えられない（送られた対応の権限の読み方は同じ）。
    const { shares } = await import('../db/schema')
    const { and, eq } = await import('drizzle-orm')
    await s.w.db
      .update(shares)
      .set({ role: 'viewer' })
      .where(and(eq(shares.artifactId, f.doc), eq(shares.subjectId, s.cast.commenter)))
    const again = await s.w.callTool(bearer, 'reply_comment', { thread_id: f.sent, body: 'まだ？' })
    expect(again.error).toMatchObject({ error: 'requester_cannot_comment', status: 403 })
    const resolve = await s.w.callTool(bearer, 'reply_comment', { thread_id: f.sent, resolve: true })
    expect(resolve.error).toMatchObject({ error: 'requester_cannot_comment', status: 403 })
  })

  test('doc_edit with the thread_id is refused for a reply-only key (it cannot change the document for a thread)', async () => {
    const s = await scopeWorld()
    const f = await s.fixtures()
    const bearer = await s.w.key(s.cast.owner, ['artifacts:read', 'comments:reply'])
    const version = ((await s.w.callTool(s.admin, 'doc_read', { id: f.doc })).data as Loose).version
    const edit = await s.w.callTool(bearer, 'doc_edit', {
      id: f.doc,
      base_version: version,
      thread_id: f.sent,
      ops: [{ op: 'insert_after', after: null, markdown: '足す' }],
      stream: false,
    })
    expect(edit.error).toMatchObject({ error: 'scope_missing', status: 403 })
    expect(edit.error?.message).toContain('artifacts:write')
    expect(((await s.w.callTool(s.admin, 'doc_read', { id: f.doc })).data as Loose).version).toBe(version)
  })
})

describe('R1: an old grant never gains comments:reply by itself', () => {
  test('refreshing an old grant and asking for comments:reply does not add it; a new consent is needed', async () => {
    const s = await scopeWorld()
    const f = await s.fixtures()
    const old = await s.w.connect({ userId: s.cast.owner, scope: 'artifacts:read offline_access' })
    expect(old.scope.split(' ').sort()).toEqual(['artifacts:read', 'offline_access'])
    const refreshed = await s.w.refresh(old.clientId, old.refresh_token as string, {
      scope: 'artifacts:read comments:reply offline_access',
    })
    const body = (await refreshed.json().catch(() => null)) as Loose
    // 更新は通るが、範囲は前の許可のまま（返信だけの範囲は付かない。provider.ts が、許可に保存した言葉だけを残す）。
    expect(refreshed.status).toBe(200)
    expect(String(body.scope).split(' ').sort()).toEqual(['artifacts:read', 'offline_access'])
    const viaRefresh = await s.w.callTool(body.access_token, 'reply_comment', { thread_id: f.sent, body: 'x' })
    expect(viaRefresh.error).toMatchObject({ error: 'scope_missing' })
    const tried = await s.w.callTool(old.access_token, 'reply_comment', { thread_id: f.sent, body: 'x' })
    expect(tried.error).toMatchObject({ error: 'scope_missing' })
    // 同意の画面を通し直すと、付く（画面に出る）。
    const again = await s.w.connect({
      userId: s.cast.owner,
      clientId: old.clientId,
      scope: 'artifacts:read comments:reply',
      scopes: ['artifacts:read', 'comments:reply'],
    })
    expect(again.scope.split(' ').sort()).toEqual(['artifacts:read', 'comments:reply'])
    const answered = await s.w.callTool(again.access_token, 'reply_comment', { thread_id: f.sent, body: '見ました' })
    expect(answered.error).toBeNull()
  })

  test('a new API key does not get comments:reply unless chosen; old keys keep exactly their stored words', async () => {
    const { DEFAULT_API_KEY_SCOPES } = await import('@app/shared')
    expect(DEFAULT_API_KEY_SCOPES).not.toContain('comments:reply')
    const s = await scopeWorld()
    const f = await s.fixtures()
    const readOnly = await s.w.key(s.cast.owner, ['artifacts:read'])
    expect((await s.w.callTool(readOnly, 'reply_comment', { thread_id: f.sent, body: 'x' })).error).toMatchObject({
      error: 'scope_missing',
    })
  })
})
