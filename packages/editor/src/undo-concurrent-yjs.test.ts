// TL-6b (B3): does "both replace the same range at once, then both undo at once" duplicate the old text
// with Yjs alone (no editor, no ProseMirror)? Two Y.Docs, each with its own Y.UndoManager tracking its own
// local origin, exactly like @tiptap/y-tiptap's yUndoPlugin (trackedOrigins = the sync plugin key).
// These tests watch the behaviour: they pin what Yjs 13.6.33 does today, so a Yjs upgrade that changes it shows up.
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'

const ORIGIN = 'local-edit'

function pair(initial: string) {
  const a = new Y.Doc()
  const b = new Y.Doc()
  a.getText('t').insert(0, initial)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const ua = new Y.UndoManager(a.getText('t'), { trackedOrigins: new Set([ORIGIN]) })
  const ub = new Y.UndoManager(b.getText('t'), { trackedOrigins: new Set([ORIGIN]) })
  // Exchange everything each side has that the other lacks (= a network that delivers both ways).
  const sync = () => {
    const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
    const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
    Y.applyUpdate(b, toB, 'remote')
    Y.applyUpdate(a, toA, 'remote')
  }
  const replaceAll = (doc: Y.Doc, text: string) =>
    doc.transact(() => {
      const t = doc.getText('t')
      t.delete(0, t.length)
      t.insert(0, text)
    }, ORIGIN)
  return { a, b, ua, ub, sync, replaceAll, text: (d: Y.Doc) => d.getText('t').toString() }
}

describe('TL-6b: concurrent replace, then concurrent undo (Yjs only)', () => {
  test('concurrent undo of a concurrent replace restores the old text TWICE (Yjs behaviour, B3)', () => {
    const p = pair('OLD')
    p.replaceAll(p.a, 'aaa')
    p.replaceAll(p.b, 'bbb')
    p.sync()
    // Both sides converge and both new texts survive (expected).
    expect(p.text(p.a)).toBe(p.text(p.b))
    expect(p.text(p.a).replace('aaa', '').replace('bbb', '')).toBe('')
    p.ua.undo()
    p.ub.undo()
    p.sync()
    expect(p.text(p.a)).toBe(p.text(p.b))
    // Each UndoManager re-inserts the deleted "OLD" as a new item, independently: OLD appears twice.
    expect(p.text(p.a)).toBe('OLDOLD')
  })

  // The undo does NOT have to be concurrent: even when B undoes after A's undo has reached B, OLD comes back twice.
  // Why: Yjs marks "this deleted item was brought back as item X" in `item.redone`, which is local to the doc that
  // undid (yjs/src/structs/Item.js redoItem; never encoded in an update). B's UndoManager still holds the ORIGINAL
  // deleted items, sees `redone === null` for them, and re-inserts its own copy.
  test('the same undo done ONE AFTER THE OTHER (synced in between) ALSO restores the old text twice', () => {
    const p = pair('OLD')
    p.replaceAll(p.a, 'aaa')
    p.replaceAll(p.b, 'bbb')
    p.sync()
    p.ua.undo()
    p.sync()
    // After A's undo: A's "aaa" is gone, OLD is back once, B's "bbb" stays (order depends on client ids).
    expect(p.text(p.b)).toBe(p.text(p.a))
    expect([...p.text(p.b)].sort().join('')).toBe([...'OLDbbb'].sort().join(''))
    p.ub.undo()
    p.sync()
    expect(p.text(p.a)).toBe(p.text(p.b))
    expect(p.text(p.a)).toBe('OLDOLD')
  })

  // Same root cause, no concurrency at all: A replaces OLD, B (after sync) replaces A's text, B undoes (A's text
  // comes back as B's NEW copy), then A undoes. A's UndoManager deletes its ORIGINAL "aaa" items (already deleted)
  // and cannot see B's copy, so "aaa" stays next to the restored OLD.
  test('undo in the reverse order over a remote undo leaves the first text behind (Yjs behaviour)', () => {
    const p = pair('OLD')
    p.replaceAll(p.a, 'aaa')
    p.sync()
    p.replaceAll(p.b, 'bbb') // B now replaces A's text, not OLD
    p.sync()
    p.ub.undo()
    p.sync()
    expect(p.text(p.a)).toBe('aaa')
    p.ua.undo()
    p.sync()
    expect(p.text(p.a)).toBe(p.text(p.b))
    expect(p.text(p.a)).toBe('OLDaaa')
  })

  test('undo in the SAME order as the edits (B, who edited last, undoes and A does not) is clean', () => {
    const p = pair('OLD')
    p.replaceAll(p.a, 'aaa')
    p.sync()
    p.replaceAll(p.b, 'bbb')
    p.sync()
    p.ub.undo()
    p.sync()
    expect(p.text(p.a)).toBe(p.text(p.b))
    expect(p.text(p.a)).toBe('aaa')
  })

  test('concurrent undo of a concurrent DELETE (no insert) also restores twice', () => {
    const p = pair('OLD')
    for (const d of [p.a, p.b]) d.transact(() => d.getText('t').delete(0, 3), ORIGIN)
    p.sync()
    expect(p.text(p.a)).toBe('')
    p.ua.undo()
    p.ub.undo()
    p.sync()
    expect(p.text(p.a)).toBe(p.text(p.b))
    expect(p.text(p.a)).toBe('OLDOLD')
  })

  test('only one side replaces and undoes: no duplicate (the ordinary case is fine)', () => {
    const p = pair('OLD')
    p.replaceAll(p.a, 'aaa')
    p.sync()
    p.ua.undo()
    p.sync()
    expect(p.text(p.b)).toBe('OLD')
  })

  test('also on Y.XmlFragment (the shape the editor stores): a paragraph text deleted by both is restored twice', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const para = new Y.XmlElement('paragraph')
    para.insert(0, [new Y.XmlText('OLD')])
    a.getXmlFragment('f').insert(0, [para])
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const ua = new Y.UndoManager(a.getXmlFragment('f'), { trackedOrigins: new Set([ORIGIN]) })
    const ub = new Y.UndoManager(b.getXmlFragment('f'), { trackedOrigins: new Set([ORIGIN]) })
    const textOf = (d: Y.Doc) => (d.getXmlFragment('f').get(0) as Y.XmlElement).get(0) as Y.XmlText
    for (const [d, s] of [
      [a, 'aaa'],
      [b, 'bbb'],
    ] as const)
      d.transact(() => {
        const t = textOf(d)
        t.delete(0, t.length)
        t.insert(0, s)
      }, ORIGIN)
    const sync = () => {
      const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
      const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
      Y.applyUpdate(b, toB, 'remote')
      Y.applyUpdate(a, toA, 'remote')
    }
    sync()
    ua.undo()
    ub.undo()
    sync()
    expect(textOf(a).toString()).toBe(textOf(b).toString())
    expect(textOf(a).toString()).toBe('OLDOLD')
  })
  // レビュー（1往復め）で足した境の場面: 重なった字だけが、取り消した人数の分だけ並ぶ。
  test('partial overlap: only the characters both deleted come back twice', () => {
    const p = pair('OLD')
    p.a.transact(() => p.a.getText('t').delete(0, 2), ORIGIN) // A deletes "OL"
    p.b.transact(() => p.b.getText('t').delete(1, 2), ORIGIN) // B deletes "LD"
    p.sync()
    expect(p.text(p.a)).toBe('')
    p.ua.undo()
    p.ub.undo()
    p.sync()
    expect(p.text(p.a)).toBe(p.text(p.b))
    expect(p.text(p.a)).toBe('OLLD')
  })

  test('three peers deleting the same text and all undoing: it comes back three times', () => {
    const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()]
    docs[0]!.getText('t').insert(0, 'OLD')
    for (const d of docs.slice(1)) Y.applyUpdate(d, Y.encodeStateAsUpdate(docs[0]!))
    const ums = docs.map((d) => new Y.UndoManager(d.getText('t'), { trackedOrigins: new Set([ORIGIN]) }))
    const syncAll = () => {
      for (const from of docs)
        for (const to of docs)
          if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'remote')
    }
    for (const d of docs) d.transact(() => d.getText('t').delete(0, 3), ORIGIN)
    syncAll()
    for (const um of ums) um.undo()
    syncAll()
    const texts = docs.map((d) => d.getText('t').toString())
    expect(new Set(texts).size).toBe(1)
    expect(texts[0]).toBe('OLDOLDOLD')
  })
})
