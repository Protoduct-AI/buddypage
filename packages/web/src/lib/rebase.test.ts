// TC-2: 当て直しの共通の所（lib/rebase.ts の RebaseJournal）と、スライドの当て直し（slides/rebase.ts）。
// つなぎ口ごとの流れは room-provider-rebase.test.ts。
import { expect, test } from 'bun:test'
import { boardKv } from '@app/board'
import { addSheet, setInput } from '@app/sheet'
import { addSlide, setSlotNodes, slidesKv } from '@app/slides'
import * as Y from 'yjs'
import { boardRebase } from '../board/rebase'
import { sheetRebase } from '../sheet/rebase'
import { slidesRebase } from '../slides/rebase'
import { RebaseJournal } from './rebase'

const REMOTE = Symbol('remote')
const isRemote = (o: unknown) => o === REMOTE
const el = (id: string, x: number) => ({ id, type: 'rectangle', x, y: 0, width: 1, height: 1, version: 1 })

test('the journal keeps keys of local transactions only, forgets what the room acknowledged, and splits unsent by the received clock', () => {
  const doc = new Y.Doc()
  const j = new RebaseJournal(doc, boardRebase, isRemote)
  boardKv(doc).set('a', el('a', 1)) // 時刻 0 → 1
  boardKv(doc).set('b', el('b', 1)) // 1 → 2
  // 部屋から届いた更新（当てただけ）は覚えない。
  const other = new Y.Doc()
  boardKv(other).set('c', el('c', 1))
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), REMOTE)
  expect(j.unsent().sort()).toEqual(['a', 'b'])
  expect(j.unsent(1)).toEqual(['b']) // 部屋は時刻 1 まで（a）を持っていた
  expect(j.unsent(2)).toEqual([])
  j.acknowledge(1)
  expect(j.unsent()).toEqual(['b'])
  j.stop()
  boardKv(doc).set('d', el('d', 1))
  expect(j.unsent()).toEqual(['b'])
})

test('a delete-only transaction counts as sent only when a later item of mine reached the room', () => {
  const doc = new Y.Doc()
  const j = new RebaseJournal(doc, sheetRebase, isRemote)
  const sheet = addSheet(doc, 'S', 3, 3)
  setInput(doc, sheet, 0, 0, 'x')
  const clock = Y.getState(doc.store, doc.clientID)
  setInput(doc, sheet, 0, 0, '') // 消すだけ（時刻は進まない）
  const key = j.unsent().find((k) => k.startsWith('c|cells|'))!
  expect(j.unsent(clock)).toContain(key) // 部屋は、消す前の時刻までしか持っていない
  setInput(doc, sheet, 1, 1, 'later')
  expect(j.unsent(clock + 1)).not.toContain(key) // 後の項目が届いた ＝ 消すだけの取引も届いた
  j.acknowledge(clock + 1)
  expect(j.unsent()).not.toContain(key)
})

test('slides: the order and layout of slides are re-applied; slot text is not, and comes back as text to copy', () => {
  const from = new Y.Doc()
  const id = addSlide(from, { layout: 'title' } as never)
  setSlotNodes(from, id, 'title', [{ type: 'paragraph', content: [{ type: 'text', text: 'mine' }] }] as never)
  const to = new Y.Doc()
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from))
  const j = new RebaseJournal(from, slidesRebase, isRemote)
  slidesKv(from).set(`${id}:l`, { layout: 'title-body' })
  setSlotNodes(from, id, 'title', [{ type: 'paragraph', content: [{ type: 'text', text: 'typed later' }] }] as never)
  const keys = j.unsent()
  expect(keys.some((k) => k.startsWith('t|body:'))).toBe(true)
  const r = slidesRebase.apply(from, to, keys, 'o')
  expect(r).toEqual({ reapplied: 1, dropped: 1, droppedText: 'typed later' })
  expect(slidesKv(to).get(`${id}:l`)).toEqual({ layout: 'title-body' })
})

test('board: a tombstone for an element the new generation does not have is not written', () => {
  const from = new Y.Doc()
  const to = new Y.Doc()
  boardKv(from).set('gone', { ...el('gone', 1), isDeleted: true })
  boardKv(from).set('kept', el('kept', 5))
  boardKv(to).set('kept', el('kept', 5))
  expect(boardRebase.apply(from, to, ['gone', 'kept'], 'o')).toEqual({ reapplied: 0, dropped: 0 })
  expect(boardKv(to).get('gone')).toBeUndefined()
})
