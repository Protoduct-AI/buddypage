// 「行き違い」の場面（試作B の test/helpers/inflight.ts を移した。T2a-3）: エージェントの更新が部屋に入ったあと、人がそれを
// まだ受け取らないうちに、同じブロックに文字を打つ。人の文字が残るか消えるかを、操作の種類ごとに見る。
//   1. 人はつながっている。部屋 → 人 の向きだけを止める
//   2. エージェントの書き込みが部屋に入る（部屋は、人のこれからの編集を知らないので通す）
//   3. 人が、古い画面のまま、marker の直後に「【人】」と打つ。人の更新は、すぐ部屋に届く
//   4. 止めていた更新を人に渡す
//   5. 部屋と人の画面の両方に「【人】」が残っているか
// 試作の Plate の列は持ってこなかった（採ったのは Tiptap）。

import { type DocScene, type Person, type RoomBlock, openDocScene } from './doc-ops'

export const TYPED = '【人】'

/** block = いちばん上の階のブロックを指す。unit = リストの項目・表のセルを指す。 */
export type Mode = 'block' | 'unit'

// biome-ignore lint/suspicious/noExplicitAny: 操作の JSON（部屋が形を確かめる）
type Op = Record<string, any>

export interface ReadBlocks {
  blocks: RoomBlock[]
  /** 項目・セルの ID と文字。 */
  units: { id: string; text: string }[]
}

export interface InflightCase {
  key: string
  group: '種類の変更' | 'リスト' | '表' | '文字'
  label: string
  markdown: string
  marker: string
  ops(mode: Mode, read: ReadBlocks): Op[] | null
}

const P = '# 題\n\n最初の文\n\n二つめの段落です\n\n終わり\n'
const LIST = '# 題\n\n- りんご\n- みかん\n- ぶどう\n\n終わりの段落\n'
const TABLE = '# 題\n\n| 項目 | 金額 |\n| --- | --- |\n| 交通費 | 1,200円 |\n| 会議費 | 3,000円 |\n\n終わりの段落\n'

const blockAt = (r: ReadBlocks, n: number) => r.blocks[n]?.id as string
const unit = (r: ReadBlocks, text: string) => r.units.find((u) => u.text === text)?.id as string

function retype(key: string, label: string, from: string, to: string): InflightCase {
  return {
    key,
    group: '種類の変更',
    label,
    markdown: `# 題\n\n一つめの段落\n\n${from}\n\n三つめの段落\n`,
    marker: '二つめの段落',
    ops: (mode, r) => (mode === 'block' ? [{ op: 'replace_block', id: blockAt(r, 2), markdown: to }] : null),
  }
}

export const CASES: InflightCase[] = [
  retype('p-to-h', '段落 → 見出し', '二つめの段落', '## 二つめの段落'),
  retype('h-to-p', '見出し → 段落', '## 二つめの段落', '二つめの段落'),
  retype('p-to-quote', '段落 → 引用', '二つめの段落', '> 二つめの段落'),
  retype('quote-to-p', '引用 → 段落', '> 二つめの段落', '二つめの段落'),
  retype('p-to-code', '段落 → コード', '二つめの段落', '```\n二つめの段落\n```'),
  retype('code-to-p', 'コード → 段落', '```\n二つめの段落\n```', '二つめの段落'),
  retype('p-to-list', '段落 → リスト', '二つめの段落', '- 二つめの段落'),
  retype('list-to-p', 'リスト（1項目）→ 段落', '- 二つめの段落', '二つめの段落'),
  {
    key: 'list-add',
    group: 'リスト',
    label: '項目を足す（人は別の項目）',
    markdown: LIST,
    marker: 'りんご',
    ops: (mode, r) =>
      mode === 'block'
        ? [{ op: 'replace_block', id: blockAt(r, 1), markdown: '- りんご\n- みかん\n- ぶどう\n- もも' }]
        : [{ op: 'insert_after', after: unit(r, 'ぶどう'), markdown: '- もも' }],
  },
  {
    key: 'list-delete',
    group: 'リスト',
    label: '項目を消す（人は別の項目）',
    markdown: LIST,
    marker: 'りんご',
    ops: (mode, r) =>
      mode === 'block'
        ? [{ op: 'replace_block', id: blockAt(r, 1), markdown: '- りんご\n- ぶどう' }]
        : [{ op: 'delete_block', id: unit(r, 'みかん') }],
  },
  {
    key: 'list-reorder-other',
    group: 'リスト',
    label: '並べ替える（人は、動かない項目）',
    markdown: LIST,
    marker: 'りんご',
    ops: (mode, r) =>
      mode === 'block' ? [{ op: 'replace_block', id: blockAt(r, 1), markdown: '- ぶどう\n- りんご\n- みかん' }] : null,
  },
  {
    key: 'list-reorder-moved',
    group: 'リスト',
    label: '並べ替える（人は、動かす項目）',
    markdown: LIST,
    marker: 'ぶどう',
    ops: (mode, r) =>
      mode === 'block' ? [{ op: 'replace_block', id: blockAt(r, 1), markdown: '- ぶどう\n- りんご\n- みかん' }] : null,
  },
  {
    key: 'list-edit-other',
    group: 'リスト',
    label: '1項目の文を変える（人は別の項目）',
    markdown: LIST,
    marker: 'りんご',
    ops: (mode, r) =>
      mode === 'block'
        ? [{ op: 'replace_block', id: blockAt(r, 1), markdown: '- りんご\n- 伊予柑\n- ぶどう' }]
        : [{ op: 'replace_block', id: unit(r, 'みかん'), markdown: '- 伊予柑' }],
  },
  {
    key: 'list-edit-same',
    group: 'リスト',
    label: '1項目の文を変える（人は同じ項目）',
    markdown: '# 題\n\n- りんご\n- みかんを買う\n- ぶどう\n\n終わりの段落\n',
    marker: 'みかん',
    ops: (mode, r) =>
      mode === 'block'
        ? [{ op: 'replace_block', id: blockAt(r, 1), markdown: '- りんご\n- みかんを売る\n- ぶどう' }]
        : [{ op: 'replace_block', id: unit(r, 'みかんを買う'), markdown: '- みかんを売る' }],
  },
  {
    key: 'table-cell-other',
    group: '表',
    label: 'セル1つを変える（人は別のセル）',
    markdown: TABLE,
    marker: '交通費',
    ops: (mode, r) =>
      mode === 'block'
        ? [
            {
              op: 'replace_block',
              id: blockAt(r, 1),
              markdown: '| 項目 | 金額 |\n| --- | --- |\n| 交通費 | 1,500円 |\n| 会議費 | 3,000円 |',
            },
          ]
        : [{ op: 'replace_block', id: unit(r, '1,200円'), markdown: '1,500円' }],
  },
  {
    key: 'table-cell-same',
    group: '表',
    label: 'セル1つを変える（人は同じセル）',
    markdown: TABLE,
    marker: '1,200円',
    ops: (mode, r) =>
      mode === 'block'
        ? [
            {
              op: 'replace_block',
              id: blockAt(r, 1),
              markdown: '| 項目 | 金額 |\n| --- | --- |\n| 交通費 | 1,200円（税込） |\n| 会議費 | 3,000円 |',
            },
          ]
        : [{ op: 'replace_text', id: unit(r, '1,200円'), find: '円', replace: '円（税込）' }],
  },
  {
    key: 'table-add-row',
    group: '表',
    label: '行を足す（人は、前からあるセル）',
    markdown: TABLE,
    marker: '交通費',
    ops: (mode, r) =>
      mode === 'block'
        ? [
            {
              op: 'replace_block',
              id: blockAt(r, 1),
              markdown: '| 項目 | 金額 |\n| --- | --- |\n| 交通費 | 1,200円 |\n| 会議費 | 3,000円 |\n| 雑費 | 500円 |',
            },
          ]
        : null,
  },
  {
    key: 'text-replace',
    group: '文字',
    label: 'ブロックの中の文字の置き換え（replace_text）',
    markdown: P,
    marker: '段落です',
    ops: (mode, r) =>
      mode === 'block' ? [{ op: 'replace_text', id: blockAt(r, 2), find: '二つめ', replace: '2つめ' }] : null,
  },
  {
    key: 'text-rewrite',
    group: '文字',
    label: '同じ種類のまま、文を書き直す（replace_block）',
    markdown: P,
    marker: '段落です',
    ops: (mode, r) =>
      mode === 'block' ? [{ op: 'replace_block', id: blockAt(r, 2), markdown: '2つめの段落です。書き直した' }] : null,
  },
]

/** 救う仕組みを切ったとき、人の文字が消える場面（入れ直しになる操作。SPEC v04 8.2 の「行き違い」）。Tiptap の分。 */
export const LOST_WITHOUT_RESCUE: Record<Mode, string[]> = {
  block: [
    'p-to-h',
    'h-to-p',
    'p-to-quote',
    'quote-to-p',
    'p-to-code',
    'code-to-p',
    'p-to-list',
    'list-to-p',
    'list-reorder-moved',
  ],
  unit: [],
}

/**
 * 場面の続き方。basic: 行き違いだけ。reconnect: そのあと、打った人と、ずっとつながっていた人が2回ずつつなぎ直し、
 * 新しい人も1人つなぐ（本物の sync step 1・2。削除の記録が毎回ぜんぶ運ばれる）。duplicate: 人の更新が2回ずつ届く。
 */
export type Variant = 'basic' | 'reconnect' | 'duplicate'

export interface InflightResult {
  skipped: boolean
  status: number
  outcome: 'kept' | 'moved' | 'lost' | 'doubled' | 'broken' | 'refused' | 'skipped'
  roomText: string
  humanText: string
  expectedText: string
  events: { type: string; payload: { block: string | null; text?: string } }[]
  rejected: string[]
}

export function sceneBlocks(s: DocScene): ReadBlocks {
  return { blocks: s.blocks(), units: unitsOf(s) }
}

function unitsOf(s: DocScene): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = []
  const { docModel, tabBody } = editorModule
  for (const b of docModel.blocks(tabBody(s.doc, s.tabId()))) {
    for (const u of docModel.units(b)) {
      if (!u.id) continue
      const text = docModel
        .texts(u.unit)
        .map((t) =>
          (t.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join(''),
        )
        .join('\n')
      out.push({ id: u.id, text })
    }
  }
  return out
}

const editorModule = await import('@app/editor')

type RoomClass = Parameters<typeof openDocScene>[0]

export async function runInflight(
  Room: RoomClass,
  c: InflightCase,
  mode: Mode,
  tuning: Parameters<typeof openDocScene>[1]['tuning'] = {},
  variant: Variant = 'basic',
): Promise<InflightResult> {
  const skipped: InflightResult = {
    skipped: true,
    status: 0,
    outcome: 'skipped',
    roomText: '',
    humanText: '',
    expectedText: '',
    events: [],
    rejected: [],
  }
  // 人が何もしなかった場合の中身（比べる元）。
  const control = await openDocScene(Room, { tuning })
  let expectedText: string
  try {
    await control.fill(c.markdown)
    const ops = c.ops(mode, sceneBlocks(control))
    if (!ops) return skipped
    const res = await control.edit({ base_version: await control.rev(), ops })
    if (res.status !== 200) throw new Error(`control edit failed: ${JSON.stringify(res.body)}`)
    expectedText = control.text()
  } finally {
    control.destroy()
  }

  const s = await openDocScene(Room, { tuning })
  try {
    await s.fill(c.markdown)
    const people: Person[] = [await s.join(s.ids.editor, '人')]
    if (variant === 'reconnect') people.push(await s.join(s.ids.owner, 'ずっとつながっていた人'))
    const person = people[0] as Person
    const ops = c.ops(mode, sceneBlocks(s)) as Op[]
    person.link.hold()
    if (variant === 'duplicate') person.link.capture()
    const res = await s.edit({ base_version: await s.rev(), ops })
    if (!person.human.typeAfter(c.marker, TYPED))
      throw new Error(`marker not found in the person's editor: ${c.marker}`)
    await s.settle()
    if (variant === 'duplicate') await person.link.flush({ times: 2 })
    await person.link.release()
    await s.settle()
    if (variant === 'reconnect') {
      for (let round = 0; round < 2; round++) {
        for (const p of people) {
          await p.link.disconnect()
          await p.link.connect()
          await s.settle()
        }
      }
      people.push(await s.join(s.ids.owner, '新しい人'))
      await s.settle()
    }
    const roomText = s.text()
    const humanText = person.human.allText()
    const count = (text: string) => text.split(TYPED).length - 1
    const kept = count(roomText) >= 1 && count(humanText) >= 1
    const inSeg = (text: string) =>
      (text.split('|').find((seg) => seg.includes(TYPED)) ?? '').replace(TYPED, '').includes(c.marker)
    const inPlace = kept && inSeg(roomText) && inSeg(humanText)
    // 全員の画面が、部屋と同じ文字になっているか（区切りの違いは見ない）。
    const flat = (t: string) => t.replace(/\|/g, '')
    const same = people.every((p) => flat(p.human.allText()) === flat(roomText))
    const rest = roomText.split(TYPED).join('')
    const outcome: InflightResult['outcome'] =
      res.status !== 200
        ? 'refused'
        : flat(rest) !== flat(expectedText) || !same
          ? 'broken'
          : count(roomText) > 1
            ? 'doubled'
            : !kept
              ? 'lost'
              : inPlace
                ? 'kept'
                : 'moved'
    return {
      skipped: false,
      status: res.status,
      outcome,
      roomText,
      humanText,
      expectedText,
      events: await s.events(),
      rejected: s.rejections(),
    }
  } finally {
    s.destroy()
  }
}
