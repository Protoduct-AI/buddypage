import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { IRONCALC_VERSION, IRONCALC_WASM_SHA256 } from '@app/sheet'
import { wasmPath } from '@app/sheet/engine-node'
import { readPublicBook, StaticSource } from './public-sheet'
import { linkOf, showCell } from './show'

describe('public sheet: the answer is read as untrusted data', () => {
  test('bad shapes are skipped, a formula that fails the first check is shown as text, ids are made up locally', () => {
    const book = readPublicBook({
      timezone: 'UTC',
      sheets: [
        {
          name: 'S',
          rows: 3,
          cols: 2,
          cells: [
            { row: 0, col: 0, input: '1' },
            { row: 0, col: 1, input: '=RAND()' },
            { row: 5, col: 0, input: 'outside' },
            { row: 1, col: 0, input: 42 },
            { row: 2, col: 0, input: '=A1*2', numFmt: { kind: 'percent', decimals: 1 } },
            { row: 2, col: 1, input: "'=A1", blocked: true },
          ],
        },
        'not a sheet',
      ],
    })
    expect(book.sheets).toHaveLength(1)
    const cells = [...book.sheets[0].cells.values()]
    expect(cells.map((c) => c.input)).toEqual(['1', "'=RAND()", '=A1*2', "'=A1"])
    expect(cells[1].blocked).toEqual(['engine_crash'])
    expect(cells[2].numFmt).toEqual({ kind: 'percent', decimals: 1 })
    expect(cells.every((c) => c.id?.startsWith('p0:'))).toBe(true)
  })

  test('the static source drops formulas the screen found, and all formulas when asked', () => {
    const src = new StaticSource({
      timezone: 'UTC',
      sheets: [
        {
          name: 'S',
          rows: 2,
          cols: 2,
          cells: [
            { row: 0, col: 0, input: '=1+1' },
            { row: 0, col: 1, input: '3' },
          ],
        },
      ],
    })
    src.localExcluded.set('p0:0:0', '00000000')
    expect(src.toA1Book().sheets[0].cells[0].input).toBe("'=1+1")
    src.localExcluded.clear()
    src.setExcludeAll(true)
    expect(src.toA1Book().sheets[0].cells.map((c) => c.input)).toEqual(["'=1+1", '3'])
    expect(src.editText(0, 0, 0)).toBe('=1+1')
  })
})

describe('links (S8)', () => {
  test('only a literal http(s) HYPERLINK target becomes a link', () => {
    expect(linkOf('=HYPERLINK("https://example.com/a?b=1","x")')).toBe('https://example.com/a?b=1')
    expect(linkOf('=hyperlink( "http://example.com" )')).toBe('http://example.com/')
    expect(linkOf('=HYPERLINK("javascript:alert(1)","x")')).toBeNull()
    expect(linkOf('=HYPERLINK("https://user:pw@example.com","x")')).toBeNull()
    expect(linkOf('=HYPERLINK(A1,"x")')).toBeNull()
    expect(linkOf('=1+1')).toBeNull()
  })

  test('a blocked formula is never a link and shows its text', () => {
    const cell = { row: 0, col: 0, input: '\'=HYPERLINK("https://e.com")', blocked: ['engine_crash' as const] }
    const s = showCell(cell, { text: 'x', kind: 2 }, true, () => '=HYPERLINK("https://e.com")')
    expect(s).toMatchObject({ link: null, blocked: true, text: '=HYPERLINK("https://e.com")' })
  })
})

describe('S12: the wasm the screen bundles is the pinned IronCalc', () => {
  test('the screen takes the wasm through @app/sheet (the only package that depends on IronCalc), and it is the pinned file', () => {
    const web = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    expect(JSON.stringify(web)).not.toContain('@ironcalc/')
    const worker = readFileSync(new URL('./calc/calc.worker.ts', import.meta.url), 'utf8')
    expect(worker).toContain("from '@app/sheet/engine-wasm-url'")
    const hash = createHash('sha256').update(readFileSync(wasmPath())).digest('hex')
    expect(hash).toBe(IRONCALC_WASM_SHA256)
    const pkg = JSON.parse(readFileSync(wasmPath().replace(/wasm_bg\.wasm$/, 'package.json'), 'utf8'))
    expect(pkg.version).toBe(IRONCALC_VERSION)
  })
})
