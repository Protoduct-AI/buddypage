// つなぎ（binding.ts）を、偽の場面（Excalidraw の代わり）と、2人の文書をつなぐ偽の部屋で確かめる（SPEC v06 2.4、3a 章 R4・R14）。
// Excalidraw の本物の動きは、ブラウザーのテスト（e2e/board-draw・board-sync）。
import { describe, expect, test } from 'bun:test'
import { type BoardElement, boardKv, layoutBoard, putElements, readElements, seededRng, semOf } from '@app/board'
import * as Y from 'yjs'
import { BoardBinding, type BoardNotice, type SceneApi, type SceneElement, WRITE_THROTTLE_MS } from './binding'

let nonce = 1
const nextNonce = () => nonce++

function rect(id: string, extra: Partial<BoardElement> = {}): SceneElement {
  return {
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    angle: 0,
    index: `a${id}`,
    isDeleted: false,
    version: 1,
    versionNonce: nextNonce(),
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    groupIds: [],
    boundElements: null,
    link: null,
    ...extra,
  }
}

function note(id: string, text: string, extra: Partial<BoardElement> = {}): SceneElement[] {
  const box = rect(id, { boundElements: [{ id: `${id}t`, type: 'text' }], ...extra })
  const label: SceneElement = {
    ...rect(`${id}t`, { type: 'text', index: `${box.index}V` }),
    text,
    originalText: text,
    fontSize: 20,
    fontFamily: 2,
    containerId: id,
    // Excalidraw が置く形（箱の余白 5 の内側いっぱい。T3b-7c: 文字の位置は箱から求めるので、その求め方と同じ値にする）。
    x: box.x + 5,
    y: box.y + 5,
    width: Number(box.width) - 10,
    height: Number(box.height) - 10,
  }
  return [box, label]
}

/** 偽の場面: Excalidraw の場面と appState の代わり。 */
class FakeScene implements SceneApi {
  els: SceneElement[] = []
  busyIds = new Set<string>()
  dragging = false
  replaced = 0
  historyCleared = 0
  notices: BoardNotice[] = []
  normalizeWith: ((el: SceneElement) => SceneElement | null) | null = null
  binding: BoardBinding | null = null

  elements() {
    return this.els
  }
  /**
   * 差し替えの中で、並びの印を付け直す（Excalidraw の `updateScene` の `syncInvalidIndices` と同じ向き: 前の要素の印より
   * 大きくない印を、渡された要素そのものの上で付け直し、版を上げる）。TF-2。
   */
  reindex = false
  replace(next: readonly SceneElement[]) {
    this.replaced++
    if (!this.reindex) {
      this.els = next.map((e) => ({ ...e }))
      return
    }
    let prev = ''
    for (const el of next) {
      const index = typeof el.index === 'string' ? el.index : ''
      if (index <= prev)
        Object.assign(el, { index: `${prev}V`, version: Number(el.version) + 1, versionNonce: nextNonce() })
      prev = el.index as string
    }
    this.els = [...next]
  }
  busy() {
    return this.busyIds
  }
  interacting() {
    return this.dragging || this.busyIds.size > 0
  }
  normalize(el: SceneElement) {
    return this.normalizeWith ? this.normalizeWith(el) : { ...el }
  }
  clearHistory() {
    this.historyCleared++
  }
  notice(kind: BoardNotice) {
    this.notices.push(kind)
  }
  get(id: string) {
    return this.els.find((e) => e.id === id)
  }
  /**
   * Excalidraw が要素を変えたときの形。**Excalidraw と同じく、同じオブジェクトをその場で書き換える**（版を上げ、印を
   * 替える）。onChange を呼ぶ。
   */
  edit(id: string, patch: Partial<BoardElement>) {
    const el = this.els.find((e) => e.id === id)
    if (!el) throw new Error(`no ${id}`)
    Object.assign(el, patch, { version: Number(el.version) + 1, versionNonce: nextNonce() })
    this.binding?.localChanged()
  }
  add(...els: SceneElement[]) {
    this.els = [...this.els, ...els.map((e) => ({ ...e }))]
    this.binding?.localChanged()
  }
}

/** 偽の部屋: 2人の文書の更新を、止めたり流したりしながら運ぶ（同時の書き込みを作るため）。 */
class Net {
  held = false
  queue: { to: Y.Doc; update: Uint8Array }[] = []
  docs: Y.Doc[] = []
  readonly origin = { net: true }
  join(doc: Y.Doc) {
    for (const other of this.docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), this.origin)
    this.docs.push(doc)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this.origin) return
      for (const to of this.docs) if (to !== doc) this.queue.push({ to, update })
      if (!this.held) this.flush()
    })
  }
  flush() {
    while (this.queue.length > 0) {
      const { to, update } = this.queue.shift()!
      Y.applyUpdate(to, update, this.origin)
    }
  }
}

interface Clock {
  t: number
  timers: { at: number; run: () => void; live: boolean }[]
}

function person(net: Net, opts: { canWrite?: boolean; clock?: Clock } = {}) {
  const doc = new Y.Doc()
  net.join(doc)
  const scene = new FakeScene()
  const clock = opts.clock
  const binding = new BoardBinding(doc, scene, {
    canWrite: () => opts.canWrite ?? true,
    ...(clock
      ? {
          now: () => clock.t,
          setTimer: (run, ms) => {
            const timer = { at: clock.t + ms, run, live: true }
            clock.timers.push(timer)
            return timer
          },
          clearTimer: (h) => {
            ;(h as { live: boolean }).live = false
          },
        }
      : {}),
  })
  scene.binding = binding
  binding.attach()
  const writes = () => binding.stats.writes
  return { doc, scene, binding, writes }
}

const roomValue = (doc: Y.Doc, id: string) => boardKv(doc).get(id) as SceneElement | undefined
const sameScene = (a: FakeScene, b: FakeScene) =>
  expect(a.els.filter((e) => !e.isDeleted).map((e) => [e.id, e.x, e.y, e.text ?? null])).toEqual(
    b.els.filter((e) => !e.isDeleted).map((e) => [e.id, e.x, e.y, e.text ?? null]),
  )

describe('draw, move, delete and type reach the other person', () => {
  test('a new rectangle, a move and a delete show on the other side with the same values', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(rect('r1'))
    expect(b.scene.get('r1')?.x).toBe(0)
    a.scene.edit('r1', { x: 300, y: 40 })
    expect(b.scene.get('r1')).toMatchObject({ x: 300, y: 40 })
    expect(b.scene.get('r1')?.versionNonce).toBe(a.scene.get('r1')?.versionNonce)
    a.scene.edit('r1', { isDeleted: true })
    expect(b.scene.get('r1')?.isDeleted).toBe(true)
    // b は相手の値を当てただけ: 何も書いていない（書き戻さない）。
    expect(b.writes()).toBe(0)
    sameScene(a.scene, b.scene)
  })

  test('an empty new text is not sent; once it has words, it is', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    const t: SceneElement = { ...rect('t1', { type: 'text' }), text: '', originalText: '', fontSize: 20, fontFamily: 2 }
    a.scene.add(t)
    expect(roomValue(a.doc, 't1')).toBeUndefined()
    expect(b.scene.get('t1')).toBeUndefined()
    a.scene.edit('t1', { text: 'こんにちは', originalText: 'こんにちは' })
    expect(b.scene.get('t1')?.text).toBe('こんにちは')
  })

  test('an element made and deleted before it was ever sent is not written', () => {
    const net = new Net()
    const a = person(net)
    // Excalidraw が、1回の変更の知らせの間に作って消した（文字の道具で押して、すぐ Esc など）。
    a.scene.els.push(rect('r1'))
    a.scene.edit('r1', { isDeleted: true })
    expect(roomValue(a.doc, 'r1')).toBeUndefined()
  })

  test('a change the screen only tidied (restoreElements) is not written back', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    // 整えると、項目が足され、版も上がる（Excalidraw の restoreElements がすることの代わり）。
    b.scene.normalizeWith = (el) => ({ ...el, roundness: null, version: Number(el.version) + 1 })
    a.scene.add(rect('r1'))
    expect(b.scene.get('r1')?.roundness).toBeNull()
    b.binding.localChanged()
    expect(b.writes()).toBe(0)
    expect(roomValue(b.doc, 'r1')?.roundness).toBeUndefined()
  })

  test('a viewer does not write', () => {
    const net = new Net()
    const a = person(net)
    const v = person(net, { canWrite: false })
    a.scene.add(rect('r1'))
    expect(v.scene.get('r1')).toBeTruthy()
    v.scene.edit('r1', { x: 999 })
    expect(v.writes()).toBe(0)
    expect(roomValue(a.doc, 'r1')?.x).toBe(0)
  })
})

describe('two people at once', () => {
  test('both move the same note at the same time: everyone ends with one whole note (box and text from the same person)', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '付箋'))
    net.held = true
    a.scene.edit('n1', { x: 500, y: 0 })
    a.scene.edit('n1t', { x: 505, y: 5 })
    b.scene.edit('n1', { x: 0, y: 700 })
    b.scene.edit('n1t', { x: 5, y: 705 })
    net.flush()
    net.held = false
    sameScene(a.scene, b.scene)
    const box = a.scene.get('n1')!
    const text = a.scene.get('n1t')!
    // 箱と文字が同じ人の値（位置がまざらない）。
    expect(text.x - box.x).toBe(5)
    expect(text.y - box.y).toBe(5)
    expect([box.x, box.y].join()).toMatch(/^(500,0|0,700)$/)
    expect(readElements(a.doc).map((e) => [e.id, e.x, e.y])).toEqual(readElements(b.doc).map((e) => [e.id, e.x, e.y]))
  })

  test('a drag that overlaps a remote move of the same note: the dragger’s note wins whole, the others follow', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '付箋'))
    // b が付箋をつかんで動かしている最中に、a が同じ付箋を動かす。
    b.scene.busyIds = new Set(['n1', 'n1t'])
    a.scene.edit('n1', { x: 50, y: 50 })
    a.scene.edit('n1t', { x: 55, y: 55 })
    expect(b.scene.get('n1')?.x).toBe(0) // つかんでいる間は上書きしない
    b.scene.edit('n1', { x: 400, y: 10 })
    b.scene.edit('n1t', { x: 405, y: 15 })
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    sameScene(a.scene, b.scene)
    expect(a.scene.get('n1')).toMatchObject({ x: 400, y: 10 })
    expect(a.scene.get('n1t')).toMatchObject({ x: 405, y: 15 })
  })

  test('opening the text editor and closing it without typing does not roll back the other person’s change', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '前の文'))
    // a が付箋の文字の編集を開く（文字と箱が「直している最中」）。
    a.scene.busyIds = new Set(['n1t', 'n1'])
    a.binding.localChanged()
    // その間に b が文字を直し、付箋を動かす。
    b.scene.edit('n1t', { text: '新しい文', originalText: '新しい文', x: 205, y: 5 })
    b.scene.edit('n1', { x: 200 })
    expect(a.scene.get('n1t')?.text).toBe('前の文')
    // a は何も打たずに閉じる。
    a.scene.busyIds = new Set()
    a.binding.localChanged()
    expect(a.writes()).toBe(1) // 最初に付箋を置いた1回だけ
    expect(a.scene.get('n1t')?.text).toBe('新しい文')
    expect(a.scene.get('n1')?.x).toBe(200)
    expect(roomValue(a.doc, 'n1t')?.text).toBe('新しい文')
    sameScene(a.scene, b.scene)
  })

  test('typing in the editor while the other person moved the note: my words and their move both stay (box and text together)', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '前'))
    a.scene.busyIds = new Set(['n1t', 'n1'])
    b.scene.edit('n1', { x: 200 })
    b.scene.edit('n1t', { x: 205 })
    a.scene.edit('n1t', { text: '前と後', originalText: '前と後' })
    a.scene.busyIds = new Set()
    a.binding.localChanged()
    sameScene(a.scene, b.scene)
    for (const s of [a.scene, b.scene]) {
      expect(s.get('n1t')?.text).toBe('前と後')
      // 文字は箱について動いた（文字だけ前の位置、にならない）。
      expect(s.get('n1')?.x).toBe(200)
      expect(s.get('n1t')?.x).toBe(205)
    }
  })

  test('typing and moving the same note on the same screen while the other person moved it: my note wins whole', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '前'))
    a.scene.busyIds = new Set(['n1t', 'n1'])
    b.scene.edit('n1', { x: 200 })
    b.scene.edit('n1t', { x: 205 })
    a.scene.edit('n1t', { text: '前と後', originalText: '前と後', x: 25 })
    a.scene.edit('n1', { x: 20 })
    a.scene.busyIds = new Set()
    a.binding.localChanged()
    sameScene(a.scene, b.scene)
    expect(b.scene.get('n1t')?.text).toBe('前と後')
    expect(b.scene.get('n1')?.x).toBe(20)
    expect(b.scene.get('n1t')?.x).toBe(25)
  })

  test('R4 b: a deleted element is not brought back by the other person moving something else', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(rect('gone'), rect('keep', { x: 300 }))
    expect(b.scene.get('gone')).toBeTruthy()
    // b は「keep」を選んで動かしている最中。
    b.scene.busyIds = new Set(['keep'])
    a.scene.edit('gone', { isDeleted: true })
    expect(b.scene.get('gone')?.isDeleted).toBe(true)
    b.scene.edit('keep', { x: 360 })
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    expect(a.scene.get('gone')?.isDeleted).toBe(true)
    expect(roomValue(a.doc, 'gone')?.isDeleted).toBe(true)
    expect(a.scene.get('keep')?.x).toBe(360)
    sameScene(a.scene, b.scene)
  })

  test('R4 b, offline: a stale copy is not written when the other person comes back', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(rect('gone'), rect('keep'))
    net.held = true
    a.scene.edit('gone', { isDeleted: true })
    b.scene.edit('keep', { x: 80 })
    net.flush()
    net.held = false
    b.binding.localChanged()
    a.binding.localChanged()
    expect(roomValue(a.doc, 'gone')?.isDeleted).toBe(true)
    expect(roomValue(b.doc, 'gone')?.isDeleted).toBe(true)
    expect(b.scene.get('gone')?.isDeleted).toBe(true)
  })
})

describe('R14 A: dragging writes at most every 200 ms plus once at the end', () => {
  test('a one-second drag (a change every 16 ms) writes 7 times or fewer', () => {
    const net = new Net()
    const clock: Clock = { t: 0, timers: [] }
    const a = person(net, { clock })
    a.scene.add(rect('r1'))
    const before = a.writes()
    a.scene.dragging = true
    a.scene.busyIds = new Set(['r1'])
    for (clock.t = 0; clock.t <= 1000; clock.t += 16) {
      for (const timer of clock.timers) {
        if (timer.live && timer.at <= clock.t) {
          timer.live = false
          timer.run()
        }
      }
      a.scene.edit('r1', { x: clock.t })
    }
    a.scene.dragging = false
    a.scene.busyIds = new Set()
    a.binding.localChanged()
    const during = a.writes() - before
    expect(during).toBeLessThanOrEqual(7)
    expect(during).toBeGreaterThanOrEqual(5)
    // 最後の位置は必ず書く。
    expect(roomValue(a.doc, 'r1')?.x).toBe(a.scene.get('r1')?.x)
    expect(WRITE_THROTTLE_MS).toBe(200)
  })

  test('the trailing write of a drag lands even if no further change comes', () => {
    const net = new Net()
    const clock: Clock = { t: 0, timers: [] }
    const a = person(net, { clock })
    a.scene.add(rect('r1'))
    a.scene.dragging = true
    a.scene.busyIds = new Set(['r1'])
    clock.t = 10
    a.scene.edit('r1', { x: 10 })
    expect(roomValue(a.doc, 'r1')?.x).toBe(0) // 間引き中（前の書き込みから 200 ms たっていない）
    clock.t = 250
    for (const timer of clock.timers) if (timer.live && timer.at <= clock.t) timer.run()
    expect(roomValue(a.doc, 'r1')?.x).toBe(10)
  })
})

describe('what the room would refuse is not sent', () => {
  test('an embed (and an image) is not sent, is taken off the screen, and the person is told', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add({ ...rect('e1', { type: 'embeddable' }), link: 'https://example.com' })
    a.scene.add({ ...rect('i1', { type: 'image' }), fileId: 'f', status: 'pending' })
    expect(roomValue(a.doc, 'e1')).toBeUndefined()
    expect(roomValue(a.doc, 'i1')).toBeUndefined()
    expect(a.scene.get('e1')?.isDeleted).toBe(true)
    expect(a.scene.get('i1')?.isDeleted).toBe(true)
    expect(a.scene.notices).toContain('unsupported')
    expect(b.scene.get('e1')).toBeUndefined()
  })

  test('a link that is not http(s) or mailto is taken off before sending', () => {
    const net = new Net()
    const a = person(net)
    a.scene.add(rect('r1', { link: 'javascript:alert(1)' }))
    expect(roomValue(a.doc, 'r1')?.link).toBeNull()
    expect(a.scene.get('r1')?.link).toBeNull()
    expect(a.scene.notices).toContain('link-removed')
  })

  test('an element over the size limit goes back to the last agreed value', () => {
    const net = new Net()
    const a = person(net)
    a.scene.add(rect('r1'))
    a.scene.edit('r1', { x: 1e12 })
    expect(roomValue(a.doc, 'r1')?.x).toBe(0)
    expect(a.scene.get('r1')?.x).toBe(0)
    expect(a.scene.notices).toContain('invalid')
  })

  test('a remote value the rules refuse is not put on the screen', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    // 部屋を通らない道（偽の部屋）で、決まりに合わない値を書く。
    boardKv(a.doc).set('x1', { ...rect('x1'), type: 'iframe' })
    expect(b.scene.get('x1')).toBeUndefined()
    expect(b.binding.stats.dropped).toBeGreaterThan(0)
  })

  test('icons (line elements an agent placed) reach the screen whole, and move with their note', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    const placed = layoutBoard(
      { units: [{ type: 'note', id: 'n1', text: 'idea', icon: 'idea' }] },
      { rng: seededRng(1), now: 1 },
    ).elements
    const icons = placed.filter((e) => semOf(e)?.kind === 'icon')
    expect(icons.length).toBeGreaterThan(0)
    putElements(a.doc, placed)
    for (const e of icons) {
      const seen = b.scene.get(e.id)
      expect(seen?.type).toBe('line')
      expect(seen?.points).toEqual(e.points)
      expect(seen?.customData).toEqual(e.customData)
    }
    expect(b.binding.stats.dropped).toBe(0)
    // b がアイコンの線を動かすと、そのまま部屋に書かれる（決まりに断られない）
    const first = icons[0]!
    b.scene.edit(first.id, { x: Number(first.x) + 40 })
    expect(roomValue(a.doc, first.id)?.x).toBe(Number(first.x) + 40)
    expect(b.scene.notices).toEqual([])
  })

  test('long freehand points are rounded to 0.01 px when sent (the screen keeps its own)', () => {
    const net = new Net()
    const a = person(net)
    const points = Array.from(
      { length: 1500 },
      (_, i) => [i + 0.123456789, Math.sin(i) * 10.987654321] as [number, number],
    )
    a.scene.add({ ...rect('f1', { type: 'freedraw' }), points, pressures: [], simulatePressure: true })
    const sent = roomValue(a.doc, 'f1')!
    expect(sent.points?.[1]).toEqual([1.12, Math.round(Math.sin(1) * 10.987654321 * 100) / 100])
    expect(JSON.stringify(sent).length).toBeLessThan(64 * 1024)
  })
})

describe('R4 a: after the room refused, the screen starts over from the room', () => {
  test('attach replaces the scene with what the document holds, clears the history and sends nothing', () => {
    const net = new Net()
    const a = person(net)
    a.scene.add(rect('ok'))
    // 部屋に断られた: 手元の文書を捨て、新しい文書（部屋の中身だけ）でつなぎ直す。
    const fresh = new Y.Doc()
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(a.doc))
    a.scene.add(rect('refused', { x: 900 })) // 古い文書に書いた（部屋は断った）
    a.binding.destroy()
    const binding = new BoardBinding(fresh, a.scene, { canWrite: () => true })
    a.scene.binding = binding
    let sent = 0
    fresh.on('update', () => sent++)
    binding.attach()
    expect(a.scene.get('refused')).toBeUndefined()
    expect(a.scene.get('ok')).toBeTruthy()
    expect(a.scene.historyCleared).toBeGreaterThanOrEqual(2)
    binding.localChanged()
    expect(sent).toBe(0)
    // 続けて描ける。
    a.scene.add(rect('next'))
    expect(roomValue(fresh, 'next')).toBeTruthy()
  })

  test('before attach, nothing is read or written', () => {
    const doc = new Y.Doc()
    const scene = new FakeScene()
    const binding = new BoardBinding(doc, scene, { canWrite: () => true })
    scene.binding = binding
    scene.add(rect('r1'))
    expect(roomValue(doc, 'r1')).toBeUndefined()
    boardKv(doc).set('r2', rect('r2'))
    expect(scene.get('r2')).toBeUndefined()
    binding.attach()
    expect(scene.get('r2')).toBeTruthy()
    expect(scene.get('r1')).toBeUndefined()
  })
})

describe('review 1 (medium): a move and someone else’s edit of the same note both stay', () => {
  /** b が付箋をドラッグする（箱と中の文字が一緒に動く。Excalidraw と同じく、両方の位置が変わる）。 */
  function dragNote(side: ReturnType<typeof person>, dx: number, dy: number) {
    const box = side.scene.get('n1')!
    const text = side.scene.get('n1t')!
    side.scene.edit('n1', { x: Number(box.x) + dx, y: Number(box.y) + dy })
    side.scene.edit('n1t', { x: Number(text.x) + dx, y: Number(text.y) + dy })
  }

  test('b drags the note while a edits its words: b’s position and a’s words both stay, on both screens and in the room', () => {
    const net = new Net()
    const clock: Clock = { t: 0, timers: [] }
    const a = person(net)
    const b = person(net, { clock })
    a.scene.add(...note('n1', '前の文'))
    b.scene.dragging = true
    b.scene.busyIds = new Set(['n1', 'n1t'])
    clock.t = 0
    dragNote(b, 50, 0) // 間引きの始めの書き込み
    // b がつかんでいる間に、a が文字を直す（a は b の途中の位置を見ている）。
    a.scene.edit('n1t', { text: '直した文', originalText: '直した文', height: 50 })
    clock.t = 300
    dragNote(b, 100, 40)
    b.scene.dragging = false
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    sameScene(a.scene, b.scene)
    for (const s of [a.scene, b.scene]) {
      expect(s.get('n1t')?.text).toBe('直した文')
      expect(s.get('n1')).toMatchObject({ x: 150, y: 40 })
      expect(s.get('n1t')).toMatchObject({ x: 155, y: 45 })
    }
    expect(roomValue(a.doc, 'n1t')?.text).toBe('直した文')
  })

  test('b changes the box colour while a edits the words: both stay (a colour change does not force the pair)', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '前の文'))
    b.scene.busyIds = new Set(['n1'])
    a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
    b.scene.edit('n1', { strokeColor: '#e03131' })
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    sameScene(a.scene, b.scene)
    for (const s of [a.scene, b.scene]) {
      expect(s.get('n1t')?.text).toBe('直した文')
      expect(s.get('n1')?.strokeColor).toBe('#e03131')
    }
  })

  test('b moves a shape while a recolours it: b’s position and a’s colour both stay', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(rect('r1'))
    b.scene.busyIds = new Set(['r1'])
    b.scene.edit('r1', { x: 40 })
    a.scene.edit('r1', { backgroundColor: '#ffc9c9' })
    b.scene.edit('r1', { x: 80 })
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    sameScene(a.scene, b.scene)
    for (const s of [a.scene, b.scene]) expect(s.get('r1')).toMatchObject({ x: 80, backgroundColor: '#ffc9c9' })
  })

  test('both move the same shape: one move wins whole (positions still never mix)', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(rect('r1'))
    b.scene.busyIds = new Set(['r1'])
    a.scene.edit('r1', { x: 500 }) // a は横に
    b.scene.edit('r1', { y: 300 }) // b は縦に
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    sameScene(a.scene, b.scene)
    const r = a.scene.get('r1')!
    expect([`${r.x},${r.y}`]).toEqual(['0,300'])
  })
})

describe('review 1–2: crossing writes and reverts settle (no endless rewriting), and a note never comes apart', () => {
  test.each(Array.from({ length: 60 }, (_, i) => i))(
    'b (dragging) and a’s last keystrokes cross on the network: both screens end the same, and the box and its words stay together (run %i, random client ids)',
    () => {
      const net = new Net()
      const a = person(net)
      const b = person(net)
      a.scene.add(...note('n1', '前'))
      b.scene.busyIds = new Set(['n1', 'n1t'])
      a.scene.edit('n1t', { text: '直', originalText: '直' })
      net.held = true
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
      b.scene.edit('n1', { x: 300 })
      b.scene.edit('n1t', { x: 305 })
      b.scene.busyIds = new Set()
      b.binding.localChanged()
      const writes = () => a.writes() + b.writes()
      const before = writes()
      net.flush()
      net.held = false
      a.binding.localChanged()
      b.binding.localChanged()
      expect(writes() - before).toBeLessThanOrEqual(2)
      sameScene(a.scene, b.scene)
      for (const s of [a.scene, b.scene]) {
        // 行き違いは、片方がまるごと勝つ（v06 2.1）。どちらの文でも、箱は b の位置で、文字は箱の中にある（文字だけ前の
        // 位置に残っても、画面は箱の中に置き直す）。
        expect(['直', '直した文']).toContain(s.get('n1t')?.text)
        expect(s.get('n1')?.x).toBe(300)
        const t = s.get('n1t')!
        const center = Number(t.x) + Number(t.width) / 2
        expect(center).toBeGreaterThanOrEqual(300)
        expect(center).toBeLessThanOrEqual(400)
      }
    },
  )

  test.each([
    ['a colour', { backgroundColor: '#ffffff' }, { backgroundColor: 'transparent' }, 'backgroundColor'],
    ['the words', { text: '後', originalText: '後' }, { text: '前', originalText: '前' }, 'text'],
  ] as const)(
    'b puts %s back after a changed it (delivered later): the writes stop at once and b’s revert stays',
    (_name, change, back, field) => {
      const net = new Net()
      const a = person(net)
      const b = person(net)
      a.scene.add(...note('n1', '前'))
      const id = field === 'text' ? 'n1t' : 'n1'
      a.scene.edit(id, change)
      expect(b.scene.get(id)?.[field]).toBe(change[field as keyof typeof change])
      net.held = true
      b.scene.edit(id, back)
      const before = a.writes() + b.writes()
      net.flush()
      net.held = false
      a.binding.localChanged()
      b.binding.localChanged()
      net.flush()
      expect(a.writes() + b.writes() - before).toBeLessThanOrEqual(1)
      for (const s of [a.scene, b.scene]) expect(s.get(id)?.[field]).toBe(back[field as keyof typeof back])
      expect(roomValue(a.doc, id)?.[field]).toBe(back[field as keyof typeof back])
    },
  )

  test('while b drags, a’s words are not written by b until b lets go (no half-typed words in b’s writes)', () => {
    const net = new Net()
    const clock: Clock = { t: 0, timers: [] }
    const a = person(net)
    const b = person(net, { clock })
    a.scene.add(...note('n1', '前'))
    b.scene.dragging = true
    b.scene.busyIds = new Set(['n1', 'n1t'])
    a.scene.edit('n1t', { text: '途', originalText: '途' })
    const sent: string[] = []
    // b が書いた更新の中の、文字の要素の文（b の書き込みそのもの）。
    b.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== b.binding) return
      for (const st of Y.decodeUpdate(u).structs) {
        if (!(st instanceof Y.Item) || !(st.content instanceof Y.ContentAny)) continue
        for (const v of st.content.arr as { key?: string; val?: SceneElement }[])
          if (v?.key === 'n1t') sent.push(String(v.val?.text))
      }
    })
    for (let t = 0; t <= 1000; t += 100) {
      clock.t = t
      const box = b.scene.get('n1')!
      const text = b.scene.get('n1t')!
      b.scene.edit('n1', { x: Number(box.x) + 10 })
      b.scene.edit('n1t', { x: Number(text.x) + 10 })
      for (const timer of clock.timers) if (timer.live && timer.at <= clock.t) timer.run()
    }
    a.scene.edit('n1t', { text: '途中の後', originalText: '途中の後' })
    b.scene.dragging = false
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    expect(sent.every((t) => t !== '途')).toBe(true)
    sameScene(a.scene, b.scene)
    for (const s of [a.scene, b.scene]) {
      expect(s.get('n1t')?.text).toBe('途中の後')
      expect(Number(s.get('n1t')?.x) - Number(s.get('n1')?.x)).toBe(5)
    }
  })
})

describe('review 2: three people, random moves, colours, words and reverts with delayed delivery', () => {
  test('300 runs: every run settles (writes stay bounded) and everyone ends the same, with each note’s words inside its box', () => {
    let seed = 12345
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let run = 0; run < 300; run++) {
      const net = new Net()
      const people = [person(net), person(net), person(net)]
      people[0]!.scene.add(...note('n1', '前'))
      let ops = 0
      for (let step = 0; step < 12; step++) {
        const p = people[rnd(3)]!
        if (rnd(3) === 0) net.held = !net.held
        const kind = rnd(5)
        const box = p.scene.get('n1')!
        const text = p.scene.get('n1t')!
        if (kind === 0) {
          // 付箋を動かす（箱と文字を一緒に。ドラッグの間は「直している最中」）。
          p.scene.busyIds = new Set(['n1', 'n1t'])
          const dx = 10 * (1 + rnd(5))
          p.scene.edit('n1', { x: Number(box.x) + dx })
          p.scene.edit('n1t', { x: Number(text.x) + dx })
          p.scene.busyIds = new Set()
          p.binding.localChanged()
        } else if (kind === 1) p.scene.edit('n1', { backgroundColor: ['#ffffff', 'transparent', '#ffc9c9'][rnd(3)] })
        else if (kind === 2) p.scene.edit('n1t', { text: ['前', '後', '中'][rnd(3)], originalText: 'x' })
        else if (kind === 3) p.scene.edit('n1t', { text: '前', originalText: '前' })
        else p.scene.edit('n1', { backgroundColor: 'transparent' })
        ops++
      }
      net.held = false
      const before = people.reduce((n, p) => n + p.writes(), 0)
      for (let round = 0; round < 5; round++) {
        net.flush()
        for (const p of people) p.binding.localChanged()
      }
      net.flush()
      const extra = people.reduce((n, p) => n + p.writes(), 0) - before
      expect(extra).toBeLessThanOrEqual(6)
      // 部屋の写し（文書）は全員同じ。画面は、文書と同じか、付箋の文字を箱の中に置き直した表示（書いた本人の画面は、
      // 行き違いで箱の外に残った文字を置き直さないことがある。レビュー3回目の軽1。読み手が箱から決め直す: 7章）。
      const docOf = (p: (typeof people)[number]) => JSON.stringify(readElements(p.doc))
      for (const p of people.slice(1)) expect(docOf(p)).toBe(docOf(people[0]!))
      for (const p of people) {
        const b = p.scene.get('n1')!
        const t = p.scene.get('n1t')!
        const stored = roomValue(p.doc, 'n1t')!
        const cx = Number(t.x) + Number(t.width) / 2
        const inside = cx >= Number(b.x) && cx <= Number(b.x) + Number(b.width)
        expect(inside || (t.x === stored.x && t.y === stored.y)).toBe(true)
        expect(t.text).toBe(stored.text)
        expect(b.x).toBe(roomValue(p.doc, 'n1')!.x)
      }
      expect(ops).toBe(12)
    }
  })
})

describe('review 3: an empty field written two ways is not a change', () => {
  test('while both drag a note, b keeps writing its text with the box even though a’s copy says boundElements [] where b’s says null (the pair is never split)', () => {
    const net = new Net()
    const clock: Clock = { t: 0, timers: [] }
    const a = person(net)
    const b = person(net, { clock })
    a.scene.add(...note('n1', '付箋'))
    // b の画面は、整えた値で boundElements を [] と書く（Excalidraw の restoreElements と同じ）。手元の値は null のまま。
    b.scene.normalizeWith = (el) => ({ ...el, boundElements: el.boundElements ?? [] })
    b.scene.dragging = true
    b.scene.busyIds = new Set(['n1', 'n1t'])
    const moveB = (dy: number) => {
      b.scene.els = b.scene.els.map((e) =>
        e.id === 'n1' || e.id === 'n1t'
          ? { ...e, y: Number(e.y) + dy, version: Number(e.version) + 1, versionNonce: nextNonce() }
          : e,
      )
      b.binding.localChanged()
    }
    // b が先に少し動かして書く（b の手元の値は boundElements が null のまま、そろっている値になる）。
    clock.t = 0
    moveB(10)
    // a が付箋を横に動かす（b に届き、b は預かる）。
    a.scene.edit('n1', { x: 400 })
    a.scene.edit('n1t', { x: 405 })
    // b は縦に動かす。間引きの間を空けて、1回で箱と文字を書く。
    clock.t = 1000
    moveB(300)
    // b の書き込みに、文字も入っている（相手の値に「中身の違い」を見て、文字だけ手を離すまで待つ、をしない）。
    const text = boardKv(b.doc).get('n1t') as SceneElement
    expect(text.y).toBe(315)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// T3a-5b（SPEC v06 R18）: ドラッグ中の途中の書き込みと、ほかの人の直しが行き違う。部屋は、負けた書き込みを消す片づけを、
// 当てた更新と同じ1通にまとめて配る（room.ts の `mergeUpdates([...applied, ...extras])`）。偽の部屋も同じ形で配る。

/** 偽の部屋（片づけつき）: 上りの更新を止めたり、受ける順を決めたりできる。部屋は受けた更新を当て、重なりがあれば片づけを作り、1通にまとめて全員に配る。 */
class RoomNet {
  readonly room = new Y.Doc()
  held = false
  up: { from: Y.Doc; update: Uint8Array }[] = []
  docs: Y.Doc[] = []
  readonly origin = { room: true }
  constructor() {
    this.room.clientID = 1
  }
  join(doc: Y.Doc) {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.room), this.origin)
    this.docs.push(doc)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === this.origin) return
      this.up.push({ from: doc, update })
      if (!this.held) this.flush()
    })
  }
  /** 止めていた上りのうち、`from` の人の分だけを部屋に渡す。 */
  flushOnly(from: Y.Doc) {
    const rest = this.up.filter((u) => u.from !== from)
    this.up = this.up.filter((u) => u.from === from)
    this.flush()
    this.up = rest
  }
  /** 止めていた上りを、`order` の人の分から先に、部屋に渡す（同じ人の分は送った順）。 */
  flush(order: Y.Doc[] = []) {
    const rank = (d: Y.Doc) => {
      const i = order.indexOf(d)
      return i < 0 ? order.length : i
    }
    while (this.up.length > 0) {
      let pick = 0
      for (let i = 1; i < this.up.length; i++) if (rank(this.up[i]!.from) < rank(this.up[pick]!.from)) pick = i
      const { update } = this.up.splice(pick, 1)[0]!
      Y.applyUpdate(this.room, update, this.origin)
      const kv = boardKv(this.room)
      const cleanup = kv.duplicateKeys().length > 0 ? kv.cleanupUpdate() : null
      if (cleanup) Y.applyUpdate(this.room, cleanup, this.origin)
      const out = cleanup ? Y.mergeUpdates([update, cleanup]) : update
      for (const to of this.docs) Y.applyUpdate(to, out, this.origin)
    }
  }
}

function roomPerson(net: RoomNet, clientID: number, clock?: Clock) {
  const doc = new Y.Doc()
  doc.clientID = clientID
  net.join(doc)
  const scene = new FakeScene()
  const binding = new BoardBinding(doc, scene, {
    canWrite: () => true,
    ...(clock
      ? {
          now: () => clock.t,
          setTimer: (run, ms) => {
            const timer = { at: clock.t + ms, run, live: true }
            clock.timers.push(timer)
            return timer
          },
          clearTimer: (h) => {
            ;(h as { live: boolean }).live = false
          },
        }
      : {}),
  })
  scene.binding = binding
  binding.attach()
  /** 届いた見張りのキーの値が、消えた形だったか（場面の確かめ用。つなぎとは別の見張り）。 */
  const arrivedDeleted: string[] = []
  boardKv(doc).watchAdded(
    () => new Set(['n1', 'n1t', 'r1']),
    (added, tr) => {
      if (tr.origin !== net.origin) return
      for (const e of added) if (e.deleted && e.id.client !== clientID) arrivedDeleted.push(e.key)
    },
  )
  return { doc, scene, binding, writes: () => binding.stats.writes, arrivedDeleted }
}

type RP = ReturnType<typeof roomPerson>
const roomDoc = (net: RoomNet) => JSON.stringify(readElements(net.room, { includeDeleted: true }))
const docOf = (p: RP) => JSON.stringify(readElements(p.doc, { includeDeleted: true }))
/** 全員の文書が部屋と同じで、画面（生きた要素の位置・文・色・大きさ・向き）も同じ。 */
function allSame(net: RoomNet, people: RP[]) {
  for (const p of people) expect(docOf(p)).toBe(roomDoc(net))
  const view = (p: RP) =>
    p.scene.els
      .filter((e) => !e.isDeleted)
      .map((e) => [e.id, e.x, e.y, e.width, e.height, e.angle, e.text ?? null, e.strokeColor, e.backgroundColor])
      .sort()
  for (const p of people.slice(1)) expect(view(p)).toEqual(view(people[0]!))
}

/** つかんだまま、付箋（箱と中の文字）を動かす（Excalidraw と同じく、両方の位置が変わる）。 */
function dragBy(p: RP, dx: number, dy = 0) {
  const box = p.scene.get('n1')!
  const text = p.scene.get('n1t')!
  p.scene.edit('n1', { x: Number(box.x) + dx, y: Number(box.y) + dy })
  p.scene.edit('n1t', { x: Number(text.x) + dx, y: Number(text.y) + dy })
}
function grab(p: RP, ids = ['n1', 'n1t']) {
  p.scene.dragging = true
  p.scene.busyIds = new Set(ids)
}
function letGo(p: RP) {
  p.scene.dragging = false
  p.scene.busyIds = new Set()
  p.binding.localChanged()
}

/** クライアント番号の2つの組（どちらが並びで後ろになるかが入れ替わる）。 */
const ORDERS = [
  [10, 20],
  [20, 10],
] as const

describe('T3a-5b: a remote edit that crosses a drag write is kept, even when the drag write won and the edit arrived already cleaned up', () => {
  test.each(ORDERS)(
    '(h) b drags; a’s text edit and b’s mid-drag write cross; the room takes b’s first (client ids a=%i, b=%i): on letting go, a’s words + b’s position, everywhere',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前の文'))
      grab(b)
      dragBy(b, 50) // W1（a に届く）
      net.held = true
      clock.t = 300
      dragBy(b, 50) // W2（まだ部屋に届かない）
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文', height: 50 }) // U（a は W1 を見ている）
      net.flush([b.doc, a.doc]) // 部屋は W2 を先に受け、次に U（U が負ければ、片づけと同じ1通で消えて届く）
      net.held = false
      clock.t = 600
      dragBy(b, 50)
      letGo(b)
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) {
        expect(s.get('n1t')).toMatchObject({ text: '直した文', x: 155, y: 5 })
        expect(s.get('n1')).toMatchObject({ x: 150, y: 0 })
      }
      // 片方の組では、a の直しは「消えた形」で b に届いている（この作業で直した場面）。
      if (b.arrivedDeleted.includes('n1t')) expect(b.binding.stats.deferred).toBeGreaterThan(0)
    },
  )

  test('(h) the crossing really delivers the edit already removed in one of the two client orders (the case the screen could not see before)', () => {
    const seen = ORDERS.map(([aId, bId]) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前の文'))
      grab(b)
      dragBy(b, 50)
      net.held = true
      clock.t = 300
      dragBy(b, 50)
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
      net.flush([b.doc, a.doc])
      return b.arrivedDeleted.includes('n1t')
    })
    expect(seen.sort()).toEqual([false, true])
  })

  test.each(ORDERS)(
    '(h) b stops moving after its last mid-drag write, then lets go without moving (a=%i, b=%i): the lost edit is still written once',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前の文'))
      grab(b)
      dragBy(b, 50)
      net.held = true
      clock.t = 300
      dragBy(b, 50)
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
      net.flush([b.doc, a.doc])
      net.held = false
      const before = a.writes() + b.writes()
      letGo(b)
      a.binding.localChanged()
      expect(a.writes() + b.writes() - before).toBeLessThanOrEqual(1)
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) {
        expect(s.get('n1t')?.text).toBe('直した文')
        expect(s.get('n1')?.x).toBe(100)
      }
    },
  )

  test.each(ORDERS)(
    '(h) a’s edit also rewrites the box without changing it (Excalidraw bumps the box when its words change), and both cross b’s drag write (a=%i, b=%i): b’s move of the box stays',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前の文'))
      grab(b)
      dragBy(b, 50)
      net.held = true
      clock.t = 300
      dragBy(b, 50)
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
      a.scene.edit('n1', {}) // 箱は版だけ上がる（中身は同じ）
      net.flush([b.doc, a.doc])
      net.held = false
      // 手を離すとき、箱の最後の動きはまだ書いていない（e2e で落ちた形: 預かった箱の値の後に、途中の書き込みが無い）。
      clock.t = 350
      dragBy(b, 50)
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) {
        expect(s.get('n1')).toMatchObject({ x: 150, y: 0 })
        expect(s.get('n1t')).toMatchObject({ text: '直した文', x: 155 })
      }
    },
  )

  test.each(ORDERS)(
    '(i) two others cross b’s drag write: a edits the words, c the text colour; both lose (a=%i, b=%i): b merges with the one further back in the array, and everyone ends the same',
    (aId, bId) => {
      for (const cId of [5, 15, 25]) {
        const net = new RoomNet()
        const clock: Clock = { t: 0, timers: [] }
        const a = roomPerson(net, aId)
        const b = roomPerson(net, bId, clock)
        const c = roomPerson(net, cId)
        a.scene.add(...note('n1', '前の文'))
        grab(b)
        dragBy(b, 50)
        net.held = true
        clock.t = 300
        dragBy(b, 50)
        a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
        c.scene.edit('n1t', { strokeColor: '#e03131' })
        // 片づけの無い写しで、b が書いていなければ勝っていた値（a と c の、並びで後ろの方）を求める。
        const probe = new Y.Doc({ gc: false })
        Y.applyUpdate(probe, Y.encodeStateAsUpdate(net.room))
        for (const u of net.up.filter((x) => x.from !== b.doc)) Y.applyUpdate(probe, u.update)
        const expected = boardKv(probe).get('n1t') as SceneElement
        net.flush([b.doc, a.doc, c.doc])
        net.held = false
        clock.t = 600
        dragBy(b, 50)
        letGo(b)
        for (const p of [a, c]) p.binding.localChanged()
        allSame(net, [a, b, c])
        const t = b.scene.get('n1t')!
        expect(t.x).toBe(155)
        expect([t.text, t.strokeColor]).toEqual([expected.text, expected.strokeColor])
        // 2人の直しは、片方がまるごと勝つ（v06 2.1）。
        expect(t.text === '直した文' ? t.strokeColor : t.text).toBe(t.text === '直した文' ? '#1e1e1e' : '前の文')
      }
    },
  )

  test.each(ORDERS)(
    '(j) a deletes the note while b drags, and a’s delete loses to b’s mid-drag write (a=%i, b=%i): on letting go it stays deleted everywhere',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '消す付箋'))
      grab(b)
      dragBy(b, 50)
      net.held = true
      clock.t = 300
      dragBy(b, 50)
      // Excalidraw は、箱を消すと中の文字も消す（2つの消した印を1回で書く）。
      a.scene.els = a.scene.els.map((e) => ({
        ...e,
        isDeleted: true,
        version: Number(e.version) + 1,
        versionNonce: nextNonce(),
      }))
      a.binding.localChanged()
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      dragBy(b, 50)
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const id of ['n1', 'n1t']) {
        expect((boardKv(net.room).get(id) as SceneElement).isDeleted).toBe(true)
        for (const s of [a.scene, b.scene]) expect(s.get(id)?.isDeleted).toBe(true)
      }
    },
  )

  test.each(ORDERS)(
    '(c) a deletes the note while b drags, and the delete wins (delivered at once) (a=%i, b=%i): b’s later mid-drag writes do not bring it back, nor does letting go',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '消す付箋'))
      grab(b)
      dragBy(b, 50)
      a.scene.els = a.scene.els.map((e) => ({
        ...e,
        isDeleted: true,
        version: Number(e.version) + 1,
        versionNonce: nextNonce(),
      }))
      a.binding.localChanged()
      for (let t = 300; t <= 1500; t += 300) {
        clock.t = t
        dragBy(b, 20)
        for (const timer of clock.timers) if (timer.live && timer.at <= clock.t) timer.run()
        expect((boardKv(net.room).get('n1') as SceneElement).isDeleted).toBe(true)
      }
      letGo(b)
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) expect(s.get('n1')?.isDeleted).toBe(true)
    },
  )

  test.each(ORDERS)(
    '(d) a’s words reach b twice during the drag (a=%i, b=%i): b merges with the newest',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前'))
      grab(b)
      dragBy(b, 50)
      net.held = true
      clock.t = 300
      dragBy(b, 50)
      a.scene.edit('n1t', { text: '一', originalText: '一' })
      net.flush([b.doc, a.doc])
      clock.t = 600
      dragBy(b, 50)
      a.scene.edit('n1t', { text: '一二', originalText: '一二' })
      net.flush([b.doc, a.doc])
      net.held = false
      letGo(b)
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) expect(s.get('n1t')).toMatchObject({ text: '一二', x: 155 })
    },
  )

  const shapes: [string, (p: RP) => void, Partial<SceneElement>][] = [
    [
      'resizes',
      (p) => {
        const r = p.scene.get('r1')!
        p.scene.edit('r1', { width: Number(r.width) + 40, height: Number(r.height) + 20 })
      },
      { width: 180, height: 100, x: 0 },
    ],
    [
      'rotates',
      (p) => {
        const r = p.scene.get('r1')!
        p.scene.edit('r1', { angle: Number(r.angle) + 0.25 })
      },
      { angle: 0.5, width: 100 },
    ],
    [
      'moves',
      (p) => {
        const r = p.scene.get('r1')!
        p.scene.edit('r1', { x: Number(r.x) + 30 })
      },
      { x: 60, width: 100 },
    ],
  ]
  for (const [verb, step, expected] of shapes)
    test.each(ORDERS)(
      `(b) b ${verb} a shape while a recolours it, and they cross (a=%i, b=%i): b’s shape change and a’s colour both stay`,
      (aId, bId) => {
        const net = new RoomNet()
        const clock: Clock = { t: 0, timers: [] }
        const a = roomPerson(net, aId)
        const b = roomPerson(net, bId, clock)
        a.scene.add(rect('r1'))
        grab(b, ['r1'])
        step(b)
        net.held = true
        clock.t = 300
        step(b)
        a.scene.edit('r1', { backgroundColor: '#ffc9c9' })
        net.flush([b.doc, a.doc])
        net.held = false
        letGo(b)
        allSame(net, [a, b])
        for (const s of [a.scene, b.scene])
          expect(s.get('r1')).toMatchObject({ backgroundColor: '#ffc9c9', ...expected })
      },
    )

  test.each(ORDERS)(
    '(b) b resizes a note while a edits its words (a=%i, b=%i): a’s words and b’s box size both stay',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前の文'))
      grab(b)
      const grow = () => {
        const box = b.scene.get('n1')!
        b.scene.edit('n1', { width: Number(box.width) + 40 })
        b.scene.edit('n1t', { x: Number(b.scene.get('n1t')!.x) + 20 })
      }
      grow()
      net.held = true
      clock.t = 300
      grow()
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
      net.flush([b.doc, a.doc])
      net.held = false
      letGo(b)
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) {
        expect(s.get('n1t')?.text).toBe('直した文')
        expect(s.get('n1')?.width).toBe(180)
      }
    },
  )
})

describe('T3a-5b (e): three people, random drags, words, colours and deletes, delayed and reordered delivery through a room that cleans up in the same message', () => {
  test('300 runs: everyone (and the room) ends the same, writes after the last touch are bounded, and the writes stop', () => {
    let seed = 4242
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    let crossedLost = 0
    for (let run = 0; run < 300; run++) {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const people = [
        roomPerson(net, 10 + rnd(30), clock),
        roomPerson(net, 50 + rnd(30), clock),
        roomPerson(net, 90 + rnd(30), clock),
      ]
      people[0]!.scene.add(...note('n1', '前'))
      // T3b-7c（レビュー1回目の軽）: 3回に1回、付箋の文字の保存の値が箱から外れた形から始める（別の書き手。画面は箱から置く）。
      if (run % 3 === 0) {
        const raw = boardKv(people[2]!.doc).get('n1t') as SceneElement
        boardKv(people[2]!.doc).set('n1t', {
          ...raw,
          x: Number(raw.x) + 40,
          version: Number(raw.version) + 1,
          versionNonce: 900 + run,
        })
      }
      let dragger: RP | null = null
      for (let step = 0; step < 20; step++) {
        clock.t += 50 + rnd(250)
        for (const timer of clock.timers) if (timer.live && timer.at <= clock.t) timer.run()
        if (rnd(3) === 0) {
          net.held = !net.held
          if (!net.held) net.flush([...people].sort(() => rnd(3) - 1).map((p) => p.doc))
        }
        const p = people[rnd(3)]!
        const alive = !p.scene.get('n1')?.isDeleted
        const kind = rnd(10)
        if (dragger === p) {
          if (kind < 6 && alive) dragBy(p, 10 * (1 + rnd(4)))
          else {
            letGo(p)
            dragger = null
          }
          continue
        }
        if (!alive) continue
        if (kind < 3 && !dragger) {
          grab(p)
          dragger = p
          dragBy(p, 10 * (1 + rnd(4)))
        } else if (kind < 6) p.scene.edit('n1t', { text: ['一', '二', '三'][rnd(3)], originalText: 'x' })
        else if (kind < 8) p.scene.edit('n1', { backgroundColor: ['#ffffff', 'transparent', '#ffc9c9'][rnd(3)] })
        else if (kind === 8 && rnd(4) === 0) {
          p.scene.els = p.scene.els.map((e) => ({
            ...e,
            isDeleted: true,
            version: Number(e.version) + 1,
            versionNonce: nextNonce(),
          }))
          p.binding.localChanged()
        }
      }
      if (dragger) letGo(dragger)
      net.held = false
      net.flush()
      crossedLost += people.reduce((n, p) => n + p.arrivedDeleted.length, 0)
      const before = people.reduce((n, p) => n + p.writes(), 0)
      for (let round = 0; round < 4; round++) {
        for (const p of people) p.binding.localChanged()
        net.flush()
      }
      const settled = people.reduce((n, p) => n + p.writes(), 0)
      expect(settled - before).toBeLessThanOrEqual(3)
      // 止まる: もう一度回しても、書かない。
      for (const p of people) p.binding.localChanged()
      net.flush()
      expect(people.reduce((n, p) => n + p.writes(), 0)).toBe(settled)
      for (const p of people) expect(docOf(p)).toBe(roomDoc(net))
      const view = (p: RP) =>
        p.scene.els
          .filter((e) => !e.isDeleted)
          .map((e) => [e.id, e.text ?? null, e.backgroundColor, e.x])
          .sort()
      for (const p of people.slice(1)) expect(view(p)).toEqual(view(people[0]!))
    }
    // 消えた形で届く行き違いが、ちゃんと起きている（でたらめの回が、この作業の場面を通っている）。
    expect(crossedLost).toBeGreaterThan(20)
  })
})

describe('T3a-5b review 1: merging with a lost value does not bring back what its writer had not seen, and a person who only grabbed does not write', () => {
  test.each(ORDERS)(
    '(review P1) b recolours, then drags; a changes the stroke without having seen b’s colour (a=%i, b=%i): b keeps its colour, a keeps its stroke, b keeps its move',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(rect('r1'))
      net.held = true
      b.scene.edit('r1', { backgroundColor: '#ff0000' }) // w0
      grab(b, ['r1'])
      clock.t = 300
      b.scene.edit('r1', { x: 40 }) // W1
      a.scene.edit('r1', { strokeColor: '#0000ff' }) // U（w0 を見ていない）
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      b.scene.edit('r1', { x: 100 })
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene])
        expect(s.get('r1')).toMatchObject({ x: 100, backgroundColor: '#ff0000', strokeColor: '#0000ff' })
    },
  )

  test.each([
    [10, 20, 30],
    [30, 20, 10],
    [20, 30, 10],
    [10, 30, 20],
  ])(
    '(review P2) a and c edit the shape at once, c’s first; b only grabs it while a’s (lost) edit arrives (a=%i, b=%i, c=%i): b writes nothing and the room keeps what it had',
    (aId, bId, cId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      const c = roomPerson(net, cId)
      a.scene.add(rect('r1'))
      net.held = true
      c.scene.edit('r1', { strokeColor: '#0000ff' })
      a.scene.edit('r1', { backgroundColor: '#ff0000' })
      net.flushOnly(c.doc)
      grab(b, ['r1'])
      net.flush()
      net.held = false
      const before = roomDoc(net)
      const writes = b.writes()
      letGo(b)
      expect(b.writes()).toBe(writes)
      expect(roomDoc(net)).toBe(before)
      for (const p of [a, c]) p.binding.localChanged()
      allSame(net, [a, b, c])
    },
  )

  test('200 random runs: b recolours (sometimes) and drags while a changes only the stroke, with held and reordered delivery; when everything has arrived before b lets go, nobody’s change is lost', () => {
    let seed = 777
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const strokes = ['#0000ff', '#00aa00', '#aa00aa', '#ff8800']
    for (let run = 0; run < 200; run++) {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, 10 + rnd(40))
      const b = roomPerson(net, 10 + rnd(40) + 50, clock)
      a.scene.add(rect('r1'))
      let bg = 'transparent'
      let stroke = '#1e1e1e'
      net.held = rnd(2) === 0
      // b は背景を 0〜3回変える（同じ欄を2回以上書くと、相手が見ていた書き込みの見分けが要る。レビュー2回目の重）。
      for (let k = rnd(4); k > 0; k--) {
        bg = ['#ff0000', '#0000aa', '#ffff00'][rnd(3)]!
        b.scene.edit('r1', { backgroundColor: bg })
        if (rnd(2) === 0) {
          net.held = !net.held
          if (!net.held) net.flush()
        }
      }
      grab(b, ['r1'])
      let x = 0
      for (let step = 0; step < 8; step++) {
        clock.t += 50 + rnd(250)
        for (const timer of clock.timers) if (timer.live && timer.at <= clock.t) timer.run()
        if (rnd(3) === 0) {
          net.held = !net.held
          if (!net.held) net.flush([a.doc, b.doc].sort(() => rnd(3) - 1))
        }
        if (rnd(2) === 0) {
          x += 10
          b.scene.edit('r1', { x })
        } else if (rnd(4) === 0) {
          // b も線の色を変える（a と同じ色を選ぶこともある。見ていた値の取り違えが起きる形。レビュー3回目の中）。
          stroke = strokes[rnd(strokes.length)]!
          b.scene.edit('r1', { strokeColor: stroke })
        } else {
          stroke = strokes[rnd(strokes.length)]!
          a.scene.edit('r1', { strokeColor: stroke })
        }
      }
      net.held = false
      net.flush([a.doc, b.doc].sort(() => rnd(3) - 1))
      letGo(b)
      for (let round = 0; round < 3; round++) {
        a.binding.localChanged()
        b.binding.localChanged()
        net.flush()
      }
      allSame(net, [a, b])
      const r = boardKv(net.room).get('r1') as SceneElement
      expect([r.x, r.backgroundColor, r.strokeColor]).toEqual([x, bg, stroke])
    }
  })
})

describe('T3a-5b review 2: the base is found among all my remembered writes (a field I wrote twice is not a false clash)', () => {
  test.each(ORDERS)(
    '(review P3) b sets the fill red (a sees it), then blue, then drags; a, having seen red, changes the stroke (a=%i, b=%i): a’s stroke, b’s blue and b’s move all stay',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(rect('r1'))
      b.scene.edit('r1', { backgroundColor: '#ff0000' })
      net.held = true
      b.scene.edit('r1', { backgroundColor: '#0000ff' })
      grab(b, ['r1'])
      clock.t = 300
      b.scene.edit('r1', { x: 50 })
      a.scene.edit('r1', { strokeColor: '#00aa00' })
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      b.scene.edit('r1', { x: 100 })
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene])
        expect(s.get('r1')).toMatchObject({ x: 100, backgroundColor: '#0000ff', strokeColor: '#00aa00' })
    },
  )

  test.each([
    [10, 20, 30],
    [10, 30, 20],
    [20, 10, 30],
    [20, 30, 10],
    [30, 10, 20],
    [30, 20, 10],
  ])(
    '(review P5) the same with a third person watching (a=%i, b=%i, c=%i): everyone ends with a’s stroke, b’s blue and b’s move',
    (aId, bId, cId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      const c = roomPerson(net, cId)
      a.scene.add(rect('r1'))
      b.scene.edit('r1', { backgroundColor: '#ff0000' })
      net.held = true
      b.scene.edit('r1', { backgroundColor: '#0000ff' })
      grab(b, ['r1'])
      clock.t = 300
      b.scene.edit('r1', { x: 50 })
      a.scene.edit('r1', { strokeColor: '#00aa00' })
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      b.scene.edit('r1', { x: 100 })
      letGo(b)
      for (const p of [a, c]) p.binding.localChanged()
      allSame(net, [a, b, c])
      expect(boardKv(net.room).get('r1')).toMatchObject({ x: 100, backgroundColor: '#0000ff', strokeColor: '#00aa00' })
    },
  )

  test.each(ORDERS)(
    '(review P4) b is typing in a note while a, having seen b’s first words, recolours the words (a=%i, b=%i): b’s words and a’s colour both stay',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前'))
      b.scene.busyIds = new Set(['n1t', 'n1'])
      clock.t = 0
      b.scene.edit('n1t', { text: '前あ', originalText: '前あ' })
      net.held = true
      clock.t = 300
      b.scene.edit('n1t', { text: '前あい', originalText: '前あい' })
      a.scene.edit('n1t', { strokeColor: '#e03131' })
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      b.scene.edit('n1t', { text: '前あいう', originalText: '前あいう' })
      b.scene.busyIds = new Set()
      b.binding.localChanged()
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene])
        expect(s.get('n1t')).toMatchObject({ text: '前あいう', strokeColor: '#e03131' })
    },
  )

  test.each(ORDERS)(
    '(review 2, light) b drags a note and recolours its words while a rewrites them (a=%i, b=%i): a’s words, b’s colour and b’s move stay',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(...note('n1', '前の文'))
      b.scene.edit('n1t', { strokeColor: '#e03131' })
      grab(b)
      dragBy(b, 50)
      net.held = true
      clock.t = 300
      dragBy(b, 50)
      a.scene.edit('n1t', { text: '直した文', originalText: '直した文' })
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      dragBy(b, 50)
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene]) {
        expect(s.get('n1t')).toMatchObject({ text: '直した文', strokeColor: '#e03131' })
        expect(s.get('n1')?.x).toBe(150)
      }
    },
  )
})

describe('T3a-5b review 3: a value that happens to match my newer write does not make the base too new', () => {
  test.each(ORDERS)(
    '(review P6) b sets the fill red (a sees it), then blue, then the stroke green, then drags; a, having seen only red, also picks green (a=%i, b=%i): b’s blue stays',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(rect('r1'))
      b.scene.edit('r1', { backgroundColor: '#ff0000' })
      net.held = true
      b.scene.edit('r1', { backgroundColor: '#0000ff' })
      b.scene.edit('r1', { strokeColor: '#00aa00' })
      grab(b, ['r1'])
      clock.t = 300
      b.scene.edit('r1', { x: 50 })
      a.scene.edit('r1', { strokeColor: '#00aa00' })
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t = 600
      b.scene.edit('r1', { x: 100 })
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      for (const s of [a.scene, b.scene])
        expect(s.get('r1')).toMatchObject({ x: 100, backgroundColor: '#0000ff', strokeColor: '#00aa00' })
    },
  )
})

describe('T3a-5b review 4 (SPEC v06 R22, plan A): when the base is unknown, nothing is merged and one side wins whole', () => {
  for (const moves of [10, 70])
    test.each(ORDERS)(
      `(review P7, ${moves} moves) a is cut off; b sets the fill red and drags in ${moves} writes; a, on the original value, sets the stroke green (a=%i, b=%i): ${moves > 64 ? 'one side wins whole (no value nobody chose)' : 'both stay (the base is still known)'}`,
      (aId, bId) => {
        const net = new RoomNet()
        const clock: Clock = { t: 0, timers: [] }
        const a = roomPerson(net, aId)
        const b = roomPerson(net, bId, clock)
        a.scene.add(rect('r1'))
        net.held = true
        b.scene.edit('r1', { backgroundColor: '#ff0000' })
        grab(b, ['r1'])
        for (let i = 1; i <= moves; i++) {
          clock.t += 300
          b.scene.edit('r1', { x: i * 10 })
        }
        a.scene.edit('r1', { strokeColor: '#00aa00' })
        net.flush([b.doc, a.doc])
        net.held = false
        clock.t += 300
        b.scene.edit('r1', { x: 999 })
        letGo(b)
        a.binding.localChanged()
        allSame(net, [a, b])
        const r = boardKv(net.room).get('r1') as SceneElement
        const got = [r.x, r.backgroundColor, r.strokeColor]
        if (moves <= 64) expect(got).toEqual([999, '#ff0000', '#00aa00'])
        else {
          // b がまるごと勝つ（b の赤と位置）か、a がまるごと勝つ（a の線の色、元の背景と位置）。混ざらない。
          const bWins = [999, '#ff0000', '#1e1e1e']
          const aWins = [0, 'transparent', '#00aa00']
          expect([JSON.stringify(bWins), JSON.stringify(aWins)]).toContain(JSON.stringify(got))
        }
      },
    )
})

describe('T3a-5b plan A (SPEC v06 R24): an element once dragged past the remembered writes behaves as before the fix until reconnecting', () => {
  test.each(ORDERS)(
    '(review P8) b drags r1 long (80 writes), lets go; later a moves it; b grabs and moves it again while a, having seen its own move, sets the stroke green (a=%i, b=%i): one side wins whole, as before the fix (no mix)',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      a.scene.add(rect('r1'))
      grab(b, ['r1'])
      for (let i = 1; i <= 80; i++) {
        clock.t += 300
        b.scene.edit('r1', { x: i })
      }
      letGo(b)
      a.scene.edit('r1', { x: 500 })
      // ここから a は b の書き込みを見ない（a の値は、a が動かした位置を持つ）。
      net.held = true
      grab(b, ['r1'])
      clock.t += 300
      b.scene.edit('r1', { x: 600 })
      clock.t += 300
      b.scene.edit('r1', { x: 650 })
      a.scene.edit('r1', { strokeColor: '#00aa00' })
      net.flush([b.doc, a.doc])
      net.held = false
      clock.t += 300
      b.scene.edit('r1', { x: 700 })
      letGo(b)
      a.binding.localChanged()
      allSame(net, [a, b])
      // 仕様設計の決め（SPEC v06 R24）: 覚える数（64）を越えた要素は、つなぎ直すまで、相手が見ていた値が分からないときは
      // 合わせない（直す前の main と同じ: 手元がまるごと勝つ）。直す形（そろった値を覚える）は、次の穴（P9）になったので
      // 入れない。だからここは「両方残る」ではなく「片方がまるごと勝ち、混ざらない」を見る（期待を書き換えたのは、ここだけ）。
      const r = boardKv(net.room).get('r1') as SceneElement
      expect([JSON.stringify([700, '#1e1e1e']), JSON.stringify([500, '#00aa00'])]).toContain(
        JSON.stringify([r.x, r.strokeColor]),
      )
    },
  )
})

describe('T3a-5b final check (SPEC v06 R23): a change everyone agreed on is not lost when a slower value arrives during my drag', () => {
  test.each([
    [10, 20, 30],
    [10, 30, 20],
    [20, 10, 30],
    [20, 30, 10],
    [30, 10, 20],
    [30, 20, 10],
  ])(
    '(review P9) b widens the stroke; c (not yet seeing a) makes it green; a makes the fill blue and reaches everyone first; b drags while c’s arrives (a=%i, b=%i, c=%i): all three changes stay',
    (aId, bId, cId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId)
      const b = roomPerson(net, bId, clock)
      const c = roomPerson(net, cId)
      a.scene.add(rect('r1'))
      b.scene.edit('r1', { strokeWidth: 4 })
      net.held = true
      c.scene.edit('r1', { strokeColor: '#00aa00' })
      a.scene.edit('r1', { backgroundColor: '#0000ff' })
      net.flushOnly(a.doc)
      grab(b, ['r1'])
      clock.t = 300
      b.scene.edit('r1', { x: 50 })
      net.flush()
      net.held = false
      clock.t = 600
      b.scene.edit('r1', { x: 100 })
      letGo(b)
      for (const p of [a, c]) p.binding.localChanged()
      allSame(net, [a, b, c])
      expect(boardKv(net.room).get('r1')).toMatchObject({
        x: 100,
        backgroundColor: '#0000ff',
        strokeColor: '#00aa00',
        strokeWidth: 4,
      })
    },
  )
})

// T3b-7c（SPEC v08）: 付箋の文字の位置は、保存の値を信用せず、箱から求める（`@app/board` の settleBoundTexts）。画面も、
// 部屋の読む口と同じ求め方で置く。置き直しは表示だけで、書き込みは増えない。
describe('T3b-7c: the words of a note are placed from its box, whatever position was stored for them', () => {
  /** 箱の中の、Excalidraw が置く位置（四角、まん中そろえ）。 */
  const inBox = (box: SceneElement, text: SceneElement) => ({
    x: Number(box.x) + (Number(box.width) - Number(text.width)) / 2,
    y: Number(box.y) + (Number(box.height) - Number(text.height)) / 2,
  })

  test.each([
    ['far away', 2400],
    ['a little off (still inside the box)', 12],
  ])(
    'a stored position for the words that is off the box (%s) shows inside the box on every screen, reads inside the box, and nobody writes',
    (_name, dx) => {
      const net = new Net()
      const a = person(net)
      const b = person(net)
      const c = person(net)
      a.scene.add(...note('n1', '付箋', { x: 300, y: 100 }))
      const writes = () => a.writes() + b.writes() + c.writes()
      const before = writes()
      // 別の書き手（同時の書き込みで、文字だけ前の値が勝った形）: 文字の値だけが、ずれた位置で部屋に入る。
      const raw = roomValue(a.doc, 'n1t')!
      boardKv(c.doc).set('n1t', { ...raw, x: Number(raw.x) + dx, version: Number(raw.version) + 1, versionNonce: 77 })
      for (const p of [a, b, c]) p.binding.localChanged()
      const box = roomValue(a.doc, 'n1')!
      for (const p of [a, b]) {
        const t = p.scene.get('n1t')!
        expect({ x: t.x, y: t.y }).toEqual(inBox(box, t))
        expect(t.version).toBe(Number(raw.version) + 1)
        const read = readElements(p.doc).find((e) => e.id === 'n1t')!
        expect({ x: read.x, y: read.y }).toEqual(inBox(box, read))
      }
      sameScene(a.scene, b.scene)
      // 保存の値はそのまま（書き戻さない）。c が書いた1回のほかに、だれも書かない（もう一度回しても）。
      expect(roomValue(a.doc, 'n1t')!.x).toBe(Number(raw.x) + dx)
      for (let i = 0; i < 3; i++) for (const p of [a, b, c]) p.binding.localChanged()
      expect(writes() - before).toBe(0)
    },
  )

  test('the words arrive while I am dragging their box (my box does not know them yet): when I let go they sit in my box, the box keeps its link to them, and the writes stop', () => {
    const net = new Net()
    const clock: Clock = { t: 0, timers: [] }
    const a = person(net)
    const b = person(net, { clock })
    // a が箱を置く（まだ文字は無い。打ち始めの空の文字は送らないので、箱だけが先に届く）。
    const [box0, text0] = note('n1', '後から届く文字', { x: 300, y: 100, boundElements: null })
    a.scene.add(box0!)
    expect(b.scene.get('n1')).toBeTruthy()
    // b が箱をつかんで動かし始める。
    b.scene.dragging = true
    b.scene.busyIds = new Set(['n1'])
    b.scene.edit('n1', { x: 340 })
    // その間に、a が文字を打ち終える（箱の結びつけの一覧と文字が、一緒に届く）。
    a.scene.els = a.scene.els.map((e) =>
      e.id === 'n1' ? { ...e, boundElements: [{ id: 'n1t', type: 'text' }], version: Number(e.version) + 1 } : e,
    )
    a.scene.add(text0!)
    // b の Excalidraw は、結びつけを知らない箱だけを動かす（文字は届いた位置に残る）。
    for (const x of [380, 420, 460]) {
      clock.t += 250
      b.scene.edit('n1', { x })
    }
    b.scene.dragging = false
    b.scene.busyIds = new Set()
    b.binding.localChanged()
    for (let i = 0; i < 2; i++) for (const p of [a, b]) p.binding.localChanged()
    const writes = a.writes() + b.writes()
    for (const p of [a, b]) {
      const box = p.scene.get('n1')!
      const t = p.scene.get('n1t')!
      expect(box.x).toBe(460)
      expect({ x: t.x, y: t.y }).toEqual(inBox(box, t))
      expect(box.boundElements).toEqual([{ id: 'n1t', type: 'text' }])
      const read = readElements(p.doc)
      const rb = read.find((e) => e.id === 'n1')!
      const rt = read.find((e) => e.id === 'n1t')!
      expect({ x: rt.x, y: rt.y }).toEqual(inBox(rb, rt))
    }
    sameScene(a.scene, b.scene)
    for (let i = 0; i < 3; i++) for (const p of [a, b]) p.binding.localChanged()
    expect(a.writes() + b.writes()).toBe(writes)
  })

  test('when the box of a note is deleted and its words are not (crossing deletes), every screen shows the stored position of the words (no screen keeps an earlier placement)', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.add(...note('n1', '付箋', { x: 300, y: 100 }))
    const raw = roomValue(a.doc, 'n1t')!
    // 文字だけ、ずれた位置の値が入る → どの画面も箱の中に置く。
    boardKv(a.doc).set('n1t', { ...raw, x: 9000, version: Number(raw.version) + 1, versionNonce: 5 })
    for (const p of [a, b]) p.binding.localChanged()
    expect(a.scene.get('n1t')!.x).not.toBe(9000)
    // 箱だけが消える。
    const box = roomValue(a.doc, 'n1')!
    boardKv(a.doc).set('n1', { ...box, isDeleted: true, version: Number(box.version) + 1, versionNonce: 6 })
    for (const p of [a, b]) p.binding.localChanged()
    for (const p of [a, b]) expect(p.scene.get('n1t')!.x).toBe(9000)
  })
})

describe('T3b-7c review 1 (light): the stored words are off the box, then someone drags the note while another recolours its words', () => {
  test.each(ORDERS)(
    '(a=%i, b=%i): the colour stays, the box is where the dragger left it, the words read and show inside it, and the writes stop',
    (aId, bId) => {
      const net = new RoomNet()
      const clock: Clock = { t: 0, timers: [] }
      const a = roomPerson(net, aId, clock)
      const b = roomPerson(net, bId)
      const c = roomPerson(net, 30)
      a.scene.add(...note('n1', '前の文'))
      // 第三の書き手: 文字だけが、箱から 40 外れた値で入る。
      const raw = roomValue(c.doc, 'n1t')!
      boardKv(c.doc).set('n1t', { ...raw, x: Number(raw.x) + 40, version: Number(raw.version) + 1, versionNonce: 4242 })
      for (const p of [a, b]) expect(p.scene.get('n1t')!.x).toBe(5)
      grab(a)
      dragBy(a, 50)
      net.held = true
      clock.t = 300
      dragBy(a, 50)
      b.scene.edit('n1t', { strokeColor: '#e03131' })
      net.flush([a.doc, b.doc])
      net.held = false
      letGo(a)
      for (let i = 0; i < 3; i++) for (const p of [a, b, c]) p.binding.localChanged()
      allSame(net, [a, b])
      const writes = a.writes() + b.writes() + c.writes()
      for (const p of [a, b]) {
        expect(p.scene.get('n1')!.x).toBe(100)
        expect(p.scene.get('n1t')).toMatchObject({ x: 105, strokeColor: '#e03131' })
        expect(readElements(p.doc).find((e) => e.id === 'n1t')!.x).toBe(105)
      }
      for (let i = 0; i < 3; i++) for (const p of [a, b, c]) p.binding.localChanged()
      expect(a.writes() + b.writes() + c.writes()).toBe(writes)
    },
  )
})

describe('TF-2: two people add at the same time; the screen re-numbering the order is not my change', () => {
  // 2人がほぼ同時に足すと、両方の要素が同じ並びの印になる（遅れがあると、相手の要素が届く前に、自分の要素に同じ印を付ける）。
  // Excalidraw は場面を差し替えるときに、印を付け直して版を上げる。それを手元の直しとして書くと、相手の要素を相手が見ていない
  // 版で書き戻し、相手が同時に消した（元に戻した）のを打ち消した（e2e の board-sync「undo takes back only my own changes」）。
  test('the other person’s element, re-numbered on my screen, is not written back, and their delete stays', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    a.scene.reindex = true
    b.scene.reindex = true
    net.held = true
    a.scene.add(rect('r1', { index: 'a0' }))
    b.scene.add(rect('r2', { index: 'a0' }))
    net.flush()
    // 両方の画面で、印が付け直された（同じ印は ID の順に並ぶ）。重なりの順は2人で同じ。
    expect(a.scene.els.map((e) => e.id)).toEqual(['r1', 'r2'])
    expect(b.scene.els.map((e) => e.id)).toEqual(['r1', 'r2'])
    for (const p of [a, b]) p.binding.localChanged()
    // 付け直しは書かない: 書いたのは、自分で足した1回だけ。
    expect(a.writes()).toBe(1)
    expect(b.writes()).toBe(1)
    // a が自分の四角を消す（元に戻す）。b はその間に何も直していない: 部屋の r1 は、a の消した値のまま。
    net.held = true
    a.scene.edit('r1', { isDeleted: true })
    b.binding.localChanged()
    net.flush()
    for (const p of [a, b]) {
      expect(roomValue(p.doc, 'r1')?.isDeleted).toBe(true)
      expect(roomValue(p.doc, 'r2')?.isDeleted).toBe(false)
      expect(p.scene.get('r1')?.isDeleted).toBe(true)
    }
    expect(b.writes()).toBe(1)
  })

  test('my own element that the screen re-numbers while it is not yet sent is still written with my change', () => {
    const net = new Net()
    const a = person(net)
    const b = person(net)
    b.scene.reindex = true
    a.scene.add(rect('r1', { index: 'a0' }))
    // b が書く前の、自分の要素（同じ印）。差し替えで付け直されても、b の直しなので書く。
    b.scene.els.push(rect('r0', { index: 'a0', x: 7 }))
    net.held = true
    a.scene.edit('r1', { x: 50 })
    net.flush()
    net.held = false
    b.binding.localChanged()
    expect(roomValue(a.doc, 'r0')?.x).toBe(7)
    expect(roomValue(b.doc, 'r1')?.x).toBe(50)
  })
})

describe('TC-2: switching to a re-based document (the room compacted)', () => {
  test('attach({ carry }) keeps a live element the new document does not have yet and writes it; a plain attach drops it', () => {
    const oldDoc = new Y.Doc()
    const scene = new FakeScene()
    const first = new BoardBinding(oldDoc, scene, { canWrite: () => true })
    scene.binding = first
    first.attach()
    scene.add(rect('kept'))
    expect(boardKv(oldDoc).get('kept')).toBeTruthy()
    // 描き終えたが、まだ書けていない四角（つなぎを替える間に描いた）。
    scene.els = [...scene.els, { ...rect('drawn') }]
    first.destroy()
    const fresh = new Y.Doc()
    boardKv(fresh).set('kept', boardKv(oldDoc).get('kept'))
    const second = new BoardBinding(fresh, scene, { canWrite: () => true })
    scene.binding = second
    second.attach({ carry: true })
    expect(scene.get('drawn')).toBeTruthy()
    expect(boardKv(fresh).get('drawn')).toBeTruthy()
    // 手元を捨てて取り直すとき（carry なし）は、場面にしか無い要素は残さない（断られた変更を送り直さない。R4 の a）。
    const other = new Y.Doc()
    const third = new BoardBinding(other, scene, { canWrite: () => true })
    scene.binding = third
    scene.els = [...scene.els, { ...rect('rejected') }]
    third.attach()
    expect(scene.get('rejected')).toBeUndefined()
    expect(boardKv(other).get('rejected')).toBeUndefined()
  })

  test('destroy({ flush }) writes the throttled change before letting go; a plain destroy does not', () => {
    const clock: Clock = { t: 0, timers: [] }
    const net = new Net()
    const a = person(net, { clock })
    a.scene.add(rect('r1'))
    a.scene.dragging = true
    clock.t += 10
    a.scene.edit('r1', { x: 500 })
    clock.t += 10
    a.scene.edit('r1', { x: 600 }) // 間引きで待っている
    expect((boardKv(a.doc).get('r1') as BoardElement).x).not.toBe(600)
    a.binding.destroy({ flush: true })
    expect((boardKv(a.doc).get('r1') as BoardElement).x).toBe(600)
    const b = person(net, { clock })
    b.scene.add(rect('r2'))
    b.scene.dragging = true
    clock.t += 10
    b.scene.edit('r2', { x: 700 })
    clock.t += 10
    b.scene.edit('r2', { x: 800 })
    b.binding.destroy()
    expect((boardKv(b.doc).get('r2') as BoardElement).x).not.toBe(800)
  })
})
