// TF-1: 保留の打ち消しの共通の道具（held-rollback.ts）。

import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { clip, clockLookup, heldItems, landed, takeBackUpdate, valuesInRange } from './held-rollback'

/** 利用者 7 が、1つの文字の欄に続けて書いた文書（Yjs が1つの項目にまとめる）。 */
function merged(text: string): Y.Doc {
  const doc = new Y.Doc()
  doc.clientID = 7
  const t = doc.getText('t')
  for (const ch of text) t.insert(t.length, ch)
  return doc
}

describe('held-rollback', () => {
  test('a merged item: heldItems returns only the part inside the range', () => {
    const doc = merged('abcdef')
    const structs = doc.store.clients.get(7)!
    expect(structs).toHaveLength(1) // まとまっている
    const parts = [...heldItems(doc, 7, { from: 2, to: 3 })].map((p) => p.part)
    expect(parts).toEqual([{ client: 7, from: 2, to: 3 }])
    expect(landed(doc, 7, { from: 2, to: 5 })).toBe(true)
    expect(landed(doc, 7, { from: 2, to: 6 })).toBe(false)
    expect([...heldItems(doc, 7, { from: 6, to: 9 })]).toEqual([])
    expect([...heldItems(doc, 8, { from: 0, to: 0 })]).toEqual([])
  })

  test('clip: no overlap is null', () => {
    const doc = merged('abc')
    const item = doc.store.clients.get(7)![0]!
    expect(clip(item, { from: 3, to: 5 })).toBeNull()
    expect(clip(item, { from: 0, to: 0 })).toEqual({ client: 7, from: 0, to: 0 })
    expect(clip(item, { from: 1, to: 99 })).toEqual({ client: 7, from: 1, to: 2 })
  })

  test('takeBackUpdate deletes only the range: the text before and after stays, on every copy', () => {
    const doc = merged('abcdef')
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const u = takeBackUpdate(doc, [{ client: 7, from: 2, to: 3 }])!
    expect(Y.decodeUpdate(u).structs).toEqual([]) // 消す印だけ
    Y.applyUpdate(doc, u)
    Y.applyUpdate(other, u)
    expect(doc.getText('t').toString()).toBe('abef')
    expect(other.getText('t').toString()).toBe('abef')
  })

  test('takeBackUpdate: overlapping and repeated ranges are joined; already deleted clocks are left out; nothing left is null', () => {
    const doc = merged('abcdef')
    doc.getText('t').delete(0, 2) // 人が消した（番号 0〜1）
    expect(takeBackUpdate(doc, [{ client: 7, from: 0, to: 1 }])).toBeNull()
    expect(takeBackUpdate(doc, [{ client: 7, from: 3, to: 2 }])).toBeNull() // 空の範囲
    expect(takeBackUpdate(doc, [])).toBeNull()
    const u = takeBackUpdate(doc, [
      { client: 7, from: 0, to: 3 },
      { client: 7, from: 3, to: 4 },
      { client: 7, from: 2, to: 2 },
    ])!
    const ds = Y.decodeUpdate(u).ds.clients.get(7)!
    expect(ds.map((r) => [r.clock, r.len])).toEqual([[2, 3]])
    Y.applyUpdate(doc, u)
    expect(doc.getText('t').toString()).toBe('f')
  })

  test('valuesInRange: only the values of a merged array item that are inside the range', () => {
    const doc = new Y.Doc()
    doc.clientID = 7
    const arr = doc.getArray<number>('a')
    for (let i = 0; i < 5; i++) arr.push([i * 10])
    const item = doc.store.clients.get(7)![0] as Y.Item
    expect(item.length).toBe(5)
    expect(valuesInRange(item, { from: 1, to: 2 })).toEqual([
      { clock: 1, value: 10 },
      { clock: 2, value: 20 },
    ])
  })

  test('a long range (200,000 characters) is taken back quickly as one delete range', () => {
    const doc = new Y.Doc()
    doc.clientID = 7
    doc.getText('t').insert(0, 'x'.repeat(200_000))
    const t0 = performance.now()
    const u = takeBackUpdate(doc, [{ client: 7, from: 100, to: 199_999 }])!
    expect(performance.now() - t0).toBeLessThan(200)
    expect(u.byteLength).toBeLessThan(32)
    Y.applyUpdate(doc, u)
    expect(doc.getText('t').length).toBe(100)
  })
})

describe('clockLookup', () => {
  test('overlapping, touching and separate ranges', () => {
    const has = clockLookup([
      { client: 1, from: 5, to: 9 },
      { client: 1, from: 0, to: 2 },
      { client: 1, from: 3, to: 3 },
      { client: 1, from: 7, to: 12 },
      { client: 2, from: 100, to: 100 },
      { client: 2, from: 4, to: 3 },
    ])
    expect([0, 1, 2, 3, 5, 9, 12].every((c) => has(1, c))).toBe(true)
    expect([4, 13, -1].some((c) => has(1, c))).toBe(false)
    expect(has(2, 100)).toBe(true)
    expect(has(2, 4)).toBe(false)
    expect(has(3, 0)).toBe(false)
  })
})
