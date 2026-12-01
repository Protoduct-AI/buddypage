// 消されたスライドに打っていた文の見張り（lost.ts）と、「どのスライドにいるか」（presence.ts）。
import { describe, expect, test } from 'bun:test'
import { parseMarkdown } from '@app/editor'
import { createDeck, deleteSlide, setSlotNodes, slotRoot } from '@app/slides'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { type LostText, myTextOn, watchLostText } from './lost'
import { announceSlide, peersBySlide } from './presence'

function pair() {
  const a = new Y.Doc()
  const ids = createDeck(a, [
    { layout: 'content', slots: { title: parseMarkdown('一') } },
    { layout: 'content', slots: { title: parseMarkdown('二') } },
  ])
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const link = { on: true, toA: [] as Uint8Array[], toB: [] as Uint8Array[] }
  a.on('update', (u: Uint8Array, o: unknown) => {
    if (o === 'peer') return
    if (link.on) Y.applyUpdate(b, u, 'peer')
    else link.toB.push(u)
  })
  b.on('update', (u: Uint8Array, o: unknown) => {
    if (o === 'peer') return
    if (link.on) Y.applyUpdate(a, u, 'peer')
    else link.toA.push(u)
  })
  const reconnect = () => {
    link.on = true
    for (const u of link.toB.splice(0)) Y.applyUpdate(b, u, 'peer')
    for (const u of link.toA.splice(0)) Y.applyUpdate(a, u, 'peer')
  }
  return { a, b, ids, link, reconnect }
}

/** 人が欄の段落の終わりに打つ（エディターと同じく、字の項目を足す）。 */
function typeInto(doc: Y.Doc, slideId: string, text: string) {
  const root = slotRoot(doc, slideId, 'body')
  doc.transact(() => {
    if (root.length === 0) {
      const p = new Y.XmlElement('paragraph')
      p.insert(0, [new Y.XmlText()])
      root.insert(0, [p])
    }
    const p = root.get(root.length - 1) as Y.XmlElement
    const t = p.get(0) as Y.XmlText
    t.insert(t.length, text)
  })
}

describe('lost text on a deleted slide', () => {
  test('someone deletes the slide I was typing on: I get back the words I typed (not theirs)', () => {
    const { a, b, ids } = pair()
    const got: LostText[] = []
    const watch = watchLostText(b, (l) => got.push(l))
    setSlotNodes(a, ids[1]!, 'body', parseMarkdown('相手の文')) // ほかの人の文
    watch.touch(ids[1]!)
    typeInto(b, ids[1]!, 'わたしの文')
    deleteSlide(a, ids[1]!)
    expect(got).toEqual([{ slideId: ids[1]!, number: 2, text: 'わたしの文' }])
    watch.stop()
  })

  test('typed while offline, then the delete arrives on reconnecting: still shown', () => {
    const { a, b, ids, link, reconnect } = pair()
    const got: LostText[] = []
    const watch = watchLostText(b, (l) => got.push(l))
    watch.touch(ids[0]!)
    link.on = false
    typeInto(b, ids[0]!, '切れている間の文')
    deleteSlide(a, ids[0]!)
    reconnect()
    expect(got.map((g) => g.text)).toEqual(['切れている間の文'])
    watch.stop()
  })

  test('my own delete, a slide I never touched, and an empty slot say nothing', () => {
    const { a, b, ids } = pair()
    const got: LostText[] = []
    const watch = watchLostText(b, (l) => got.push(l))
    watch.touch(ids[0]!)
    typeInto(b, ids[0]!, '自分で消す')
    deleteSlide(b, ids[0]!) // 自分で消した: 知らせない
    typeInto(b, ids[1]!, '触っていない') // touch していない
    deleteSlide(a, ids[1]!)
    expect(got).toEqual([])
    watch.stop()
  })

  test('myTextOn reads only my own, still-present characters', () => {
    const { a, b, ids } = pair()
    typeInto(b, ids[0]!, 'abc')
    typeInto(a, ids[0]!, 'XYZ')
    const t = slotRoot(b, ids[0]!, 'body').get(0) as Y.XmlElement
    ;(t.get(0) as Y.XmlText).delete(0, 1)
    expect(myTextOn(b, ids[0]!)).toBe('bc')
  })
})

describe('which slide people are on', () => {
  test('only slide IDs of the right shape, and not me or my other tabs', () => {
    const doc = new Y.Doc()
    const me = new Awareness(doc)
    announceSlide(me, 'lAAAAAAAAAA')
    const remote = (clientId: number, state: Record<string, unknown>) => {
      const d = new Y.Doc()
      d.clientID = clientId
      const aw = new Awareness(d)
      aw.setLocalState(state)
      applyAwarenessUpdate(me, encodeAwarenessUpdate(aw, [clientId]), 'remote')
    }
    remote(11, { user: { id: 'u-haruka', name: 'はるか' }, slide: 'lBBBBBBBBBB' })
    remote(12, { user: { id: 'u-mio', name: 'みお' }, slide: '<img src=x>' })
    remote(13, { user: { id: 'u-me', name: 'わたし' }, slide: 'lBBBBBBBBBB' })
    remote(14, { user: { id: 'u-haruka', name: 'はるか' }, slide: 'lBBBBBBBBBB' })
    const by = peersBySlide(me, 'u-me')
    expect([...by.keys()]).toEqual(['lBBBBBBBBBB'])
    expect(by.get('lBBBBBBBBBB')?.map((p) => p.name)).toEqual(['はるか'])
    expect(me.getLocalState()?.slide).toBe('lAAAAAAAAAA')
  })
})
