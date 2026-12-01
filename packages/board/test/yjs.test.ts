// 持ち方（SPEC v06 2.1・R15）: 要素を JSON まるごと1つの値で、根の配列 `elements` の項目 `{ key, val }` に持つ（`@app/ykv`）。
// 同じ要素への同時の書き込みは片方がまるごと勝ち、全員が同じ結果になる。消すときはキーを消さずに isDeleted の印を書く。
// 重なりの順は index。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { seededRng } from '../src/elements'
import { layoutBoard } from '../src/layout'
import { readBoard } from '../src/read'
import { SAMPLES } from '../src/samples'
import { countStructs, slowRead } from '@app/ykv'
import { boardKv, ELEMENTS_KEY, putElements, readElements, tombstone } from '../src/yjs'
import { humanRect } from './helpers/problems'

const build = () => layoutBoard(SAMPLES.sections!, { rng: seededRng(4), now: 1 }).elements

function pair() {
  const a = new Y.Doc()
  const b = new Y.Doc()
  const sync = () => {
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
  }
  return { a, b, sync }
}

describe('持ち方', () => {
  test('要素の配列の名前は elements。項目は { key: ID, val: 要素の JSON まるごと }（Yjs の入れ子の型にしない）', () => {
    const doc = new Y.Doc()
    const els = build()
    putElements(doc, els)
    expect(ELEMENTS_KEY).toBe('elements')
    const items = doc.getArray<{ key: string; val: unknown }>('elements').toArray()
    expect(items.length).toBe(els.length)
    for (const it of items) {
      expect(Object.keys(it).sort()).toEqual(['key', 'val'])
      expect(it.val instanceof Y.AbstractType).toBe(false)
      expect((it.val as { id: string }).id).toBe(it.key)
    }
  })

  test('書いて読むと、重なりの順に並び、同じ中身になる。値は写して入れる（あとで元を変えても入らない）', () => {
    const doc = new Y.Doc()
    const els = build()
    putElements(doc, [...els].reverse())
    const read = readElements(doc)
    expect(read.map((e) => e.id)).toEqual(els.map((e) => e.id))
    expect(JSON.stringify(read)).toBe(JSON.stringify(els))
    els[0]!.x = 99999
    expect(readElements(doc)[0]!.x).not.toBe(99999)
  })

  test('全体を1つの更新にして読み直しても、要素・重なりの順・消した印が同じ', () => {
    const doc = new Y.Doc()
    const els = build()
    putElements(doc, els)
    putElements(doc, [tombstone(els[0]!, 7, 2)])
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
    expect(JSON.stringify(readElements(copy, { includeDeleted: true }))).toBe(
      JSON.stringify(readElements(doc, { includeDeleted: true })),
    )
  })

  test('消すときは、キーを消さずに、isDeleted の印を書く。読むときは既定で飛ばす', () => {
    const doc = new Y.Doc()
    const els = build()
    putElements(doc, els)
    const t = tombstone(els[0]!, 42, 5)
    expect([t.isDeleted, t.version, t.versionNonce, t.updated]).toEqual([true, els[0]!.version + 1, 42, 5])
    putElements(doc, [t])
    expect(boardKv(doc).has(els[0]!.id)).toBe(true)
    expect(readElements(doc).some((e) => e.id === els[0]!.id)).toBe(false)
    expect(readElements(doc, { includeDeleted: true }).some((e) => e.id === els[0]!.id)).toBe(true)
  })

  test('キーと ID が違う値・壊れた値・決まりに合わない ID は、読み飛ばす（読む側を落とさない）', () => {
    const doc = new Y.Doc()
    const arr = doc.getArray<unknown>('elements')
    arr.push([
      { key: 'ok', val: humanRect('ok', 0, 0) },
      { key: 'mismatch', val: humanRect('other', 0, 0) },
      { key: 'junk', val: 5 },
      { key: 'nul', val: null },
      { key: 'a b', val: { ...humanRect('ok', 0, 0), id: 'a b' } },
      { key: 'nan', val: { ...humanRect('nan', 0, 0), x: Number.NaN } },
      { id: 'noentry' },
    ])
    expect(readElements(doc).map((e) => e.id)).toEqual(['ok'])
  })

  test('同じ要素への同時の書き込みは、片方がまるごと勝ち、両方が同じ結果になる（色と位置を別々に直しても混ざらない）', () => {
    for (let round = 0; round < 20; round++) {
      const { a, b, sync } = pair()
      const el = build().find((e) => e.customData?.sem?.kind === 'note')!
      putElements(a, [el])
      sync()
      putElements(a, [{ ...el, backgroundColor: '#000000', version: el.version + 1 }])
      putElements(b, [{ ...el, x: el.x + 500, version: el.version + 1 }])
      sync()
      const va = readElements(a)[0]!
      const vb = readElements(b)[0]!
      expect(JSON.stringify(va)).toBe(JSON.stringify(vb))
      const colorWon = va.backgroundColor === '#000000'
      const moveWon = va.x === el.x + 500
      expect(colorWon !== moveWon).toBe(true) // どちらか一方だけ
    }
  })

  test('「動かす」と「消す」が同時でも、両方が同じ結果になる（どちらが勝つかは決めない。v06 2.1）', () => {
    const outcomes = new Set<string>()
    for (let round = 0; round < 40; round++) {
      const { a, b, sync } = pair()
      const el = humanRect('r', 0, 0)
      putElements(a, [el])
      sync()
      putElements(a, [tombstone(el, 1, 2)])
      putElements(b, [{ ...el, x: 300, version: 4 }])
      sync()
      const va = readElements(a, { includeDeleted: true })[0]!
      expect(JSON.stringify(va)).toBe(JSON.stringify(readElements(b, { includeDeleted: true })[0]!))
      outcomes.add(va.isDeleted ? 'deleted' : 'moved')
    }
    expect([...outcomes].sort()).toEqual(['deleted', 'moved'])
  })

  test('読み取りは、Yjs から読んだ要素で、作ったときと同じ構造を返す', () => {
    const doc = new Y.Doc()
    const els = build()
    putElements(doc, els)
    expect(readBoard(readElements(doc))).toEqual(readBoard(els))
  })

  test('putElements は1つの transaction で書き、origin を渡せる', () => {
    const doc = new Y.Doc()
    // 配列を初めて作るとき、Yjs は空の取引を1つ走らせる（YArray の _integrate）。先に作っておく。
    boardKv(doc)
    const seen: unknown[] = []
    doc.on('afterTransaction', (tr: Y.Transaction) => seen.push(tr.origin))
    putElements(doc, build(), 'agent')
    putElements(doc, [])
    expect(seen).toEqual(['agent'])
  })

  test('同じ要素を同時に書いて2つ生きても、全員が並びで後ろの値を読み、公開の口だけの読み手と同じ', () => {
    for (let round = 0; round < 20; round++) {
      const { a, b, sync } = pair()
      const el = humanRect('r', 0, 0)
      putElements(a, [el])
      sync()
      putElements(a, [{ ...el, x: 1, version: 2 }])
      putElements(b, [{ ...el, x: 2, version: 2 }])
      sync()
      expect(boardKv(a).liveCount()).toBe(2)
      expect(readElements(a)).toEqual(readElements(b))
      expect(readElements(a)[0]).toEqual(slowRead(a.getArray('elements')).get('r') as never)
    }
  })

  test('1人が付箋を1万回動かしても、構造の数は増え続けない（マップの形は1万）', () => {
    const doc = new Y.Doc()
    const note = build().filter((e) => e.customData?.sem?.kind === 'note' || e.containerId)
    putElements(doc, note)
    const base = countStructs(doc)
    for (let i = 0; i < 10_000; i++)
      putElements(
        doc,
        note.map((e) => ({ ...e, x: e.x + i, version: e.version + i })),
      )
    expect(countStructs(doc) - base).toBeLessThan(10)
  })
})
