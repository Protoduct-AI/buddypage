// TZ（2026-12-09 の報告「同時入力の字の増減」）: 2人が同じ所に同時に打つと、字が増える・落ちる。
// 2つの画面（createDocEditor を happy-dom に置く）を、遅れのある通（向きごとに 30〜80 ms、順は保つ）でつなぎ、A が "abcdefgh"、
// B が "XYZWVUTS" を同じ所へ交互に打つ（ProseMirror の取引で1字ずつ。打鍵の作り方には頼らない）。最後に、2つの画面が同じで、
// どの字もちょうど1回ずつあることを見る。種は決めてあるので、毎回同じ順で届く。
//
// 原因: 空の段落（Y.XmlElement に子が無い）に2人が同時に最初の字を打つと、2人がそれぞれ Y.XmlText を作り、段落の中に
// Y.XmlText が2つ並ぶ。y-tiptap 3.3.1 は、それを1つに直すとき、(1) 後ろの Y.XmlText を作った人は描くときに中身を前へ写して
// 後ろを消し（mergeNextYText）、(2) 相手は次に打ったとき、段落の文字全部を前の Y.XmlText に書き、後ろを消す
// （updateYFragment）。2人が別々に写すので字が2回入り、消した Y.XmlText にまだ届いていなかった字は消える。Yjs だけでは
// 起きない（下の1つめ）。部屋・送り口も関わらない（ここには無い）。
// 直し: patches/tiptap-y-tiptap-3.3.1.patch で、空の段落を作るときに空の Y.XmlText を1つ入れる（y-tiptap が、文字を
// 全部消した段落に残すのと同じ形）。2人の最初の字は同じ Y.XmlText に入る。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { createDocEditor } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const A = 'abcdefgh'
const B = 'XYZWVUTS'
const RUNS = 30

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

type Start = 'empty-paragraph' | 'enter' | 'empty-tab' | 'after-chip' | 'legacy-empty-paragraph'

/** 部屋の始めの中身。 */
function makeRoom(start: Start) {
  const room = new Y.Doc()
  const tab = addTab(room, '本文')
  const body = tabBody(room, tab)
  const first = parseMarkdown('一行め')
  const nodes: DocNode[] =
    start === 'empty-paragraph'
      ? [...first, { type: 'paragraph' }]
      : start === 'after-chip'
        ? [
            ...first,
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: '宛先 ' },
                { type: 'mention', attrs: { person: 'u_abcdefghij' } },
              ],
            },
          ]
        : start === 'empty-tab'
          ? []
          : first
  if (nodes.length > 0) docModel.insert(body, 0, assignIds(nodes))
  // パッチの前に保存された空の段落（子の無い Y.XmlElement）。
  if (start === 'legacy-empty-paragraph') body.insert(body.length, [new Y.XmlElement('paragraph')])
  return { room, tab }
}

/** 2つの画面を遅れのある通でつなぎ、同時に打つ。最後の本文（部屋の形）と、2つが同じかを返す。 */
function typeAtOnce(seed: number, start: Start, editors: boolean) {
  const r = rng(seed)
  const { room, tab } = makeRoom(start)
  const docs = [new Y.Doc(), new Y.Doc()]
  for (const d of docs) Y.applyUpdate(d, Y.encodeStateAsUpdate(room))
  let now = 0
  const queue: { at: number; to: Y.Doc; u: Uint8Array }[] = []
  const last = new Map<Y.Doc, number>()
  docs.forEach((d, i) => {
    const other = docs[1 - i]!
    d.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'net') return
      const at = Math.max(now + 30 + r() * 50, last.get(other) ?? 0)
      last.set(other, at)
      queue.push({ at, to: other, u })
    })
  })
  const deliver = (until: number) => {
    queue.sort((x, y) => x.at - y.at)
    while (queue.length > 0 && queue[0]!.at <= until) {
      const m = queue.shift()!
      Y.applyUpdate(m.to, m.u, 'net')
    }
  }

  let type: (side: number, ch: string) => void
  if (editors) {
    const pms = docs.map((doc, i) => {
      const element = document.createElement('div')
      document.body.appendChild(element)
      const ed = createDocEditor({
        element,
        doc,
        tabId: tab,
        awareness: new Awareness(doc),
        user: { name: i === 0 ? 'A' : 'B', color: '#111111' },
        label: '本文',
      })
      cleanup.push(() => {
        ed.destroy()
        element.remove()
      })
      return editorOf.get(ed)!
    })
    const toEnd = (i: number) => pms[i]!.commands.setTextSelection(pms[i]!.state.doc.content.size - 1)
    toEnd(0)
    toEnd(1)
    if (start === 'enter') {
      // A が Enter で空の段落を作り、届いてから2人ともそこへ。
      pms[0]!.commands.splitBlock()
      deliver(Number.POSITIVE_INFINITY)
      toEnd(1)
    }
    type = (side, ch) => pms[side]!.view.dispatch(pms[side]!.state.tr.insertText(ch))
  } else {
    // Yjs だけ: 2人とも最後の段落の最初の Y.XmlText に、自分の前の字の後ろ（相対位置）へ入れる。
    const caret: (Y.RelativePosition | null)[] = [null, null]
    type = (side, ch) => {
      const body = tabBody(docs[side]!, tab)
      const para = body.get(body.length - 1) as Y.XmlElement
      let text = para.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText) ?? null
      if (!text) {
        text = new Y.XmlText()
        para.insert(para.length, [text])
      }
      const at = caret[side] ? Y.createAbsolutePositionFromRelativePosition(caret[side]!, docs[side]!) : null
      const index = at?.index ?? text.length
      text.insert(index, ch)
      caret[side] = Y.createRelativePositionFromTypeIndex(text, index + 1)
    }
  }

  // A は 40〜80 ms ごと、B は 10 ms 遅れて 40〜80 ms ごと。打つ前に、その時までに届いた分を当てる。
  let ia = 0
  let ib = 0
  let ta = 0
  let tb = 10
  while (ia < A.length || ib < B.length) {
    const nextA = ia < A.length ? ta : Number.POSITIVE_INFINITY
    const nextB = ib < B.length ? tb : Number.POSITIVE_INFINITY
    now = Math.min(nextA, nextB)
    deliver(now)
    if (now === nextA) {
      type(0, A[ia++]!)
      ta += 40 + r() * 40
    } else {
      type(1, B[ib++]!)
      tb += 40 + r() * 40
    }
  }
  deliver(Number.POSITIVE_INFINITY)
  const [x, y] = docs.map((d) => tabBody(d, tab).toString())
  return { same: x === y, text: (x ?? '').replace(/<[^>]*>/g, '') }
}

/** どの字もちょうど1回ずつか。 */
const eachOnce = (text: string) => [...(A + B)].every((c) => text.split(c).length === 2)

function badRuns(start: Start, editors: boolean) {
  let bad = 0
  for (let seed = 1; seed <= RUNS; seed++) {
    const run = typeAtOnce(seed, start, editors)
    expect(run.same).toBe(true)
    if (!eachOnce(run.text)) bad++
  }
  return bad
}

describe('two people type at the same spot at once over a delayed network', () => {
  test('Yjs alone keeps every character exactly once', () => {
    expect(badRuns('empty-paragraph', false)).toBe(0)
  })

  test('two editors, in an empty paragraph: every character exactly once (was 26 of 30 wrong before the patch)', () => {
    expect(badRuns('empty-paragraph', true)).toBe(0)
  })

  test('two editors, in a paragraph just made with Enter: every character exactly once', () => {
    expect(badRuns('enter', true)).toBe(0)
  })

  test('two editors, in an empty tab: every character exactly once', () => {
    expect(badRuns('empty-tab', true)).toBe(0)
  })

  test('the patch: a new empty paragraph holds one empty Y.XmlText', () => {
    const { room, tab } = makeRoom('empty-paragraph')
    const para = tabBody(room, tab).get(1) as Y.XmlElement
    expect(para.toArray().map((c) => c instanceof Y.XmlText && c.length === 0)).toEqual([true])
  })

  // 見張り（直ったら落ちる）: パッチで防げない形。2人が別々に Y.XmlText を作る所では、まだ字が増える・落ちる。
  // - パッチの前に保存された、子の無い空の段落。
  // - 段落の最後が、チップ（メンション・日付）で終わる所。画面のチップの入れ方は後ろに空白を入れるので、空白を消してから
  //   2人が同時に打つときだけ。
  // 直すには y-tiptap の updateYFragment が並んだ Y.XmlText を1つの文字として扱う必要がある（報告の「残り」）。
  test('watch: still wrong in an empty paragraph stored before the patch, and right after a chip at the end', () => {
    expect(badRuns('legacy-empty-paragraph', true)).toBeGreaterThan(0)
    expect(badRuns('after-chip', true)).toBeGreaterThan(0)
  })
})
