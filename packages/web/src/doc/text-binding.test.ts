import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { safeName, peopleOf, readPeer } from './presence'
import { diffText, formatBytes, transformIndex, utf8Bytes } from './text-binding'

describe('diffText', () => {
  test('no change is null; plain insert, delete and replace are one change', () => {
    expect(diffText('abc', 'abc')).toBeNull()
    expect(diffText('abc', 'abXc')).toEqual({ index: 2, remove: 0, insert: 'X' })
    expect(diffText('abc', 'ac')).toEqual({ index: 1, remove: 1, insert: '' })
    expect(diffText('abc', 'aYc')).toEqual({ index: 1, remove: 1, insert: 'Y' })
    expect(diffText('', 'こんにちは')).toEqual({ index: 0, remove: 0, insert: 'こんにちは' })
  })

  test('the caret decides where a repeated letter went', () => {
    expect(diffText('ああ', 'あああ', 1)).toEqual({ index: 0, remove: 0, insert: 'あ' })
    expect(diffText('ああ', 'あああ', 3)).toEqual({ index: 2, remove: 0, insert: 'あ' })
    expect(diffText('aaa', 'aa', 0)).toEqual({ index: 0, remove: 1, insert: '' })
  })

  test('a surrogate pair is never split', () => {
    const change = diffText('a😀b', 'a😁b')
    expect(change).toEqual({ index: 1, remove: 2, insert: '😁' })
    const doc = new Y.Doc()
    const text = doc.getText('body')
    text.insert(0, 'a😀b')
    if (change) {
      text.delete(change.index, change.remove)
      text.insert(change.index, change.insert)
    }
    expect(text.toString()).toBe('a😁b')
  })

  test('applying the change to a Y.Text always gives the new value', () => {
    const cases: [string, string, number?][] = [
      ['', 'x'],
      ['hello world', 'hello brave world', 12],
      ['line1\nline2', 'line1\n\nline2', 7],
      ['重複重複', '重複', 0],
      ['abc', ''],
    ]
    for (const [prev, next, caret] of cases) {
      const doc = new Y.Doc()
      const text = doc.getText('body')
      text.insert(0, prev)
      const change = diffText(prev, next, caret)
      if (change) {
        text.delete(change.index, change.remove)
        text.insert(change.index, change.insert)
      }
      expect(text.toString()).toBe(next)
    }
  })
})

describe('transformIndex', () => {
  test('inserts and deletes before the caret move it; after it, they do not', () => {
    expect(transformIndex(5, [{ insert: 'abc' }])).toBe(8)
    expect(transformIndex(5, [{ retain: 7 }, { insert: 'abc' }])).toBe(5)
    expect(transformIndex(5, [{ retain: 1 }, { delete: 2 }])).toBe(3)
    expect(transformIndex(5, [{ retain: 3 }, { delete: 5 }])).toBe(3)
    expect(transformIndex(5, [{ retain: 5 }, { insert: 'x' }])).toBe(5)
  })

  test('matches what Yjs reports for a real remote change', () => {
    const doc = new Y.Doc()
    const text = doc.getText('body')
    text.insert(0, 'こんにちは')
    let delta: { retain?: number; insert?: unknown; delete?: number }[] = []
    text.observe((event) => {
      delta = event.delta as typeof delta
    })
    text.insert(0, 'やあ、')
    expect(transformIndex(2, delta)).toBe(5)
  })
})

describe('sizes', () => {
  test('bytes are counted in UTF-8, and limits read as MiB', () => {
    expect(utf8Bytes('a')).toBe(1)
    expect(utf8Bytes('あ')).toBe(3)
    expect(utf8Bytes('😀')).toBe(4)
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MiB')
    expect(formatBytes(1024 * 1024)).toBe('1 MiB')
    expect(formatBytes(16 * 1024)).toBe('16 KiB')
  })
})

describe('presence', () => {
  test('a peer is read only when user.id is a sane string; other fields are checked or dropped', () => {
    expect(readPeer(1, { user: { id: 'u1' } })).toEqual({
      clientId: 1,
      userId: 'u1',
      name: null,
      kind: 'person',
      cursor: null,
      pointer: null,
    })
    expect(readPeer(1, { user: { id: 'u1', name: ' はるか ' } })?.name).toBe('はるか')
    expect(readPeer(1, { user: { id: 'u1', name: 'a@b.example' } })?.name).toBeNull()
    expect(readPeer(1, { user: { id: 'u1', name: 42 }, name: 'はるか' })?.name).toBeNull()
    expect(Array.from(readPeer(1, { user: { id: 'u1', name: 'あ'.repeat(300) } })?.name ?? '')).toHaveLength(80)
    expect(readPeer(1, { user: 'u1' })).toBeNull()
    expect(readPeer(1, { user: { id: '' } })).toBeNull()
    expect(readPeer(1, { user: { id: 'x'.repeat(200) } })).toBeNull()
    expect(readPeer(1, null)).toBeNull()
    expect(readPeer(1, { user: { id: 'u1' }, pointer: { x: 1, y: Number.NaN } })?.pointer).toBeNull()
    expect(readPeer(1, { user: { id: 'u1' }, pointer: { x: 1e9, y: 0 } })?.pointer).toBeNull()
    expect(readPeer(1, { user: { id: 'u1' }, pointer: { x: -4, y: 9 } })?.pointer).toEqual({ x: -4, y: 9 })
    expect(readPeer(1, { user: { id: 'u1' }, cursor: { anchor: 1, head: 2 } })?.cursor).toBeNull()
    expect(readPeer(1, { user: { id: 'u1', kind: 'agent' } })?.kind).toBe('agent')
    expect(readPeer(1, { user: { id: 'u1', kind: 'boss' }, kind: 'agent' })?.kind).toBe('person')
  })

  test('an email is never used as a name', () => {
    expect(safeName('はるか')).toBe('はるか')
    expect(safeName('  ')).toBeNull()
    expect(safeName('haruka@example.com')).toBeNull()
    expect(safeName(null)).toBeNull()
  })

  test('people are one per user, without me', () => {
    const peers = [
      { clientId: 1, userId: 'u1', name: 'はるか', kind: 'person' as const, cursor: null, pointer: null },
      { clientId: 2, userId: 'u1', name: 'はるか', kind: 'person' as const, cursor: null, pointer: null },
      { clientId: 3, userId: 'me', name: 'うめ', kind: 'person' as const, cursor: null, pointer: null },
      { clientId: 4, userId: 'u2', name: null, kind: 'person' as const, cursor: null, pointer: null },
      { clientId: 5, userId: 'agent-1', name: '下書き係', kind: 'agent' as const, cursor: null, pointer: null },
    ]
    expect(peopleOf(peers, 'me')).toEqual([
      { id: 'u1', name: 'はるか', kind: 'person' },
      { id: 'u2', name: null, kind: 'person' },
      { id: 'agent-1', name: '下書き係', kind: 'agent' },
    ])
  })
})
