// エディターの形の更新の検査（items.ts・rules.ts）。部屋の外で、Yjs の更新を直に作って確かめる。
// 部屋の中を通した確かめは src/room/room-editor.test.ts、本物の workerd は test/workerd/room-editor.test.ts。
import { describe, expect, test } from 'bun:test'
import {
  MAX_TABS,
  addTab,
  assignIds,
  docModel,
  insertTab,
  moveTab,
  parseMarkdown,
  removeTab,
  renameTab,
  tabBody,
} from '@app/editor'
import * as Y from 'yjs'
import { editorStartUpdate } from '../convert/build'
import { plainTextToNodes } from '../convert/plain'
import { readDocContent } from '../read/tabs'
import { decodeHold, editorDocRules, encodeHold } from './rules'
import { scanUpdate } from './items'

const MD = [
  '# 題',
  '',
  '本文 **太字** *斜体* ~~消し~~ `code` [リンク](https://example.com/a) [内](#x)',
  '',
  '- a',
  '  - b',
  '- [ ] c',
  '- [x] d',
  '',
  '1. one',
  '2. two',
  '',
  '| x | y |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '```js',
  'code',
  '```',
  '',
  '> 引用',
  '',
  '---',
  '',
  '![絵](attachment:0123456789abcdef0123456789abcdef)',
].join('\n')

/** 部屋の文書（エディターの形。タブ1つ）と、その上で作った更新を確かめる道具。 */
function setup(md = MD) {
  const room = new Y.Doc()
  Y.applyUpdate(room, editorStartUpdate(room, assignIds(parseMarkdown(md))).update)
  const tab = readDocContent(room).tabs[0]!.id
  /** 部屋の写しの上で編集して、差分だけを返す（画面がつないで送る更新のまね）。 */
  const craft = (fn: (doc: Y.Doc, root: Y.XmlFragment) => void, gc = true): Uint8Array => {
    const doc = new Y.Doc({ gc })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(room))
    const sv = Y.encodeStateVector(doc)
    doc.transact(() => fn(doc, tabBody(doc, tab)))
    return Y.encodeStateAsUpdate(doc, sv)
  }
  const scan = (update: Uint8Array, source: 'person' | 'room' = 'person') =>
    scanUpdate(Y.decodeUpdate(update) as never, room, source)
  const verdict = (update: Uint8Array, source: 'person' | 'room' = 'person') =>
    editorDocRules.check({ update, decoded: Y.decodeUpdate(update), doc: room, source })
  return { room, tab, craft, scan, verdict }
}

const ok = { reject: null, unresolved: new Map() }

describe('updates the editor makes are accepted', () => {
  test('inserting every kind of block, typing, formatting, attribute changes, deleting', () => {
    const t = setup('段落')
    expect(t.scan(t.craft((_d, root) => docModel.insert(root, 1, assignIds(parseMarkdown(MD)))))).toEqual(ok)
    Y.applyUpdate(
      t.room,
      t.craft((_d, root) => docModel.insert(root, 1, assignIds(parseMarkdown(MD)))),
    )
    const blocks = () => docModel.blocks(tabBody(t.room, t.tab))
    const firstText = (doc: Y.Doc) => docModel.texts(docModel.blocks(tabBody(doc, t.tab))[0]!)[0]!
    const cases: [string, (doc: Y.Doc, root: Y.XmlFragment) => void][] = [
      ['type', (d) => firstText(d).insert(1, 'あいう')],
      ['bold', (d) => firstText(d).format(0, 1, { bold: {} })],
      [
        'link',
        (d) =>
          firstText(d).format(0, 1, {
            link: {
              href: 'https://example.com/',
              target: '_blank',
              rel: 'noopener noreferrer nofollow ugc',
              class: null,
              title: null,
            },
          }),
      ],
      ['unlink', (d) => firstText(d).format(0, 1, { link: null })],
      ['delete text', (d) => firstText(d).delete(0, 1)],
      ['heading level', (_d, root) => (docModel.blocks(root)[1] as Y.XmlElement).setAttribute('level', 3)],
      ['remove attribute', (_d, root) => (docModel.blocks(root)[1] as Y.XmlElement).removeAttribute('level')],
      ['delete block', (_d, root) => root.delete(2, 1)],
      [
        'check item',
        (_d, root) => {
          const list = docModel.blocks(root).find((b) => b.nodeName === 'taskList')!
          ;(list.toArray()[0] as Y.XmlElement).setAttribute('checked', true)
        },
      ],
    ]
    for (const [name, fn] of cases) expect([name, t.scan(t.craft(fn))]).toEqual([name, ok])
    expect(blocks().length).toBeGreaterThan(5)
  })

  test('the room may write the tab list (converting); a person may not', () => {
    const room = new Y.Doc()
    room.getText('body').insert(0, 'a\nb')
    const built = editorStartUpdate(room, plainTextToNodes('a\nb'))
    expect(scanUpdate(Y.decodeUpdate(built.update) as never, room, 'room')).toEqual(ok)
    expect(scanUpdate(Y.decodeUpdate(built.update) as never, room, 'person').reject).toBe('doc.tabs-room-only')
  })
})

describe('updates outside the rules are refused (the sender discards its copy)', () => {
  test('unsafe links, a class on a link, unknown marks, a mark value that is not an object', () => {
    const t = setup()
    const text = (d: Y.Doc) => docModel.texts(docModel.blocks(tabBody(d, t.tab))[1]!)[0]!
    expect(t.scan(t.craft((d) => text(d).format(0, 2, { link: { href: 'javascript:alert(1)' } }))).reject).toBe(
      'doc.unsafe-url',
    )
    expect(
      t.scan(t.craft((d) => text(d).format(0, 2, { link: { href: 'https://x.example/', class: 'app-button' } })))
        .reject,
    ).toBe('doc.bad-mark')
    expect(t.scan(t.craft((d) => text(d).format(0, 2, { underline: {} }))).reject).toBe('doc.unknown-mark')
    expect(t.scan(t.craft((d) => text(d).format(0, 2, { link: 'javascript:alert(1)' as never }))).reject).toBe(
      'doc.bad-mark',
    )
    // y-tiptap の「名前--ハッシュ」の形も、名前で見る
    expect(t.scan(t.craft((d) => text(d).format(0, 2, { 'link--abc': { href: 'data:text/html,x' } }))).reject).toBe(
      'doc.unsafe-url',
    )
  })

  test('unknown elements, elements in the wrong parent, text where a parent has none, too deep', () => {
    const t = setup()
    expect(t.scan(t.craft((_d, root) => root.insert(0, [new Y.XmlElement('script')]))).reject).toBe('doc.unknown-node')
    expect(t.scan(t.craft((_d, root) => root.insert(0, [new Y.XmlElement('listItem')]))).reject).toBe(
      'doc.misplaced-node',
    )
    expect(t.scan(t.craft((_d, root) => root.insert(0, [new Y.XmlText('loose')]))).reject).toBe('doc.misplaced-node')
    expect(
      t.scan(t.craft((_d, root) => (docModel.blocks(root)[1] as Y.XmlElement).insert(0, [new Y.XmlElement('table')])))
        .reject,
    ).toBe('doc.misplaced-node')
    const list = (d: Y.Doc) => docModel.blocks(tabBody(d, t.tab)).find((b) => b.nodeName === 'bulletList')!
    expect(t.scan(t.craft((d) => list(d).insert(0, [new Y.XmlText('x')]))).reject).toBe('doc.misplaced-node')
    // 入れ子 33段
    const deep = t.craft((_d, root) => {
      let top: Y.XmlElement | null = null
      let cur: Y.XmlElement | null = null
      for (let i = 0; i < 17; i++) {
        const ul = new Y.XmlElement('bulletList')
        const li = new Y.XmlElement('listItem')
        ul.insert(0, [li])
        if (cur) cur.insert(cur.length, [ul])
        else top = ul
        cur = li
      }
      root.insert(0, [top!])
    })
    expect(t.scan(deep).reject).toBe('doc.too-deep')
  })

  test('attributes: unknown names, bad values, a URL in an attribute, attributes on text or on the body', () => {
    const t = setup()
    const block = (d: Y.Doc, i = 1) => docModel.blocks(tabBody(d, t.tab))[i] as Y.XmlElement
    expect(t.scan(t.craft((d) => block(d).setAttribute('onclick', 'x'))).reject).toBe('doc.bad-attribute')
    expect(t.scan(t.craft((d) => block(d).setAttribute('href', 'javascript:x'))).reject).toBe('doc.bad-attribute')
    expect(t.scan(t.craft((d) => block(d, 0).setAttribute('level', 9))).reject).toBe('doc.bad-attribute')
    expect(t.scan(t.craft((d) => block(d).setAttribute('id', 'bad id\n<script>'))).reject).toBe('doc.bad-attribute')
    const image = (d: Y.Doc) => docModel.blocks(tabBody(d, t.tab)).find((b) => b.nodeName === 'image')!
    expect(t.scan(t.craft((d) => image(d).setAttribute('attachment', 'https://tracker.example/a.png'))).reject).toBe(
      'doc.bad-attribute',
    )
    expect(t.scan(t.craft((d) => image(d).setAttribute('src', 'https://tracker.example/a.png'))).reject).toBe(
      'doc.bad-attribute',
    )
    const text = (d: Y.Doc) => docModel.texts(block(d))[0]!
    expect(t.scan(t.craft((d) => text(d).setAttribute('style', 'x'))).reject).toBe('doc.bad-attribute')
    expect(t.scan(t.craft((d) => block(d).setAttribute('level', new Y.Map() as never))).reject).toBe(
      'doc.bad-attribute',
    )
  })

  test('content kinds that are never allowed: embeds, binary, sub documents, old-style JSON', () => {
    const t = setup()
    const text = (d: Y.Doc) => docModel.texts(docModel.blocks(tabBody(d, t.tab))[1]!)[0]!
    expect(t.scan(t.craft((d) => text(d).insertEmbed(0, { src: 'x' }))).reject).toBe('doc.content-type')
    expect(t.scan(t.craft((d) => d.getArray('tabs').push([new Uint8Array([1, 2])]))).reject).toBe('doc.content-type')
    expect(t.scan(t.craft((d) => d.getArray('tabs').push([new Y.Doc()]))).reject).toBe('doc.content-type')
    // 古い形（ContentJSON）の値を、Yjs の中の作りでわざと作る（試作B のすり抜け b）
    const legacy = t.craft((d) => {
      const el = docModel.blocks(tabBody(d, t.tab))[0] as Y.XmlElement
      const left = el._map.get('level')!
      const tr = d._transaction!
      const clock = Y.getState(d.store, d.clientID)
      new Y.Item(
        Y.createID(d.clientID, clock),
        left,
        left.lastId,
        null,
        null,
        el,
        'level',
        new Y.ContentJSON(['x']),
      ).integrate(tr, 0)
    })
    expect(t.scan(legacy).reject).toBe('doc.content-type')
  })

  test('roots: only the bodies of existing tabs; the old plain text field, other roots, tabs written or deleted by a person', () => {
    const t = setup()
    expect(t.scan(t.craft((d) => d.getText('body').insert(0, 'old field'))).reject).toBe('doc.legacy-root')
    expect(t.scan(t.craft((d) => d.getMap('meta').set('title', 'x'))).reject).toBe('doc.unknown-root')
    expect(
      t.scan(t.craft((d) => d.getXmlFragment('body:tzzzzzzz').insert(0, [new Y.XmlElement('paragraph')]))).reject,
    ).toBe('doc.unknown-tab')
    expect(t.scan(t.craft((d) => addTab(d, 'second'))).reject).toBe('doc.tabs-room-only')
    expect(t.scan(t.craft((d) => (d.getArray('tabs').get(0) as Y.Map<unknown>).set('title', 'x'))).reject).toBe(
      'doc.tabs-room-only',
    )
    expect(t.scan(t.craft((d) => d.getArray('tabs').delete(0, 1))).reject).toBe('doc.tabs-room-only')
    expect(
      t.scan(
        t.craft((d) => d.getArray('tabs').delete(0, 1)),
        'room',
      ).reject,
    ).toBe('doc.tabs-room-only')
  })

  test('the same attribute written twice in one update (the second write carries no name) is still checked (spike B bypass a)', () => {
    const t = setup()
    const image = (d: Y.Doc) => docModel.blocks(tabBody(d, t.tab)).find((b) => b.nodeName === 'image')!
    const twice = t.craft((d) => {
      image(d).setAttribute('attachment', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      image(d).setAttribute('attachment', 'javascript:alert(1)')
    }, false)
    expect(t.scan(twice).reject).toBe('doc.bad-attribute')
    const text = (d: Y.Doc) => docModel.texts(docModel.blocks(tabBody(d, t.tab))[1]!)[0]!
    const links = t.craft((d) => {
      text(d).format(0, 2, { link: { href: 'https://ok.example/' } })
      text(d).format(0, 2, { link: { href: 'javascript:alert(1)' } })
    }, false)
    expect(t.scan(links).reject).toBe('doc.unsafe-url')
  })
})

describe('updates that cannot be checked yet are held, not refused (completion condition 1)', () => {
  test('an attribute change whose earlier change has not reached the room: held with its range; nothing is refused', () => {
    const t = setup()
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(t.room))
    const heading = () => docModel.blocks(tabBody(offline, t.tab))[0] as Y.XmlElement
    let sv = Y.encodeStateVector(offline)
    heading().setAttribute('level', 2)
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    heading().setAttribute('level', 3)
    const second = Y.encodeStateAsUpdate(offline, sv)
    const verdict = t.verdict(second)
    expect(verdict.verdict).toBe('hold')
    const ranges = decodeHold((verdict as { rule: string }).rule)!
    expect([...ranges.keys()]).toEqual([offline.clientID])
    expect(t.verdict(first).verdict).toBe('accept')
  })

  test('hold rules round-trip; malformed ones are not read', () => {
    const ranges = new Map([
      [12, { from: 3, to: 9 }],
      [99, { from: 0, to: 0 }],
    ])
    expect(decodeHold(encodeHold(ranges))).toEqual(ranges)
    expect(decodeHold('doc.unresolved@1:2')).toBeNull()
    expect(decodeHold('other')).toBeNull()
  })

  test('after the missing part arrives, a held item that breaks the rules is found and a delete is made for it', () => {
    const t = setup()
    const offline = new Y.Doc()
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(t.room))
    const image = () => docModel.blocks(tabBody(offline, t.tab)).find((b) => b.nodeName === 'image')!
    let sv = Y.encodeStateVector(offline)
    image().setAttribute('attachment', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    const first = Y.encodeStateAsUpdate(offline, sv)
    sv = Y.encodeStateVector(offline)
    image().setAttribute('attachment', 'https://tracker.example/x.png')
    const second = Y.encodeStateAsUpdate(offline, sv)
    const held = t.verdict(second) as { verdict: string; rule: string }
    expect(held.verdict).toBe('hold')
    Y.applyUpdate(t.room, second)
    // まだ当たっていない: 保留のまま
    expect(
      editorDocRules.afterApply!({
        update: second,
        doc: t.room,
        source: 'person',
        rev: 2,
        seq: 2,
        held: [{ seq: 2, rule: held.rule, rev: 2 }],
      }),
    ).toBeUndefined()
    Y.applyUpdate(t.room, first)
    const after = editorDocRules.afterApply!({
      update: first,
      doc: t.room,
      source: 'person',
      rev: 3,
      seq: 3,
      held: [{ seq: 2, rule: held.rule, rev: 2 }],
    })!
    expect(after.resolved).toEqual([2])
    expect(after.updates).toHaveLength(1)
    Y.applyUpdate(t.room, after.updates![0]!)
    const img = docModel.blocks(tabBody(t.room, t.tab)).find((b) => b.nodeName === 'image')!
    expect(img.getAttribute('attachment')).not.toBe('https://tracker.example/x.png')
  })
})

describe('チップ（T2b-7）: 部屋は形だけを見る（その人が見られるかは、経路と道具が確かめる）', () => {
  const chipIn = (d: Y.Doc, tab: string, name: 'mention' | 'date') => {
    const para = docModel.blocks(tabBody(d, tab))[0] as Y.XmlElement
    return para.toArray().find((x) => (x as Y.XmlElement).nodeName === name) as Y.XmlElement
  }

  test('メンションと日付のチップを入れる更新は通る', () => {
    const t = setup('段落')
    const md = 'a @[x](person:u_1) と @[d](date:2026-11-27)'
    expect(t.scan(t.craft((_d, root) => docModel.insert(root, 1, assignIds(parseMarkdown(md)))))).toEqual(ok)
  })

  test('形の合わない ID・暦に無い日・名前やメールを持たせる属性は、断る（文書に名前を残させない）', () => {
    const t = setup('a @[x](person:u_1) と @[d](date:2026-11-27)')
    for (const [name, key, value] of [
      ['mention', 'person', 'bad id'],
      ['mention', 'person', '<img src=x>'],
      ['mention', 'label', '梅野'],
      ['mention', 'name', '梅野'],
      ['mention', 'email', 'a@example.com'],
      ['date', 'date', '2026-02-30'],
      ['date', 'date', 'https://tracker.example/'],
      ['date', 'label', 'x'],
    ] as const) {
      const update = t.craft((d) => chipIn(d, t.tab, name).setAttribute(key, value))
      expect(`${name}.${key}=${value}: ${t.scan(update).reject}`).toBe(`${name}.${key}=${value}: doc.bad-attribute`)
    }
  })

  test('チップの中に文字や部品を入れる更新は、断る', () => {
    const t = setup('a @[x](person:u_1)')
    const update = t.craft((d) => chipIn(d, t.tab, 'mention').insert(0, [new Y.XmlText('梅野')]))
    expect(t.scan(update).reject).not.toBeNull()
  })
})

describe('タブ（T2b-9）', () => {
  test('部屋は、タブを足す・名前を変える・動かす・消すを書ける。人は今までどおり書けない', () => {
    const t = setup()
    const add = t.craft((d) => insertTab(d, '二つめ', undefined, 'tsecond'))
    expect(t.scan(add, 'room')).toEqual(ok)
    Y.applyUpdate(t.room, add)
    expect(
      t.scan(
        t.craft((d) => renameTab(d, 'tsecond', '別名')),
        'room',
      ),
    ).toEqual(ok)
    expect(
      t.scan(
        t.craft((d) => moveTab(d, 'tsecond', null)),
        'room',
      ),
    ).toEqual(ok)
    expect(
      t.scan(
        t.craft((d) => removeTab(d, 'tsecond')),
        'room',
      ),
    ).toEqual(ok)
    expect(t.scan(t.craft((d) => removeTab(d, 'tsecond'))).reject).toBe('doc.tabs-room-only')
    expect(t.scan(t.craft((d) => renameTab(d, 'tsecond', 'x'))).reject).toBe('doc.tabs-room-only')
  })

  test('消されたタブの本文（項目を持つ根）には、人の書き込みを受ける。一度も無かったタブ・空の根には書けない', () => {
    const t = setup()
    const add = t.craft((d) => {
      insertTab(d, '二つめ', undefined, 'tsecond')
      docModel.insert(tabBody(d, 'tsecond'), 0, assignIds(parseMarkdown('本文')))
    })
    Y.applyUpdate(t.room, add)
    Y.applyUpdate(
      t.room,
      t.craft((d) => removeTab(d, 'tsecond')),
    )
    const late = t.craft((d) => docModel.insert(tabBody(d, 'tsecond'), 0, assignIds(parseMarkdown('遅れた段落'))))
    expect(t.scan(late)).toEqual(ok)
    // 読むときに作られただけの空の根は、前のタブとみなさない。
    t.room.getXmlFragment('body:tempty')
    const intoEmpty = t.craft((d) => docModel.insert(tabBody(d, 'tempty'), 0, assignIds(parseMarkdown('x'))))
    expect(t.scan(intoEmpty).reject).toBe('doc.unknown-tab')
  })

  test(`タブの数の上限（${MAX_TABS}）: 部屋の書き込みでも、増やして越えるものは断る。入れ替え（消して足す）は通る`, () => {
    const t = setup()
    Y.applyUpdate(
      t.room,
      t.craft((d) => {
        for (let i = 1; i < MAX_TABS; i++) insertTab(d, `t${i}`, undefined, `tn${i}`)
      }),
    )
    expect(readDocContent(t.room).tabs).toHaveLength(MAX_TABS)
    expect(
      t.scan(
        t.craft((d) => insertTab(d, 'over')),
        'room',
      ).reject,
    ).toBe('doc.too-many-tabs')
    expect(
      t.scan(
        t.craft((d) => moveTab(d, 'tn3', null)),
        'room',
      ),
    ).toEqual(ok)
    expect(
      t.scan(
        t.craft((d) => {
          removeTab(d, 'tn4')
          insertTab(d, 'swap')
        }),
        'room',
      ),
    ).toEqual(ok)
  })
})
