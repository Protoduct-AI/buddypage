// 参照の読み取りと、ID への直し・A1 への戻し（S1）。試作の 22 の往復と、試作の 3章の表の全部の形。
import { beforeAll, describe, expect, test } from 'bun:test'
import { getTokens } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { renderFormula, storeFormula } from '../src/formula'
import { colToNumber, numberToCol, quoteSheet, scanFormula } from '../src/refs'
import { TestBook } from './helpers'

beforeAll(() => initEngineFromNode())

function book() {
  const b = new TestBook(7)
  const s1 = b.addSheet('Sheet1', 50, 10)
  for (const n of ['Sheet2', 'My Sheet', "It's", '売上', '売上 2026', 'A1', 'TRUE']) b.addSheet(n, 50, 10)
  return { b, s1 }
}

const illegal = (f: string) =>
  getTokens(f).some((t) => typeof t.token === 'object' && t.token !== null && 'Illegal' in t.token)

/** 試作の 22 の往復（試作の 3章: 22/22 一致）。 */
const ROUNDTRIP_22 = [
  '=A1',
  '=$A$1',
  '=A$1+$A1',
  '=a1',
  '=SUM(A1:B3)',
  '=SUM(A:A)',
  '=SUM($A:$C)',
  '=SUM(1:1)',
  '=SUM($2:$5)',
  '=Sheet2!A1',
  "='My Sheet'!$A$1:B3",
  "='It''s'!A1",
  '=売上!A1',
  "='売上 2026'!B2",
  "='A1'!C3",
  "='TRUE'!B2",
  '=sheet2!a1',
  '=LOG10(100)+A1',
  '="A1"&B1',
  '=IF(A1>1,"x:y",B2)',
  '=SUM( A1 : B2 )',
  '=A1#',
]

/** 試作の 3章の表の、通す形（往復が同じ）。 */
const TABLE_KEEP = [
  '=XFE1',
  '=A1048577',
  '=A0',
  '=A1#',
  '=SUM(A1:B2 B1:C3)',
  '=A1 :B2',
  "='It''s'!A1",
  "='売上 2026'!B2",
  '=売上!A1',
  "='A1'!C3",
  "='TRUE'!B2",
]

/** 試作の 3章の表の、断る形（S6）と、その理由。 */
const TABLE_REJECT: [string, string][] = [
  ['=Sheet2!A1:Sheet2!B2', 'range_with_sheet'],
  ['=Sheet1:Sheet3!A1', 'three_d'],
  ['=A1:Sheet2!B2', 'range_with_sheet'],
  ['=[x.xlsx]Sheet1!A1', 'bracket'],
  ['=Table1[Col]', 'bracket'],
  ['=R1C1', 'r1c1'],
]

describe('ID への直しと A1 への戻しの往復', () => {
  test.each(ROUNDTRIP_22)('試作の22: %s', (f) => {
    const { b, s1 } = book()
    const r = storeFormula(b.view(), s1, f)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const back = renderFormula(b.view(), s1, r.cell)
    expect(back.toUpperCase()).toBe(f.toUpperCase())
    expect(illegal(back)).toBe(false)
    // 保存の形には、A1 の参照が残っていない（参照の所は全部、印）。
    const raw = r.cell.f.replace(/\uE000\d+\uE001/g, '0')
    expect(scanFormula(raw).refs.filter((x) => x.kind === 'cell' || x.kind === 'range')).toEqual([])
  })

  test.each(TABLE_KEEP)('試作の3章の表（通す）: %s', (f) => {
    const { b, s1 } = book()
    const r = storeFormula(b.view(), s1, f)
    expect(r.ok).toBe(true)
    if (r.ok) expect(renderFormula(b.view(), s1, r.cell).toUpperCase()).toBe(f.toUpperCase())
  })

  test.each(TABLE_REJECT)('試作の3章の表（断る）: %s → %s', (f, code) => {
    const { b, s1 } = book()
    const r = storeFormula(b.view(), s1, f)
    expect(r.ok).toBe(false)
    if (!r.ok && r.error.code === 'formula') expect(r.error.problems.map((p) => p.code)).toContain(code as never)
    else throw new Error(`expected a formula problem: ${JSON.stringify(r)}`)
  })

  test('=TAX2026*2 は、両方の読み取りで参照（列 13570）。当方のシートの列の数を越えるので、保存は断る', () => {
    const s = scanFormula('=TAX2026*2')
    expect(s.refs).toHaveLength(1)
    expect(s.refs[0].a.col).toBe(13570)
    const { b, s1 } = book()
    const r = storeFormula(b.view(), s1, '=TAX2026*2')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('ref_out_of_range')
  })

  test('無いシートの名前は断る', () => {
    const { b, s1 } = book()
    const r = storeFormula(b.view(), s1, '=Nope!A1')
    expect(!r.ok && r.error.code).toBe('unknown_sheet')
  })

  test('行が動いても、式は書いた時に指したセルを指す（ID で持つ）', () => {
    const { b, s1 } = book()
    b.setInput(s1, 0, 0, '=B5+Sheet2!C3+SUM(D2:E4)')
    const sid2 = b.view().sheets[1].id
    b.insert(s1, 'rows', 0, 2) // 上に2行
    b.insert(s1, 'cols', 0, 1) // 左に1列
    b.insert(sid2, 'rows', 0, 1)
    const cell = [...b.cells.values()][0].cell
    expect('f' in cell && renderFormula(b.view(), s1, cell)).toBe('=C7+Sheet2!C4+SUM(E4:F6)')
  })

  test('範囲の端の行が消えると、範囲は内側へ縮む。全部消えると #REF!。1つのセルの参照は #REF!', () => {
    const { b, s1 } = book()
    b.setInput(s1, 20, 0, '=SUM(A3:A5)')
    b.setInput(s1, 21, 0, '=A3')
    b.setInput(s1, 22, 0, '=SUM(A4:A4)')
    const formulas = () =>
      [...b.cells.values()].map(({ cell }) => ('f' in cell ? renderFormula(b.view(), s1, cell) : ''))
    b.remove(s1, 'rows', 2, 1) // 3行目を消す
    expect(formulas()).toEqual(['=SUM(A3:A4)', '=#REF!', '=SUM(A3:A3)'])
    b.remove(s1, 'rows', 2, 1) // 元の4行目を消す
    expect(formulas()).toEqual(['=SUM(A3:A3)', '=#REF!', '=SUM(#REF!)'])
  })

  test('参照するシートが消えたら #REF!', () => {
    const { b, s1 } = book()
    b.setInput(s1, 0, 0, '=Sheet2!A1*2')
    b.sheets = b.sheets.filter((s) => s.name !== 'Sheet2')
    const cell = [...b.cells.values()][0].cell
    expect('f' in cell && renderFormula(b.view(), s1, cell)).toBe('=#REF!*2')
  })
})

describe('IronCalc の getTokens との突き合わせ（試作の 55 の式）', () => {
  const CORPUS = [
    '=A1',
    '=$A$1',
    '=A$1+$A1',
    '=a1',
    '=SUM(A1:B3)',
    '=SUM($A$1:$B$3)',
    '=SUM(A:A)',
    '=SUM($A:$C)',
    '=SUM(1:1)',
    '=SUM($2:$5)',
    '=Sheet2!A1',
    '=Sheet2!A1:B2',
    "='My Sheet'!A1",
    "='My Sheet'!$A$1:B3",
    "='It''s'!A1",
    '=売上!A1',
    "='売上 2026'!B2",
    '=Sheet2!A:A',
    '=LOG10(100)',
    '=ATAN2(1,1)',
    '="A1"&B1',
    '=TAX2026*2',
    '=XFD1',
    '=XFE1',
    '=A1048576',
    '=A1048577',
    '=A0',
    '=R1C1',
    '=Sheet1:Sheet3!A1',
    '=[x.xlsx]Sheet1!A1',
    '=Table1[Col]',
    '=A1#',
    '=SUM(A1:B2 B1:C3)',
    '=(A1,B1)',
    '=A1:B2:C3',
    '=Sheet2!A1:Sheet2!B2',
    '=A1:Sheet2!B2',
    '=LET(x1,1,x1+1)',
    '=LAMBDA(a,a+1)(A1)',
    '=IF(A1>1,"x:y",B2)',
    '=INDIRECT("\'My Sheet\'!A1")',
    '=SUM(A1:A3)*2%',
    '=-A1^2',
    '=A1<>B1',
    '=TRUE',
    '=#REF!',
    '=SUM(#REF!,A1)',
    '=1E3+A1',
    '=Sheet1!A1',
    '=sheet2!a1',
    "='A1'!A1",
    "='TRUE'!B2",
    '=_xlfn.XLOOKUP(A1,B:B,C:C)',
    '=A1 :B2',
    '=SUM( A1 : B2 )',
  ]
  type N = { sheet: string | null; c1: number; r1: number; c2: number; r2: number }
  const MAXC = 16384
  const MAXR = 1048576
  const ours = (f: string): N[] =>
    scanFormula(f).refs.map((r) => {
      const a = r.a
      const b = r.b ?? r.a
      return {
        sheet: r.sheet,
        c1: r.kind === 'rows' ? 1 : a.col!,
        r1: r.kind === 'cols' ? 1 : a.row!,
        c2: r.kind === 'rows' ? MAXC : b.col!,
        r2: r.kind === 'cols' ? MAXR : b.row!,
      }
    })
  const theirs = (f: string): N[] => {
    const out: N[] = []
    for (const t of getTokens(f)) {
      // biome-ignore lint/suspicious/noExplicitAny: IronCalc のトークンの型は和の形
      const tk = t.token as any
      if (tk?.Reference) {
        const r = tk.Reference
        out.push({ sheet: r.sheet ?? null, c1: r.column, r1: r.row, c2: r.column, r2: r.row })
      } else if (tk?.Range) {
        const { left: l, right: rr, sheet } = tk.Range
        out.push({ sheet: sheet ?? null, c1: l.column, r1: l.row, c2: rr.column, r2: rr.row })
      }
    }
    return out
  }

  test('当方が通す式では、参照の数・シート・位置が IronCalc と同じ', () => {
    let compared = 0
    const differs: string[] = []
    for (const f of CORPUS) {
      const scan = scanFormula(f)
      if (scan.problems.length) continue // 当方が断る形は比べない（下のテスト）
      if (illegal(f)) continue
      compared++
      const a = JSON.stringify(ours(f))
      const b = JSON.stringify(theirs(f))
      if (a !== b) differs.push(`${f}: ours ${a} ironcalc ${b}`)
    }
    // 試作で見た食い違い（`A1:B2:C3` の読み方。IronCalc は `A1:B2` と `:C3`、当方は A1:B2 と C3）だけが残る。
    expect(differs.filter((d) => !d.startsWith('=A1:B2:C3'))).toEqual([])
    expect(compared).toBeGreaterThan(40)
  })

  test('IronCalc が Illegal とする式のうち、参照の形のものは、当方も断る', () => {
    for (const f of ['=R1C1', '=Sheet2!A1:Sheet2!B2', "=SUM('Sheet1'!A1:'Sheet1'!A2)"]) {
      expect(illegal(f) || f.includes("'Sheet1'!A1:'")).toBe(true)
      expect(scanFormula(f).problems.length).toBeGreaterThan(0)
    }
  })
})

describe('小さな道具', () => {
  test('列の名前と番号', () => {
    for (const [s, n] of [
      ['A', 1],
      ['Z', 26],
      ['AA', 27],
      ['XFD', 16384],
      ['TAX', 13570],
    ] as const) {
      expect(colToNumber(s)).toBe(n)
      expect(numberToCol(n)).toBe(s)
    }
  })
  test('シート名の引用符: 参照・R1C1・TRUE に見える名前、空白・記号・数字で始まる名前は付ける', () => {
    expect(quoteSheet('Sheet1')).toBe('Sheet1')
    expect(quoteSheet('売上')).toBe('売上')
    for (const n of ['A1', 'TAX2026', 'R1C1', 'RC', 'true', 'My Sheet', "It's", '2026', '売上\u3000表', 'a-b'])
      expect(quoteSheet(n).startsWith("'")).toBe(true)
    expect(quoteSheet("It's")).toBe("'It''s'")
  })
})
