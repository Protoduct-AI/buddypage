// CSV の取り込みと書き出し（SPEC v07 TS-6、V9）。
import { beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import {
  applyCsvImport,
  CSV_IMPORT_CHUNK_BYTES,
  csvSheetName,
  isImportUntouched,
  planCsvImport,
} from '../src/csv-import'
import {
  csvDelimiterFor,
  csvField,
  decodeCsvBytes,
  guardCsvText,
  interpretCsvField,
  MAX_CSV_BYTES,
  needsCsvGuard,
  parseCsv,
  toCsv,
} from '../src/csv'
import { LiveSheetModel } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { parseValueText } from '../src/input'
import { MAX_CELLS, MAX_COLS, MAX_ROWS, MAX_SHEETS } from '../src/limits'
import { addSheet, cellsKv, readA1Book, readBookView, setCells } from '../src/yjs'
import { seededRandom } from './helpers'

beforeAll(() => initEngineFromNode())

const enc = (s: string) => new TextEncoder().encode(s)

/** 表計算ソフトが式として読む頭（`'` の無い欄）。 */
const FORMULA_START = /^[\s\u200B-\u200F\u2060\u061C]*[=+\-@|%＝＋－＠]|^[\t\r\n]/u

/** CSV の文字を、欄の並びとして読む（守りの `'` を外さない。表計算ソフトが見る欄）。 */
function rawFields(csv: string): string[][] {
  const r = parseCsv(csv, { maxCells: Number.MAX_SAFE_INTEGER, maxCellChars: 1e9, maxRows: 1e9, maxCols: 1e9 })
  if (!r.ok) throw new Error(JSON.stringify(r.error))
  return r.rows
}

describe('書き出しの守り（V9）', () => {
  test("式の頭の字・タブ・CR・LF・頭の空白の後ろ・全角の字で始まる文字に `'` を付ける", () => {
    for (const s of [
      '=1+1',
      '+A1',
      '-A1',
      '@SUM(A1)',
      '|calc',
      '%x',
      '\t=1',
      '\tabc',
      '\rabc',
      '\nabc',
      '  =1',
      '　=1',
      ' +1',
      '＝1',
      '＋1',
      '－1',
      '＠x',
      "'=1",
      "''+1",
      '\u200b=1',
      '\u200e=1',
      '\u061c+1',
      '\u2060@x',
    ]) {
      expect(needsCsvGuard(s)).toBe(true)
      expect(guardCsvText(s)).toBe(`'${s}`)
    }
    for (const s of ['abc', '1', "'abc", 'a=b', ' a', '#DIV/0!', '¥1,000', '2026/11/26'])
      expect(needsCsvGuard(s)).toBe(false)
  })

  test('数・真偽のセルは、表示が数の形のときだけ守らない。ほかの表示なら守る', () => {
    expect(csvField('-1,000', 1)).toBe('"-1,000"')
    expect(csvField('-5', 1)).toBe('-5')
    expect(csvField('-¥1,000', 1)).toBe('"-¥1,000"')
    expect(csvField('-50%', 1)).toBe('-50%')
    expect(csvField('-1.5E+21', 1)).toBe('-1.5E+21')
    expect(csvField('2026/11/26 10:30', 1)).toBe('2026/11/26 10:30')
    expect(csvField('TRUE', 4)).toBe('TRUE')
    // 数のセルでも、思わぬ表示は守る。
    expect(csvField('-1+2', 1)).toBe("'-1+2")
    expect(csvField('=1', 1)).toBe("'=1")
    // 文字のセルの `-5` は守る（取り込みで文字に戻る）。
    expect(csvField('-5', 2)).toBe("'-5")
    expect(csvField('-5')).toBe("'-5")
  })

  test('`"`・`,`・改行・頭と終わりの空白は囲む。BOM と CRLF', () => {
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('say "hi"')).toBe('"say ""hi"""')
    expect(csvField('a\nb')).toBe('"a\nb"')
    expect(csvField(' a')).toBe('" a"')
    expect(csvField('\t=1')).toBe("'\t=1") // 守りの後ろはタブ（囲まない。頭が ' なので式にならない）
    const csv = toCsv([[{ text: 'a' }, { text: '=1' }], [{ text: '1', kind: 1 }]])
    expect(csv).toBe("﻿a,'=1\r\n1\r\n")
  })

  test("でたらめな文字 2万通り: 書き出した欄は、どれも式の頭にならない（`'` が先）", () => {
    const rnd = seededRandom(7)
    const alphabet = [
      '=',
      '+',
      '-',
      '@',
      '|',
      '%',
      '＝',
      '＋',
      '－',
      '＠',
      '\t',
      '\r',
      '\n',
      ' ',
      '　',
      '\u200b',
      '\u200e',
      '\u061c',
      "'",
      '"',
      ',',
      'a',
      '1',
      '¥',
      '.',
      '/',
      ':',
      'E',
    ]
    const kinds = [undefined, 1, 2, 4, 16]
    for (let n = 0; n < 20_000; n++) {
      const len = 1 + Math.floor(rnd() * 8)
      let s = ''
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)]
      const kind = kinds[Math.floor(rnd() * kinds.length)]
      const field = rawFields(`${csvField(s, kind)}\r\n`)[0]?.[0] ?? ''
      // 守らないのは、数・真偽のセルで、表示が「符号1つ＋数字」の形だけ（`-1+2` のような式の形は守る）。
      const plainNumber =
        (kind === 1 || kind === 4) && /^-?¥?(?:\d[\d,]*(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?%?$/.test(field)
      if (FORMULA_START.test(field) && !plainNumber)
        throw new Error(`guard missed: ${JSON.stringify(s)} (${kind}) → ${JSON.stringify(field)}`)
    }
  })
})

describe('取り込みの読み方（V9）', () => {
  test('`=` で始まる値は文字。選んだときだけ式', () => {
    expect(interpretCsvField('=1+1')).toEqual({ kind: 'value', value: '=1+1' })
    expect(interpretCsvField('=1+1', { formulas: true })).toEqual({ kind: 'formula', text: '=1+1' })
    expect(interpretCsvField('=')).toEqual({ kind: 'value', value: '=' })
    expect(interpretCsvField('+A1')).toEqual({ kind: 'value', value: '+A1' })
    expect(interpretCsvField('-5')).toEqual({ kind: 'value', value: -5 })
    expect(interpretCsvField('＝1+1', { formulas: true })).toEqual({ kind: 'value', value: '＝1+1' })
  })

  test("守りの `'` は1つ外して文字。ほかの `'` は残す", () => {
    expect(interpretCsvField("'=1+1", { formulas: true })).toEqual({ kind: 'value', value: '=1+1' })
    expect(interpretCsvField("'-5")).toEqual({ kind: 'value', value: '-5' })
    expect(interpretCsvField("''=1")).toEqual({ kind: 'value', value: "'=1" })
    expect(interpretCsvField("'abc")).toEqual({ kind: 'value', value: "'abc" })
    expect(interpretCsvField("'123")).toEqual({ kind: 'value', value: "'123" })
  })

  test('数・通貨・日付・時刻は、打った文字と同じに読む（S4）', () => {
    expect(interpretCsvField('¥1,000')).toEqual({
      kind: 'value',
      value: 1000,
      format: { kind: 'currency', decimals: 0 },
    })
    expect(interpretCsvField('2026/11/26')).toMatchObject({ kind: 'value', format: { kind: 'date' } })
    expect(interpretCsvField('10:30')).toMatchObject({ kind: 'value', format: { kind: 'time' } })
    expect(interpretCsvField('TRUE')).toEqual({ kind: 'value', value: true })
    expect(interpretCsvField('$1,000')).toEqual({ kind: 'value', value: '$1,000' })
  })

  test('往復: 文字のセルを書き出して取り込むと、同じ文字に戻る（でたらめ 2万通り）', () => {
    const rnd = seededRandom(11)
    const alphabet = ['=', '+', '-', '@', '|', '%', '＝', '\t', '\n', ' ', "'", '"', ',', 'a', 'あ', '1', '#']
    let checked = 0
    for (let n = 0; n < 20_000; n++) {
      const len = 1 + Math.floor(rnd() * 7)
      let s = ''
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)]
      // 数などに読める文字（`1`、`TRUE`）は、文字のままには戻らない（Excel と同じ。往復の対象の外）。
      if (!needsCsvGuard(s) && parseValueText(s) !== null) continue
      const csv = toCsv([[{ text: s, kind: 2 }, { text: 'x' }]])
      const parsed = parseCsv(decodeOk(enc(csv)))
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.error))
      const back = interpretCsvField(parsed.rows[0][0])
      if (back.kind !== 'value' || back.value !== s)
        throw new Error(`round trip: ${JSON.stringify(s)} → ${JSON.stringify(back)}`)
      checked++
    }
    expect(checked).toBeGreaterThan(15_000)
  })
})

function decodeOk(bytes: Uint8Array): string {
  const r = decodeCsvBytes(bytes)
  if (!r.ok) throw new Error(r.error.code)
  return r.text
}

describe('文字コード', () => {
  test('UTF-8（BOM あり・なし）を読む', () => {
    expect(decodeOk(enc('名前,値\n'))).toBe('名前,値\n')
    expect(decodeOk(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('名前,値\n')]))).toBe('名前,値\n')
  })
  test('Shift_JIS・UTF-16・NUL・大きすぎるものは断る', () => {
    // 「名前」の Shift_JIS（96BC 914F）。
    expect(decodeCsvBytes(new Uint8Array([0x96, 0xbc, 0x91, 0x4f, 0x2c, 0x31]))).toEqual({
      ok: false,
      error: { code: 'encoding' },
    })
    expect(decodeCsvBytes(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toMatchObject({
      ok: false,
      error: { code: 'encoding' },
    })
    expect(decodeCsvBytes(new Uint8Array([0xfe, 0xff, 0x00, 0x41]))).toMatchObject({
      ok: false,
      error: { code: 'encoding' },
    })
    expect(decodeCsvBytes(enc('a,\u0000b'))).toMatchObject({ ok: false, error: { code: 'binary' } })
    expect(decodeCsvBytes(new Uint8Array(MAX_CSV_BYTES + 1))).toMatchObject({ ok: false, error: { code: 'too_large' } })
  })
})

describe('CSV を読む', () => {
  test('CRLF・LF・CR、囲んだ中の改行と `""`、終わりの空の欄と行', () => {
    const r = parseCsv('a,b\r\n"x\r\ny","say ""hi"""\rc,,\n\nd\n\n\n')
    expect(r).toEqual({
      ok: true,
      rows: [['a', 'b'], ['x\ny', 'say "hi"'], ['c'], [], ['d']],
      cells: 6,
    })
  })
  test('寛い読み方: 途中の `"`、閉じた後ろの字', () => {
    expect(parseCsv('ab"c,"ab"c\n')).toMatchObject({ ok: true, rows: [['ab"c', 'abc']] })
  })
  test('タブ区切り（.tsv）', () => {
    expect(csvDelimiterFor('a.TSV')).toBe('\t')
    expect(csvDelimiterFor('a.csv')).toBe(',')
    expect(parseCsv('a\tb,c\n', { delimiter: '\t' })).toMatchObject({ ok: true, rows: [['a', 'b,c']] })
  })
  test('閉じていない `"`、空のファイルは断る', () => {
    expect(parseCsv('a,"b\nc\n')).toEqual({ ok: false, error: { code: 'unclosed_quote', row: 1, col: 2 } })
    expect(parseCsv('')).toEqual({ ok: false, error: { code: 'empty' } })
    expect(parseCsv('\n\n,,\n')).toEqual({ ok: false, error: { code: 'empty' } })
  })
  test('上限: 行・列・1セルの字数・セルの数を越えたら、そこで断る', () => {
    expect(parseCsv('a\n'.repeat(MAX_ROWS + 1))).toMatchObject({ ok: false, error: { code: 'too_many_rows' } })
    expect(parseCsv('a\n'.repeat(MAX_ROWS))).toMatchObject({ ok: true })
    expect(parseCsv(`${'a,'.repeat(MAX_COLS)}a\n`)).toMatchObject({
      ok: false,
      error: { code: 'too_many_cols', col: MAX_COLS + 1 },
    })
    // 終わりの空の欄は数えない。
    expect(parseCsv(`${'a,'.repeat(MAX_COLS - 1)}a${','.repeat(500)}\n`)).toMatchObject({ ok: true })
    expect(parseCsv(`${'x'.repeat(8001)}\n`)).toMatchObject({ ok: false, error: { code: 'cell_too_long' } })
    expect(parseCsv(`"${'x'.repeat(8001)}"\n`)).toMatchObject({ ok: false, error: { code: 'cell_too_long' } })
    expect(parseCsv('a,b\nc,d\n', { maxCells: 3 })).toMatchObject({
      ok: false,
      error: { code: 'too_many_cells', limit: 3 },
    })
  })
  test('でたらめな入力 5,000 通りで、落ちない（読めるか、理由つきで断る）', () => {
    const rnd = seededRandom(3)
    const alphabet = ['"', ',', '\r', '\n', 'a', '=', "'", ' ', '\t', '""']
    for (let n = 0; n < 5_000; n++) {
      let s = ''
      const len = Math.floor(rnd() * 30)
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)]
      const r = parseCsv(s, { maxCols: 5, maxRows: 5 })
      if (r.ok) {
        expect(r.rows.length).toBeLessThanOrEqual(5)
        for (const row of r.rows) expect(row.length).toBeLessThanOrEqual(5)
      } else expect(typeof r.error.code).toBe('string')
    }
  })
})

function newBook(): { doc: Y.Doc; first: string } {
  const doc = new Y.Doc()
  const first = addSheet(doc, 'Sheet1', 100, 26, seededRandom(5))
  return { doc, first }
}

function importText(doc: Y.Doc, text: string, opts: { formulas?: boolean; name?: string } = {}) {
  const parsed = parseCsv(text)
  if (!parsed.ok) throw new Error(parsed.error.code)
  const name = csvSheetName(opts.name ?? 'data.csv', readBookView(doc))
  const planned = planCsvImport(doc, parsed.rows, { name, formulas: opts.formulas, random: seededRandom(9) })
  if (!planned.ok) return planned
  const updates = applyCsvImport(doc, planned.plan)
  return { ...planned, updates }
}

describe('取り込み（Yjs に書く）', () => {
  test('新しいシートを足して書く。`=` は文字で、計算されない', () => {
    const { doc } = newBook()
    const r = importText(doc, '名前,式,金額\nA,=1+1,¥1,000\nB,=RAND(),"¥2,000"\nC,=WEBSERVICE("http://x"),10:30\n')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.formulas).toBe(0)
    expect(r.plan.formulaTexts).toBe(3)
    const book = readA1Book(doc)
    expect(book.sheets.map((s) => s.name)).toEqual(['Sheet1', 'data'])
    const s = book.sheets[1]
    const at = (row: number, col: number) => s.cells.find((c) => c.row === row && c.col === col)
    expect(at(1, 1)?.input).toBe("'=1+1")
    expect(at(2, 1)?.input).toBe("'=RAND()")
    // `¥1,000` は `,` で分かれる（囲んでいない）ので、`¥1` と `000`。囲んだ方は通貨。
    expect(at(2, 2)?.numFmt).toEqual({ kind: 'currency', decimals: 0 })
    const live = LiveSheetModel.build(book, Date.parse('2026-11-29T00:00:00Z'))
    expect(live.formatted(1, 1, 1)).toBe('=1+1')
    expect(live.formatted(1, 2, 1)).toBe('=RAND()')
    expect(live.formatted(1, 3, 1)).toBe('=WEBSERVICE("http://x")')
    expect(live.formatted(1, 2, 2)).toBe('¥2,000')
    live.free()
  })

  test('式として取り込むと計算される。断る関数・外のブック・3D の参照は、何も書かずに断る', () => {
    const { doc } = newBook()
    const ok = importText(doc, '1,2,=A1+B1\n', { formulas: true })
    expect(ok.ok).toBe(true)
    const live = LiveSheetModel.build(readA1Book(doc), Date.now())
    expect(live.formatted(1, 0, 2)).toBe('3')
    live.free()
    for (const bad of [
      '=[x.xlsx]Sheet1!A1',
      "='[x.xlsx]Sheet1'!A1",
      '=RAND()',
      '=INDIRECT("A1")',
      '=Sheet1:Sheet3!A1',
      '=SUM(A1,',
    ]) {
      const before = Y.encodeStateAsUpdate(doc)
      const r = importText(doc, `a,${bad.includes(',') ? `"${bad}"` : bad}\n`, { formulas: true })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toMatchObject({ code: 'formula', row: 1, col: 2 })
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before) // 何も書いていない
    }
  })

  test('式の指す先が CSV の外なら、上限の内で新しいシートを広げる。上限の外は断る', () => {
    const { doc } = newBook()
    const r = importText(doc, '=SUM(A1:A300),=AD5\n', { formulas: true })
    expect(r.ok).toBe(true)
    const v = readBookView(doc).sheets[1]
    expect(v.rows.live.length).toBe(300)
    expect(v.cols.live.length).toBe(30)
    const bad = importText(doc, '=A10001\n', { formulas: true })
    expect(bad).toMatchObject({ ok: false, error: { code: 'formula', error: { code: 'ref_out_of_range' } } })
  })

  test('シートの名前: 使えない字を外し、重なれば (2)。31 字まで', () => {
    const { doc } = newBook()
    const view = readBookView(doc)
    expect(csvSheetName('sheet1.csv', view)).toBe('sheet1 (2)')
    expect(csvSheetName('a/b:c[1].csv', view)).toBe('a b c 1')
    expect(csvSheetName("'x'.csv", view)).toBe('x')
    expect(csvSheetName('.csv', view)).toBe('Sheet')
    expect([...csvSheetName(`${'あ'.repeat(40)}.csv`, view)].length).toBe(31)
  })

  test('上限: シートの数、ブックのセルの残り', () => {
    const { doc } = newBook()
    for (let i = 1; i < MAX_SHEETS; i++) addSheet(doc, `S${i}`)
    const parsed = parseCsv('a\n')
    if (!parsed.ok) throw new Error()
    expect(planCsvImport(doc, parsed.rows, { name: 'x' })).toEqual({
      ok: false,
      error: { code: 'too_many_sheets', limit: MAX_SHEETS },
    })
    const b = newBook()
    const writes = []
    for (let r = 0; r < 100; r++) for (let c = 0; c < 26; c++) writes.push({ row: r, col: c, cell: { v: 1 } })
    setCells(b.doc, b.first, writes)
    const rows = Array.from({ length: Math.ceil((MAX_CELLS - 2600 + 1) / 10) }, () => Array(10).fill('1'))
    expect(planCsvImport(b.doc, rows, { name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'book_full', limit: MAX_CELLS - 2600 },
    })
  })

  test('大きな取り込み（1万行 × 5 列、長い文字）は、1通の上限を越えない小分けの更新で書く', () => {
    const { doc } = newBook()
    const sizes: number[] = []
    doc.on('update', (u: Uint8Array) => sizes.push(u.byteLength))
    const line = `${'あ'.repeat(40)},=1+1,123,2026/11/26,"a,b"`
    const r = importText(doc, `${Array(MAX_ROWS).fill(line).join('\n')}\n`)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.updates).toBe(sizes.length)
    expect(sizes.length).toBeGreaterThan(3)
    for (const s of sizes) expect(s).toBeLessThan(1024 * 1024)
    expect(Math.max(...sizes)).toBeLessThan(CSV_IMPORT_CHUNK_BYTES * 2)
    expect(cellsKv(doc, r.plan.sheetId).liveCount()).toBe(MAX_ROWS * 5)
    // 読み手が、全部同じに読める（別の文書に写して読む）。
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
    expect(readA1Book(copy)).toEqual(readA1Book(doc))
  })

  test('でたらめな CSV 2,000 通りを文字として取り込む: 式のセルが1つもできない', () => {
    const rnd = seededRandom(21)
    const alphabet = ['=', '+', '-', '@', "'", '"', ',', '\n', 'A1', 'RAND()', '[x.xlsx]S!A1', '1', ' ', '＝']
    for (let n = 0; n < 2_000; n++) {
      const { doc } = newBook()
      let s = ''
      const len = Math.floor(rnd() * 25)
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rnd() * alphabet.length)]
      const parsed = parseCsv(s)
      if (!parsed.ok) continue
      const planned = planCsvImport(doc, parsed.rows, { name: 'x', random: seededRandom(n + 1) })
      if (!planned.ok) throw new Error(JSON.stringify(planned.error))
      for (const [, rec] of planned.plan.cells) expect('f' in rec).toBe(false)
      applyCsvImport(doc, planned.plan)
      for (const c of readA1Book(doc).sheets[1]?.cells ?? []) expect(c.input.startsWith('=')).toBe(false)
    }
  })

  test('取り消してよいかの確かめ: 取り込んだままなら true、だれかがセル・数の形・書式・幅・行と列を変えたら false', async () => {
    const { setFormats, setStyles, setColumnWidths, insertAxis, setCells } = await import('../src/yjs')
    const variants: [string, (doc: Y.Doc, id: string) => void][] = [
      ['set a new cell', (d, id) => setCells(d, id, [{ row: 5, col: 5, cell: { v: 'x' } }])],
      ['change a cell', (d, id) => setCells(d, id, [{ row: 0, col: 0, cell: { v: 'other' } }])],
      ['clear a cell', (d, id) => setCells(d, id, [{ row: 0, col: 1, cell: null }])],
      ['number format', (d, id) => setFormats(d, id, [{ row: 0, col: 0, numFmt: { kind: 'percent', decimals: 0 } }])],
      ['style', (d, id) => setStyles(d, id, [{ row: 0, col: 0, style: { bold: true } }])],
      ['width', (d, id) => setColumnWidths(d, id, [{ col: 0, width: 200 }])],
      ['insert a row', (d, id) => insertAxis(d, id, 'rows', 0, 1)],
    ]
    for (const [what, change] of variants) {
      const { doc } = newBook()
      const parsed = parseCsv('a,b\n1,¥2\n')
      if (!parsed.ok) throw new Error()
      const planned = planCsvImport(doc, parsed.rows, { name: 'x' })
      if (!planned.ok) throw new Error()
      applyCsvImport(doc, planned.plan)
      expect(isImportUntouched(doc, planned.plan)).toBe(true)
      // 別の画面の書き込み（同期で届いたもの）。
      const other = new Y.Doc()
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
      change(other, planned.plan.sheetId)
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
      expect([what, isImportUntouched(doc, planned.plan)]).toEqual([what, false])
    }
  })
})
