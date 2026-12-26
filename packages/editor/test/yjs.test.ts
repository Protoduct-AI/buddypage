// Yjs の中の文書。試作B test/tiptap.test.ts（ID と、リストと表の形の部分）と test/helpers/suite.ts（タブをまたぐ ID）から。
// 部屋のエンジン（T2a-3）は、これらの操作の上に作る。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { serializeMarkdown } from '../src/markdown'
import { canonical, stripIds } from '../src/model'
import { addTab, listTabs, tabBody } from '../src/tabs'
import type { DocNode } from '../src/types'
import { docModel, scanIds, unsafeUrlsIn } from '../src/yjs'

const LISTS =
  '# 買い物\n\n- りんご\n- みかん\n- ぶどう\n\n| 項目 | 金額 |\n| --- | --- |\n| 交通費 | 1,200円 |\n| 会議費 | 3,000円 |\n\n- [ ] 見積もり\n- [x] 契約\n'

function makeDoc(markdown: string, tabs: { title: string; markdown: string }[] = []) {
  const doc = new Y.Doc()
  const all = [{ title: '本文', markdown }, ...tabs]
  const ids = all.map((t) => {
    const id = addTab(doc, t.title)
    docModel.insert(tabBody(doc, id), 0, docModel.parseMarkdown(t.markdown))
    return id
  })
  return { doc, tab: ids[0]!, tabs: ids, root: tabBody(doc, ids[0]!) }
}

const plain = (t: Y.XmlText) =>
  (t.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('')
const textOfEl = (el: Y.XmlElement) => docModel.texts(el).map(plain).join('')
const unitsBy = (root: Y.XmlFragment) =>
  new Map(
    docModel
      .blocks(root)
      .flatMap((b) => docModel.units(b))
      .map((u) => [textOfEl(u.unit), u.id]),
  )

describe('blocks and units', () => {
  test('units: list items, check items and table cells, with kind and text; every ID unique', () => {
    const { doc, root } = makeDoc(LISTS)
    const blocks = docModel.blocks(root)
    expect(blocks.map((b) => docModel.nodeKind(docModel.toNode(b)))).toEqual([
      'heading',
      'bullet_list',
      'table',
      'checklist',
    ])
    expect(docModel.units(blocks[1]!).map((u) => [u.kind, textOfEl(u.unit)])).toEqual([
      ['list_item', 'りんご'],
      ['list_item', 'みかん'],
      ['list_item', 'ぶどう'],
    ])
    expect(docModel.units(blocks[2]!).map((u) => [u.kind, textOfEl(u.unit)])).toEqual([
      ['table_header', '項目'],
      ['table_header', '金額'],
      ['table_cell', '交通費'],
      ['table_cell', '1,200円'],
      ['table_cell', '会議費'],
      ['table_cell', '3,000円'],
    ])
    expect(docModel.units(blocks[3]!).map((u) => [u.kind, textOfEl(u.unit)])).toEqual([
      ['check_item', '見積もり'],
      ['check_item', '契約'],
    ])
    expect(docModel.units(blocks[0]!)).toEqual([])
    const scan = scanIds(doc)
    expect(scan.duplicates).toEqual([])
    expect(scan.missing).toEqual([])
    expect(scan.missingNested).toBe(0)
    expect(scan.entries).toHaveLength(4 + 3 + 6 + 2)
  })

  test('insert writes the y-tiptap shape, and reading it back gives the same content', () => {
    const { root } = makeDoc(LISTS)
    const nodes = docModel.blocks(root).map((b) => docModel.toNode(b))
    expect(canonical(stripIds(nodes))).toEqual(canonical(stripIds(docModel.parseMarkdown(LISTS))))
    // 書式は、y-tiptap が書くとおり、書式の名前をキーにした文字の属性。
    const { root: r2 } = makeDoc('**太字**と[リンク](https://example.com)')
    expect(docModel.texts(docModel.blocks(r2)[0]!)[0]!.toDelta()).toEqual([
      { insert: '太字', attributes: { bold: {} } },
      { insert: 'と' },
      {
        insert: 'リンク',
        attributes: {
          link: {
            href: 'https://example.com',
            target: '_blank',
            rel: 'noopener noreferrer nofollow ugc',
            class: null,
            title: null,
          },
        },
      },
    ])
    expect(serializeMarkdown([docModel.toNode(docModel.blocks(r2)[0]!)])).toBe(
      '**太字**と[リンク](https://example.com)',
    )
  })

  test('a whole list is one block; replacing it with one item changed keeps the other items in place in Yjs', () => {
    const { doc, root } = makeDoc('- りんご\n- みかん\n- ぶどう\n')
    const list = docModel.blocks(root)[0]!
    const listId = docModel.blockId(list)
    const before = unitsBy(root)
    // 「りんご」の中の位置（コメントの位置と同じ持ち方）。
    const appleText = docModel.texts(docModel.units(list)[0]!.unit)[0]!
    const anchor = Y.createRelativePositionFromTypeIndex(appleText, 1)
    doc.transact(() => {
      expect(docModel.patchDeep(doc, list, docModel.parseMarkdown('- りんご\n- 伊予柑\n- ぶどう')[0]!)).toBe(true)
    })
    expect(textOfEl(list)).toBe('りんご伊予柑ぶどう')
    expect(docModel.blockId(list)).toBe(listId)
    const pos = Y.createAbsolutePositionFromRelativePosition(anchor, doc)!
    expect((pos.type as Y.XmlText).toString()).toBe('りんご')
    expect(pos.index).toBe(1)
    const after = unitsBy(root)
    expect(after.get('りんご')).toBe(before.get('りんご'))
    expect(after.get('伊予柑')).toBe(before.get('みかん'))
    expect(after.get('ぶどう')).toBe(before.get('ぶどう'))
  })

  test('replacing a whole list or table keeps IDs of items and cells that did not move; reordered items keep theirs', () => {
    const { doc, root } = makeDoc(LISTS)
    const [, list, table] = docModel.blocks(root)
    const before = unitsBy(root)
    doc.transact(() => {
      docModel.patchDeep(doc, list!, docModel.parseMarkdown('- ぶどう\n- りんご\n- 伊予柑\n- もも')[0]!)
      docModel.patchDeep(
        doc,
        table!,
        docModel.parseMarkdown(
          '| 項目 | 金額 |\n| --- | --- |\n| 交通費 | 1,500円 |\n| 会議費 | 3,000円 |\n| 雑費 | 500円 |',
        )[0]!,
      )
    })
    const after = unitsBy(root)
    expect(after.get('ぶどう')).toBe(before.get('ぶどう'))
    expect(after.get('りんご')).toBe(before.get('りんご'))
    expect(after.get('伊予柑')).toBe(before.get('みかん'))
    expect([...before.values()]).not.toContain(after.get('もも'))
    expect(after.get('1,500円')).toBe(before.get('1,200円'))
    for (const t of ['項目', '金額', '交通費', '会議費', '3,000円']) expect(after.get(t)).toBe(before.get(t))
    expect([...before.values()]).not.toContain(after.get('雑費'))
    expect(scanIds(doc).duplicates).toEqual([])
  })

  test('a moved item is removed and inserted again with the same ID (a person typing in it is not moved into another item)', () => {
    const { doc, root } = makeDoc('- a\n- b\n- c\n')
    const list = docModel.blocks(root)[0]!
    const [ua, ub, uc] = docModel.units(list)
    doc.transact(() => docModel.patchDeep(doc, list, docModel.parseMarkdown('- c\n- a\n- b')[0]!))
    const now = docModel.units(list)
    expect(now.map((u) => u.id)).toEqual([uc!.id, ua!.id, ub!.id])
    // 「a」と「b」はそのまま（同じ Y の物）。「c」は入れ直した。
    expect(now[1]!.unit).toBe(ua!.unit)
    expect(now[2]!.unit).toBe(ub!.unit)
    expect(now[0]!.unit).not.toBe(uc!.unit)
  })

  test('units: replace one item (check it), add items after it, add nested content, remove items; the last removal removes the list', () => {
    const { doc, root } = makeDoc(LISTS)
    const [, list, , checks] = docModel.blocks(root)
    const unit = (block: Y.XmlElement, text: string) => docModel.units(block).find((u) => textOfEl(u.unit) === text)!
    const mikan = unit(list!, 'みかん')
    const added = docModel.unitNodes(mikan.unit, docModel.parseMarkdown('- もも\n- なし'))
    expect(Array.isArray(added)).toBe(true)
    doc.transact(() => expect(docModel.insertUnitsAfter(mikan.unit, added as DocNode[])).toBe(true))
    doc.transact(() => expect(docModel.removeUnit(unit(list!, 'ぶどう').unit)).toBe(true))
    const est = unit(checks!, '見積もり')
    const checked = docModel.unitNodes(est.unit, docModel.parseMarkdown('- [x] 見積もり（提出済み）')) as DocNode[]
    doc.transact(() => docModel.patchUnit(doc, est.unit, checked[0]!))
    const apple = unit(list!, 'りんご')
    const nested = docModel.unitNodes(apple.unit, docModel.parseMarkdown('- りんご\n  - ふじ\n  - 王林')) as DocNode[]
    doc.transact(() => docModel.patchUnit(doc, apple.unit, nested[0]!))
    const md = serializeMarkdown(docModel.blocks(root).map((b) => docModel.toNode(b)))
    expect(md).toContain('- りんご\n  - ふじ\n  - 王林\n- みかん\n- もも\n- なし')
    expect(md).toContain('- [x] 見積もり（提出済み）\n- [x] 契約')
    expect(md).not.toContain('ぶどう')
    // 単位の ID は保たれ、新しいものは新しい。
    expect(unit(list!, 'みかん').id).toBe(mikan.id)
    expect(unit(checks!, '見積もり（提出済み）').id).toBe(est.id)
    expect(scanIds(doc).duplicates).toEqual([])
    expect(scanIds(doc).missing).toEqual([])
    // 最後の項目を消すと、リストごと消える。
    const one = makeDoc('# 題\n\n- ひとつだけ\n\n終わり\n')
    const only = docModel.units(docModel.blocks(one.root)[1]!)[0]!
    one.doc.transact(() => docModel.removeUnit(only.unit))
    expect(docModel.blocks(one.root).map((b) => b.nodeName)).toEqual(['heading', 'paragraph'])
  })

  test('table cells: replace the content of one cell; cells cannot be added or removed one by one; cells hold paragraphs only', () => {
    const { doc, root } = makeDoc(LISTS)
    const table = docModel.blocks(root)[2]!
    const cell = docModel.units(table).find((u) => textOfEl(u.unit) === '1,200円')!
    const nodes = docModel.unitNodes(cell.unit, docModel.parseMarkdown('**1,500円**')) as DocNode[]
    doc.transact(() => docModel.patchUnit(doc, cell.unit, nodes[0]!))
    expect(serializeMarkdown([docModel.toNode(table)])).toContain('| 交通費 | **1,500円** |')
    expect(docModel.units(table).find((u) => textOfEl(u.unit) === '1,500円')!.id).toBe(cell.id)
    expect(docModel.insertUnitsAfter(cell.unit, nodes)).toBe(false)
    expect(docModel.removeUnit(cell.unit)).toBe(false)
    expect(docModel.unitNodes(cell.unit, docModel.parseMarkdown('- 箇条'))).toBe('A table cell holds paragraphs only')
    expect(
      docModel.unitNodes(docModel.units(docModel.blocks(root)[1]!)[0]!.unit, docModel.parseMarkdown('## 見出し')),
    ).toBe('A list item must start with a paragraph')
  })

  test('text blocks: runs, the Y.XmlText, shell patches; a different type cannot be patched in place', () => {
    const { doc, root } = makeDoc('# 題\n\n**太**字\n')
    const [h, p] = docModel.blocks(root)
    expect(docModel.runsOfNode(docModel.toNode(p!))).toEqual([
      { text: '太', attrs: { bold: {} } },
      { text: '字', attrs: {} },
    ])
    expect(docModel.runsOfNode(docModel.parseMarkdown('- x')[0]!)).toBeNull()
    expect(plain(docModel.textOf(h!, false)!)).toBe('題')
    doc.transact(() =>
      expect(docModel.patchShell(h!, { type: 'heading', attrs: { level: 3, id: docModel.blockId(h!) } })).toBe(true),
    )
    expect(h!.getAttribute('level') as unknown).toBe(3)
    expect(docModel.patchShell(h!, { type: 'paragraph' })).toBe(false)
    expect(docModel.patchDeep(doc, h!, docModel.parseMarkdown('段落')[0]!)).toBe(false)
    // An empty block is made with one empty Y.XmlText (patches/tiptap-y-tiptap-3.3.1.patch): textOf finds it.
    const empty = makeDoc('<br>')
    const block = docModel.blocks(empty.root)[0]!
    expect(block.toArray().map((c) => c instanceof Y.XmlText && c.length === 0)).toEqual([true])
    expect(docModel.textOf(block, false)).toBe(block.get(0) as Y.XmlText)
    // An empty block stored before the patch (no Y.XmlText): textOf makes one only when asked.
    empty.doc.transact(() => empty.root.insert(1, [new Y.XmlElement('paragraph')]))
    const legacy = docModel.blocks(empty.root)[1]!
    expect(docModel.textOf(legacy, false)).toBeNull()
    empty.doc.transact(() => docModel.textOf(legacy, true)!.insert(0, 'x'))
    expect(textOfEl(legacy)).toBe('x')
  })
})

describe('IDs across the whole document', () => {
  test('a duplicate ID is found within a tab and across tabs; a missing ID is found; scanning writes nothing', () => {
    const { doc, tabs } = makeDoc('# 一\n\n一の段落\n', [{ title: '二', markdown: '# 二\n\n二の段落\n' }])
    expect(listTabs(doc).map((t) => t.title)).toEqual(['本文', '二'])
    const [b1, b2] = tabs.map((t) => docModel.blocks(tabBody(doc, t)))
    const a = docModel.blockId(b1![1]!)!
    docModel.setBlockId(b2![1]!, a)
    const before = Y.encodeStateAsUpdate(doc)
    const scan = scanIds(doc)
    expect(scan.duplicates).toEqual([a])
    expect(scan.entries.filter((e) => e.id === a).map((e) => e.tab)).toEqual(tabs)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
    // 1つのタブの中でも、単位でも。
    const { doc: d2, root } = makeDoc('- a\n- b\n')
    const [ua, ub] = docModel.units(docModel.blocks(root)[0]!)
    ub!.unit.setAttribute('id', ua!.id as string)
    expect(scanIds(d2).duplicates).toEqual([ua!.id as string])
    // ID なしで入れたブロック。
    const { doc: d3, root: r3 } = makeDoc('a\n')
    docModel.insert(r3, 1, [{ type: 'paragraph', content: [{ type: 'text', text: 'ID なし' }] }])
    expect(scanIds(d3).missing.map((e) => e.type)).toEqual(['paragraph'])
  })

  test('unsafeUrlsIn lists links that break the URL rule', () => {
    const { root } = makeDoc('[ok](https://example.com) [bad](javascript:alert(1))')
    expect(unsafeUrlsIn(root)).toEqual(['javascript:alert(1)'])
  })

  test('awareness: the state the caret extension reads, and the positions in it', () => {
    const { doc, root } = makeDoc('段落\n')
    const text = docModel.textOf(docModel.blocks(root)[0]!, false)!
    const pos = Y.createRelativePositionFromTypeIndex(text, 1)
    const state = docModel.awarenessState({ id: 'a1', name: 'エージェント', color: '#111111', kind: 'agent' }, pos, pos)
    expect(state.user).toEqual({ id: 'a1', name: 'エージェント', color: '#111111', kind: 'agent' })
    const positions = docModel.cursorPositions(state)
    expect(positions).toHaveLength(2)
    const abs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(positions[0]), doc)!
    expect(abs.index).toBe(1)
    expect(docModel.cursorPositions({})).toEqual([])
    expect(docModel.awarenessState({ id: 'a', name: 'n', color: '#000', kind: 'human' }, null, null).cursor).toBeNull()
  })
})
