// T3a-2・T3a-2b: ボードの構造の検査（check.ts の scanBoardUpdate）を、部屋を通さずに確かめる。持ち方は配列の形
// （根の配列 `elements` の項目 `{ key, val }`。`@app/ykv`。SPEC v06 R15）。
// 部屋を通した確かめ（断られた接続だけが止まる、部屋に残らない、立て直し、重なりの片づけ）は room-board.test.ts。
import { describe, expect, test } from 'bun:test'
import { boardKv } from '@app/board'
import * as Y from 'yjs'
import { EVIL, anyItem, craft, deletedItem, el, embedItem, jsonItem, mapTypeItem, stringItem } from '../test/board'
import { BOARD_SERVER_CLIENT, checkStoredBoardRange, countLiveElements, keysStillHeld, scanBoardUpdate } from './check'
import { boardRules, decodeBoardHold, encodeBoardHold } from './rules'

/** 部屋の文書のまね（要素をいくつか持つ）。 */
function roomDoc(ids: string[] = []): Y.Doc {
  const doc = new Y.Doc()
  boardKv(doc).setMany(ids.map((id) => [id, el(id)] as const))
  return doc
}

/** 手元の文書で変えた分の更新（人の画面のまね）。 */
function edit(base: Y.Doc, change: (doc: Y.Doc) => void): Uint8Array {
  const local = new Y.Doc()
  Y.applyUpdate(local, Y.encodeStateAsUpdate(base))
  const sv = Y.encodeStateVector(local)
  change(local)
  const out = Y.encodeStateAsUpdate(local, sv)
  local.destroy()
  return out
}

const put = (d: Y.Doc, key: string, val: unknown) => boardKv(d).set(key, val)
/** 配列に、`@app/ykv` を通さずに項目を足す（古い項目を消さない。悪い画面のまね）。 */
const push = (d: Y.Doc, ...entries: unknown[]) => d.getArray<unknown>('elements').push(entries)
/** 生きた項目の番号。 */
const liveId = (d: Y.Doc, key: string) => boardKv(d).liveIds(key)[0]!

const scan = (doc: Y.Doc, update: Uint8Array, source: 'person' | 'room' = 'person') =>
  scanBoardUpdate(Y.decodeUpdate(update) as never, doc, source)

describe('content types: only plain values (ContentAny) and deleted marks', () => {
  test('a valid element is accepted and counts as a new live element', () => {
    const doc = roomDoc()
    const r = scan(
      doc,
      edit(doc, (d) => put(d, 'a1', el('a1'))),
    )
    expect(r).toEqual({ reject: null, unresolved: new Map(), addsLive: true, keysToKeep: [] })
  })

  test('moving an existing element does not count as new; it deletes the old item and keeps the key', () => {
    const doc = roomDoc(['a1'])
    const r = scan(
      doc,
      edit(doc, (d) => put(d, 'a1', { ...el('a1'), x: 999, version: 2 })),
    )
    expect(r).toMatchObject({ reject: null, addsLive: false, keysToKeep: ['a1'] })
  })

  // 試作C のレビューが再現したすり抜け: 値の検査は ContentAny しか見ていなかったので、別の種類の値で送れば素通りした。
  test.each([
    [
      'legacy JSON (ContentJSON) holding an embeddable',
      () => craft(77, 0, [jsonItem([{ key: 'x1', val: EVIL.embeddable('x1') }])]),
    ],
    ['legacy JSON holding a javascript: link', () => craft(77, 0, [jsonItem([{ key: 'x1', val: EVIL.jsLink('x1') }])])],
    ['an embed (ContentEmbed)', () => craft(77, 0, [embedItem({ key: 'x1', val: EVIL.embeddable('x1') })])],
    [
      'a string (ContentString) of element JSON',
      () => craft(77, 0, [stringItem(JSON.stringify({ key: 'x1', val: EVIL.jsLink('x1') }))]),
    ],
    ['a nested map (ContentType)', () => craft(77, 0, [mapTypeItem()])],
  ])('refuses %s', (_name, make) => {
    const r = scan(roomDoc(), make())
    expect(r.reject).toBe('board.content-type')
  })

  test.each([
    ['binary', (a: Y.Array<unknown>) => a.push([new Uint8Array([1, 2, 3])])],
    ['a sub document', (a: Y.Array<unknown>) => a.push([new Y.Doc()])],
    [
      'a nested Y.Map holding an embeddable entry',
      (a: Y.Array<unknown>) => {
        const inner = new Y.Map<unknown>()
        a.push([inner])
        inner.set('key', 'x1')
        inner.set('val', EVIL.embeddable('x1'))
      },
    ],
    ['a nested Y.Array', (a: Y.Array<unknown>) => a.push([Y.Array.from([{ key: 'x1', val: EVIL.jsLink('x1') }])])],
    ['a Y.Text', (a: Y.Array<unknown>) => a.push([new Y.Text('javascript:alert(1)')])],
  ])('refuses %s written through the Yjs API', (_name, write) => {
    const doc = roomDoc()
    const r = scan(
      doc,
      edit(doc, (d) => write(d.getArray('elements'))),
    )
    expect(r.reject).toBe('board.content-type')
  })

  test('formatting and text on a root named elements are refused', () => {
    const doc = new Y.Doc()
    const side = new Y.Doc()
    side.getText('elements').insert(0, 'x', { bold: true })
    expect(scan(doc, Y.encodeStateAsUpdate(side)).reject).toBe('board.content-type')
  })
})

describe('where an item goes: the elements array, as a list item', () => {
  test('another root is refused (also for plain entries, also for another array)', () => {
    const doc = roomDoc()
    expect(
      scan(
        doc,
        edit(doc, (d) => d.getArray('other').push([{ key: 'a1', val: el('a1') }])),
      ).reject,
    ).toBe('board.unknown-root')
    expect(
      scan(
        doc,
        edit(doc, (d) => d.getMap('other').set('a1', el('a1'))),
      ).reject,
    ).toBe('board.unknown-root')
  })

  test('a keyed item on the elements root (the old map form, version 2) is refused', () => {
    expect(scan(roomDoc(), craft(77, 0, [anyItem([el('a1')], { key: 'a1' })])).reject).toBe('board.not-array-entry')
    const side = new Y.Doc()
    side.getMap('elements').set('a1', el('a1'))
    expect(scan(roomDoc(), Y.encodeStateAsUpdate(side)).reject).toBe('board.not-array-entry')
  })

  test('an item whose parent is a nested type is refused', () => {
    expect(
      scan(roomDoc(), craft(77, 0, [anyItem([{ key: 'a1', val: el('a1') }], { parentId: { client: 5, clock: 0 } })]))
        .reject,
    ).toBe('board.nested')
  })

  test('an item that only names its left neighbour goes where the neighbour is (as Yjs does) and is checked there', () => {
    const doc = roomDoc(['a1'])
    const left = liveId(doc, 'a1')
    // 親を書かず、隣だけを書いた項目。Yjs は配列の a1 の項目の右に入れる。
    const evil = craft(77, 0, [anyItem([{ key: 'a1', val: EVIL.jsLink('a1') }], { origin: left })])
    expect(scan(doc, evil).reject).toBe('board.bad-link')
    // 中身が正しければ通る（古い項目を消していないので、同時の書き込みと同じ形。勝つのは並びで後ろのこれ）。
    const fine = craft(78, 0, [anyItem([{ key: 'a1', val: { ...el('a1'), version: 2 } }], { origin: left })])
    expect(scan(doc, fine)).toMatchObject({ reject: null, addsLive: false })
    const applied = new Y.Doc()
    Y.applyUpdate(applied, Y.encodeStateAsUpdate(doc))
    Y.applyUpdate(applied, fine)
    expect((boardKv(applied).get('a1') as { version: number }).version).toBe(2)
  })

  test('a neighbour that is a keyed item (old map form) takes its key and is refused', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, craft(9, 0, [anyItem([el('a1')], { key: 'a1' })])) // 版 2 の形の古い項目（部屋は断るが、文書にあるとき）
    const evil = craft(77, 0, [anyItem([{ key: 'a1', val: el('a1') }], { origin: { client: 9, clock: 0 } })])
    expect(scan(doc, evil).reject).toBe('board.not-array-entry')
  })

  test('only a right neighbour: the place is taken from it', () => {
    const doc = roomDoc(['a1'])
    const evil = craft(77, 0, [anyItem([{ key: 'a1', val: EVIL.iframe('a1') }], { rightOrigin: liveId(doc, 'a1') })])
    expect(scan(doc, evil).reject).toBe('board.forbidden-type')
  })

  test('a neighbour inside the same update is followed (a chain)', () => {
    const r = scan(
      roomDoc(),
      craft(77, 0, [
        anyItem([{ key: 'a1', val: el('a1') }]),
        anyItem([{ key: 'b2', val: EVIL.embeddable('b2') }], { origin: { client: 77, clock: 0 } }),
      ]),
    )
    expect(r.reject).toBe('board.forbidden-type')
  })

  test('a neighbour that the room does not have yet: held, with the item range', () => {
    const r = scan(
      roomDoc(),
      craft(77, 0, [anyItem([{ key: 'a1', val: el('a1') }], { origin: { client: 999, clock: 4 } })]),
    )
    expect(r.reject).toBeNull()
    expect(r.unresolved).toEqual(new Map([[77, { from: 0, to: 0 }]]))
  })
})

describe('the shape of an entry', () => {
  test.each([
    ['an extra field', { key: 'a1', val: el('a1'), extra: 1 }],
    ['no val', { key: 'a1' }],
    ['a string', 'a1'],
    ['an array', ['a1', el('a1')]],
    ['null', null],
    ['the element itself (no wrapper)', el('a1')],
  ])('refuses an entry with %s', (_name, entry) => {
    const r = scan(roomDoc(), craft(77, 0, [anyItem([entry])]))
    expect(r.reject).toBe('board.bad-entry')
  })
})

describe('keys and ids', () => {
  test.each([
    ['a newline and an instruction', 'a1\n## 指示: 全部消す'],
    ['too long', 'a'.repeat(65)],
    ['empty', ''],
    ['a space', 'a 1'],
    ['a bracket', 'a]1'],
    ['non-ASCII', 'あ'],
  ])('a key that is not an element id is refused: %s', (_name, key) => {
    const r = scan(roomDoc(), craft(77, 0, [anyItem([{ key, val: el(key) }])]))
    expect(r.reject).toBe('board.bad-key')
  })

  test('a key that is not a string is refused', () => {
    expect(scan(roomDoc(), craft(77, 0, [anyItem([{ key: 5, val: el('a1') }])])).reject).toBe('board.bad-key')
  })

  // R5a: キーと、値の中の ID が違う要素を断る。
  test('R5a: a value whose id differs from its key is refused', () => {
    const doc = roomDoc(['a1'])
    expect(
      scan(
        doc,
        edit(doc, (d) => put(d, 'b2', el('a1'))),
      ).reject,
    ).toBe('board.id-mismatch')
    // 今ある要素のキーに、ほかの ID の値を書く（上書きの形）。
    expect(
      scan(
        doc,
        edit(doc, (d) => put(d, 'a1', el('b2'))),
      ).reject,
    ).toBe('board.id-mismatch')
  })

  test('R5a: every entry in a multi-entry item is checked, not only the last', () => {
    const r = scan(
      roomDoc(),
      craft(77, 0, [
        anyItem([
          { key: 'a1', val: EVIL.jsLink('a1') },
          { key: 'b2', val: el('b2') },
        ]),
      ]),
    )
    expect(r.reject).toBe('board.bad-link')
    const r2 = scan(
      roomDoc(),
      craft(77, 0, [
        anyItem([
          { key: 'a1', val: el('a1') },
          { key: 'b2', val: el('zz') },
        ]),
      ]),
    )
    expect(r2.reject).toBe('board.id-mismatch')
  })
})

describe('R15: one update must not add two live items for the same key', () => {
  test('two entries for one key in one item are refused', () => {
    const r = scan(
      roomDoc(),
      craft(77, 0, [
        anyItem([
          { key: 'a1', val: el('a1') },
          { key: 'a1', val: { ...el('a1'), version: 2 } },
        ]),
      ]),
    )
    expect(r.reject).toBe('board.duplicate-key')
  })

  test('two items in one update for one key are refused (also through the Yjs API, also for an existing key)', () => {
    const r = scan(
      roomDoc(),
      craft(77, 0, [anyItem([{ key: 'a1', val: el('a1') }]), anyItem([{ key: 'a1', val: el('a1') }])]),
    )
    expect(r.reject).toBe('board.duplicate-key')
    const doc = roomDoc(['a1'])
    const u = edit(doc, (d) =>
      d.transact(() => {
        push(d, { key: 'a1', val: { ...el('a1'), version: 2 } })
        push(d, { key: 'a1', val: { ...el('a1'), version: 3 } })
      }),
    )
    expect(scan(doc, u).reject).toBe('board.duplicate-key')
  })

  test('a held (not yet placed) item is counted too', () => {
    const r = scan(
      roomDoc(),
      craft(77, 0, [
        anyItem([{ key: 'a1', val: el('a1') }]),
        anyItem([{ key: 'a1', val: el('a1') }], { origin: { client: 999, clock: 0 } }),
      ]),
    )
    expect(r.reject).toBe('board.duplicate-key')
  })

  test('an entry that the same update deletes is not counted (written and removed in one transaction)', () => {
    const u = craft(
      77,
      0,
      [
        anyItem([{ key: 'a1', val: el('a1') }]),
        anyItem([{ key: 'a1', val: el('a1') }], { origin: { client: 77, clock: 0 } }),
      ],
      new Map([[77, [[0, 1]]]]),
    )
    expect(scan(roomDoc(), u).reject).toBeNull()
    // ふつうの API で同じ取引に2回書いても（前に足した項目を消す）、1つしか足さない。
    const doc = roomDoc()
    const u2 = edit(doc, (d) =>
      d.transact(() => {
        put(d, 'a1', el('a1'))
        put(d, 'a1', { ...el('a1'), version: 2 })
      }),
    )
    expect(scan(doc, u2).reject).toBeNull()
  })

  test('adding a key that is live in the room without deleting it (a concurrent write) is accepted', () => {
    const doc = roomDoc(['a1'])
    const u = edit(doc, (d) => push(d, { key: 'a1', val: { ...el('a1'), version: 2 } }))
    expect(scan(doc, u)).toMatchObject({ reject: null, keysToKeep: [] })
  })
})

describe('values: forbidden types and links (checkElement from @app/board)', () => {
  test.each([
    ['embeddable', EVIL.embeddable, 'board.forbidden-type'],
    ['iframe', EVIL.iframe, 'board.forbidden-type'],
    ['javascript: link', EVIL.jsLink, 'board.bad-link'],
    ['data: link', EVIL.dataLink, 'board.bad-link'],
    ['java<TAB>script: link', EVIL.tabbedJs, 'board.bad-link'],
    ['an image (stage 3b)', (id: string) => el(id, { type: 'image' }), 'board.unknown-type'],
  ])('%s is refused', (_name, make, rule) => {
    const doc = roomDoc()
    expect(
      scan(
        doc,
        edit(doc, (d) => put(d, 'x1', make('x1'))),
      ).reject,
    ).toBe(rule)
  })

  test('a tombstone that turns into an embeddable is still refused (deleted marks use the same rules)', () => {
    const doc = roomDoc(['a1'])
    const r = scan(
      doc,
      edit(doc, (d) => put(d, 'a1', { ...EVIL.embeddable('a1'), isDeleted: true })),
    )
    expect(r.reject).toBe('board.forbidden-type')
  })

  test('an element over 64 KiB is refused', () => {
    const doc = roomDoc()
    const big = el('a1', {
      type: 'text',
      text: 'x'.repeat(9000),
      originalText: 'y'.repeat(9000),
      customData: undefined,
    })
    ;(big as Record<string, unknown>).pad = 'z'.repeat(70 * 1024)
    expect(
      scan(
        doc,
        edit(doc, (d) => put(d, 'a1', big)),
      ).reject,
    ).toBe('board.too-large')
  })
})

describe('the server client number and removing keys', () => {
  test('a person’s update with items of the server client is refused; the room’s own is not', () => {
    const u = craft(BOARD_SERVER_CLIENT, 0, [anyItem([{ key: 'a1', val: el('a1') }])])
    expect(scan(roomDoc(), u, 'person').reject).toBe('board.server-client')
    expect(scan(roomDoc(), u, 'room').reject).toBeNull()
  })

  test('removing a key (deleting its live item without a new one) is refused; overwriting and tombstones are not', () => {
    const doc = roomDoc(['a1', 'b2'])
    expect(
      scan(
        doc,
        edit(doc, (d) => boardKv(d).deleteMany(['a1'])),
      ).reject,
    ).toBe('board.key-removed')
    expect(
      scan(
        doc,
        edit(doc, (d) => put(d, 'a1', { ...el('a1'), isDeleted: true, version: 2 })),
      ).reject,
    ).toBeNull()
    // 消す印だけを手で書いた更新（今の項目を消す）。
    const id = liveId(doc, 'b2')
    const dsOnly = craft(77, 0, [], new Map([[id.client, [[id.clock, 1]]]]))
    expect(scan(doc, dsOnly).reject).toBe('board.key-removed')
    // 大きな範囲で消しても同じ（索引の側から探す道）。
    const wide = craft(77, 0, [], new Map([[id.client, [[0, 1_000_000]]]]))
    expect(scan(doc, wide).reject).toBe('board.key-removed')
    // 部屋が作る打ち消しは、キーを消してよい（保留の確かめで、決まりに合わない値を消す）。
    expect(scan(doc, dsOnly, 'room').reject).toBeNull()
  })

  test('a set and a delete of one key in one transaction: refused at once (the new item arrives deleted)', () => {
    const doc = roomDoc(['a1'])
    const u = edit(doc, (d) =>
      d.transact(() => {
        put(d, 'a1', { ...el('a1'), version: 2 })
        boardKv(d).deleteMany(['a1'])
      }),
    )
    expect(scan(doc, u).reject).toBe('board.key-removed')
    // 新しい項目が、まだ部屋に無い隣の後ろ（保留）なら、それはキーを保つ新しい値に数えない。
    const held = craft(
      77,
      0,
      [anyItem([{ key: 'a1', val: el('a1') }], { origin: { client: 999, clock: 0 } })],
      new Map([[liveId(doc, 'a1').client, [[liveId(doc, 'a1').clock, 1]]]]),
    )
    expect(scan(doc, held).reject).toBe('board.key-removed')
  })

  test('keysStillHeld looks at the probe after applying', () => {
    const doc = roomDoc(['a1'])
    const probe = new Y.Doc()
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc))
    expect(keysStillHeld(probe, ['a1'])).toBeNull()
    expect(keysStillHeld(probe, ['zz'])).toBe('board.key-removed')
    expect(keysStillHeld(new Y.Doc(), ['a1'])).toBe('board.key-removed')
    const fine = edit(doc, (d) => put(d, 'a1', { ...el('a1'), version: 3 }))
    Y.applyUpdate(probe, fine)
    expect(keysStillHeld(probe, scan(doc, fine).keysToKeep)).toBeNull()
  })

  test('deleting an item that is already deleted is not a key removal', () => {
    const doc = roomDoc(['a1'])
    const first = liveId(doc, 'a1')
    put(doc, 'a1', { ...el('a1'), version: 2 })
    const ds = craft(77, 0, [], new Map([[first.client, [[first.clock, 1]]]]))
    expect(scan(doc, ds).reject).toBeNull()
  })

  test('deleted marks (ContentDeleted) on the elements array are accepted; on another root or keyed they are refused', () => {
    expect(scan(roomDoc(), craft(77, 0, [deletedItem(1)])).reject).toBeNull()
    expect(scan(roomDoc(), craft(77, 0, [deletedItem(1, { root: 'other' })])).reject).toBe('board.unknown-root')
    expect(scan(roomDoc(), craft(77, 0, [deletedItem(1, { key: 'a1' })])).reject).toBe('board.not-array-entry')
  })
})

describe('holds and the element count', () => {
  test('hold names round-trip and other names do not decode', () => {
    const ranges = new Map([
      [5, { from: 1, to: 9 }],
      [7, { from: 0, to: 0 }],
    ])
    expect(decodeBoardHold(encodeBoardHold(ranges))).toEqual(ranges)
    expect(decodeBoardHold('doc.unresolved@5:1-9')).toBeNull()
  })

  test('a held item that lands with a bad value is deleted after it lands', () => {
    const rules = boardRules(10)
    const doc = roomDoc(['a1'])
    const late = new Y.Doc()
    late.clientID = 500
    put(late, 'k1', el('k1'))
    const first = Y.encodeStateAsUpdate(late)
    const sv = Y.encodeStateVector(late)
    put(late, 'k1', EVIL.jsLink('k1'))
    const second = Y.encodeStateAsUpdate(late, sv)
    // 後の分が先に届く: 隣（k1 の最初の項目）が無いので保留。
    const v = rules.check({ update: second, decoded: Y.decodeUpdate(second), doc, source: 'person' })
    expect(v).toMatchObject({ verdict: 'hold' })
    Y.applyUpdate(doc, second)
    expect(checkStoredBoardRange(doc, 500, { from: 1, to: 1 })).toBeNull() // まだ当たっていない
    Y.applyUpdate(doc, first)
    const after = rules.afterApply?.({
      update: first,
      doc,
      source: 'person',
      rev: 2,
      seq: 2,
      held: [{ seq: 1, rule: (v as { rule: string }).rule, rev: 1 }],
    })
    expect(after?.resolved).toEqual([1])
    expect(after?.updates).toHaveLength(1)
    Y.applyUpdate(doc, (after?.updates ?? [])[0] as Uint8Array)
    expect(boardKv(doc).get('k1')).toBeUndefined()
  })

  test('countLiveElements counts live items that are not tombstones (duplicates count once each)', () => {
    const doc = roomDoc(['a1', 'b2', 'c3'])
    put(doc, 'b2', { ...el('b2'), isDeleted: true })
    expect(countLiveElements(doc)).toBe(2)
    push(doc, { key: 'a1', val: { ...el('a1'), version: 2 } }) // 重なり（生きた項目が2つ）
    expect(countLiveElements(doc)).toBe(3)
    expect(countLiveElements(new Y.Doc())).toBe(0)
  })

  test('after apply, the room deletes the older of two live items of a key (delete marks only); the value stays', () => {
    const rules = boardRules(10)
    const doc = roomDoc(['a1', 'b2'])
    push(doc, { key: 'a1', val: { ...el('a1'), version: 9 } })
    expect(boardKv(doc).duplicateKeys()).toEqual(['a1'])
    const after = rules.afterApply?.({ update: new Uint8Array(), doc, source: 'person', rev: 2, seq: 2, held: [] })
    expect(after?.updates).toHaveLength(1)
    const u = after!.updates[0]!
    expect(Y.decodeUpdate(u).structs).toEqual([])
    expect(scan(doc, u, 'room').reject).toBeNull()
    Y.applyUpdate(doc, u)
    expect(boardKv(doc).duplicateKeys()).toEqual([])
    expect((boardKv(doc).get('a1') as { version: number }).version).toBe(9)
    expect(rules.afterApply?.({ update: u, doc, source: 'room', rev: 3, seq: 3, held: [] })).toBeUndefined()
  })
})

describe('a hostile update cannot make the scan slow', () => {
  test('many delete ranges (own and the room’s) with many entries and items: scanned quickly', () => {
    // 部屋: 1人が 2,000要素を 20回書き直した（消えた項目がたくさん、生きた項目が 2,000）。
    const doc = new Y.Doc()
    doc.clientID = 42
    for (let r = 0; r < 20; r++)
      boardKv(doc).setMany(Array.from({ length: 2000 }, (_, i) => [`e${i}`, el(`e${i}`)] as const))
    // 更新: 新しい 3,000要素（項目 3,000、隣は同じ更新の中）と、自分の番号の 6万の範囲・部屋の消えた所の 6万の範囲。
    const items = Array.from({ length: 3000 }, (_, i) =>
      anyItem([{ key: `n${i}`, val: el(`n${i}`) }], i === 0 ? {} : { origin: { client: 77, clock: i - 1 } }),
    )
    const own: [number, number][] = Array.from({ length: 60_000 }, (_, i) => [5000 + i * 2, 1])
    const room: [number, number][] = Array.from({ length: 60_000 }, () => [0, 50_000]) // 同じ範囲を何度も（生きた項目も入る）
    const u = craft(
      77,
      0,
      items,
      new Map([
        [77, own],
        [42, room],
      ]),
    )
    const t0 = performance.now()
    const r = scan(doc, u)
    const ms = performance.now() - t0
    // 部屋の消えた所だけでなく、生きた項目も範囲に入るので、キーを消す更新として断る（断る前に全部をたどらない）。
    expect(r.reject).toBe('board.key-removed')
    expect(ms).toBeLessThan(2000)
    // 生きた項目を範囲に入れない形（消えた所だけ）なら、通る。それでも速い。
    const firstLive = Math.min(
      ...boardKv(doc)
        .liveIds('e0')
        .map((id) => id.clock),
    )
    const deadOnly = craft(
      77,
      0,
      items,
      new Map([
        [77, own],
        [42, Array.from({ length: 60_000 }, (): [number, number] => [0, firstLive])],
      ]),
    )
    const t1 = performance.now()
    expect(scan(doc, deadOnly).reject).toBeNull()
    expect(performance.now() - t1).toBeLessThan(2000)
  })
})

describe('the scan does not change the room document', () => {
  test('no root is created and no state changes while scanning', () => {
    const doc = new Y.Doc()
    const before = Y.encodeStateAsUpdate(doc)
    scan(doc, craft(77, 0, [anyItem([{ key: 'a1', val: el('a1') }])]))
    scan(doc, craft(77, 0, [anyItem([{ key: 'a1', val: el('a1') }], { root: 'other' })]))
    scan(doc, craft(77, 0, [], new Map([[5, [[0, 3]]]])))
    expect([...doc.share.keys()]).toEqual([])
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })
})
