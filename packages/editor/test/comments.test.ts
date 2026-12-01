// コメントの位置と印（T2a-8）。位置は Yjs の相対の位置で、本文の外に持つ。画面のエディターを happy-dom に置き、
// 2人のページを部屋の Y.Doc でつなぐ（editor.test.ts と同じやり方）。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { isCommentAnchor } from '../src/anchor'
import { type CommentMark, type CommentTarget, createDocEditor } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())

const START = '最初の段落です。ここに大事な言葉があります。\n\n二つめの段落です。\n'
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

function makeRoom(markdown = START) {
  const room = new Y.Doc()
  const tab = addTab(room, 'タブ1')
  docModel.insert(tabBody(room, tab), 0, assignIds(parseMarkdown(markdown)))
  return { room, tab }
}

function join(room: Y.Doc, tabId: string, opts: { editable?: boolean } = {}) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
  const toRoom = (u: Uint8Array, origin: unknown) => {
    if (origin !== room) Y.applyUpdate(room, u, doc)
  }
  const fromRoom = (u: Uint8Array, origin: unknown) => {
    if (origin !== doc) Y.applyUpdate(doc, u, room)
  }
  doc.on('update', toRoom)
  room.on('update', fromRoom)
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId, label: '本文', ...opts })
  const pm = editorOf.get(ed)!
  cleanup.push(() => {
    ed.destroy()
    room.off('update', fromRoom)
    element.remove()
  })
  const at = (text: string) => {
    let pos = -1
    pm.state.doc.descendants((node, p) => {
      if (pos < 0 && node.isText && node.text!.includes(text)) pos = p + node.text!.indexOf(text)
    })
    if (pos < 0) throw new Error(`text not found: ${text}`)
    return pos
  }
  return {
    ed,
    pm,
    doc,
    element,
    at,
    select(text: string) {
      const p = at(text)
      pm.commands.setTextSelection({ from: p, to: p + text.length })
    },
    /** 手元で打つ（キーと同じ取引）。 */
    typeAt(pos: number, text: string) {
      pm.view.dispatch(pm.state.tr.insertText(text, pos))
    },
    deleteText(text: string) {
      const p = at(text)
      pm.view.dispatch(pm.state.tr.delete(p, p + text.length))
    },
    /** 印の付いた字（DOM の上で）。 */
    marked(id: string) {
      return [...element.querySelectorAll(`[data-comment-thread="${id}"]`)].map((n) => n.textContent).join('')
    },
    /** 印の範囲の字（エディターの状態から）。 */
    range(id: string) {
      const before = pm.state.selection
      if (!ed.revealComment(id)) return null
      const { from, to } = pm.state.selection
      const text = pm.state.doc.textBetween(from, to, '\n', ' ')
      pm.view.dispatch(pm.state.tr.setSelection(before))
      return text
    },
  }
}

function target(page: ReturnType<typeof join>, text: string): CommentTarget {
  page.select(text)
  const t = page.ed.commentTarget()
  if (!t) throw new Error('no target')
  return t
}

describe('a comment on selected text (T2a-8)', () => {
  test('the target has a relative-position anchor, the quote and the block ID; it round-trips through JSON', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const t = target(a, '大事な言葉')
    expect(t.quote).toBe('大事な言葉')
    expect(typeof t.blockId).toBe('string')
    expect(isCommentAnchor(t.anchor)).toBe(true)
    expect(t.anchor.start.assoc).toBe(0)
    expect(t.anchor.end.assoc).toBe(-1)
    const stored = JSON.parse(JSON.stringify(t.anchor))
    const b = join(room, tab)
    b.ed.setCommentMarks([{ id: 'th1', anchor: stored }])
    expect(b.marked('th1')).toBe('大事な言葉')
    expect([...b.ed.liveComments()]).toEqual(['th1'])
  })

  test('two threads on the same words both report a position (T2b-13: the DOM keeps only one of the two IDs)', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const t = target(a, '大事な言葉')
    a.ed.setCommentMarks([
      { id: 'th1', anchor: t.anchor },
      { id: 'th2', anchor: t.anchor },
    ])
    const tops = a.ed.commentTops()
    expect([...tops.keys()].sort()).toEqual(['th1', 'th2'])
    expect(tops.get('th1')).toBe(tops.get('th2'))
    a.ed.setCommentMarks([])
    expect(a.ed.commentTops().size).toBe(0)
  })

  test('nothing selected, or only whitespace, gives no target', () => {
    const { room, tab } = makeRoom('前   後\n')
    const a = join(room, tab)
    a.pm.commands.setTextSelection(a.at('前') + 1)
    expect(a.ed.commentTarget()).toBe(null)
    const p = a.at('前') + 1
    a.pm.commands.setTextSelection({ from: p, to: p + 3 })
    expect(a.ed.commentTarget()).toBe(null)
  })

  test('another person typing right before (and right after) the text: the mark stays on the same characters', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const b = join(room, tab)
    const t = target(a, '大事な言葉')
    const marks: CommentMark[] = [{ id: 'th1', anchor: t.anchor }]
    a.ed.setCommentMarks(marks)
    b.ed.setCommentMarks(marks)
    // ちょうど境に打つ（範囲を広げない）。
    b.typeAt(b.at('大事な言葉'), 'とても')
    b.typeAt(b.at('大事な言葉') + '大事な言葉'.length, '（注）')
    // 段落の頭に打つ。
    b.typeAt(b.at('ここに'), '前置き。')
    for (const page of [a, b]) {
      expect(page.marked('th1')).toBe('大事な言葉')
      expect(page.range('th1')).toBe('大事な言葉')
    }
    expect(a.pm.state.doc.textContent).toContain('とても大事な言葉（注）')
  })

  test('typing at the boundary on my own page also keeps the mark on the same characters', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const b = join(room, tab)
    const t = target(a, '大事な言葉')
    a.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    b.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    a.typeAt(a.at('大事な言葉'), 'X')
    a.typeAt(a.at('大事な言葉') + 5, 'Y')
    expect(a.marked('th1')).toBe('大事な言葉')
    expect(b.marked('th1')).toBe('大事な言葉')
    // 手元の印（写しでずらしたもの）と、Yjs から読み直した印が同じ。
    a.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    expect(a.marked('th1')).toBe('大事な言葉')
  })

  test('when another person deletes the text, the mark is gone and the change is announced', async () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const b = join(room, tab)
    const t = target(a, '大事な言葉')
    a.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    await Promise.resolve() // 印を付けたことの知らせ（空 → th1）を先に済ませる。
    let announced = 0
    a.ed.on('comments', () => announced++)
    b.deleteText('大事な言葉')
    await Promise.resolve()
    expect(a.ed.liveComments().size).toBe(0)
    expect(a.marked('th1')).toBe('')
    expect(announced).toBe(1)
    // 同じ位置を、後から開いた人が読んでも、消えたまま。
    const c = join(room, tab)
    c.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    expect(c.ed.liveComments().size).toBe(0)
  })

  test('when I delete the text myself, the mark is gone too; deleting part of it shrinks the mark', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const b = join(room, tab)
    const one = target(a, '大事な言葉')
    const two = target(a, '二つめの段落')
    const marks = [
      { id: 'th1', anchor: one.anchor },
      { id: 'th2', anchor: two.anchor },
    ]
    a.ed.setCommentMarks(marks)
    b.ed.setCommentMarks(marks)
    a.deleteText('大事な言葉')
    a.deleteText('二つ')
    expect([...a.ed.liveComments()]).toEqual(['th2'])
    expect(a.marked('th2')).toBe('めの段落')
    expect([...b.ed.liveComments()]).toEqual(['th2'])
    expect(b.marked('th2')).toBe('めの段落')
  })

  test('the whole paragraph removed (for example by an agent rebuilding it) leaves the mark gone', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const t = target(a, '大事な言葉')
    a.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    const body = tabBody(room, tab)
    room.transact(() => body.delete(0, 1))
    expect(a.ed.liveComments().size).toBe(0)
  })

  test('a selection across two paragraphs is one mark over both', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const from = a.at('あります')
    const to = a.at('二つめ') + 3
    a.pm.commands.setTextSelection({ from, to })
    const t = a.ed.commentTarget()!
    expect(t.quote).toBe('あります。\n二つめ')
    const b = join(room, tab)
    b.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    expect(b.range('th1')).toBe('あります。\n二つめ')
  })

  test('anchors from someone else are checked: bad shapes are ignored, never thrown', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const good = target(a, '大事な言葉').anchor
    const bad: unknown[] = [
      null,
      'x',
      { v: 2, start: good.start, end: good.end },
      { ...good, extra: 1 },
      { v: 1, start: {}, end: good.end },
      { v: 1, start: { item: { client: -1, clock: 0 } }, end: good.end },
      { v: 1, start: { item: { client: 2 ** 40, clock: 0 } }, end: good.end },
      { v: 1, start: { item: { client: 1, clock: 0, x: 1 } }, end: good.end },
      { v: 1, start: { item: { client: 1, clock: 0 }, assoc: 5 }, end: good.end },
      // 形は正しいが、この文書に無い字を指す。
      {
        v: 1,
        start: { item: { client: 123456, clock: 9 }, assoc: 0 },
        end: { item: { client: 123456, clock: 12 }, assoc: -1 },
      },
      // 前後が逆。
      { v: 1, start: good.end, end: good.start },
    ]
    for (const anchor of bad.slice(0, 9)) expect(isCommentAnchor(anchor)).toBe(false)
    const marks = bad.map((anchor, i) => ({ id: `bad${i}`, anchor }))
    expect(() => a.ed.setCommentMarks([...marks, { id: 'ok', anchor: good }])).not.toThrow()
    expect([...a.ed.liveComments()]).toEqual(['ok'])
  })

  test('an anchor naming a root type the document does not have is ignored and adds nothing to the page Y.Doc', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const good = target(a, '大事な言葉').anchor
    const roots = () => [...a.doc.share.keys()].sort()
    const before = roots()
    const sent: Uint8Array[] = []
    const watch = (u: Uint8Array) => sent.push(u)
    a.doc.on('update', watch)
    for (const name of ['見知らぬ型', '__proto__', 'x'.repeat(64)]) {
      a.ed.setCommentMarks([
        { id: 'named', anchor: { v: 1, start: { tname: name, assoc: 0 }, end: { tname: name, assoc: -1 } } },
        { id: 'half', anchor: { v: 1, start: good.start, end: { tname: name, assoc: -1 } } },
        { id: 'ok', anchor: good },
      ])
      expect([...a.ed.liveComments()]).toEqual(['ok'])
    }
    a.doc.off('update', watch)
    expect(roots()).toEqual(before)
    expect(sent.length).toBe(0)
  })

  test('after edits from others, the marks equal a full re-read (only touched marks are read again)', () => {
    const md =
      `${Array.from({ length: 12 }, (_, i) => `段落${i}の文です。印を付ける言葉${i}があります。`).join('\n\n')}\n`
    const { room, tab } = makeRoom(md)
    const a = join(room, tab)
    const b = join(room, tab)
    const marks: CommentMark[] = []
    for (let i = 0; i < 12; i++) marks.push({ id: `w${i}`, anchor: target(a, `言葉${i}`).anchor })
    // 段落をまたぐ印。
    const from = a.at('言葉3')
    const to = a.at('段落5の')
    a.pm.commands.setTextSelection({ from, to: to + 3 })
    marks.push({ id: 'span', anchor: a.ed.commentTarget()!.anchor })
    a.ed.setCommentMarks(marks)
    const marksState = () => {
      const plugin = a.pm.state.plugins.find((p) =>
        (p.spec.key as unknown as { key?: string })?.key?.startsWith('commentMarks'),
      )
      const deco = (
        plugin!.getState(a.pm.state) as { deco: { find(): { from: number; to: number; spec: { threadId: string } }[] } }
      ).deco
      return deco
        .find()
        .map((d) => `${d.spec.threadId}:${d.from}-${d.to}`)
        .sort()
    }
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let step = 0; step < 150; step++) {
      const size = b.pm.state.doc.content.size
      const pos = 1 + rnd(Math.max(1, size - 2))
      const kind = rnd(4)
      const tr = b.pm.state.tr
      try {
        if (kind === 0) tr.insertText('字', pos)
        else if (kind === 1) tr.delete(pos, Math.min(size - 1, pos + 1 + rnd(6)))
        else if (kind === 2 && b.pm.state.doc.resolve(pos).parent.isTextblock) tr.split(pos)
        else tr.insertText('ああ', pos)
        b.pm.view.dispatch(tr)
      } catch {
        continue
      }
      const incremental = marksState()
      a.ed.setCommentMarks(marks)
      expect(incremental).toEqual(marksState())
    }
    // 打たれた後も、印は残っている（全部が消えてはいない）。
    expect(a.ed.liveComments().size > 0).toBe(true)
  })

  test('a read-only page can make a comment target, and marks never change the document or the undo history', () => {
    const { room, tab } = makeRoom()
    const reader = join(room, tab, { editable: false })
    const before = Y.encodeStateVector(room)
    const t = target(reader, '大事な言葉')
    reader.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor, active: true }])
    expect(reader.marked('th1')).toBe('大事な言葉')
    expect(reader.element.querySelector('.doc-comment-active')?.getAttribute('data-comment-thread')).toBe('th1')
    expect(Y.encodeStateVector(room)).toEqual(before)
    const writer = join(room, tab)
    writer.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    writer.ed.run({ type: 'undo' })
    expect(Y.encodeStateVector(room)).toEqual(before)
    expect(writer.marked('th1')).toBe('大事な言葉')
  })

  test('revealComment selects the marked text; an unknown thread is false', () => {
    const { room, tab } = makeRoom()
    const a = join(room, tab)
    const t = target(a, '大事な言葉')
    a.pm.commands.setTextSelection(1)
    a.ed.setCommentMarks([{ id: 'th1', anchor: t.anchor }])
    expect(a.ed.revealComment('th1')).toBe(true)
    const { from, to } = a.pm.state.selection
    expect(a.pm.state.doc.textBetween(from, to)).toBe('大事な言葉')
    expect(a.ed.revealComment('nope')).toBe(false)
  })
})
