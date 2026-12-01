// 日本語入力の確定の後に戻す所（SPEC v07 5.5 の L13。TF-3）。戻すのは、その人がその入力で変えた所だけで、相手の字には
// 触らない。自分の分だけで決まりを越えるときだけ戻し、戻した字は onNarrowRevert で渡す。迷ったら戻さない。
// 2人の場面は、エディターの文書（a）と、相手の文書（b）を、更新の受け渡しでつないで作る（部屋は通さない）。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { createDocEditor, type EditorNarrow } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const CHILDREN: Record<'line' | 'text', Record<string, string[]>> = {
  line: { '': ['paragraph'], paragraph: ['text'] },
  text: { '': ['paragraph'], paragraph: ['text', 'hardBreak'] },
}
const narrowFor = (kind: 'line' | 'text', maxChars?: number): EditorNarrow => ({
  allowsChild: (ancestors, child) => (CHILDREN[kind][ancestors.at(-1) ?? ''] ?? []).includes(child),
  allowsMark: () => false,
  ...(kind === 'line' ? { maxBlocks: 1 } : {}),
  ...(maxChars !== undefined ? { maxChars } : {}),
})

const SETTLE = 120
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** a（エディター）と b（相手）。`hold` の間は、両向きの更新をためる。 */
function pair(markdown: string, narrow: EditorNarrow) {
  const a = new Y.Doc()
  const tabId = addTab(a, '欄')
  if (markdown) docModel.insert(tabBody(a, tabId), 0, assignIds(parseMarkdown(markdown)))
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const toB: Uint8Array[] = []
  const toA: Uint8Array[] = []
  /** a から出ていった更新（画面から出る更新）。 */
  const outgoing: Uint8Array[] = []
  let hold = false
  a.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return
    outgoing.push(u)
    if (hold) toB.push(u)
    else Y.applyUpdate(b, u, 'remote')
  })
  b.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return
    if (hold) toA.push(u)
    else Y.applyUpdate(a, u, 'remote')
  })
  const element = document.createElement('div')
  document.body.appendChild(element)
  const reverted: string[] = []
  const events: string[] = []
  const ed = createDocEditor({ element, doc: a, tabId, narrow, onNarrowRevert: (t) => reverted.push(t) })
  for (const e of ['narrowed', 'notAllowed', 'tooLong'] as const) ed.on(e, () => events.push(e))
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  const pm = editorOf.get(ed)!
  const dom = pm.view.dom
  return {
    a,
    b,
    tabId,
    ed,
    pm,
    events,
    reverted,
    outgoing,
    hold: () => {
      hold = true
    },
    deliverToA: () => {
      for (const u of toA.splice(0)) Y.applyUpdate(a, u, 'remote')
    },
    deliverToB: () => {
      for (const u of toB.splice(0)) Y.applyUpdate(b, u, 'remote')
    },
    release: () => {
      hold = false
      for (const u of toA.splice(0)) Y.applyUpdate(a, u, 'remote')
      for (const u of toB.splice(0)) Y.applyUpdate(b, u, 'remote')
    },
    compose: {
      start: () => dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true })),
      end: (data = '') => dom.dispatchEvent(new CompositionEvent('compositionend', { data, bubbles: true })),
    },
    type: (text: string) => pm.view.dispatch(pm.state.tr.insertText(text, pm.state.selection.from)),
    /** 選んだ所を、字で置き換える。 */
    replace: (text: string) =>
      pm.view.dispatch(pm.state.tr.insertText(text, pm.state.selection.from, pm.state.selection.to)),
    end: () => pm.commands.setTextSelection(pm.state.doc.content.size - 1),
    text: (doc: Y.Doc) =>
      tabBody(doc, tabId)
        .toString()
        .replace(/<[^>]*>/g, '|'),
  }
}

/**
 * 画面の日本語入力の守り（web の doc/ime-guard.ts）と同じ時の並びで、相手の更新をためて当てる: 変換の間はためる。
 * 確定の知らせ（compositionend。エディターは queueMicrotask で知らせる）から 40 ms 後に当てる。ただし、戻すかを見る直前の
 * 知らせ（beforeInputCheck）が来たら、そこで当てる（`early: false` で、直す前の守りのまね）。
 */
function guardLike(p: ReturnType<typeof pair>, early = true) {
  p.hold()
  let held = true
  const release = () => {
    if (!held) return
    held = false
    p.release()
  }
  p.ed.on('compositionend', () => setTimeout(release, 40))
  if (early) p.ed.on('beforeInputCheck', () => (p.ed.isComposing() ? undefined : release()))
  return release
}

/** 相手（b）が、段落 `index` の文の頭に字を足す。 */
function peerTypes(b: Y.Doc, tabId: string, text: string, index = 0, at = 0) {
  const p = tabBody(b, tabId).get(index) as Y.XmlElement
  const t = p.get(0) as Y.XmlText | undefined
  if (t) t.insert(at, text)
  else p.insert(0, [new Y.XmlText(text)])
}

/** 相手の字（ID で見る）: b が足した字のうち、a の文書で消えているものの数。 */
function peerCharsGone(a: Y.Doc, peer: number): number {
  const ds = Y.createDeleteSetFromStructStore(a.store)
  let n = 0
  for (const s of (a.store as unknown as { clients: Map<number, (Y.Item | Y.GC)[]> }).clients.get(peer) ?? []) {
    if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString)) continue
    for (let i = 0; i < s.length; i++) if (Y.isDeleted(ds, Y.createID(peer, s.id.clock + i))) n++
  }
  return n
}

/** 判定 (b): a から出ていった更新の消す印に、相手（peer）の項目が入っていない。 */
function outgoingDeletes(outgoing: Uint8Array[], peer: number): number {
  let n = 0
  for (const u of outgoing) {
    const { ds } = Y.decodeUpdate(u) as unknown as {
      ds: { clients: Map<number, { clock: number; len: number }[]> }
    }
    for (const r of ds.clients.get(peer) ?? []) n += r.len
  }
  return n
}

describe('after Japanese input, only what this person changed is taken back (SPEC v07 L13)', () => {
  test('(a) the other person’s words arrive during the input and pass the limit: nothing is taken back, no word is lost', async () => {
    const p = pair('12345', narrowFor('text', 10))
    p.end()
    p.compose.start()
    p.type('に')
    // 確定と、戻すかどうかを見るまでの間に、相手の 5 字が届いて、上限（10）を越える。
    peerTypes(p.b, p.tabId, 'ABCDE')
    p.compose.end('に')
    await wait(SETTLE)
    // 自分の分（1字）だけなら上限の内: 戻さない（部屋が決める）。
    expect(p.text(p.a)).toContain('ABCDE12345に')
    expect(p.reverted).toEqual([])
    expect(peerCharsGone(p.a, p.b.clientID)).toBe(0)
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
  })

  test('(a) my own input breaks the rule (a second line in a title) while the other person types: only my part goes, theirs stays', async () => {
    const p = pair('題', narrowFor('line'))
    p.end()
    p.compose.start()
    p.type('に')
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.type('ほ')
    // 間に、相手が1つめの段落の頭に足す。
    peerTypes(p.b, p.tabId, '相手の字', 0)
    p.compose.end('ほ')
    await wait(SETTLE)
    expect(p.pm.state.doc.childCount).toBe(1)
    expect(p.text(p.a)).toBe('|相手の字題|')
    expect(peerCharsGone(p.a, p.b.clientID)).toBe(0)
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
    // 戻した自分の字は、知らせに入る（L13 (4)）。
    expect(p.reverted).toEqual(['に\nほ'])
    expect(p.events).toContain('notAllowed')
    // 相手の文書も同じになる。
    expect(p.text(p.b)).toBe(p.text(p.a))
  })

  test('(a) when the other person typed inside the paragraph I made, taking mine back would delete their words: nothing is taken back', async () => {
    const p = pair('題', narrowFor('line'))
    p.end()
    p.compose.start()
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.type('に')
    // 相手が、私の作った2つめの段落に打つ。
    peerTypes(p.b, p.tabId, '相手', 1)
    p.compose.end('に')
    await wait(SETTLE)
    expect(p.text(p.a)).toContain('相手')
    expect(peerCharsGone(p.a, p.b.clientID)).toBe(0)
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
    // 戻さない（部屋の判定に任せる）。自分の字は消えずに残っている。
    expect(p.text(p.a)).toContain('に')
    expect(p.reverted).toEqual([])
  })

  test('(a) both type into the same new empty paragraph at once (y-tiptap rebuilds their words under my name): nothing is taken back', async () => {
    const p = pair('題', narrowFor('line'))
    p.end()
    p.compose.start()
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    // 空の2つめの段落は、相手に届いている。ここから、両向きの更新をためる。
    p.hold()
    p.type('に')
    peerTypes(p.b, p.tabId, 'おお', 1)
    p.release()
    p.type('ほ')
    p.compose.end('ほ')
    await wait(SETTLE)
    // 相手の「お」2字は、文書に残る（戻さない。部屋の判定に任せる）。並びは2人の接続の番号で変わる（作り直しで
    // 「おほおに」のように混ざることもある）ので、字の数で見る。
    const text = p.text(p.a)
    expect([...text].filter((c) => c === 'お')).toHaveLength(2)
    expect(text).toContain('に')
    expect(text).toContain('ほ')
    expect(p.reverted).toEqual([])
    expect(p.text(p.b)).toBe(p.text(p.a))
  })

  // 仕様設計の答え（L13 (2) の足し）: 選んだ字を日本語入力で置き換えている間に、相手が同じ字を消した。戻すと、消した字を
  // 入れ直すことになり、相手が消した字が生き返る。だから戻さない。字は重ならない・生き返らない。
  test('(a) I replace selected words by Japanese input while the other person deletes the same words: nothing comes back to life', async () => {
    const p = pair('題目', narrowFor('line'))
    // 「目」を選ぶ。
    const end = p.pm.state.doc.content.size - 1
    p.pm.commands.setTextSelection({ from: end - 1, to: end })
    p.hold()
    p.compose.start()
    p.replace('に')
    // 自分の入力が決まりを越える（題の欄で段落が分かれる）。
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    // 相手も「目」を消し、それが届く。
    ;((tabBody(p.b, p.tabId).get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(1, 1)
    p.deliverToA()
    p.compose.end('に')
    await wait(SETTLE)
    p.release()
    const text = p.text(p.a)
    expect(text).not.toContain('目')
    expect(text).toContain('題')
    expect(text).toContain('に')
    expect(p.reverted).toEqual([])
    expect(p.text(p.b)).toBe(text)
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
  })

  test('(a) the same replacement with no update from the other person in between is taken back, and the selected words come back once', async () => {
    const p = pair('題目', narrowFor('line'))
    const end = p.pm.state.doc.content.size - 1
    p.pm.commands.setTextSelection({ from: end - 1, to: end })
    p.compose.start()
    p.replace('に')
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.compose.end('に')
    await wait(SETTLE)
    expect(p.text(p.a)).toBe('|題目|')
    expect(p.reverted).toEqual(['に'])
    expect(p.text(p.b)).toBe(p.text(p.a))
  })

  // コードレビュー TF-3 の1往復め（中）: 前からの自分の字を選んで打ち替える間に、相手の字が届いて上限を越える。自分の分だけ
  // なら上限の内（4 → 6）なので戻さない（写しの文書で gc が走ると、自分の分を多く数えて戻していた）。
  test('(a) replacing my older words within the limit while the other person’s word arrives: nothing is taken back', async () => {
    const p = pair('AAAA', narrowFor('text', 6))
    p.pm.commands.setTextSelection({ from: 1, to: 5 })
    p.compose.start()
    p.replace('BBBBBB')
    peerTypes(p.b, p.tabId, 'P')
    p.compose.end('BBBBBB')
    await wait(SETTLE)
    expect(p.text(p.a)).toBe('|PBBBBBB|')
    expect(p.reverted).toEqual([])
    expect(p.text(p.b)).toBe(p.text(p.a))
  })

  // コードレビュー TF-3 の1往復め（中）の再現: 自分の「題」を選んで、変換で「に」＋改行＋「ほ」。その間に、相手が同じ「題」を
  // 消して「相手」を足す。戻すと「題」が生き返る。だから戻さない。
  test('(a) the other person deletes the words I am replacing and adds theirs: the deleted words do not come back', async () => {
    const p = pair('題', narrowFor('line'))
    p.pm.commands.setTextSelection({ from: 1, to: 2 })
    p.hold()
    p.compose.start()
    p.replace('に')
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.type('ほ')
    const t = (tabBody(p.b, p.tabId).get(0) as Y.XmlElement).get(0) as Y.XmlText
    t.delete(0, 1)
    t.insert(0, '相手')
    p.deliverToA()
    p.compose.end('ほ')
    await wait(SETTLE)
    p.release()
    expect(p.text(p.a)).not.toContain('題')
    expect(p.text(p.a)).toContain('相手')
    expect(p.reverted).toEqual([])
    expect(p.text(p.b)).toBe(p.text(p.a))
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
  })

  // コードレビュー TF-3 の2往復め（中）: 守りがためた相手の更新が、戻すかを見た「後」に当たると、相手の更新が届いたことを
  // 知らずに決め、相手が消した字を生き返らせる。戻すかを見る直前（beforeInputCheck）に当ててもらうので、見る時には届いている。
  for (const early of [true, false]) {
    test(`(a) the guard holds the other person’s delete of the words I replace${early ? '' : ' (old guard timing: must fail)'}: the deleted words do not come back`, async () => {
      const p = pair('題', narrowFor('line'))
      guardLike(p, early)
      p.pm.commands.setTextSelection({ from: 1, to: 2 })
      p.compose.start()
      p.replace('に')
      p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
      p.type('ほ')
      const t = (tabBody(p.b, p.tabId).get(0) as Y.XmlElement).get(0) as Y.XmlText
      t.delete(0, 1)
      t.insert(0, '相手')
      p.compose.end('ほ')
      await wait(SETTLE)
      if (early) {
        expect(p.text(p.a)).not.toContain('題')
        expect(p.text(p.a)).toContain('相手')
        expect(p.reverted).toEqual([])
        expect(p.text(p.b)).toBe(p.text(p.a))
        expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
      } else {
        // 直す前の時の並びでは、字が生き返る（このテストが、その道を実際に通っている印）。
        expect(p.text(p.a)).toContain('題')
      }
    })
  }

  test('(a) the guard holds the other person’s words typed inside the paragraph I made: nothing is taken back, their words stay on both sides', async () => {
    const p = pair('題', narrowFor('line'))
    guardLike(p)
    p.end()
    p.compose.start()
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.type('に')
    // 相手は、私の作った2つめの段落を受け取ってから打つ（私の更新は、守りの間も相手へ出ていく）。
    p.deliverToB()
    peerTypes(p.b, p.tabId, '相手', 1)
    p.compose.end('に')
    await wait(SETTLE)
    expect(p.text(p.a)).toContain('相手')
    expect(p.text(p.b)).toContain('相手')
    expect(peerCharsGone(p.a, p.b.clientID)).toBe(0)
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
    expect(p.reverted).toEqual([])
  })

  test('(a) the guard holds the other person’s words elsewhere while my input alone breaks the rule: only my part goes, theirs stays', async () => {
    const p = pair('題', narrowFor('line'))
    guardLike(p)
    p.end()
    p.compose.start()
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.type('に')
    peerTypes(p.b, p.tabId, '相手の字')
    p.compose.end('に')
    await wait(SETTLE)
    expect(p.text(p.a)).toBe('|相手の字題|')
    expect(p.text(p.b)).toBe(p.text(p.a))
    expect(p.reverted).toEqual(['に'])
    expect(peerCharsGone(p.a, p.b.clientID)).toBe(0)
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
  })

  // コードレビュー TF-3 の1往復め（軽）: 確定の後に打った字は、その入力の分に数えない（戻さない）。
  test('(a) a word typed just after the input ends is not taken back with it', async () => {
    const p = pair('題', narrowFor('line'))
    p.end()
    p.compose.start()
    p.type('に')
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.compose.end('に')
    // 変換でないキー → 打つ（確定から 40 ms の見張りの前）。1つめの段落の終わりに打つ。
    p.pm.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }))
    p.pm.view.dispatch(p.pm.state.tr.insertText('x', p.pm.state.doc.child(0).nodeSize - 1))
    await wait(SETTLE)
    expect(p.text(p.a)).toBe('|題x|')
    expect(p.reverted).toEqual(['に'])
  })

  test('(a) when the word typed after the input sits inside the paragraph the input made, nothing is taken back (it would go too)', async () => {
    const p = pair('題', narrowFor('line'))
    p.end()
    p.compose.start()
    p.type('に')
    p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
    p.compose.end('に')
    await wait(30)
    p.type('x')
    await wait(SETTLE)
    expect(p.text(p.a)).toContain('x')
    expect(p.text(p.a)).toContain('に')
    expect(p.reverted).toEqual([])
  })

  test('(a) the old bug: near the limit, the other person’s words arrive between the end of input and the check; my words stay', async () => {
    // TF-2 の 3c の形: 上限 10、始め 8 字。自分が1字ずつ確定（Firefox の形）、相手の 2 字が間に届く。
    const p = pair('12345678', narrowFor('text', 10))
    p.end()
    p.hold()
    for (const ch of ['は', 'る']) {
      p.compose.start()
      p.type(ch)
      p.compose.end(ch)
      await wait(5)
    }
    peerTypes(p.b, p.tabId, 'うめ')
    p.deliverToA()
    await wait(SETTLE)
    // 前の作りは、ここで「は・る」（と、相手の字の一部）を黙って消していた。
    expect(p.text(p.a)).toContain('はる')
    expect(p.text(p.a)).toContain('うめ')
    expect(p.reverted).toEqual([])
    p.release()
    expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
  })

  test('a composition that stays within the rules is kept, and nothing is reported', async () => {
    const p = pair('12', narrowFor('text', 10))
    p.end()
    p.compose.start()
    p.type('日本')
    peerTypes(p.b, p.tabId, 'AB')
    p.compose.end('日本')
    await wait(SETTLE)
    expect(p.text(p.a)).toContain('AB12日本')
    expect(p.reverted).toEqual([])
    expect(p.events).toEqual([])
  })

  test('the doc that is not narrowed is untouched by any of this (no plugin, no reverts)', async () => {
    const a = new Y.Doc()
    const tabId = addTab(a, '欄')
    docModel.insert(tabBody(a, tabId), 0, assignIds(parseMarkdown('題')))
    const element = document.createElement('div')
    document.body.appendChild(element)
    const reverted: string[] = []
    const ed = createDocEditor({ element, doc: a, tabId, onNarrowRevert: (t) => reverted.push(t) })
    cleanup.push(() => {
      ed.destroy()
      element.remove()
    })
    const pm = editorOf.get(ed)!
    pm.commands.setTextSelection(pm.state.doc.content.size - 1)
    pm.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }))
    pm.view.dispatch(pm.state.tr.split(pm.state.selection.from))
    pm.view.dom.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true }))
    await wait(SETTLE)
    expect(pm.state.doc.childCount).toBe(2)
    expect(reverted).toEqual([])
  })
})

// 判定 (c): 2人が、上限の近くで、1字ごとに確定が起きる形で、でたらめに打つ。打った字（文書に入った字）の全部が、
// 「手元の文書に残っている（部屋に届くか、断られれば『保存できなかった文字』に出る）」か「戻した字の知らせに出ている」の
// どちらか。相手の字は1字も消えず、画面から出る更新に相手の項目を消す印が無い。
describe('(c) random typing by two people near the limit, a composition end on every character', () => {
  function rng(seed: number) {
    let s = seed >>> 0
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0
      return s / 2 ** 32
    }
  }
  const KANA = 'あいうえおかきくけこさしすせそ'

  for (const kind of ['text', 'line'] as const) {
    test(`${kind} slot: no word is lost silently, and no word of the other person is deleted`, async () => {
      let reverts = 0
      for (let round = 0; round < 12; round++) {
        const rand = rng(1000 * (kind === 'text' ? 1 : 2) + round)
        const p = pair('あ'.repeat(10), narrowFor(kind, 24))
        p.end()
        const from = Y.getState(p.a.store, p.a.clientID)
        let typed = 0
        for (let step = 0; step < 14; step++) {
          if (rand() < 0.5) p.hold()
          p.compose.start()
          const before = p.pm.state.doc
          p.type(KANA[Math.floor(rand() * KANA.length)]!)
          if (p.pm.state.doc !== before) typed++
          // ときどき、変換の中で段落を分ける（題の欄では決まりの外。本文では通る）。段落の終わりでだけ分ける: 途中で
          // 分けると、後ろの字は「消して新しい段落に作り直す」形になる（人が Enter を押したときの、ふつうの動き。相手の
          // 字も作り直される）ので、字の行方を ID で数えられない。
          const $at = p.pm.state.selection.$from
          if (rand() < 0.2 && $at.parentOffset === $at.parent.content.size)
            p.pm.view.dispatch(p.pm.state.tr.split(p.pm.state.selection.from))
          // 相手が、どこかの段落に打つ（私が作った段落にも）。
          if (rand() < 0.6) {
            const blocks = tabBody(p.b, p.tabId).length
            const index = Math.floor(rand() * blocks)
            const node = tabBody(p.b, p.tabId).get(index) as Y.XmlElement
            const textNode = node.get(0) as Y.XmlText | undefined
            const at = textNode ? Math.floor(rand() * (textNode.length + 1)) : 0
            // 空の段落には打たない（2人が同時に空の段落に字を入れると、y-tiptap が片方の字を消して作り直す。狭める口とは
            // 関わりの無い、文書の画面でも同じ動き。その場面で戻さないことは、上の決まった形のテストで見る）。
            if (textNode && textNode.length > 0)
              peerTypes(
                p.b,
                p.tabId,
                KANA[Math.floor(rand() * KANA.length)]!.repeat(1 + Math.floor(rand() * 3)),
                index,
                at,
              )
          }
          if (rand() < 0.5) p.deliverToA()
          p.compose.end()
          await wait(Math.floor(rand() * 60))
          if (rand() < 0.5) p.release()
        }
        p.release()
        await wait(SETTLE)
        // 自分が打った字（文書に入った字）の行方。
        const me = p.a.clientID
        const ds = Y.createDeleteSetFromStructStore(p.a.store)
        let alive = 0
        for (const s of (p.a.store as unknown as { clients: Map<number, (Y.Item | Y.GC)[]> }).clients.get(me) ?? []) {
          if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString)) continue
          let at = s.id.clock
          for (const ch of s.content.str) {
            if (at >= from && !Y.isDeleted(ds, Y.createID(me, at))) alive++
            at += ch.length
          }
        }
        const told = p.reverted.join('').replace(/\n/g, '').length
        reverts += p.reverted.length
        // 戻して足し直した字（自分が消した字を戻した分）は無い（この試しでは自分は消さない）ので、数は等しい。
        expect({ round, total: alive + told }).toEqual({ round, total: typed })
        expect(peerCharsGone(p.a, p.b.clientID)).toBe(0)
        expect(outgoingDeletes(p.outgoing, p.b.clientID)).toBe(0)
        expect(p.text(p.b)).toBe(p.text(p.a))
        cleanup.pop()!()
      }
      // 題の欄では、戻す場面が実際に起きている（試しが空回りしていない）。
      if (kind === 'line') expect(reverts).toBeGreaterThan(0)
    }, 60_000)
  }
})
