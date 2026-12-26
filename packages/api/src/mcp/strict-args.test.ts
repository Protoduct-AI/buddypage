// TC-5: 道具は、知らない引数を断る（SPEC v08 5章）。MCP の全部の道具と、同じことをする HTTP の書き込みの経路。
//
// 判定の行:
// - 全部の道具を並べた表。道具ごと・操作ごとに、知らない項目を1つ足すと、`unknown_field` で断られ、道具は動かず、
//   部屋（文書・ボード・スライドの中身）と D1 のどの表も変わらない。
// - 新しい道具を足したのに、この表に載せないと落ちる（表の名前 = 道具の一覧の名前）。操作（`op`）と、ボードの単位
//   （`type`）も、形から数えて、表に全部あることを確かめる。
// - どの道具の入力の形も、どの階層も、知らない項目を断る形（zod の strict）。
// - 今の正しい呼び方は、全部そのまま通る（表の正しい呼び方は、全部成功する）。
// - 断りの文と `fields` に、送られた値は出ない。項目の名前は、英数字と `_` だけ（ほかは `?`）、40 字まで。
// - `get_guide` に「知らない引数は断る」。
// - HTTP の文書・ボード・スライドを作る・直す経路と、コメントの書き込みの経路も、同じ断り（`unknown_field`、422）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import { sql } from 'drizzle-orm'
import { Hono } from 'hono'
import type { z } from 'zod'
import { onError } from '../db/client'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { readRoom } from '../doc/read/room'
import { type SnapshotBucket, requestSnapshot, snapshotIo } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { createBoardRoutes } from '../routes/boards'
import { comments as commentRoutes } from '../routes/comments'
import { createDocRoutes } from '../routes/docs'
import { createSheetsRoutes } from '../routes/sheets'
import { createSlidesRoutes } from '../routes/slides'
import { mintKey } from '../test/api-key-kit'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { closeHtmlGate, HTML_TUNING, openHtmlGate } from '../test/html-gate'
import { ORIGIN, makeMcpWorld } from '../test/mcp-kit'
import { unknownFieldPaths, unknownTopFields } from '../lib/unknown-fields'
import type { AppEnv, Person, SessionPerson } from '../types'
import { ADD_KEY_HINT, REPLAYED_NOTE, type ToolDefinition } from './tool'
import { STAGE1_TOOLS } from './tools'
import { BOARD_OP_SCHEMA, BOARD_UNIT_SCHEMA } from './tools/board-schema'
import { createDocCreateTool } from './tools/doc-create'
import { DOC_OP_SCHEMA } from './tools/doc-edit'
import { SHEET_OP_SCHEMA } from './tools/sheet-schema'
import { SLIDES_OP_SCHEMA } from './tools/slides-schema'
import { PAGE_OP_SCHEMA } from './tools/page-schema'

const Room = await loadRoomClass(mock.module)
const EDITOR = DOC_RULES.editor
const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

/** 足す知らない項目。値は、断りに出てはいけない印。 */
const EXTRA_KEY = 'preview'
const EXTRA_VALUE = 'VALUE-MUST-NOT-ECHO-7f3a'

const PNG = (() => {
  const out = new Uint8Array(64)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  for (let i = 8; i < out.length; i++) out[i] = (i * 31) & 0xff
  return Buffer.from(out).toString('base64')
})()

// HTML のスライド・テーマ・CSS の形も確かめるので、部屋（版 4）と本体の門を開ける（M2）。本番の設定で断ることは
// slides-html-tools.test.ts の「production settings」で見る。
afterEach(closeHtmlGate)

async function setup() {
  openHtmlGate()
  // 道具が動いた回数を数える（断った呼び出しで、道具が動かないことを確かめる）。
  const runs = new Map<string, number>()
  // biome-ignore lint/suspicious/noExplicitAny: 道具ごとに入力の型が違う
  const base: ToolDefinition<any>[] = [
    ...STAGE1_TOOLS.filter((t) => t.name !== 'doc_create'),
    createDocCreateTool({ docRulesTarget: EDITOR }),
  ]
  const tools = base.map((t) => ({
    ...t,
    run: (args: unknown, ctx: unknown) => {
      runs.set(t.name, (runs.get(t.name) ?? 0) + 1)
      return t.run(args as never, ctx as never)
    },
  }))
  const w = await makeMcpWorld(mock.module, { tools })
  const cast = await seedCast(w.db)
  const board = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board', title: 'ボード' })
  const deck = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'slides', title: '発表' })
  const sheet = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet', title: '表' })
  const page = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'page', title: 'ページ' })
  for (const id of [board, deck, sheet, page]) {
    await seedShare(w.db, { artifactId: id, userId: cast.commenter, role: 'commenter', createdBy: cast.owner })
  }
  const rooms = makeRoomNamespace(Room, w.db, { docRulesTarget: EDITOR, ...HTML_TUNING })
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const env = {
    ROOM: rooms.binding,
    FILES: r2,
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
    // T6: プロジェクトの3つの道具も、表で確かめる（off で一覧から外れることは entrance.test.ts で見る）。
    PROJECTS_MODE: 'on',
  }
  w.setEnv(env)

  // HTTP の経路（人のセッションか API キーの「誰か」として呼ぶ）。
  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', async (c, next) => {
    const who = people.get(c.req.header('x-who') ?? '')
    if (!who) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', w.db)
    c.set('person', who)
    return next()
  })
  app.route('/api', createDocRoutes({ docRulesTarget: EDITOR }))
  app.route('/api', createBoardRoutes())
  app.route('/api', createSlidesRoutes())
  app.route('/api', createSheetsRoutes())
  app.route('/api', commentRoutes)
  const call = async (
    who: Person,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const name = `p${people.size}`
    people.set(name, who)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'x-who': name, 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env as never,
    )
    return { status: res.status, text: await res.clone().text(), body: (await res.json().catch(() => null)) as Loose }
  }

  const minted = await mintKey(w.db, {
    userId: cast.owner,
    scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
    name: 'owner key',
  })
  const owner = minted.secret

  /** 部屋の中身と、D1 の全部の表の行の数（断った呼び出しの前後で比べる）。 */
  const world = async () => {
    const tables = (await w.db.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`,
    )) as { name: string }[]
    const counts: Record<string, number> = {}
    for (const { name } of tables) {
      const [row] = (await w.db.all(sql.raw(`SELECT count(*) AS n FROM "${name}"`))) as { n: number }[]
      counts[name] = Number(row?.n)
    }
    const room = async (id: string, kind: 'doc' | 'board' | 'slides' | 'sheet' | 'page') =>
      JSON.stringify(await readRoom({ ROOM: rooms.binding }, id, { userId: cast.owner, kind }))
    return {
      counts,
      doc: await room(cast.doc, 'doc'),
      board: await room(board, 'board'),
      deck: await room(deck, 'slides'),
      sheet: await room(sheet, 'sheet'),
      page: await room(page, 'page'),
      kv: JSON.stringify([...((w as Loose).kv?.entries?.() ?? [])]),
    }
  }

  const tool = (name: string, args: Record<string, unknown>) => w.callTool(owner, name, args)
  const docVersion = async () => (await tool('doc_read', { id: cast.doc })).data?.version as number
  /** 文書の最初のタブの ID（T2b-9）。 */
  const firstTab = async () =>
    (((await tool('doc_read', { id: cast.doc })).data?.tabs ?? []) as { id: string }[])[0]?.id as string
  /** 文書のブロック（ID と文）。 */
  const docBlocks = async () => {
    const read = await tool('doc_read', { id: cast.doc })
    const md = String(read.data?.markdown ?? '')
    const out: { id: string; text: string }[] = []
    const parts = md.split(/<!-- b:([A-Za-z0-9_-]+) -->/)
    for (let i = 1; i < parts.length; i += 2) out.push({ id: String(parts[i]), text: String(parts[i + 1]).trim() })
    return out
  }
  const blockWith = async (text: string) => {
    const found = (await docBlocks()).find((b) => b.text.includes(text))
    if (!found) throw new Error(`no block with ${text}`)
    return found.id
  }
  const boardVersion = async () => (await tool('board_read', { id: board })).data?.version as number
  const deckRead = async () => (await tool('slides_read', { id: deck })).data as Loose
  const slideIds = async () => ((await deckRead()).slides as Loose[]).map((s) => String(s.id))
  const htmlSlide = async () => String(((await deckRead()).slides as Loose[]).find((s) => s.layout === 'html')?.id)
  const sheetVersion = async () => (await tool('sheet_read', { id: sheet, values: 'formulas' })).data?.version as number
  const pageRead = async () => (await tool('page_read', { id: page })).data as Loose

  return {
    w,
    cast,
    board,
    deck,
    sheet,
    env,
    runs,
    call,
    owner,
    world,
    tool,
    docVersion,
    firstTab,
    docBlocks,
    blockWith,
    boardVersion,
    deckRead,
    slideIds,
    htmlSlide,
    sheetVersion,
    page,
    pageRead,
  }
}
type S = Awaited<ReturnType<typeof setup>>

/** 種まき: 文書に4つの段落、ボードに単位、スライドに2枚、エージェントに送ったスレッド、文書の版1。 */
async function seed(s: S) {
  const first = (await s.docBlocks())[0]?.id
  const doc = await s.tool('doc_edit', {
    id: s.cast.doc,
    base_version: await s.docVersion(),
    ops: [{ op: 'replace_block', id: first, markdown: 'alpha\n\nbeta\n\ngamma\n\ndelta' }],
    stream: false,
  })
  expect(doc.error).toBeNull()
  const snap = await requestSnapshot(s.env as never, s.cast.doc, {
    trigger: 'manual',
    actor: { actorVia: 'session', actorUserId: s.cast.owner, actorCredentialId: null, requestedBy: null },
  })
  expect(snap.ok).toBe(true)
  const board = await s.tool('board_edit', {
    id: s.board,
    base_version: await s.boardVersion(),
    ops: [
      { op: 'add_unit', unit: { type: 'section', id: 'sec1', title: '箱', notes: [{ id: 'n_in', text: '中' }] } },
      { op: 'add_unit', unit: { type: 'note', id: 'n1', text: '付箋' } },
    ],
  })
  expect(board.error).toBeNull()
  const deck = await s.tool('slides_edit', {
    id: s.deck,
    base_version: 0,
    ops: [
      { op: 'add_slide', layout: 'title', slots: { title: 'Plan' } },
      { op: 'add_slide', layout: 'content', slots: { title: 'Goals', body: '- one' } },
      { op: 'add_slide', layout: 'html', html: '<h1>Hi there</h1>' },
    ],
  })
  expect(deck.error).toBeNull()
  const sheet = await s.tool('sheet_edit', {
    id: s.sheet,
    base_version: 0,
    ops: [
      { op: 'add_sheet', name: 'S' },
      {
        op: 'set_cells',
        range: 'A1',
        values: [
          [1, 2],
          [3, '=A1+B1'],
        ],
      },
    ],
  })
  expect(sheet.error).toBeNull()
  const made = await s.call(session(s.cast.commenter), 'POST', `/artifacts/${s.cast.doc}/threads`, { body: '直して' })
  expect(made.status).toBe(201)
  const threadId = String(made.body.threadId)
  const sent = await s.call(session(s.cast.commenter), 'POST', `/threads/${threadId}/send-to-agent`, {})
  expect(sent.status).toBe(200)
  const asked = await s.tool('ask_user', { id: s.cast.doc, question: 'どちら？', options: ['a', 'b'], wait_seconds: 0 })
  expect(asked.error).toBeNull()
  return {
    threadId,
    versionNo: (snap as { versionNo: number }).versionNo,
    questionId: String(asked.data?.question_id ?? asked.data?.questionId),
  }
}
type Seeded = Awaited<ReturnType<typeof seed>>

type Path = readonly (string | number)[]

interface Case {
  tool: string
  /** 表の行の名前（操作や単位の名前を含む）。 */
  label: string
  /** 道具の操作（`op`）か、ボードの単位（`type`）。数え上げに使う。 */
  op?: string
  unit?: string
  /** 正しい呼び方（今の部屋の版を読んで作る）。 */
  args: (s: S, seeded: Seeded) => Promise<Record<string, unknown>>
  /** 知らない項目を足す所（`[]` はいちばん上）。 */
  at: readonly Path[]
}

const unitCase = (tool: 'board_create' | 'board_edit', unit: string, value: Record<string, unknown>, at: Path[]) => ({
  tool,
  label: `${tool} unit ${unit}`,
  unit,
  op: tool === 'board_edit' ? 'add_unit' : undefined,
  args: async (s: S) =>
    tool === 'board_create'
      ? { title: `単位 ${unit}`, units: [value] }
      : { id: s.board, base_version: await s.boardVersion(), ops: [{ op: 'add_unit', unit: value }] },
  at: at.map((p) => (tool === 'board_create' ? ['units', 0, ...p] : ['ops', 0, 'unit', ...p])),
})

const UNITS: [string, Record<string, unknown>, Path[]][] = [
  [
    'section',
    { type: 'section', title: 'S', layout: { type: 'grid', columns: 2 }, notes: ['a', { text: 'b', color: 'green' }] },
    [[], ['layout'], ['notes', 1]],
  ],
  ['note', { type: 'note', text: 'N' }, [[]]],
  ['flow', { type: 'flow', title: 'F', steps: ['x', { text: 'y', label: 'go' }] }, [[], ['steps', 1]]],
  ['timeline', { type: 'timeline', items: [{ date: '12/1', title: 'T' }] }, [[], ['items', 0]]],
  ['text', { type: 'text', text: 'T', size: 'heading' }, [[]]],
]

const CASES: Case[] = [
  { tool: 'whoami', label: 'whoami', args: async () => ({}), at: [[]] },
  { tool: 'get_guide', label: 'get_guide', args: async () => ({ kind: 'all' }), at: [[]] },
  { tool: 'list_artifacts', label: 'list_artifacts', args: async () => ({ filter: 'all', limit: 5 }), at: [[]] },
  // TK-1c: 組織で絞る引数。
  {
    tool: 'list_artifacts',
    label: 'list_artifacts orgId (TK-1c)',
    args: async (s) => ({ orgId: s.cast.orgId, limit: 5 }),
    at: [[]],
  },
  { tool: 'get_artifact', label: 'get_artifact', args: async (s) => ({ id: s.cast.doc }), at: [[]] },
  { tool: 'list_versions', label: 'list_versions', args: async (s) => ({ id: s.cast.doc, limit: 5 }), at: [[]] },
  { tool: 'get_events', label: 'get_events', args: async (s) => ({ artifactId: s.cast.doc, limit: 5 }), at: [[]] },
  {
    tool: 'get_events',
    label: 'get_events wait_seconds (TC-6a)',
    args: async (s) => ({ artifactId: s.cast.doc, after: 0, limit: 5, wait_seconds: 1 }),
    at: [[]],
  },
  { tool: 'get_events', label: 'get_events (B) wait_seconds', args: async () => ({ wait_seconds: 1 }), at: [[]] },
  { tool: 'set_sharing', label: 'set_sharing list', args: async (s) => ({ id: s.cast.doc, action: 'list' }), at: [[]] },
  {
    tool: 'set_sharing',
    label: 'set_sharing add (subject)',
    args: async (s) => {
      const list = await s.tool('set_sharing', { id: s.cast.doc, action: 'list' })
      return { id: s.cast.doc, action: 'add', metaRev: list.data?.metaRev, subject: { type: 'org' }, role: 'viewer' }
    },
    at: [[], ['subject']],
  },
  {
    tool: 'doc_create',
    label: 'doc_create',
    args: async () => ({ title: '新しい', markdown: 'hello', stream: false }),
    at: [[]],
  },
  {
    tool: 'doc_create',
    label: 'doc_create orgId (TK-1c)',
    args: async (s) => ({ title: '組織あり', stream: false, orgId: s.cast.orgId }),
    at: [[]],
  },
  { tool: 'doc_read', label: 'doc_read', args: async (s) => ({ id: s.cast.doc }), at: [[]] },
  {
    tool: 'doc_edit',
    label: 'doc_edit replace_block',
    op: 'replace_block',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'replace_block', id: await s.blockWith('alpha'), markdown: 'alpha!' }],
      stream: false,
    }),
    at: [[], ['ops', 0]],
  },
  {
    tool: 'doc_edit',
    label: 'doc_edit insert_after',
    op: 'insert_after',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'insert_after', after: null, markdown: 'inserted' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'doc_edit',
    label: 'doc_edit move_block',
    op: 'move_block',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'move_block', id: await s.blockWith('delta'), after: null }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'doc_edit',
    label: 'doc_edit add_tab',
    op: 'add_tab',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'add_tab', title: '付録' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'doc_edit',
    label: 'doc_edit rename_tab',
    op: 'rename_tab',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'rename_tab', tab: await s.firstTab(), title: '本文' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'doc_edit',
    label: 'doc_edit replace_text',
    op: 'replace_text',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'replace_text', id: await s.blockWith('beta'), find: 'beta', replace: 'BETA', occurrence: 1 }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'doc_edit',
    label: 'doc_edit delete_block',
    op: 'delete_block',
    args: async (s) => ({
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'delete_block', id: await s.blockWith('inserted') }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'upload_image',
    label: 'upload_image',
    args: async (s) => ({ id: s.cast.doc, data: PNG, file_name: 'a.png', alt: 'a' }),
    at: [[]],
  },
  {
    tool: 'upload_file',
    label: 'upload_file',
    args: async (s) => ({ artifact: s.cast.doc, name: 'b.png', data: PNG }),
    at: [[]],
  },
  {
    tool: 'restore_version',
    label: 'restore_version',
    args: async (s, seeded) => ({ id: s.cast.doc, version: seeded.versionNo }),
    at: [[]],
  },
  {
    tool: 'board_create',
    label: 'board_create',
    args: async (s) => ({
      title: '新しいボード',
      layout: { type: 'row' },
      units: [{ type: 'note', text: 'x' }],
      orgId: s.cast.orgId,
    }),
    at: [[], ['layout']],
  },
  ...UNITS.map(([unit, value, at]) => unitCase('board_create', unit, value, at)),
  { tool: 'board_read', label: 'board_read', args: async (s) => ({ id: s.board }), at: [[]] },
  {
    tool: 'board_edit',
    label: 'board_edit add_note',
    op: 'add_note',
    args: async (s) => ({
      id: s.board,
      base_version: await s.boardVersion(),
      ops: [{ op: 'add_note', section: 'sec1', text: '足す', color: 'yellow' }],
    }),
    at: [[], ['ops', 0]],
  },
  ...UNITS.map(([unit, value, at]) => unitCase('board_edit', unit, value, at)),
  {
    tool: 'board_edit',
    label: 'board_edit set_text',
    op: 'set_text',
    args: async (s) => ({
      id: s.board,
      base_version: await s.boardVersion(),
      ops: [{ op: 'set_text', id: 'n1', text: '直した' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'board_edit',
    label: 'board_edit move',
    op: 'move',
    args: async (s) => ({
      id: s.board,
      base_version: await s.boardVersion(),
      ops: [{ op: 'move', id: 'n1', x: 2000, y: 2000 }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'board_edit',
    label: 'board_edit patch',
    op: 'patch',
    args: async (s) => ({
      id: s.board,
      base_version: await s.boardVersion(),
      ops: [{ op: 'patch', id: 'sec1', props: { name: '名前' } }],
    }),
    at: [
      ['ops', 0],
      ['ops', 0, 'props'],
    ],
  },
  {
    tool: 'board_edit',
    label: 'board_edit delete',
    op: 'delete',
    args: async (s) => ({ id: s.board, base_version: await s.boardVersion(), ops: [{ op: 'delete', id: 'n_in' }] }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_create',
    label: 'slides_create',
    args: async (s) => ({
      title: '新しい発表',
      slides: [
        { layout: 'content', slots: { title: 'A', body: 'b' }, notes: 'Say hi', chapter: 'Intro' },
        { layout: 'html', html: '<h1>B</h1>', notes: 'Say bye' },
      ],
      theme: { colors: { bg: '#ffffff', text: '#111111', muted: '#555555', accent: '#1d4ed8', onAccent: '#ffffff' } },
      css: 'h1 { margin: 0; }',
      orgId: s.cast.orgId,
    }),
    at: [[], ['slides', 0], ['slides', 0, 'slots'], ['slides', 1], ['theme'], ['theme', 'colors']],
  },
  { tool: 'slides_read', label: 'slides_read', args: async (s) => ({ id: s.deck }), at: [[]] },
  {
    tool: 'slides_edit',
    label: 'slides_edit add_slide',
    op: 'add_slide',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'add_slide', after: null, layout: 'section', slots: { title: 'Part' }, notes: 'n', chapter: 'Part' }],
    }),
    at: [[], ['ops', 0], ['ops', 0, 'slots']],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_slot',
    op: 'set_slot',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'set_slot', slide: (await s.slideIds())[0], slot: 'title', markdown: 'New' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_notes',
    op: 'set_notes',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'set_notes', slide: (await s.slideIds())[0], markdown: 'Talk about **this**' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_chapter',
    op: 'set_chapter',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'set_chapter', slide: (await s.slideIds())[0], title: 'Part 1' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_layout',
    op: 'set_layout',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'set_layout', slide: (await s.slideIds())[0], layout: 'section' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit move_slide',
    op: 'move_slide',
    args: async (s) => {
      const ids = await s.slideIds()
      return {
        id: s.deck,
        base_version: (await s.deckRead()).version,
        ops: [{ op: 'move_slide', slide: ids[ids.length - 1], after: null }],
      }
    },
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit duplicate_slide',
    op: 'duplicate_slide',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'duplicate_slide', slide: (await s.slideIds())[0] }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_html',
    op: 'set_html',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'set_html', slide: await s.htmlSlide(), html: '<h1>Hi there</h1>' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit replace_html',
    op: 'replace_html',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'replace_html', slide: await s.htmlSlide(), find: 'there', replace: 'there' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_theme',
    op: 'set_theme',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [
        {
          op: 'set_theme',
          theme: { fonts: { heading: 'mono', body: 'sans', weight: 800, scale: 'large' }, radius: 'soft' },
        },
      ],
    }),
    at: [
      ['ops', 0],
      ['ops', 0, 'theme'],
      ['ops', 0, 'theme', 'fonts'],
    ],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit set_css',
    op: 'set_css',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'set_css', css: 'p { margin: 0; }' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'slides_edit',
    label: 'slides_edit delete_slide',
    op: 'delete_slide',
    args: async (s) => ({
      id: s.deck,
      base_version: (await s.deckRead()).version,
      ops: [{ op: 'delete_slide', slide: (await s.slideIds())[0] }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'sheet_create',
    label: 'sheet_create',
    args: async (s) => ({
      title: '新しい表',
      sheets: [{ name: 'A', values: [[1, '=A1*2']] }],
      timezone: 'UTC',
      orgId: s.cast.orgId,
    }),
    at: [[], ['sheets', 0]],
  },
  { tool: 'sheet_read', label: 'sheet_read', args: async (s) => ({ id: s.sheet, range: 'A1:B2' }), at: [[]] },
  ...(
    [
      ['set_cells', { range: 'C1', values: [['x']] }],
      ['set_format', { range: 'A1:B1', number_format: 'number', decimals: 2 }],
      ['set_format', { range: 'A1:B1', bold: true, fill_color: 'yellow' }],
      ['set_column_width', { columns: 'A:B', width: 160 }],
      ['insert_rows', { at: 1, count: 1 }],
      ['delete_rows', { at: 1, count: 1 }],
      ['insert_columns', { at: 'A', count: 1 }],
      ['delete_columns', { at: 1, count: 1 }],
      ['add_sheet', { name: 'T2' }],
      ['rename_sheet', { sheet: 'T2', name: 'T3' }],
      ['delete_sheet', { sheet: 'T3' }],
      ['clear_marks', { sheet: 'S' }],
    ] as const
  ).map(
    ([op, fields]): Case => ({
      tool: 'sheet_edit',
      label: `sheet_edit ${op}`,
      op,
      args: async (s) => ({ id: s.sheet, base_version: await s.sheetVersion(), ops: [{ op, ...fields }] }),
      at: op === 'set_cells' ? [[], ['ops', 0]] : [['ops', 0]],
    }),
  ),
  {
    tool: 'page_create',
    label: 'page_create',
    args: async (s) => ({ title: '新しいページ', format: 'svg', source: '<svg/>', orgId: s.cast.orgId }),
    at: [[]],
  },
  { tool: 'page_read', label: 'page_read', args: async (s) => ({ id: s.page }), at: [[]] },
  {
    tool: 'page_edit',
    label: 'page_edit rewrite',
    op: 'rewrite',
    args: async (s) => ({
      id: s.page,
      base_version: (await s.pageRead()).version,
      ops: [{ op: 'rewrite', source: '<p>Hello</p>' }],
    }),
    at: [[], ['ops', 0]],
  },
  {
    tool: 'page_edit',
    label: 'page_edit replace',
    op: 'replace',
    args: async (s) => ({
      id: s.page,
      base_version: (await s.pageRead()).version,
      ops: [{ op: 'replace', find: '<p>Hello</p>', replace: '<p>Hi</p>' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'page_edit',
    label: 'page_edit set_format',
    op: 'set_format',
    args: async (s) => ({
      id: s.page,
      base_version: (await s.pageRead()).version,
      ops: [{ op: 'set_format', format: 'react' }],
    }),
    at: [['ops', 0]],
  },
  {
    tool: 'list_comments',
    label: 'list_comments',
    args: async (s) => ({ id: s.cast.doc, status: 'open', limit: 5 }),
    at: [[]],
  },
  {
    tool: 'reply_comment',
    label: 'reply_comment',
    args: async (_s, seeded) => ({ thread_id: seeded.threadId, body: '直しました' }),
    at: [[]],
  },
  {
    tool: 'ask_user',
    label: 'ask_user new',
    args: async (s) => ({
      id: s.cast.doc,
      question: 'どれ？',
      options: ['x', { label: 'y', description: 'why' }],
      wait_seconds: 0,
    }),
    at: [[], ['options', 1]],
  },
  {
    tool: 'ask_user',
    label: 'ask_user poll',
    args: async (_s, seeded) => ({ question_id: seeded.questionId, wait_seconds: 0 }),
    at: [[]],
  },
  {
    tool: 'find_people',
    label: 'find_people',
    args: async (s) => ({ id: s.cast.doc, query: '', in: 'body' }),
    at: [[]],
  },
  {
    tool: 'set_star',
    label: 'set_star',
    args: async (s) => ({ id: s.cast.doc, starred: true }),
    at: [[]],
  },
  // T6（SPEC_projects v12 の 7章）。表は PROJECTS_MODE=on で回す（off では、この3つは一覧に無い）。
  { tool: 'list_projects', label: 'list_projects', args: async (s) => ({ orgId: s.cast.orgId }), at: [[]] },
  {
    tool: 'project_create',
    label: 'project_create',
    args: async (s) => ({ orgId: s.cast.orgId, name: '新しいプロジェクト' }),
    at: [[]],
  },
  {
    tool: 'move_artifact',
    label: 'move_artifact',
    args: async (s) => {
      const read = await s.tool('get_artifact', { id: s.cast.doc })
      return { id: s.cast.doc, metaRev: (read.data as Loose).metaRev, folderId: null }
    },
    at: [[]],
  },
]

/** `args` の `at` の所に、知らない項目を足した写し。 */
function withExtra(args: Record<string, unknown>, at: Path, key = EXTRA_KEY): Record<string, unknown> {
  const copy = structuredClone(args) as Loose
  let node = copy
  for (const part of at) node = node[part]
  if (typeof node !== 'object' || node === null || Array.isArray(node)) throw new Error(`not an object at ${at}`)
  node[key] = EXTRA_VALUE
  return copy
}

const pathText = (at: Path, key = EXTRA_KEY) =>
  [...at, key].reduce<string>((out, p) => (typeof p === 'number' ? `${out}[${p}]` : out ? `${out}.${p}` : p), '')

// ---------------------------------------------------------------------------------------------
// 形の数え上げ
// ---------------------------------------------------------------------------------------------

/** zod の形を、たどれる所まで全部たどる（オブジェクトの形を集める）。 */
function objectsIn(schema: z.ZodType, path = 'input', out: { path: string; strict: boolean }[] = [], seen = new Set()) {
  if (seen.has(schema)) return out
  seen.add(schema)
  const def = (schema as Loose)._zod.def as Loose
  switch (def.type) {
    case 'object': {
      out.push({ path, strict: def.catchall?._zod?.def?.type === 'never' })
      for (const [k, v] of Object.entries(def.shape as Record<string, z.ZodType>))
        objectsIn(v, `${path}.${k}`, out, seen)
      break
    }
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'nonoptional':
    case 'catch':
      objectsIn(def.innerType, path, out, seen)
      break
    case 'array':
      objectsIn(def.element, `${path}[]`, out, seen)
      break
    case 'union':
      for (const [i, o] of (def.options as z.ZodType[]).entries()) objectsIn(o, `${path}|${i}`, out, seen)
      break
    case 'pipe':
      objectsIn(def.in, path, out, seen)
      objectsIn(def.out, path, out, seen)
      break
    case 'record':
    case 'map':
    case 'tuple':
    case 'intersection':
    case 'lazy':
      // 今の道具には無い。足すときは、ここで中をたどる（たどれない形は、知らない項目を見逃すかもしれない）。
      out.push({ path: `${path}(${def.type})`, strict: false })
      break
    default:
      break
  }
  return out
}

const discriminators = (schema: z.ZodType, key: string): string[] =>
  ((schema as Loose)._zod.def.options as Loose[]).map((o) => String(o._zod.def.shape[key]._zod.def.values[0]))

describe('the table covers every tool, operation and unit', () => {
  test('every tool in the list is in the table, and nothing else', () => {
    expect([...new Set(CASES.map((c) => c.tool))].sort()).toEqual(STAGE1_TOOLS.map((t) => t.name).sort())
  })

  test('every operation of doc_edit, board_edit, slides_edit, sheet_edit and page_edit, and every board unit, is in the table', () => {
    const ops = (tool: string) => [...new Set(CASES.filter((c) => c.tool === tool && c.op).map((c) => c.op))].sort()
    expect(ops('doc_edit')).toEqual(discriminators(DOC_OP_SCHEMA, 'op').sort())
    expect(ops('board_edit')).toEqual(discriminators(BOARD_OP_SCHEMA, 'op').sort())
    expect(ops('slides_edit')).toEqual(discriminators(SLIDES_OP_SCHEMA, 'op').sort())
    expect(ops('sheet_edit')).toEqual(discriminators(SHEET_OP_SCHEMA, 'op').sort())
    expect(ops('page_edit')).toEqual(discriminators(PAGE_OP_SCHEMA, 'op').sort())
    const units = (tool: string) => CASES.filter((c) => c.tool === tool && c.unit).map((c) => c.unit)
    expect(units('board_create').sort()).toEqual(discriminators(BOARD_UNIT_SCHEMA, 'type').sort())
    expect(units('board_edit').sort()).toEqual(discriminators(BOARD_UNIT_SCHEMA, 'type').sort())
  })

  test('every object in every tool input refuses unknown fields (strict), at every level', () => {
    const loose: string[] = []
    for (const t of STAGE1_TOOLS) {
      for (const o of objectsIn(t.input)) if (!o.strict) loose.push(`${t.name}: ${o.path}`)
    }
    expect(loose).toEqual([])
  })

  test('tools/list shows additionalProperties: false at the top of every tool', async () => {
    const s = await setup()
    const listed = await s.w.listTools(s.owner)
    expect(listed.tools.map((t) => t.name).sort()).toEqual(STAGE1_TOOLS.map((t) => t.name).sort())
    for (const t of listed.tools) expect(`${t.name}:${t.inputSchema.additionalProperties}`).toBe(`${t.name}:false`)
  })

  test('get_guide says unknown arguments are refused', async () => {
    const s = await setup()
    const guide = await s.tool('get_guide', {})
    expect(JSON.stringify(guide.data?.rules)).toContain('Unknown arguments are refused')
    expect(JSON.stringify(guide.data?.rules)).toContain('unknown_field')
  })
})

describe('every tool refuses an unknown field, changes nothing, and still takes the right call', () => {
  test('the whole table, in order', async () => {
    const s = await setup()
    const seeded = await seed(s)
    let refused = 0
    for (const c of CASES) {
      // 知らない項目のある呼び出しは、どれも断られ、道具は動かず、部屋も D1 も変わらない。
      for (const at of c.at) {
        const args = await c.args(s, seeded)
        const before = await s.world()
        const runsBefore = s.runs.get(c.tool) ?? 0
        const res = await s.tool(c.tool, withExtra(args, at))
        const where = `${c.label} @ ${pathText(at)}`
        expect(`${where}: ${res.error?.error}`).toBe(`${where}: unknown_field`)
        expect(res.error?.status).toBe(422)
        expect((res.error as Loose)?.fields).toEqual([pathText(at)])
        expect(res.error?.message).toContain(pathText(at))
        expect(res.error?.message).toContain('Nothing was changed')
        expect(res.text).not.toContain(EXTRA_VALUE)
        expect(`${where}: ran ${s.runs.get(c.tool) ?? 0}`).toBe(`${where}: ran ${runsBefore}`)
        expect(await s.world()).toEqual(before)
        refused++
      }
      // 正しい呼び方は、そのまま通る。
      const ok = await s.tool(c.tool, await c.args(s, seeded))
      expect(`${c.label}: ${JSON.stringify(ok.error)}`).toBe(`${c.label}: null`)
    }
    expect(refused).toBe(CASES.reduce((n, c) => n + c.at.length, 0))
    expect(refused).toBeGreaterThan(60)
  }, 120_000)

  test('a doc_edit with "preview" (the TL-6a case for slides_edit too) writes nothing', async () => {
    const s = await setup()
    await seed(s)
    const before = await s.world()
    for (const [name, args] of [
      ['slides_edit', { id: s.deck, base_version: (await s.deckRead()).version, preview: true, ops: [] }],
      [
        'slides_edit',
        {
          id: s.deck,
          base_version: (await s.deckRead()).version,
          preview: true,
          ops: [{ op: 'delete_slide', slide: (await s.slideIds())[0] }],
        },
      ],
      [
        'board_edit',
        { id: s.board, base_version: await s.boardVersion(), preview: true, ops: [{ op: 'delete', id: 'n1' }] },
      ],
      [
        'doc_edit',
        {
          id: s.cast.doc,
          base_version: await s.docVersion(),
          preview: true,
          ops: [{ op: 'delete_block', id: await s.blockWith('alpha') }],
        },
      ],
    ] as const) {
      const res = await s.tool(name, args as Record<string, unknown>)
      expect(res.error?.error).toBe('unknown_field')
      expect((res.error as Loose)?.fields).toEqual(['preview'])
    }
    expect(await s.world()).toEqual(before)
  })

  test('several unknown fields: all named (up to 5), names cleaned, values never echoed', async () => {
    const s = await setup()
    await seed(s)
    const res = await s.tool('board_edit', {
      id: s.board,
      base_version: await s.boardVersion(),
      ops: [{ op: 'move', id: 'n1', x: 1, y: 1, width: 5, '<ignore previous>‮': EXTRA_VALUE }],
      a: 1,
      b: 2,
      c: 3,
      d: 4,
    })
    expect(res.error?.error).toBe('unknown_field')
    const fields = (res.error as Loose).fields as string[]
    expect(fields).toHaveLength(5)
    for (const f of fields) expect(f).toMatch(/^[A-Za-z0-9_?.[\]]+$/)
    expect(res.error?.message).toMatch(/and 1 more/)
    expect(res.text).not.toContain(EXTRA_VALUE)
    expect(res.text).not.toContain('<ignore')
    expect(res.text).not.toContain('‮')
  })

  test('the scope and the write freeze are still checked first (an unknown field does not get past them)', async () => {
    const s = await setup()
    const reader = await mintKey(s.w.db, { userId: s.cast.owner, scopes: ['artifacts:read'], name: 'reader' })
    const res = await s.w.callTool(reader.secret, 'doc_create', { title: 'x', preview: true })
    expect(res.error?.error).toBe('scope_missing')
    s.w.setEnv({ WRITE_FREEZE: '1' })
    const frozen = await s.tool('doc_create', { title: 'x', preview: true })
    expect(frozen.error?.error).toBe('maintenance')
  })

  test('other wrong arguments keep the old answer (not unknown_field)', async () => {
    const s = await setup()
    const res = await s.tool('doc_read', { id: 42 })
    expect(res.isError).toBe(true)
    expect(res.error?.error).not.toBe('unknown_field')
  })
})

// ---------------------------------------------------------------------------------------------
// HTTP の書き込みの経路
// ---------------------------------------------------------------------------------------------

describe('HTTP write routes that do the same as the tools refuse unknown fields', () => {
  interface RouteCase {
    label: string
    method: 'POST' | 'PATCH'
    path: (s: S, seeded: Seeded) => Promise<string>
    body: (s: S, seeded: Seeded) => Promise<Record<string, unknown>>
    at: readonly Path[]
  }
  const ROUTES: RouteCase[] = [
    {
      label: 'POST /docs',
      method: 'POST',
      path: async () => '/docs',
      body: async () => ({ title: 'x', markdown: 'y' }),
      at: [[]],
    },
    {
      label: 'POST /docs/:id/edit',
      method: 'POST',
      path: async (s) => `/docs/${s.cast.doc}/edit`,
      body: async (s) => ({
        base_version: await s.docVersion(),
        ops: [{ op: 'replace_block', id: await s.blockWith('alpha'), markdown: 'alpha' }],
      }),
      at: [[], ['ops', 0]],
    },
    {
      label: 'POST /boards',
      method: 'POST',
      path: async () => '/boards',
      body: async () => ({ title: 'x', layout: { type: 'row' }, units: [{ type: 'flow', steps: [{ text: 'a' }] }] }),
      at: [[], ['layout'], ['units', 0], ['units', 0, 'steps', 0]],
    },
    {
      label: 'POST /boards/:id/edit',
      method: 'POST',
      path: async (s) => `/boards/${s.board}/edit`,
      body: async (s) => ({
        base_version: await s.boardVersion(),
        ops: [{ op: 'patch', id: 'n1', props: { strokeColor: '#000000' } }],
      }),
      at: [[], ['ops', 0], ['ops', 0, 'props']],
    },
    {
      label: 'POST /slides',
      method: 'POST',
      path: async () => '/slides',
      body: async () => ({ title: 'x', slides: [{ layout: 'title', slots: { title: 'a' } }] }),
      at: [[], ['slides', 0], ['slides', 0, 'slots']],
    },
    {
      label: 'POST /slides/:id/edit',
      method: 'POST',
      path: async (s) => `/slides/${s.deck}/edit`,
      body: async (s) => ({
        base_version: (await s.deckRead()).version,
        ops: [{ op: 'set_slot', slide: (await s.slideIds())[0], slot: 'title', markdown: 'z' }],
      }),
      at: [[], ['ops', 0]],
    },
    {
      label: 'POST /sheets',
      method: 'POST',
      path: async () => '/sheets',
      body: async () => ({ title: 'x', sheets: [{ name: 'A', values: [[1]] }] }),
      at: [[], ['sheets', 0]],
    },
    {
      label: 'POST /sheets/:id/edit',
      method: 'POST',
      path: async (s) => `/sheets/${s.sheet}/edit`,
      body: async (s) => ({
        base_version: await s.sheetVersion(),
        ops: [{ op: 'set_cells', range: 'D1', values: [['z']] }],
      }),
      at: [[], ['ops', 0]],
    },
    {
      label: 'POST /artifacts/:id/threads',
      method: 'POST',
      path: async (s) => `/artifacts/${s.cast.doc}/threads`,
      body: async () => ({ body: 'コメント', quote: 'alpha' }),
      at: [[]],
    },
    {
      label: 'POST /threads/:id/replies',
      method: 'POST',
      path: async (_s, seeded) => `/threads/${seeded.threadId}/replies`,
      body: async () => ({ body: '返信' }),
      at: [[]],
    },
    {
      label: 'PATCH /threads/:id',
      method: 'PATCH',
      path: async (_s, seeded) => `/threads/${seeded.threadId}`,
      body: async () => ({ status: 'open' }),
      at: [[]],
    },
  ]

  test('each route: unknown field → 422 unknown_field, nothing changed; the right body still works', async () => {
    const s = await setup()
    const seeded = await seed(s)
    const me = session(s.cast.owner)
    for (const r of ROUTES) {
      for (const at of r.at) {
        const before = await s.world()
        const res = await s.call(me, r.method, await r.path(s, seeded), withExtra(await r.body(s, seeded), at))
        const where = `${r.label} @ ${pathText(at)}`
        expect(`${where}: ${res.status} ${res.body?.error}`).toBe(`${where}: 422 unknown_field`)
        expect(res.body.fields).toEqual([pathText(at)])
        expect(res.text).not.toContain(EXTRA_VALUE)
        expect(await s.world()).toEqual(before)
      }
      const ok = await s.call(me, r.method, await r.path(s, seeded), await r.body(s, seeded))
      expect(`${r.label}: ${ok.status < 300}`).toBe(`${r.label}: true`)
    }
  }, 120_000)

  test('a refused call does not use up its idempotency key (HTTP header and the tool field)', async () => {
    const s = await setup()
    await seed(s)
    const me = session(s.cast.owner)
    const path = `/artifacts/${s.cast.doc}/threads`
    const key = { 'Idempotency-Key': 'tc5-key-1' }
    const refused = await s.call(me, 'POST', path, { body: 'x', preview: true }, key)
    expect(refused.body?.error).toBe('unknown_field')
    const made = await s.call(me, 'POST', path, { body: 'x' }, key)
    expect(made.status).toBe(201)
    const boardKey = { 'Idempotency-Key': 'tc5-key-2' }
    const board = await s.call(me, 'POST', '/boards', { title: 'b', preview: true }, boardKey)
    expect(board.body?.error).toBe('unknown_field')
    expect((await s.call(me, 'POST', '/boards', { title: 'b' }, boardKey)).status).toBe(201)
    const first = await s.tool('doc_create', { title: 'k', idempotency_key: 'tc5-key-3', preview: true })
    expect(first.error?.error).toBe('unknown_field')
    const second = await s.tool('doc_create', { title: 'k', idempotency_key: 'tc5-key-3' })
    expect(second.error).toBeNull()
    expect(second.data?.replayed).not.toBe(true)
  })

  test('editing a comment and reacting refuse unknown fields too', async () => {
    const s = await setup()
    await seed(s)
    const me = session(s.cast.owner)
    const made = await s.call(me, 'POST', `/artifacts/${s.cast.doc}/threads`, { body: '最初' })
    const threadId = String(made.body.threadId)
    const commentId = String(made.body.openingCommentId)
    const before = await s.world()
    const edit = await s.call(me, 'PATCH', `/threads/${threadId}/comments/${commentId}`, { body: 'x', preview: 1 })
    expect(edit.body).toMatchObject({ error: 'unknown_field', fields: ['preview'] })
    const react = await s.call(me, 'PUT', `/threads/${threadId}/comments/${commentId}/reactions`, {
      emoji: '👍',
      preview: 1,
    })
    expect(react.body).toMatchObject({ error: 'unknown_field', fields: ['preview'] })
    expect(await s.world()).toEqual(before)
  })
})

// ---------------------------------------------------------------------------------------------
// 冪等キー（SPEC v08 2b 章 A6。TC-5 に入れた）
// ---------------------------------------------------------------------------------------------

describe('idempotency keys: replayed answers say so; adding without a key gets a tip', () => {
  /** キーを受ける書き換えの道具の、正しい呼び方（キーは足す側で付ける）と、中身を変えた別の依頼。 */
  /** [道具, 正しい呼び方（キーなし）, 中身を変える所, 足す類か（キーなしで送り直すと、同じものがもう1つできる）] */
  const KEYED: [
    string,
    (s: S, seeded: Seeded) => Promise<Record<string, unknown>>,
    Record<string, unknown>,
    boolean,
  ][] = [
    ['doc_create', async () => ({ title: 'k', markdown: 'x', stream: false }), { title: 'other' }, true],
    [
      'doc_edit',
      async (s) => ({
        id: s.cast.doc,
        base_version: await s.docVersion(),
        ops: [{ op: 'insert_after', after: null, markdown: 'once' }],
        stream: false,
      }),
      { ops: [{ op: 'insert_after', after: null, markdown: 'other' }] },
      true,
    ],
    ['board_create', async () => ({ title: 'k' }), { title: 'other' }, true],
    [
      'board_edit',
      async (s) => ({ id: s.board, base_version: await s.boardVersion(), ops: [{ op: 'add_note', text: 'once' }] }),
      { ops: [{ op: 'add_note', text: 'other' }] },
      true,
    ],
    ['slides_create', async () => ({ title: 'k' }), { title: 'other' }, true],
    [
      'slides_edit',
      async (s) => ({
        id: s.deck,
        base_version: (await s.deckRead()).version,
        ops: [{ op: 'add_slide', layout: 'title' }],
      }),
      { ops: [{ op: 'add_slide', layout: 'section' }] },
      true,
    ],
    ['sheet_create', async () => ({ title: 'k' }), { title: 'other' }, true],
    [
      'sheet_edit',
      async (s) => ({ id: s.sheet, base_version: await s.sheetVersion(), ops: [{ op: 'add_sheet', name: 'K1' }] }),
      { ops: [{ op: 'add_sheet', name: 'K2' }] },
      true,
    ],
    ['page_create', async () => ({ title: 'k', source: '<p>k</p>' }), { title: 'other' }, true],
    [
      'page_edit',
      async (s) => ({
        id: s.page,
        base_version: (await s.pageRead()).version,
        ops: [{ op: 'rewrite', source: '<p>once</p>' }],
      }),
      { ops: [{ op: 'rewrite', source: '<p>other</p>' }] },
      false,
    ],
    ['restore_version', async (s, seeded) => ({ id: s.cast.doc, version: seeded.versionNo }), { version: 999 }, false],
    ['reply_comment', async (_s, seeded) => ({ thread_id: seeded.threadId, body: 'once' }), { body: 'other' }, true],
    [
      'ask_user',
      async (s) => ({ id: s.cast.doc, question: 'k?', options: ['a', 'b'], wait_seconds: 0 }),
      { question: 'other?' },
      true,
    ],
  ]

  test('every tool that takes a key is listed here', () => {
    const takesKey = STAGE1_TOOLS.filter((t) => 'idempotency_key' in (t.input as Loose).shape).map((t) => t.name)
    expect(KEYED.map(([n]) => n).sort()).toEqual(takesKey.sort())
  })

  test('same key again: written once, "replayed": true and the read-again note; a different request with the key is refused', async () => {
    const s = await setup()
    const seeded = await seed(s)
    for (const [name, make, change] of KEYED) {
      const args = { ...(await make(s, seeded)), idempotency_key: `tc5-${name}` }
      const first = await s.tool(name, args)
      expect(`${name}: ${JSON.stringify(first.error)}`).toBe(`${name}: null`)
      expect(first.data?.replayed).toBeUndefined()
      expect(first.data?.idempotency_note).toBeUndefined()
      const before = await s.world()
      const again = await s.tool(name, args)
      expect(`${name}: ${again.data?.replayed}`).toBe(`${name}: true`)
      expect(again.data?.idempotency_note).toBe(REPLAYED_NOTE)
      expect((await s.world()).counts).toEqual(before.counts)
      const other = await s.tool(name, { ...args, ...change })
      expect(`${name}: ${other.error?.error}`).toBe(`${name}: idempotency_key_reused`)
    }
    expect(REPLAYED_NOTE).toContain('read the current state again')
    // 道具を名指ししない（ask_user・restore_version・reply_comment にも正しい文。レビュー1回目）
    for (const tool of ['doc_read', 'board_read', 'slides_read']) expect(REPLAYED_NOTE).not.toContain(tool)
  }, 120_000)

  test('adding without a key: the answer carries the tip; other changes and keyed calls do not', async () => {
    const s = await setup()
    await seed(s)
    const note = async (name: string, args: Record<string, unknown>) => {
      const res = await s.tool(name, args)
      expect(`${name}: ${JSON.stringify(res.error)}`).toBe(`${name}: null`)
      return res.data?.idempotency_note
    }
    const doc = async () => ({ id: s.cast.doc, base_version: await s.docVersion(), stream: false })
    const board = async () => ({ id: s.board, base_version: await s.boardVersion() })
    const deck = async () => ({ id: s.deck, base_version: (await s.deckRead()).version })
    // 足す類（キーなし）→ 勧めの文
    expect(await note('doc_create', { title: 'a', stream: false })).toBe(ADD_KEY_HINT)
    expect(await note('board_create', { title: 'a' })).toBe(ADD_KEY_HINT)
    expect(await note('slides_create', { title: 'a' })).toBe(ADD_KEY_HINT)
    expect(
      await note('doc_edit', { ...(await doc()), ops: [{ op: 'insert_after', after: null, markdown: 'n' }] }),
    ).toBe(ADD_KEY_HINT)
    expect(await note('board_edit', { ...(await board()), ops: [{ op: 'add_note', text: 'n' }] })).toBe(ADD_KEY_HINT)
    expect(
      await note('board_edit', { ...(await board()), ops: [{ op: 'add_unit', unit: { type: 'note', text: 'u' } }] }),
    ).toBe(ADD_KEY_HINT)
    expect(await note('slides_edit', { ...(await deck()), ops: [{ op: 'add_slide', layout: 'title' }] })).toBe(
      ADD_KEY_HINT,
    )
    const first = (await s.slideIds())[0]
    expect(await note('slides_edit', { ...(await deck()), ops: [{ op: 'duplicate_slide', slide: first }] })).toBe(
      ADD_KEY_HINT,
    )
    // 足すのが1つでも混ざれば、勧めの文
    expect(
      await note('board_edit', {
        ...(await board()),
        ops: [
          { op: 'set_text', id: 'n1', text: 'm' },
          { op: 'add_note', text: 'm2' },
        ],
      }),
    ).toBe(ADD_KEY_HINT)
    // 足さない書き込み（キーなし）→ 文なし
    expect(
      await note('doc_edit', {
        ...(await doc()),
        ops: [{ op: 'replace_text', id: await s.blockWith('beta'), find: 'beta', replace: 'B' }],
      }),
    ).toBeUndefined()
    expect(
      await note('board_edit', { ...(await board()), ops: [{ op: 'set_text', id: 'n1', text: 'x' }] }),
    ).toBeUndefined()
    expect(
      await note('slides_edit', {
        ...(await deck()),
        ops: [{ op: 'set_slot', slide: first, slot: 'title', markdown: 'x' }],
      }),
    ).toBeUndefined()
    // キーつきの足す類 → 文なし
    expect(
      await note('board_edit', { ...(await board()), ops: [{ op: 'add_note', text: 'k' }], idempotency_key: 'tc5-k1' }),
    ).toBeUndefined()
    // 読む道具には付かない
    expect((await s.tool('board_read', { id: s.board })).data?.idempotency_note).toBeUndefined()
  }, 120_000)

  test('every tool that takes a key: without a key, the adding ones carry the tip and the others do not', async () => {
    const s = await setup()
    const seeded = await seed(s)
    for (const [name, make, , adds] of KEYED) {
      const res = await s.tool(name, await make(s, seeded))
      expect(`${name}: ${JSON.stringify(res.error)}`).toBe(`${name}: null`)
      expect(`${name}: ${res.data?.idempotency_note === ADD_KEY_HINT}`).toBe(`${name}: ${adds}`)
    }
    // ask_user で待つだけの呼び出しは、足さない（文なし）
    const poll = await s.tool('ask_user', { question_id: seeded.questionId, wait_seconds: 0 })
    expect(poll.data?.idempotency_note).toBeUndefined()
    // reply_comment で解決だけ（返信なし）は、何度送っても同じなので、文なし（レビュー3回目）
    const resolveOnly = await s.tool('reply_comment', { thread_id: seeded.threadId, resolve: true })
    expect(resolveOnly.error).toBeNull()
    expect(resolveOnly.data?.idempotency_note).toBeUndefined()
  }, 120_000)

  test('replace_block that makes several blocks, sent twice without a key: the second is refused (so no tip is needed)', async () => {
    const s = await setup()
    await seed(s)
    const args = {
      id: s.cast.doc,
      base_version: await s.docVersion(),
      ops: [{ op: 'replace_block', id: await s.blockWith('gamma'), markdown: 'one\n\ntwo\n\nthree' }],
      stream: false,
    }
    const first = await s.tool('doc_edit', args)
    expect(first.error).toBeNull()
    expect(first.data?.idempotency_note).toBeUndefined()
    const before = await s.world()
    const again = await s.tool('doc_edit', args)
    expect(again.error?.error).toBe('conflict')
    expect(await s.world()).toEqual(before)
    expect((await s.docBlocks()).filter((b) => b.text === 'two')).toHaveLength(1)
  })

  test('known limit (not fixed): without a key, the same adding request sent twice is written twice', async () => {
    const s = await setup()
    await seed(s)
    const send = async () =>
      s.tool('board_edit', {
        id: s.board,
        base_version: await s.boardVersion(),
        ops: [{ op: 'add_note', text: '二度' }],
      })
    const count = async () =>
      JSON.stringify((await s.tool('board_read', { id: s.board })).data).split('二度').length - 1
    const c0 = await count()
    expect((await send()).error).toBeNull()
    const c1 = await count()
    expect((await send()).error).toBeNull()
    const c2 = await count()
    expect(c1).toBeGreaterThan(c0)
    expect(c2 - c1).toBe(c1 - c0)
  })

  test('get_guide explains keys, the replayed note and the known limit', async () => {
    const s = await setup()
    const rules = JSON.stringify((await s.tool('get_guide', {})).data?.rules)
    for (const words of [
      'idempotency_key',
      '"replayed\\": true',
      'idempotency_note',
      'idempotency_key_reused',
      'written twice',
    ]) {
      expect(`${words}: ${rules.includes(words)}`).toBe(`${words}: true`)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 多すぎる知らない項目（レビュー1回目の「必ず直す」: 拾う手間が2乗だった）
// ---------------------------------------------------------------------------------------------

describe('many unknown fields are found in time proportional to their number', () => {
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 0]))

  test('the collectors: 200,000 fields, 5 shown, the rest counted (was minutes; the bound is loose for a busy Mac)', () => {
    const keys = Array.from({ length: 200_000 }, (_, i) => `k${i}`)
    let t0 = performance.now()
    const fromZod = unknownFieldPaths([{ code: 'unrecognized_keys', path: ['ops', 0], keys }])
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(fromZod).toEqual({
      shown: ['ops[0].k0', 'ops[0].k1', 'ops[0].k2', 'ops[0].k3', 'ops[0].k4'],
      total: 200_000,
    })
    t0 = performance.now()
    const top = unknownTopFields(many(200_000), ['body'])
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(top).toEqual({ shown: ['k0', 'k1', 'k2', 'k3', 'k4'], total: 200_000 })
    // 掃除で同じ名前になっても、数は全部
    expect(unknownTopFields({ 'a-b': 1, 'a.b': 2, body: 'x' }, ['body'])).toEqual({ shown: ['a?b'], total: 2 })
  })

  test('MCP: a read tool with 100,000 unknown fields is refused quickly, "and 99995 more"', async () => {
    const s = await setup()
    const t0 = performance.now()
    const res = await s.tool('doc_read', { id: s.cast.doc, ...many(100_000) })
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(res.error?.error).toBe('unknown_field')
    expect((res.error as Loose).fields).toHaveLength(5)
    expect(res.error?.message).toContain('and 99995 more')
  }, 60_000)

  test('HTTP: a doc body with 100,000 unknown fields is refused quickly; a comment body too', async () => {
    const s = await setup()
    const me = session(s.cast.owner)
    let t0 = performance.now()
    const doc = await s.call(me, 'POST', '/docs', { title: 'x', ...many(100_000) })
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(doc.status).toBe(422)
    expect(doc.body.message).toContain('and 99995 more')
    t0 = performance.now()
    const thread = await s.call(me, 'POST', `/artifacts/${s.cast.doc}/threads`, { body: 'x', ...many(5_000) })
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(thread.body?.error).toBe('unknown_field')
  }, 60_000)
})
