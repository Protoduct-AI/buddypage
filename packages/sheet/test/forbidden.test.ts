// S6: 断る関数の名前と、断る参照の形を、全部断る。すり抜けを IronCalc で確かめる（破ろうとする試験）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { checkFormula } from '../src/check'
import { LiveSheetModel } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { FORBIDDEN_FUNCTIONS, nameForms, usesTimeFunctions } from '../src/forbidden'
import { scanFormula } from '../src/refs'
import { TestBook } from './helpers'

const NOW = Date.UTC(2026, 10, 26, 3, 0, 0)

beforeAll(() => initEngineFromNode())

const rejected = (f: string) => !checkFormula(f).ok
const codes = (f: string) => {
  const r = checkFormula(f)
  return r.ok ? [] : r.problems.map((p) => p.code)
}

/** 呼び出しの引数（引数が要る関数に、形の合うものを渡す）。 */
const ARGS: Record<string, string> = {
  RANDBETWEEN: '1,9',
  RANDARRAY: '1',
  INFO: '"system"',
  WEBSERVICE: '"https://example.com"',
  IMPORTDATA: '"https://example.com"',
  IMPORTXML: '"https://example.com","//a"',
  IMPORTRANGE: '"x","A1"',
  IMPORTHTML: '"https://example.com","table",1',
  IMPORTFEED: '"https://example.com"',
  FILTERXML: '"<a/>","//a"',
  IMAGE: '"https://example.com/a.png"',
  RTD: '"x",,"y"',
  CALL: '"x"',
  'REGISTER.ID': '"x","y"',
  INDIRECT: '"AB:CD"',
  OFFSET: 'A1,0,0,1048576,200',
}

describe('断る関数の名前（S6）', () => {
  const SPACES = [' ', '\t', '\n', '\r', '\u00a0', '\u2003', '\u3000', '\u0085', '\u2028', '\ufeff']
  for (const name of FORBIDDEN_FUNCTIONS) {
    const a = ARGS[name] ?? ''
    test(`${name}: 書き方を変えても断る`, () => {
      const variants = [
        `=${name}(${a})`,
        `=${name.toLowerCase()}(${a})`,
        `=1+${name}(${a})*2`,
        `=IF(TRUE,${name}(${a}),0)`,
        `=_xlfn.${name}(${a})`,
        `=_XLFN.${name}(${a})`,
        `=_xlfn._xlfn.${name}(${a})`,
        `=_xlws.${name}(${a})`,
        `=@${name}(${a})`,
        `=-${name}(${a})`,
        `=LET(f,${name},f(${a}))`,
        `=MAKEARRAY(1,1,${name})`,
        `=BYROW(A1:A2,${name})`,
        `=MAKEARRAY(1,1,LAMBDA(r,c,${name}(${a})))`,
        `=${name.normalize('NFKC').replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))}(${a})`, // 全角
        `=${name.replaceAll('I', '\u0131')}(${a})`, // 点の無い i（大文字にすると I）
        `=${name.replaceAll('S', '\u017f')}(${a})`, // 長い s（大文字にすると S）
        ...SPACES.map((s) => `=${name}${s}(${a})`),
      ]
      const passed = variants.filter((f) => !rejected(f))
      expect(passed).toEqual([])
    })
  }

  test('文字列の中・シート名の中の名前は断らない（関数ではない）', () => {
    expect(rejected('="RAND()"&"INFO"')).toBe(false)
    expect(rejected("='RAND'!A1+1")).toBe(false)
    expect(rejected('=RANDOMIZE_NOT_A_FUNCTION+1')).toBe(false)
    expect(rejected('=SUM(1,2)')).toBe(false)
  })

  test('S17: INDIRECT と OFFSET を断る（1行目の INDIRECT("AB:CD")・OFFSET(A1,0,0,1048576,200) は IronCalc を止めた）', () => {
    expect(codes('=INDIRECT("AB:CD")')).toContain('forbidden_function')
    expect(codes('=SUM(OFFSET(A1,0,0,1048576,200))')).toContain('forbidden_function')
    expect(codes('=indirect ("A1")')).toContain('forbidden_function')
    // レビュー（1往復め）の再現の式。どれも S9 の1つめを通り、組み立てを通って IronCalc を止めた（f0d7d1f の時点）。
    for (const f of [
      '=SUM(INDIRECT("AB:CD")+0)',
      '=SUM(OFFSET(A1,0,0,1048576,16384)+0)',
      '=ROWS(INDIRECT("A:XFD")+0)',
      '=SUM(INDIRECT("1:1048576")*1)',
    ])
      expect(codes(f)).toContain('forbidden_function')
    expect(FORBIDDEN_FUNCTIONS).toContain('INDIRECT')
    expect(FORBIDDEN_FUNCTIONS).toContain('OFFSET')
  })

  test('断る理由に名前が付く', () => {
    const r = checkFormula('=RAND()+INFO("system")')
    expect(r.ok).toBe(false)
    if (!r.ok)
      expect(
        r.problems
          .filter((p) => p.code === 'forbidden_function')
          .map((p) => p.detail)
          .sort(),
      ).toEqual(['INFO', 'RAND'])
  })

  test('名前の比べの形（_xlfn. を外す、. で分ける、NFKC）', () => {
    expect(nameForms('_xlfn.Rand')).toContain('RAND')
    expect(nameForms('REGISTER.ID')).toContain('REGISTER.ID')
    expect(nameForms('ｒａｎｄ')).toContain('RAND')
    expect(nameForms('\u0131nfo')).toContain('INFO')
  })

  test('時刻の関数（S7）を見つける', () => {
    expect(usesTimeFunctions(scanFormula('=NOW()+1'))).toBe(true)
    expect(usesTimeFunctions(scanFormula('=today ()'))).toBe(true)
    expect(usesTimeFunctions(scanFormula('=_xlfn.TODAY()'))).toBe(true)
    expect(usesTimeFunctions(scanFormula('="NOW()"&A1'))).toBe(false)
    expect(usesTimeFunctions(scanFormula('=NOWHERE+1'))).toBe(false)
  })
})

describe('すり抜けの試験: 当方が通した形を、組み立てまで通して IronCalc で計算し、断る関数が動かないこと', () => {
  // 名前の中・名前とかっこの間に、変わった字を1つ入れる。当方の入力の道（検査 → ID の形 → A1 のブック → 組み立て）を
  // 通ったものだけを IronCalc で計算する（実際に IronCalc に届くのは、この道を通ったものだけ）。計算した値が、乱数の関数なら
  // 数、INFO なら文字（"browser" など）であれば、動いた＝すり抜け。
  const ODD = [
    '\u200b',
    '\u200c',
    '\u200d',
    '\u00ad',
    '\ufeff',
    '\u0085',
    '\u180e',
    '\u2028',
    '\u2029',
    '\u0301',
    '\ufe0f',
    '\u2060',
    '\u3000',
    '\u00a0',
    '\u2003',
    '\t',
    '\n',
    ' ',
    '$',
    '.',
    '_',
    '\\',
    '@',
    "'",
    '"',
    '#',
    '!',
    ':',
    '(',
    ')',
    ',',
    '\u0131',
    '\u017f',
    '\u212a',
    '\uff21',
    '\u0000',
    '\u001f',
    '\u007f',
  ]
  const TARGETS: [string, string, 'number' | 'text'][] = [
    ['RAND', '', 'number'],
    ['RANDBETWEEN', '1,9', 'number'],
    ['RANDARRAY', '2', 'number'],
    ['INFO', '"system"', 'text'],
  ]
  test('名前の各所と、かっこの前に、変わった字を1つ入れた形', () => {
    let tried = 0
    let accepted = 0
    const bypass: string[] = []
    for (const [name, args, ranAs] of TARGETS) {
      const call = `${name}(`
      for (let at = 0; at <= name.length; at++) {
        for (const x of ODD) {
          const f = `=${call.slice(0, at)}${x}${call.slice(at)}${args})`
          tried++
          const b = new TestBook(3)
          const sid = b.addSheet('Sheet1', 20, 10)
          try {
            b.setInput(sid, 0, 0, f)
          } catch {
            continue // 当方が断った
          }
          accepted++
          const live = LiveSheetModel.build(b.a1(), NOW)
          const type = live.peek(NOW, (m) => m.getCellType(0, 1, 1))
          const value = live.formatted(0, 0, 0)
          live.free()
          // getCellType: 1 数、2 文字、4 真偽、16 エラー
          if ((ranAs === 'number' && type === 1) || (ranAs === 'text' && type === 2 && !value.startsWith('=')))
            bypass.push(`${JSON.stringify(f)} → ${value}`)
        }
      }
    }
    expect(bypass).toEqual([])
    expect(tried).toBeGreaterThan(1000)
    // 何も通らない試験ではないこと（通った形も、IronCalc では動かなかった）。
    expect(accepted).toBeGreaterThan(30)
  })
})

describe('断る参照の形（S6）', () => {
  const CASES: [string, string][] = [
    ['=Sheet1:Sheet3!A1', 'three_d'],
    ['=SUM(Sheet1:Sheet3!A1:B2)', 'three_d'],
    ["='Sheet 1:Sheet 3'!A1", 'three_d'],
    ['=Sheet1 : Sheet3!A1', 'three_d'],
    ['=[x.xlsx]Sheet1!A1', 'bracket'],
    ["='[x.xlsx]Sheet1'!A1", 'bad_sheet_name'],
    ["='C:\\dir\\[x.xlsx]Sheet1'!A1", 'bad_sheet_name'],
    ["='C:\\dir\\[x.xlsx]Sheet1'!A1", 'three_d'],
    ['=Table1[Col]', 'bracket'],
    ['=Table1[[#All],[Col]]', 'bracket'],
    ['=Sheet2!A1:Sheet2!B2', 'range_with_sheet'],
    ["='Sheet1'!A1:'Sheet1'!A2", 'range_with_sheet'],
    ['=A1:Sheet2!B2', 'range_with_sheet'],
    ['=A1 : Sheet2!B2', 'range_with_sheet'],
    ['=R1C1', 'r1c1'],
    ['=r1c1+1', 'r1c1'],
    ['=RC', 'r1c1'],
    ['=R2C', 'r1c1'],
    ['=R[1]C[1]', 'bracket'],
    ['=SUM(1,', 'unclosed_paren'],
    ['=SUM(1))', 'extra_close_paren'],
    ['="abc', 'unclosed_string'],
    ["='My Sheet!A1", 'unclosed_sheet_name'],
    ['=Sheet1!', 'sheet_without_ref'],
    ["='Sheet1'+1", 'sheet_without_ref'],
    ['=A1\uE000', 'reserved_char'],
    ['="\uE001"', 'reserved_char'],
  ]
  test.each(CASES)('%s → %s', (f, code) => {
    expect(codes(f)).toContain(code as never)
  })

  test('通す形（似ているが正しい）', () => {
    for (const f of [
      '=RC2',
      '=Sheet2!A1:B2',
      "='My Sheet'!A1:B2",
      '=A1:B2',
      '=#REF!+1',
      '=SUM(#REF!)',
      '=A1 :B2',
      '={1,2;3,4}',
    ])
      expect(codes(f)).toEqual([])
  })

  test('= で始まらない・長すぎる', () => {
    expect(codes('SUM(1)')).toEqual(['not_formula'])
    expect(codes(`=${'1+'.repeat(4000)}1`)).toEqual(['too_long'])
  })
})
