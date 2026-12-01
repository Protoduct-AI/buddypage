// T2a-3: 当てても文書が変わらない更新を、当てる前に見分ける。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { changesNothing } from './noop'

const decode = (u: Uint8Array) => Y.decodeUpdate(u) as unknown as Parameters<typeof changesNothing>[1]

describe('changesNothing', () => {
  test('もう持っている項目と、もう消えている物だけなら true。新しい項目・新しく消す物・まだ無い番号を消す物は false', () => {
    const a = new Y.Doc()
    a.getText('t').insert(0, 'abcdef')
    a.getText('t').delete(1, 2)
    const room = new Y.Doc()
    Y.applyUpdate(room, Y.encodeStateAsUpdate(a))
    expect(changesNothing(room, decode(Y.encodeStateAsUpdate(a)))).toBe(true)
    expect(changesNothing(room, decode(Y.encodeStateAsUpdate(a, Y.encodeStateVector(a))))).toBe(true)
    let sv = Y.encodeStateVector(a)
    a.getText('t').insert(0, 'x')
    expect(changesNothing(room, decode(Y.encodeStateAsUpdate(a, sv)))).toBe(false)
    Y.applyUpdate(room, Y.encodeStateAsUpdate(a))
    sv = Y.encodeStateVector(a)
    a.getText('t').delete(0, 1)
    expect(changesNothing(room, decode(Y.encodeStateAsUpdate(a, sv)))).toBe(false)
    // 部屋にまだ無い項目を消す印（後で届く項目を消す）。
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    b.getText('t').insert(0, 'zz')
    const sv2 = Y.encodeStateVector(b)
    b.getText('t').delete(0, 2)
    const onlyDelete = Y.encodeStateAsUpdate(b, sv2)
    expect(changesNothing(room, decode(onlyDelete))).toBe(false)
  })
})
