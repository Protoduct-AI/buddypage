// T2a-11: 「最後に直した人」の記録の間引き（room/last-edit.ts）。部屋の外で、時計とタイマーを差し替えて確かめる。

import { describe, expect, test } from 'bun:test'
import type { EditorActor } from '../lib/last-editor'
import { KV_LAST_EDIT, KV_LAST_EDIT_WAKE, LastEditRecorder } from './last-edit'

const person = (id: string): EditorActor => ({
  actorVia: 'session',
  actorUserId: id,
  actorCredentialId: null,
  requestedBy: null,
})
const agent = (holder: string, key = 'key-1'): EditorActor => ({
  actorVia: 'api_key',
  actorUserId: holder,
  actorCredentialId: key,
  requestedBy: holder,
})

function rig(o: { failing?: () => boolean } = {}) {
  const clock = { now: 1_000_000 }
  const sent: { who: string; via: string; at: number }[] = []
  const kv = new Map<string, string>()
  const work: Promise<unknown>[] = []
  let rearms = 0
  const recorder = new LastEditRecorder({
    now: () => clock.now,
    sameMs: () => 60_000,
    switchMs: () => 5_000,
    send: async (actor, at) => {
      if (o.failing?.()) throw new Error('D1 down')
      sent.push({ who: actor.actorUserId, via: actor.actorVia, at })
    },
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v), delete: (k) => void kv.delete(k) },
    waitUntil: (p) => void work.push(p),
    rearm: () => void rearms++,
    writable: () => true,
  })
  const wake = () => (kv.has(KV_LAST_EDIT_WAKE) ? Number(kv.get(KV_LAST_EDIT_WAKE)) : null)
  /** 時計を進め、アラームの時刻が来ていれば鳴らし（部屋の onAlarm と同じ）、待たされた仕事を全部待つ。 */
  const advance = async (ms: number) => {
    clock.now += ms
    const at = wake()
    if (at !== null && at <= clock.now) await recorder.onAlarm()
    await drain()
  }
  const drain = async () => {
    while (work.length > 0) await work.shift()
  }
  return { clock, sent, kv, recorder, advance, drain, rearms: () => rearms, wake }
}

describe('間引き: 打鍵ごとに D1 に書かない', () => {
  test('同じ人が書き続けると、最初の1回と、60秒ごとに1回。アラームは書かない。止まったら、次に鳴るアラームで最後の時刻を送る', async () => {
    const r = rig()
    r.recorder.note(person('u1'), r.clock.now)
    await r.drain()
    expect(r.sent).toEqual([{ who: 'u1', via: 'session', at: 1_000_000 }])
    // 30秒のあいだ、1秒ごとに打つ。送らない（後追いのタイマーが1つ）。
    for (let i = 0; i < 30; i++) {
      await r.advance(1_000)
      r.recorder.note(person('u1'), r.clock.now)
      await r.drain()
    }
    expect(r.sent.length).toBe(1)
    // 1人の打鍵では、アラームの用事を書かない（直しの一覧の 30）。
    expect(r.wake() === null).toBe(true)
    expect(r.rearms()).toBe(0)
    // 待っている間は、保存にも置いてある（部屋が落ちても、だれが直したかを失わない）。
    expect(r.kv.has(KV_LAST_EDIT)).toBe(true)
    // 打つのをやめる。次に鳴るアラーム（版の写しの予定）で、最後に打った時刻を送る。
    await r.advance(30_000)
    expect(r.sent.length).toBe(1)
    await r.recorder.onAlarm()
    await r.drain()
    expect(r.sent.length).toBe(2)
    expect(r.sent[1]).toEqual({ who: 'u1', via: 'session', at: 1_030_000 })
    // 書き続ければ、前に送ってから60秒たった打鍵で送る。
    await r.advance(60_000)
    r.recorder.note(person('u1'), r.clock.now)
    await r.drain()
    expect(r.sent.length).toBe(3)
    expect(r.kv.has(KV_LAST_EDIT)).toBe(false)
    expect(r.wake() === null).toBe(true)
  })

  test('直した人が替わったら、前に送ってから5秒あけて送る（2人が同時に打っても5秒に1回まで）', async () => {
    const r = rig()
    r.recorder.note(person('u1'), r.clock.now)
    await r.drain()
    // 0.5秒ごとに、u2 と u1 が交互に打つ（4.5秒まで）。
    for (let i = 0; i < 9; i++) {
      await r.advance(500)
      r.recorder.note(person(i % 2 === 0 ? 'u2' : 'u1'), r.clock.now)
      await r.drain()
    }
    // 5秒たつまでは、最初の1回だけ。
    expect(r.sent.length).toBe(1)
    await r.advance(500)
    expect(r.sent.length).toBe(2)
    // 送ったのは、いちばん新しい記録（9回目は u2、4.5秒の時点）。
    expect(r.sent[1]?.who).toBe('u2')
    expect(r.sent[1]?.at).toBe(1_004_500)
  })

  test('エージェントの書き込み（急ぎ）は、間引かずにすぐ送る', async () => {
    const r = rig()
    r.recorder.note(person('u1'), r.clock.now)
    await r.drain()
    await r.advance(100)
    r.recorder.note(agent('u1'), r.clock.now, true)
    await r.drain()
    expect(r.sent.map((s) => s.via)).toEqual(['session', 'api_key'])
    // 人が直後に打つと、5秒あけて人を送る（エージェントの印が残り続けない）。
    await r.advance(100)
    r.recorder.note(person('u2'), r.clock.now)
    await r.drain()
    expect(r.sent.length).toBe(2)
    await r.advance(5_000)
    expect(r.sent.map((s) => s.who)).toEqual(['u1', 'u1', 'u2'])
  })
})

describe('保存への書き込みを減らす', () => {
  test('待つ間、同じ人の打鍵ごとには保存に書かない。人が替わったときだけ書き直す', async () => {
    const r = rig()
    const writes: string[] = []
    const set = r.kv.set.bind(r.kv)
    r.kv.set = (k: string, v: string) => {
      if (k === KV_LAST_EDIT) writes.push(JSON.parse(v).actor.actorUserId)
      return set(k, v)
    }
    r.recorder.note(person('u1'), r.clock.now)
    await r.drain()
    for (let i = 0; i < 5; i++) {
      await r.advance(1_000)
      r.recorder.note(person('u1'), r.clock.now)
    }
    expect(writes).toEqual(['u1'])
    await r.advance(1_000)
    r.recorder.note(person('u2'), r.clock.now)
    await r.advance(1_000)
    r.recorder.note(person('u2'), r.clock.now)
    expect(writes).toEqual(['u1', 'u2'])
  })
})

describe('2人が同時に打つ（コードレビュー1回目の指摘）', () => {
  test('A と B が交互に 200 回打っても（10秒）、保存の書き込みは数回、D1 は 5 秒に1回まで、最後に送るのは最新', async () => {
    const r = rig()
    let writes = 0
    const set = r.kv.set.bind(r.kv)
    r.kv.set = (k: string, v: string) => {
      if (k === KV_LAST_EDIT) writes++
      return set(k, v)
    }
    for (let i = 0; i < 200; i++) {
      await r.advance(50)
      r.recorder.note(person(i % 2 === 0 ? 'uA' : 'uB'), r.clock.now)
      await r.drain()
    }
    expect(writes).toBeLessThanOrEqual(4)
    expect(r.sent.length).toBeLessThanOrEqual(3)
    await r.advance(5_000)
    // 最後の打鍵（200回目は uB）が、最後に送られる。
    expect(r.sent[r.sent.length - 1]).toEqual({ who: 'uB', via: 'session', at: 1_010_000 })
  })
})

describe('送れなかったとき', () => {
  test('保存に置き、アラームを頼む。次の flush（アラーム）で送り、保存から消す', async () => {
    let down = true
    const r = rig({ failing: () => down })
    r.recorder.note(agent('u1'), r.clock.now, true)
    await r.drain()
    expect(r.sent.length).toBe(0)
    expect(r.kv.has(KV_LAST_EDIT)).toBe(true)
    expect(r.wake()).toBe(1_060_000)
    expect(r.rearms()).toBe(1)
    expect(r.recorder.hasWork()).toBe(true)
    down = false
    // 時刻の前のアラームでは送らない。
    await r.advance(30_000)
    expect(r.sent.length).toBe(0)
    await r.advance(30_000)
    expect(r.sent).toEqual([{ who: 'u1', via: 'api_key', at: 1_000_000 }])
    expect(r.kv.has(KV_LAST_EDIT)).toBe(false)
    expect(r.wake() === null).toBe(true)
    expect(r.recorder.hasWork()).toBe(false)
  })

  test('部屋が入れ替わっても（メモリーが空）、保存の記録をアラームで送る', async () => {
    const r = rig()
    r.kv.set(KV_LAST_EDIT, JSON.stringify({ actor: person('u9'), at: 123 }))
    r.kv.set(KV_LAST_EDIT_WAKE, '999')
    expect(r.recorder.hasWork()).toBe(true)
    await r.recorder.onAlarm()
    expect(r.sent).toEqual([{ who: 'u9', via: 'session', at: 123 }])
  })

  test('形の崩れた保存の記録は送らない', async () => {
    const r = rig()
    r.kv.set(KV_LAST_EDIT, JSON.stringify({ actor: { actorVia: 'system', actorUserId: null }, at: 1 }))
    expect(r.recorder.hasWork()).toBe(false)
    await r.recorder.flush()
    expect(r.sent.length).toBe(0)
  })
})
