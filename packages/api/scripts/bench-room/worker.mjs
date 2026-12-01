// T1-4c の計測だけが使う Worker（`bun packages/api/scripts/bench-room.ts` が `wrangler dev --local` で立てる）。
// 本体の入口からは読み込まない。部屋（ArtifactRoom）の作りは変えず、継いだクラスで数えるだけ:
//   - 部屋の SQLite の文（sql.exec）ごとの rowsRead・rowsWritten（カーソルの値。Cloudflare の課金の数え方と同じ物差し）
//   - 取引の数、アラームの書き込みの数、部屋が起きた回数（コンストラクター）と、保存から読み込んだ回数（onLoad）
// 計測用の入口（/bench/...）は、この Worker の中だけにある。

import { Hono } from 'hono'
import { ArtifactRoom } from '../../src/index'
import { onError, primaryDb, withDb } from '../../src/db/client'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../../src/db/seed'
import { requireSameOrigin } from '../../src/middleware/csrf'
import { securityHeaders } from '../../src/middleware/security-headers'
import { RoomStore } from '../../src/room/store'
import { ROOM_PATH, roomRequest } from '../../src/room/wire'
import { room } from '../../src/routes/room'
import { readBoardState } from '../../src/board/content'

/** この isolate の中で数える（部屋のインスタンスをまたぐ）。 */
const counters = { starts: 0, loads: 0 }

function newTally() {
  return { cursors: [], statements: 0, transactions: 0, alarmWrites: 0 }
}

function readTally(t) {
  let rowsRead = 0
  let rowsWritten = 0
  for (const c of t.cursors) {
    rowsRead += c.rowsRead
    rowsWritten += c.rowsWritten
  }
  return {
    statements: t.statements,
    transactions: t.transactions,
    rowsRead,
    rowsWritten,
    alarmWrites: t.alarmWrites,
  }
}

function bind(target, prop) {
  const value = Reflect.get(target, prop)
  return typeof value === 'function' ? value.bind(target) : value
}

/** 部屋の保存の入口を包んで、文と取引を数える。中身は変えない。 */
function countingStorage(storage, tally) {
  const sql = new Proxy(storage.sql, {
    get(target, prop) {
      if (prop === 'exec') {
        return (...args) => {
          const cursor = target.exec(...args)
          tally.statements++
          tally.cursors.push(cursor)
          return cursor
        }
      }
      return bind(target, prop)
    },
  })
  return new Proxy(storage, {
    get(target, prop) {
      if (prop === 'sql') return sql
      if (prop === 'transactionSync') {
        return (fn) => {
          tally.transactions++
          return target.transactionSync(fn)
        }
      }
      return bind(target, prop)
    },
  })
}

export class BenchRoom extends ArtifactRoom {
  constructor(ctx, env) {
    super(ctx, env)
    counters.starts++
    this.benchInstance = crypto.randomUUID()
    this.benchTally = newTally()
    // アラームの書き込み（setAlarm・deleteAlarm）も数える（課金では、行の書き込みとして数えられる）。
    const storage = this.ctx.storage
    const setAlarm = storage.setAlarm.bind(storage)
    const deleteAlarm = storage.deleteAlarm.bind(storage)
    try {
      storage.setAlarm = (...args) => {
        this.benchTally.alarmWrites++
        return setAlarm(...args)
      }
      storage.deleteAlarm = (...args) => {
        this.benchTally.alarmWrites++
        return deleteAlarm(...args)
      }
    } catch {
      this.benchTally.alarmWrites = -1 // 数えられない
    }
  }

  // 計測のために、文書の上限だけを変えられる（既定 20 MiB。本体の上限は LIMITS.artifactBytes で、T1-4c で 5 MiB に
  // した）。`--max-doc-mib 0` なら本体の上限のまま。ほかの数字は本体と同じ。
  tuning() {
    const mib = Number(this.env.BENCH_MAX_DOC_MIB ?? '20')
    const base = mib > 0 ? { ...super.tuning(), maxDocBytes: mib * 1024 * 1024 } : super.tuning()
    // T2a-2: 文書の形の行き先（bench-room-editor.ts が 2 = エディターの形で測る）。無ければ本体の既定。
    const target = Number(this.env.BENCH_DOC_RULES_TARGET ?? '0')
    const withTarget = target === 1 || target === 2 ? { ...base, docRulesTarget: target } : base
    // T3a-2: ボードの要素の数の上限（測るときだけ上げる。0 なら本体の上限）。
    const maxElements = Number(this.env.BENCH_MAX_BOARD_ELEMENTS ?? '0')
    return maxElements > 0 ? { ...withTarget, maxBoardElements: maxElements } : withTarget
  }

  get store() {
    if (!this.benchStore) {
      this.benchTally ??= newTally()
      const t = this.tuning()
      this.benchStore = new RoomStore(countingStorage(this.ctx.storage, this.benchTally), {
        compactAfterUpdates: t.compactAfterUpdates,
        compactAfterBytes: t.compactAfterBytes,
        chunkBytes: t.chunkBytes,
      })
    }
    return this.benchStore
  }

  async onLoad() {
    counters.loads++
    return super.onLoad()
  }

  #takeTally() {
    const out = readTally(this.benchTally)
    this.benchTally.cursors = []
    this.benchTally.statements = 0
    this.benchTally.transactions = 0
    if (this.benchTally.alarmWrites > 0) this.benchTally.alarmWrites = 0
    return out
  }

  async #ensureName(id) {
    // 部屋の名前を覚えさせる（本体の入口と同じヘッダー）。知らない道なので 404 が返るだけ。
    await super.fetch(roomRequest(id, '/bench-name'))
  }

  async fetch(request) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/bench/')) return super.fetch(request)
    const id = url.searchParams.get('id')
    await this.#ensureName(id)
    const op = url.pathname.slice('/bench/'.length)
    const base = () => ({ instance: this.benchInstance, starts: counters.starts, loads: counters.loads })
    switch (op) {
      case 'load': {
        await this.__unsafe_ensureInitialized()
        return Response.json({ ...base(), tally: this.#takeTally() })
      }
      case 'commit': {
        // 部屋が作った更新の入口（エージェントの書き込み・復元と同じ道。確かめる → 保存 → 当てる → 配る）。
        const bytes = new Uint8Array(await request.arrayBuffer())
        // 種類は読み込みの前に覚える（本体の部屋と同じ。T2a-2 の読み込みは、種類を見て形を決める）。
        if (this.kind === null) this.store.kvSet('kind', url.searchParams.get('kind') === 'board' ? 'board' : 'doc')
        await this.__unsafe_ensureInitialized()
        const result = this.commitRoomUpdate(bytes)
        return Response.json({ ...base(), result, tally: this.#takeTally() })
      }
      case 'inspect': {
        await this.__unsafe_ensureInitialized()
        const info = await this.inspect()
        return Response.json({ ...base(), info, tally: this.#takeTally() })
      }
      case 'tally':
        return Response.json({ ...base(), tally: this.#takeTally() })
      case 'board-read': {
        // T3a-2: 読むだけの口の中身（権限の問い合わせを除く）。時間は呼ぶ側で、'tally' の往復を引いて測る。
        await this.__unsafe_ensureInitialized()
        const state = readBoardState(this.document, (eid) => this.store.blockVersion(eid)?.rev ?? null)
        return Response.json({
          ...base(),
          elements: state.elements.length,
          deleted: state.deleted,
          bytes: JSON.stringify(state).length,
        })
      }
      case 'compact': {
        await this.__unsafe_ensureInitialized()
        const done = this.store.compact(this.document)
        return Response.json({ ...base(), done, tally: this.#takeTally() })
      }
      case 'snapshot': {
        const body = await request.text()
        const res = await super.fetch(
          roomRequest(id, ROOM_PATH.snapshot, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
          }),
        )
        return Response.json({ ...base(), status: res.status, result: await res.json(), tally: this.#takeTally() })
      }
      case 'abort': {
        // 部屋を落とす（次の要求で、保存から読み込み直す）。
        this.ctx.waitUntil(Promise.resolve().then(() => this.ctx.abort('bench: reload')))
        return Response.json(base())
      }
      default:
        return Response.json({ error: 'unknown bench op' }, { status: 404 })
    }
  }
}

const app = new Hono()
app.onError(onError)
app.use('*', securityHeaders)
app.get('/api/health', (c) => c.json({ status: 'ok' }))

app.post('/bench/cast', async (c) => {
  const db = primaryDb(c.env.DB)
  const id = () => crypto.randomUUID()
  const { editors = 0, kind = 'doc' } = await c.req.json().catch(() => ({}))
  const orgId = await seedOrg(db, { id: id() })
  const owner = await seedUser(db, { id: id() })
  await seedMember(db, orgId, owner)
  const doc = await seedArtifact(db, { id: id(), orgId, ownerId: owner, kind: kind === 'board' ? 'board' : 'doc' })
  const people = []
  for (let i = 0; i < editors; i++) {
    const user = await seedUser(db, { id: id() })
    await seedMember(db, orgId, user)
    await seedShare(db, { id: id(), role: 'editor', artifactId: doc, userId: user, createdBy: owner })
    people.push(user)
  }
  return c.json({ orgId, doc, owner, editors: people })
})

app.all('/bench/room/:op', async (c) => {
  const id = c.req.query('id')
  const ns = c.env.ROOM
  const url = new URL(`http://room/bench/${c.req.param('op')}`)
  url.searchParams.set('id', id)
  if (c.req.query('kind')) url.searchParams.set('kind', c.req.query('kind'))
  const init = { method: c.req.method }
  if (c.req.method === 'POST') init.body = await c.req.raw.arrayBuffer()
  const response = await ns.get(ns.idFromName(id)).fetch(url, init)
  return new Response(response.body, response)
})

app.use('/api/*', requireSameOrigin, withDb, async (c, next) => {
  const userId = c.req.header('x-fixture-session')
  if (!userId) return c.json({ error: 'no bench session' }, 401)
  c.set('person', { via: 'session', userId, loginProvider: 'access' })
  return next()
})
app.route('/api', room)

export default app
