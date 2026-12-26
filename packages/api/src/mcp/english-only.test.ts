// 多言語の SPEC 8.7（TI-7）: エージェントに返す文は英語だけ（7章 X1・X2）。道具の名前・説明・引数の説明、get_guide の文、
// 決まった断りの文に、日本語の字（ひらがな・カタカナ・漢字）が無いことを見る。ボードとシートの断りは、今のテストの材料
// （ボードの見本 SAMPLES、sheet-tools.test.ts の式）で実際に断らせて、答えの中を見る。
// 断りの答えに人の書いた文（題・シート名）が入ることはあるので、ここで送る名前と文は、断られる所を除いて英語にする。
import { beforeAll, describe, expect, mock, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { BoardRequestError, checkBoardRequest, layoutBoard, planEdit } from '@app/board'
import { SAMPLES } from '@app/board/samples'
import { FORMULA_PROBLEM_TEXT } from '@app/sheet'
import { initEngineFromNode } from '@app/sheet/engine-node'
import { eq } from 'drizzle-orm'
import { users } from '../db/schema'
import { seedArtifact, seedCast } from '../db/seed'
import { snapshotIo, type SnapshotBucket } from '../room/snapshot'
import { loadRoomClass } from '../room/testing'
import { FORMULA_PROBLEM_MESSAGES } from '../sheet/ops/plan'
import { calcService, loadCalcCore } from '../test/calc-kit'
import { makeRoomNamespace } from '../test/doc-kit'
import { makeR2 } from '../test/harness'
import { makeMcpWorld } from '../test/mcp-kit'

const Room = await loadRoomClass(mock.module)

// biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中でゆるく読む
type Loose = any

/** ひらがな・カタカナ・漢字（CJK）。 */
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u

/** 日本語の字を含む所（前後 20 字）を返す。無ければ空。 */
function japaneseIn(text: string): string[] {
  const out: string[] = []
  const re = new RegExp(JAPANESE.source, 'gu')
  for (const m of text.matchAll(re)) {
    out.push(text.slice(Math.max(0, m.index - 20), m.index + 20))
    if (out.length >= 5) break
  }
  return out
}

/** `/` の前が、式の始まりになる語（return など）か。そうなら `/` は正規表現の始まり。 */
function afterKeyword(before: string): boolean {
  const word = /([A-Za-z_$][\w$]*)\s*$/.exec(before)?.[1]
  return word !== undefined && /^(return|typeof|case|in|of|delete|void|throw|else|do|yield|await)$/.test(word)
}

/**
 * ソースの文字列（' " と、複数行のテンプレート全体）を、始まりの行と一緒に返す。コメントは飛ばす。
 * テンプレートの `${...}` の中はコードとして読む（入れ子の文字列も拾う）。正規表現の字面は、`/` の前の字で見分ける（粗い）。
 */
function stringLiterals(src: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = []
  let line = 1
  const stack: number[] = [] // テンプレートの中の `${` の深さ
  let i = 0
  let prev = ''
  const readString = (quote: string): void => {
    const start = line
    let text = ''
    i++
    while (i < src.length) {
      const c = src[i]!
      if (c === '\\') {
        text += src.slice(i, i + 2)
        i += 2
        continue
      }
      if (c === '\n') line++
      if (c === quote) {
        i++
        break
      }
      if (quote === '`' && c === '$' && src[i + 1] === '{') {
        out.push({ line: start, text })
        text = ''
        stack.push(0)
        i += 2
        return
      }
      text += c
      i++
    }
    out.push({ line: start, text })
  }
  while (i < src.length) {
    const c = src[i]!
    if (c === '\n') {
      line++
      i++
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end < 0 ? src.length : end + 2
      for (let k = i; k < stop; k++) if (src[k] === '\n') line++
      i = stop
      continue
    }
    if (c === '/' && (/[(,=:[!&|?{};<>+\-*%^~]|^$/.test(prev) || afterKeyword(src.slice(Math.max(0, i - 20), i)))) {
      // 正規表現の字面: 終わりの / まで飛ばす
      i++
      let inClass = false
      while (i < src.length && src[i] !== '\n') {
        const r = src[i]!
        if (r === '\\') i++
        else if (r === '[') inClass = true
        else if (r === ']') inClass = false
        else if (r === '/' && !inClass) break
        i++
      }
      i++
      prev = '/'
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      readString(c)
      prev = 'x'
      continue
    }
    if (stack.length && c === '{') stack[stack.length - 1]!++
    if (stack.length && c === '}') {
      if (stack[stack.length - 1] === 0) {
        stack.pop()
        readString('`') // `}` の次から、テンプレートの続きを読む
        prev = 'x'
        continue
      }
      stack[stack.length - 1]!--
    }
    if (!/\s/.test(c)) prev = c
    i++
  }
  return out
}

const expectEnglish = (label: string, value: unknown) =>
  expect([label, japaneseIn(typeof value === 'string' ? value : JSON.stringify(value))]).toEqual([label, []])

beforeAll(async () => {
  await loadCalcCore()
  initEngineFromNode()
}, 120_000)

async function setup() {
  const w = await makeMcpWorld(mock.module)
  const cast = await seedCast(w.db)
  const board = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board', title: 'Plan' })
  const sheet = await seedArtifact(w.db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'sheet', title: 'Sales' })
  const rooms = makeRoomNamespace(Room, w.db)
  const r2 = makeR2()
  snapshotIo.db = () => w.db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  w.setEnv({
    ROOM: rooms.binding,
    FILES: r2,
    RL_WRITE: { limit: async () => ({ success: true }) },
    CALC: calcService({ calls: [] }),
  })
  const owner = await w.key(cast.owner, ['artifacts:read', 'artifacts:write'])
  return { w, cast, board, sheet, owner }
}

describe('text returned to agents is English only (i18n SPEC 8.7)', () => {
  test('tool names, titles, descriptions and argument descriptions', async () => {
    const s = await setup()
    const listed = await s.w.listTools(s.owner)
    expect(listed.tools.length).toBeGreaterThan(20)
    for (const tool of listed.tools) expectEnglish(tool.name, tool)
  })

  test('get_guide (all kinds) and whoami (with "locale")', async () => {
    const s = await setup()
    const guide = await s.w.callTool(s.owner, 'get_guide', {})
    expect(guide.isError).toBe(false)
    expectEnglish('get_guide', guide.data)
    expect(((guide.data as Loose).rules as string[]).join(' ')).toContain('"locale" from whoami')
    const who = await s.w.callTool(s.owner, 'whoami', {})
    expect((who.data as Loose).locale).toBe('en')
    // メールの言語を選んだ人は、その言語（足すだけの項目。X4）
    await s.w.db
      .update(users)
      .set({ preferences: { mailLocale: 'ja' } })
      .where(eq(users.id, s.cast.owner))
    expect(((await s.w.callTool(s.owner, 'whoami', {})).data as Loose).locale).toBe('ja')
    await s.w.db
      .update(users)
      .set({ preferences: { mailLocale: 'pt-BR' } })
      .where(eq(users.id, s.cast.owner))
    expect(((await s.w.callTool(s.owner, 'whoami', {})).data as Loose).locale).toBe('pt-BR')
    await s.w.db
      .update(users)
      .set({ preferences: { mailLocale: 'klingon' } })
      .where(eq(users.id, s.cast.owner))
    expect(((await s.w.callTool(s.owner, 'whoami', {})).data as Loose).locale).toBe('en')
  })

  test('fixed refusal texts in tables', () => {
    for (const [code, text] of Object.entries(FORMULA_PROBLEM_MESSAGES)) expectEnglish(code, text)
    for (const [code, text] of Object.entries(FORMULA_PROBLEM_TEXT)) expectEnglish(code, text)
  })

  test('the source scan finds Japanese in every kind of string, and skips comments and regular expressions', () => {
    const src = [
      "// コメント 'これは見ない'",
      'const a = /[ぁ-ん]/u.test(x) ? \'ok\' : "ok"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: 調べる側のソースの文字（テンプレートの字面そのもの）
      'const b = `first line ${n > 1 ? `nested ${n}` : "x"}',
      '  二行め`',
      "/* 'ブロック' */ const c = 'これは見る'",
      "const d = (s) => /['\"]/.test(s) ? '矢印の後' : ''",
    ].join('\n')
    const hits = stringLiterals(src).filter((l) => JAPANESE.test(l.text))
    expect(hits.map((h) => [h.line, h.text.trim()])).toEqual([
      [3, '二行め'],
      [5, 'これは見る'],
      [6, '矢印の後'],
    ])
  })

  test('string literals in the code that builds agent answers (comments may stay Japanese)', () => {
    const root = join(import.meta.dir, '../../..')
    const dirs = ['api/src/mcp', 'api/src/board', 'api/src/sheet', 'board/src', 'sheet/src']
    // 見本（人が書く文の例）と、文字の幅の表（字そのものを持つ）は、答えの文ではない。
    const skip = /(\.test\.tsx?$|samples\.ts$|measure\.ts$|font-metrics\.generated\.ts$|\.d\.ts$|\.md$)/
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.tsx?$/.test(name) && !skip.test(name)) files.push(p)
      }
    }
    for (const d of dirs) walk(join(root, d))
    // 道具と券の道（PUT /mcp/upload）が答えに使う、ファイルを上げる芯・券・断りの文（TD-6）。
    for (const f of ['api/src/lib/file-upload.ts', 'api/src/lib/upload-tickets.ts', 'api/src/authz/index.ts'])
      files.push(join(root, f))
    expect(files.length).toBeGreaterThan(50)
    const found: string[] = []
    for (const file of files) {
      for (const lit of stringLiterals(readFileSync(file, 'utf8')))
        if (JAPANESE.test(lit.text)) found.push(`${file.slice(root.length + 1)}:${lit.line}: ${lit.text.slice(0, 80)}`)
    }
    expect(found).toEqual([])
  })

  test('board refusals: board_create and board_edit with the board samples', async () => {
    const s = await setup()
    const samples = Object.values(SAMPLES)
    expect(samples.length).toBeGreaterThan(3)
    const sample = samples[0]! as Loose
    const firstSection = sample.units.findIndex((u: Loose) => u.type === 'section')
    const variants: Record<string, Loose> = {
      bad_color: {
        ...sample,
        units: sample.units.map((u: Loose, i: number) => (i === firstSection ? { ...u, color: 'chartreuse' } : u)),
      },
      bad_unit_type: { ...sample, units: [...sample.units, { type: 'mindmap' }] },
      too_long: { ...sample, units: [...sample.units, { type: 'note', text: 'x'.repeat(5000) }] },
      duplicate_id: {
        ...sample,
        units: [...sample.units, { type: 'note', id: 'dup', text: 'a' }, { type: 'note', id: 'dup', text: 'b' }],
      },
      bad_layout: { ...sample, layout: { type: 'grid', columns: 99 } },
      too_many_units: { ...sample, units: Array.from({ length: 201 }, () => ({ type: 'note', text: 'n' })) },
      empty_text: { ...sample, units: [{ type: 'note', text: '   ' }] },
    }
    // 形の誤りは入口の型（zod）が断り、中身の誤りは `@app/board` が断る（problems に detail と fix）。どちらも答えの全文を見る。
    const fromLibrary: string[] = []
    for (const [label, request] of Object.entries(variants)) {
      // 本文は日本語の見本のまま送る（題だけ英語）。断りの答えに、見本の文はそのまま入らない。
      const r = await s.w.callTool(s.owner, 'board_create', { ...request, title: 'Sample' })
      expect([label, r.isError]).toEqual([label, true])
      expectEnglish(`board_create ${label}`, r.text)
      if (typeof r.error?.problems?.[0]?.fix === 'string') fromLibrary.push(label)
    }
    expect(fromLibrary).toEqual(expect.arrayContaining(['too_long', 'duplicate_id', 'too_many_units', 'empty_text']))

    const read = await s.w.callTool(s.owner, 'board_read', { id: s.board })
    const base = (read.data as Loose).version as number
    const made = await s.w.callTool(s.owner, 'board_edit', {
      id: s.board,
      base_version: base,
      ops: [{ op: 'add_unit', unit: { type: 'section', id: 'sec_a', title: 'Ideas', notes: ['one', 'two'] } }],
    })
    expect(made.error).toBeNull()
    const version = (made.data as Loose).version as number
    const editOps: Record<string, Loose[]> = {
      not_found: [{ op: 'delete', id: 'nothing_here' }],
      bad_op: [{ op: 'explode', id: 'sec_a' }],
      move_without_xy: [{ op: 'move', id: 'sec_a' }],
      patch_unknown: [{ op: 'patch', id: 'sec_a', props: { colour: 'red' } }],
      set_text_without_text: [{ op: 'set_text', id: 'sec_a', text: 'x' }],
      bad_id: [{ op: 'delete', id: 'not an id!' }],
      bad_add_unit: [{ op: 'add_unit', unit: { type: 'note', text: 'x', color: 'chartreuse' } }],
      add_note_no_section: [{ op: 'add_note', section: 'nothing_here', text: 'x' }],
      grow_flow: [
        { op: 'add_unit', unit: { type: 'flow', id: 'fl', steps: [{ id: 'st', text: 'a' }, 'b'] } },
        { op: 'set_text', id: 'st', text: 'long. '.repeat(200) },
      ],
    }
    for (const [label, ops] of Object.entries(editOps)) {
      const r = await s.w.callTool(s.owner, 'board_edit', { id: s.board, base_version: version, ops })
      expect([label, r.isError]).toEqual([label, true])
      expectEnglish(`board_edit ${label}`, r.text)
    }
    const none = await s.w.callTool(s.owner, 'board_edit', { id: s.board, base_version: version, ops: [] })
    expect(none.isError).toBe(true)
    expectEnglish('board_edit no ops', none.text)
  })

  test('board refusals in the library itself (no_room, board_full, each sample)', () => {
    const errorOf = (fn: () => unknown): BoardRequestError => {
      try {
        fn()
      } catch (e) {
        if (e instanceof BoardRequestError) return e
        throw e
      }
      throw new Error('not refused')
    }
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const e = errorOf(() => checkBoardRequest({ ...sample, units: [...sample.units, { type: 'nope' }] }))
      expectEnglish(`sample ${name}`, { message: e.message, fix: e.fix })
    }
    const els = layoutBoard(SAMPLES.flow!, { now: 1 }).elements
    const flowFull = errorOf(() =>
      planEdit(els, [{ op: 'set_text', id: 's1', text: 'long. '.repeat(200) }], { now: 2 }),
    )
    expect(flowFull.code).toBe('no_room')
    expectEnglish('no_room', { message: flowFull.message, fix: flowFull.fix })
    const full = errorOf(() =>
      checkBoardRequest(SAMPLES.flow, { existing: Array.from({ length: 5000 }, (_, i) => ({ id: `e${i}` }) as never) }),
    )
    expect(full.code).toBe('board_full')
    expectEnglish('board_full', { message: full.message, fix: full.fix })
  })

  test('sheet refusals: sheet_edit with the formulas from the sheet tests', async () => {
    const s = await setup()
    const made = await s.w.callTool(s.owner, 'sheet_edit', {
      id: s.sheet,
      base_version: 0,
      ops: [
        { op: 'add_sheet', name: 'Sales' },
        {
          op: 'set_cells',
          range: 'A1',
          values: [
            ['Item', 'Amount'],
            ['Apples', 120],
            ['Total', '=SUM(B2:B2)'],
          ],
        },
      ],
    })
    expect(made.error).toBeNull()
    const version = (made.data as Loose).version as number
    const cases: Record<string, Loose[]> = {
      refused_and_invalid: [
        {
          op: 'set_cells',
          sheet: 'Sales',
          range: 'C1',
          values: [['=RAND()'], ['=INDIRECT("A1")'], ['=Sheet1:Sheet3!A1'], ['=[x.xlsx]S!A1'], ['=R1C1'], ['=Nope!A1']],
        },
      ],
      incomplete: [{ op: 'set_cells', sheet: 'Sales', range: 'C2', values: [['=1+'], ['=SUM((A1']] }],
      out_of_range_formula: [{ op: 'set_cells', sheet: 'Sales', range: 'A1', values: [['=A10001']] }],
      out_of_range_cell: [{ op: 'set_cells', sheet: 'Sales', range: 'A10001', values: [['x']] }],
      unknown_sheet: [{ op: 'set_cells', sheet: 'Nope', range: 'A1', values: [['x']] }],
      bad_op: [{ op: 'explode' }],
    }
    for (const [label, ops] of Object.entries(cases)) {
      const r = await s.w.callTool(s.owner, 'sheet_edit', { id: s.sheet, base_version: version, ops })
      expect([label, r.isError]).toEqual([label, true])
      expectEnglish(`sheet_edit ${label}`, r.text)
    }
    const future = await s.w.callTool(s.owner, 'sheet_edit', { id: s.sheet, base_version: version + 99, ops: [] })
    expect(future.isError).toBe(true)
    expectEnglish('sheet_edit future base', future.text)
  })
})
