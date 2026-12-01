// 日本語入力の守りの決まり（いつためて、いつ当てるか）。エディターと部屋の受け口は偽物。本物のブラウザーでの
// 8場面と穴の場面は e2e/doc-ime.spec.ts。
import { afterEach, expect, test } from 'bun:test'
import type { DocEditor, EditorEvent } from '@app/editor/browser'
import type { IncomingGate } from '@/lib/room-provider'
import { guardComposition } from './ime-guard'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeEditor() {
  const listeners = new Map<EditorEvent, Set<() => void>>()
  const state = { composing: false, flushed: 0 }
  const editor = {
    isComposing: () => state.composing,
    flushInput: () => {
      state.flushed++
    },
    on(event: EditorEvent, fn: () => void) {
      const set = listeners.get(event) ?? new Set()
      set.add(fn)
      listeners.set(event, set)
      return () => set.delete(fn)
    },
  } as unknown as DocEditor
  const emit = (event: EditorEvent) => {
    for (const fn of listeners.get(event) ?? []) fn()
  }
  return { editor, state, emit, listeners }
}

/** 部屋の受け口の偽物: 届いたものを、口が「ためる」と言えばためる。 */
function fakeRoom() {
  let gate: IncomingGate | null = null
  const held: string[] = []
  const applied: string[] = []
  return {
    applied,
    get gate() {
      return gate
    },
    setGate(next: IncomingGate | null) {
      gate = next
      if (!next) this.release()
    },
    release() {
      applied.push(...held.splice(0))
    },
    get heldCount() {
      return held.length
    },
    arrive(update: string) {
      if (gate && (held.length > 0 || gate.holding())) {
        held.push(update)
        if (held.length === 1) gate.held?.()
      } else applied.push(update)
    },
  }
}

let stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops) stop()
  stops = []
})

function setup(opts = { settleMs: 5, maxHoldMs: 200 }) {
  const e = fakeEditor()
  const room = fakeRoom()
  stops.push(guardComposition(e.editor, room, opts))
  return { ...e, room }
}

test('outside composition, updates are applied at once', () => {
  const { room } = setup()
  room.arrive('a')
  expect(room.applied).toEqual(['a'])
})

test('during composition, updates wait; after the end and the settle time they are applied, after reading the DOM', async () => {
  const { room, state, emit } = setup()
  emit('compositionstart')
  state.composing = true
  room.arrive('a')
  room.arrive('b')
  expect(room.applied).toEqual([])
  state.composing = false
  emit('compositionend')
  expect(room.applied).toEqual([])
  await wait(20)
  expect(room.applied).toEqual(['a', 'b'])
  expect(state.flushed).toBe(1)
})

test('cancelling the conversion (compositionend with nothing) releases the same way', async () => {
  const { room, state, emit } = setup()
  state.composing = true
  room.arrive('a')
  state.composing = false
  emit('compositionend')
  await wait(20)
  expect(room.applied).toEqual(['a'])
})

test('a new composition right after the end keeps waiting for its own end', async () => {
  const { room, state, emit } = setup()
  state.composing = true
  room.arrive('a')
  emit('compositionend')
  // ProseMirror の「変換中」は、まだ真（次の変換が始まった）。
  await wait(20)
  expect(room.applied).toEqual([])
  state.composing = false
  emit('compositionend')
  await wait(20)
  expect(room.applied).toEqual(['a'])
})

test('hole: focus leaves during composition without compositionend → applied anyway, and no holding until the next start', async () => {
  const { room, state, emit } = setup()
  state.composing = true // ProseMirror は変換中のまま（終わりの知らせが来ない）
  room.arrive('a')
  emit('blur')
  await wait(20)
  expect(room.applied).toEqual(['a'])
  room.arrive('b')
  expect(room.applied).toEqual(['a', 'b'])
  emit('compositionstart')
  room.arrive('c')
  expect(room.applied).toEqual(['a', 'b'])
})

test('hole: switching tabs (visibilitychange to hidden) during composition releases', async () => {
  const { room, state } = setup()
  state.composing = true
  room.arrive('a')
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  try {
    document.dispatchEvent(new Event('visibilitychange'))
    await wait(20)
    expect(room.applied).toEqual(['a'])
  } finally {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  }
})

test('hole: the editor stops composing by itself (no end event): the next transaction releases', async () => {
  const { room, state, emit } = setup()
  state.composing = true
  room.arrive('a')
  state.composing = false
  emit('change')
  await wait(20)
  expect(room.applied).toEqual(['a'])
})

test('the hold has a time limit: a composition that never ends does not keep the screen old', async () => {
  const { room, state } = setup({ settleMs: 5, maxHoldMs: 50 })
  state.composing = true
  room.arrive('a')
  await wait(30)
  expect(room.applied).toEqual([])
  await wait(40)
  expect(room.applied).toEqual(['a'])
  // その後は、次の変換が始まるまで、ためない。
  room.arrive('b')
  expect(room.applied).toEqual(['a', 'b'])
})

test('taking the guard off releases what was held and removes the gate', () => {
  const e = fakeEditor()
  const room = fakeRoom()
  const stop = guardComposition(e.editor, room, { settleMs: 5, maxHoldMs: 1000 })
  e.state.composing = true
  room.arrive('a')
  stop()
  expect(room.applied).toEqual(['a'])
  expect(room.gate).toBeNull()
  expect([...e.listeners.values()].every((set) => set.size === 0)).toBe(true)
})

// コードレビュー TF-3 の2往復め: スライドの欄（narrow）は、確定の後に「戻すか」を見る直前に beforeInputCheck を知らせる。
// 守りは、ためた分をそこで当てる（見た後に当たると、相手の更新を知らずに決める）。変換中なら当てない。
test('beforeInputCheck applies the held updates at once (before the settle time), after reading the DOM', () => {
  const { room, state, emit } = setup({ settleMs: 1000, maxHoldMs: 5000 })
  emit('compositionstart')
  state.composing = true
  room.arrive('a')
  state.composing = false
  emit('compositionend')
  expect(room.applied).toEqual([])
  emit('beforeInputCheck')
  expect(room.applied).toEqual(['a'])
  expect(state.flushed).toBe(1)
})

test('beforeInputCheck during a composition applies nothing', () => {
  const { room, state, emit } = setup({ settleMs: 1000, maxHoldMs: 5000 })
  emit('compositionstart')
  state.composing = true
  room.arrive('a')
  emit('beforeInputCheck')
  expect(room.applied).toEqual([])
})
