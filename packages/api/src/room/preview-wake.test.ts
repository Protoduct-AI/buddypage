// TH-2: 部屋が下見を作る予定と、書き方（SPEC_thumbs_v01 5.4 (1)）。偽の部屋の部品で、時計を進めて確かめる。

import { describe, expect, test } from 'bun:test'
import {
  KV_PREVIEW_TRIES,
  KV_PREVIEW_WAKE,
  PREVIEW_DELAY_MS,
  PREVIEW_MIN_GAP_MS,
  PREVIEW_RETRY_MS,
  type PreviewBuilt,
  PreviewWake,
} from './preview-wake'

function setup() {
  const kv = new Map<string, string>()
  const state = {
    now: 1_000_000,
    built: { rev: 1, json: '{"a":1}' } as PreviewBuilt,
    writes: [] as { rev: number; json: string | null; at: number }[],
    fail: 0,
    rearms: 0,
    kvSets: 0,
    frozen: false,
    writable: true,
    buildThrows: false,
  }
  const wake = new PreviewWake({
    now: () => state.now,
    build: () => {
      if (state.buildThrows) throw new Error('boom')
      return state.built
    },
    write: async (w) => {
      if (state.fail > 0) {
        state.fail--
        throw new Error('d1')
      }
      state.writes.push({ rev: w.rev, json: w.json, at: w.at })
    },
    kv: {
      get: (k) => kv.get(k) ?? null,
      set: (k, v) => {
        state.kvSets++
        kv.set(k, v)
      },
      delete: (k) => void kv.delete(k),
    },
    rearm: () => void state.rearms++,
    writable: () => state.writable,
    frozen: () => state.frozen,
  })
  /** 予定の時刻まで時計を進めて、アラームを鳴らす。 */
  const fire = async () => {
    const at = wake.wake()
    if (at !== null && at > state.now) state.now = at
    await wake.onAlarm()
  }
  return { kv, state, wake, fire }
}

describe('PreviewWake', () => {
  test('変わったら 30 秒後に予定を置き、その時刻に作って書く', async () => {
    const { state, wake, fire } = setup()
    wake.noteChanged()
    expect(wake.wake()).toBe(state.now + PREVIEW_DELAY_MS)
    expect(state.rearms).toBe(1)
    // 時刻の前に鳴っても（ほかの用事のアラーム）、書かない。
    await wake.onAlarm()
    expect(state.writes).toHaveLength(0)
    await fire()
    expect(state.writes).toEqual([{ rev: 1, json: '{"a":1}', at: 1_000_000 + PREVIEW_DELAY_MS }])
    expect(wake.wake()).toBeNull()
  })

  test('打鍵ごとに部屋の保存とアラームを書き直さない（予定があれば何もしない）', () => {
    const { state, wake } = setup()
    wake.noteChanged()
    const sets = state.kvSets
    for (let i = 0; i < 100; i++) {
      state.now += 100
      wake.noteChanged()
    }
    expect(state.kvSets).toBe(sets)
    expect(state.rearms).toBe(1)
  })

  test('1つの文書につき 60 秒に1回まで', async () => {
    const { state, wake, fire } = setup()
    wake.noteChanged()
    await fire()
    const wroteAt = state.now
    state.built = { rev: 2, json: '{"a":2}' }
    state.now += 1_000
    wake.noteChanged()
    expect(wake.wake()).toBe(wroteAt + PREVIEW_MIN_GAP_MS)
    await fire()
    expect(state.writes.map((w) => w.at)).toEqual([wroteAt, wroteAt + PREVIEW_MIN_GAP_MS])
  })

  test('要約が同じなら D1 に書かない', async () => {
    const { state, wake, fire } = setup()
    wake.noteChanged()
    await fire()
    state.built = { rev: 5, json: '{"a":1}' }
    state.now += 120_000
    wake.noteChanged()
    await fire()
    expect(state.writes).toHaveLength(1)
  })

  test('書けなければ 60 秒後にもう1度、3回だめならやめる（cron が拾う）', async () => {
    const { state, wake, fire, kv } = setup()
    state.fail = 10
    wake.noteChanged()
    await fire()
    const first = state.now
    expect(wake.wake()).toBe(first + PREVIEW_RETRY_MS)
    await fire()
    expect(wake.wake()).toBe(first + 2 * PREVIEW_RETRY_MS)
    await fire()
    expect(wake.wake()).toBeNull()
    expect(kv.has(KV_PREVIEW_TRIES)).toBe(false)
    expect(state.writes).toHaveLength(0)
  })

  test('書き込み止めの間は、予定も置かず、書かない', async () => {
    const { state, wake, fire, kv } = setup()
    state.frozen = true
    wake.noteChanged()
    expect(wake.wake()).toBeNull()
    // 止める前に置いた予定が鳴っても、書かない。
    kv.set(KV_PREVIEW_WAKE, String(state.now))
    await fire()
    expect(state.writes).toHaveLength(0)
    expect(wake.wake()).toBeNull()
  })

  test('立て直し・完全削除の最中は、保存に触らない', () => {
    const { state, wake } = setup()
    state.writable = false
    wake.noteChanged()
    expect(state.kvSets).toBe(0)
  })

  test('作る関数が例外なら json = NULL で書く', async () => {
    const { state, wake, fire } = setup()
    state.buildThrows = true
    const errors: unknown[] = []
    const orig = console.error
    console.error = (...a: unknown[]) => errors.push(a)
    try {
      wake.noteChanged()
      await fire()
    } finally {
      console.error = orig
    }
    expect(state.writes).toEqual([{ rev: 0, json: null, at: state.now }])
  })

  test('作っている間の変更は、次の予定を置ける（予定を先に消す）', async () => {
    const { state, wake } = setup()
    let inner: number | null = null
    const w = new PreviewWake({
      now: () => state.now,
      build: () => {
        // 作っている最中に変更が来た。
        w.noteChanged()
        inner = w.wake()
        return state.built
      },
      write: async () => {},
      kv: (() => {
        const m = new Map<string, string>()
        return {
          get: (k: string) => m.get(k) ?? null,
          set: (k: string, v: string) => void m.set(k, v),
          delete: (k: string) => void m.delete(k),
        }
      })(),
      rearm: () => {},
      writable: () => true,
      frozen: () => false,
    })
    w.noteChanged()
    state.now += PREVIEW_DELAY_MS
    await w.onAlarm()
    expect(inner).not.toBeNull()
    expect(w.wake()).not.toBeNull()
    void wake
  })
})
