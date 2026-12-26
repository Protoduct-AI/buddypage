// 部屋の書き込みの測り（SPEC_room_writes_v02 の 2章。TY-0 の測りを TY-1 で入れ直した）。手元の wrangler dev だけ
// （wrangler.room-writes.jsonc。e2e/measure/room-writes.measure.ts が使う）。**配る束には入らない。本番・stg には出さない。**
// 本物の Worker（local-login-worker.mjs と同じ作り物の Access のログイン）の部屋を包み、部屋の SQL の文ごとに
// `rowsWritten`（公式: 課金に使う値）を足し、`setAlarm` の回数を数える。本体のコードは変えない（包むのはここだけ）。
//   GET  /__meter/rows/<id>             文ごとの行の数（文は空白を詰めて先頭 120 字）と setAlarm の回数
//   POST /__meter/reset/<id>            数を 0 に戻す
//   POST /__meter/window/<id>?ms=<W>    その部屋が hello で言う、まとめる間（W）を替える（次につなぐ画面から効く）
//   POST /__meter/rate/<id>?batched=<n>&single=<n>  その部屋の回数の上限（TY-2）を替える（今の部屋のメモリーだけ）
//   GET  /__meter/probe                 使い捨ての部屋で、AUTOINCREMENT・UPSERT・DELETE の数え方を確かめる
import base, { ArtifactRoom as Base } from './local-login-worker.mjs'
import { roomStub } from '../../../src/room/wire'

const norm = (q) => q.replace(/\s+/g, ' ').trim().slice(0, 120)

function instrument(ctx, sink) {
  const storage = ctx.storage
  const realSql = storage.sql
  const realExec = realSql.exec.bind(realSql)
  const sql = new Proxy(realSql, {
    get(target, prop) {
      if (prop === 'exec')
        return (query, ...args) => {
          const cursor = realExec(query, ...args)
          sink.cursors.push([norm(query), cursor])
          return cursor
        }
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
  Object.defineProperty(storage, 'sql', { value: sql, configurable: true })
  const realSetAlarm = storage.setAlarm.bind(storage)
  Object.defineProperty(storage, 'setAlarm', {
    value: (...a) => {
      sink.setAlarm++
      return realSetAlarm(...a)
    },
    configurable: true,
  })
  const realDeleteAlarm = storage.deleteAlarm.bind(storage)
  Object.defineProperty(storage, 'deleteAlarm', {
    value: (...a) => {
      sink.deleteAlarm++
      return realDeleteAlarm(...a)
    },
    configurable: true,
  })
}

function summary(sink) {
  const by = new Map()
  for (const [q, c] of sink.cursors) {
    let w = 0
    try {
      w = c.rowsWritten
    } catch {
      w = -1
    }
    const e = by.get(q) ?? { calls: 0, rowsWritten: 0 }
    e.calls++
    e.rowsWritten += w
    by.set(q, e)
  }
  const statements = [...by.entries()]
    .map(([sql, e]) => ({ sql, ...e }))
    .filter((e) => e.rowsWritten !== 0 || !/^SELECT/i.test(e.sql))
    .sort((a, b) => b.rowsWritten - a.rowsWritten)
  const total = statements.reduce((n, e) => n + e.rowsWritten, 0)
  return { total, setAlarm: sink.setAlarm, deleteAlarm: sink.deleteAlarm, statements }
}

const fresh = () => ({ cursors: [], setAlarm: 0, deleteAlarm: 0 })

export class ArtifactRoom extends Base {
  #sink
  // 測りで替える W（`__meterWindow`。無ければ本体の既定）。部屋のメモリーだけ（起き直したら既定に戻る）。私の欄（#）にしない:
  // 本体の constructor の中から tuning() が呼ばれても落ちないように。
  tuning() {
    const base = super.tuning()
    const w = this.__meterWindow
    const rate = this.__meterRate
    return {
      ...base,
      ...(typeof w === 'number' ? { sendWindowMs: w } : {}),
      ...(rate ? { writeRate: { ...base.writeRate, ...rate } } : {}),
    }
  }
  constructor(ctx, env) {
    const sink = fresh()
    instrument(ctx, sink)
    super(ctx, env)
    this.#sink = sink
  }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/__meter/rows') return Response.json(summary(this.#sink))
    if (path === '/__meter/reset') {
      const s = this.#sink
      s.cursors = []
      s.setAlarm = 0
      s.deleteAlarm = 0
      return Response.json({ ok: true })
    }
    if (path === '/__meter/window') {
      const ms = Number(new URL(request.url).searchParams.get('ms'))
      if (!Number.isSafeInteger(ms) || ms < 0) return new Response('bad window', { status: 400 })
      this.__meterWindow = ms
      return Response.json({ ok: true, sendWindowMs: ms })
    }
    if (path === '/__meter/rate') {
      const q = new URL(request.url).searchParams
      const batched = Number(q.get('batched'))
      const single = Number(q.get('single'))
      if (![batched, single].every((n) => Number.isSafeInteger(n) && n > 0))
        return new Response('bad rate', { status: 400 })
      this.__meterRate = { batched, single }
      return Response.json({ ok: true, batched, single })
    }
    if (path === '/__meter/probe') return Response.json(probe(this.ctx.storage.sql, this.ctx.storage))
    return super.fetch(request)
  }
}

function probe(sql, storage) {
  const out = []
  const run = (label, q, ...a) => {
    const c = sql.exec(q, ...a)
    c.toArray()
    out.push({ label, rowsWritten: c.rowsWritten })
  }
  run('create auto', 'CREATE TABLE IF NOT EXISTS p_auto (seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)')
  run('create plain', 'CREATE TABLE IF NOT EXISTS p_plain (seq INTEGER PRIMARY KEY, data BLOB NOT NULL)')
  run('create kv', 'CREATE TABLE IF NOT EXISTS p_kv (key TEXT PRIMARY KEY, value INTEGER NOT NULL)')
  for (let i = 0; i < 3; i++)
    run(`insert AUTOINCREMENT #${i + 1}`, 'INSERT INTO p_auto (data) VALUES (?)', new ArrayBuffer(10))
  for (let i = 0; i < 3; i++)
    run(`insert INTEGER PK #${i + 1}`, 'INSERT INTO p_plain (data) VALUES (?)', new ArrayBuffer(10))
  const up = "INSERT INTO p_kv (key, value) VALUES ('rev', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
  run('upsert TEXT PK (new row)', up, 1)
  run('upsert TEXT PK (existing)', up, 2)
  run('upsert TEXT PK (same value)', up, 2)
  run('UPDATE TEXT PK (existing)', "UPDATE p_kv SET value = 3 WHERE key = 'rev'")
  run('upsert inside transactionSync (x2, write then restore)', 'SELECT 1')
  storage.transactionSync(() => {
    run('  tx upsert 1', up, 4)
    run('  tx upsert 2 (back)', up, 3)
  })
  for (let i = 0; i < 10; i++) sql.exec('INSERT INTO p_auto (data) VALUES (?)', new ArrayBuffer(10))
  run('DELETE all from p_auto (13 rows)', 'DELETE FROM p_auto')
  run('DELETE all from p_kv (1 row)', 'DELETE FROM p_kv')
  run('drop', 'DROP TABLE p_auto')
  run('drop', 'DROP TABLE p_plain')
  run('drop', 'DROP TABLE p_kv')
  return out
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const m = /^\/__meter\/(rows|reset|window|rate)\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname)
    if (m) return roomStub(env, m[2]).fetch(new Request(`http://room/__meter/${m[1]}${url.search}`))
    if (url.pathname === '/__meter/probe')
      return roomStub(env, `probe-${crypto.randomUUID()}`).fetch(new Request('http://room/__meter/probe'))
    return base.fetch(request, env, ctx)
  },
  scheduled: base.scheduled,
}
