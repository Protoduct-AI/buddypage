// 公開リンクの画面の、シートの所（TS-4）。読むだけ。部屋にはつながない。
// サーバーが返す「今の値だけの A1 のブック」を、画面の Web Worker（直す画面と同じ calc/）で計算して、同じ格子で見せる。
// 公開リンクの道（`/s/…`）の CSP の下で動く（殻と同じ CSP。S13 の2項目）。選ぶ・コピー・式の欄を見ることはできる。
//
// 中身は、ほかの人が書いたもの（信じない）: 形を確かめ、式はもう一度、検査の1つめを掛ける（通らなければ文字にする）。
import {
  type A1Book,
  type A1Cell,
  type CellStyle,
  checkFormula,
  DEFAULT_COL_WIDTH,
  engineInputForValue,
  isColWidth,
  MAX_COLS,
  MAX_STYLES,
  MAX_ROWS,
  MAX_SHEETS,
  type NumFmt,
  numFmtCode,
  parseNumFmtCode,
  parseStyleCode,
} from '@app/sheet'
import { type ClipboardEvent, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@/i18n'
import { LeaveConfirm } from '@/slides/present/leave'
import '@/slides/slides.css'
import { CalcClient, type CalcSource } from './calc/client'
import { rememberCopy, toTsv } from './clipboard'
import { FormulaBar } from './formula-bar'
import { addressOf, Grid, type GridSource, type Pos, rangeOf, type Selection } from './grid'
import { CalcWorkerContext, calcTimes } from './calc/worker-context'
import type { MirrorChange } from './mirror'
import { posOf } from './mirror'
import { showCell } from './show'
import { CalcNotice, SheetTabs } from './toolbar'
import './sheet.css'

interface StaticSheet {
  name: string
  rows: number
  cols: number
  cells: Map<number, A1Cell>
  /** 書式と列の幅（TS-5）。決まった形の書式・範囲の内の幅だけを読む。 */
  looks: { styles: Map<number, CellStyle>; widths: number[] }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isIndex = (v: unknown, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < max

function readNumFmt(v: unknown): NumFmt | undefined {
  if (!isRecord(v)) return undefined
  try {
    return parseNumFmtCode(numFmtCode(v as unknown as NumFmt)) ?? undefined
  } catch {
    return undefined
  }
}

/** サーバーの答えを読む（形の合わない所は飛ばす）。 */
export function readPublicBook(raw: unknown): { timezone: string; sheets: StaticSheet[] } {
  const book = isRecord(raw) ? raw : {}
  const timezone = typeof book.timezone === 'string' ? book.timezone : 'Asia/Tokyo'
  const sheets: StaticSheet[] = []
  const list = Array.isArray(book.sheets) ? book.sheets.slice(0, MAX_SHEETS) : []
  list.forEach((s, si) => {
    if (!isRecord(s)) return
    const rows = isIndex(s.rows, MAX_ROWS + 1) ? s.rows : 0
    const cols = isIndex(s.cols, MAX_COLS + 1) ? s.cols : 0
    const cells = new Map<number, A1Cell>()
    for (const c of Array.isArray(s.cells) ? s.cells : []) {
      if (!isRecord(c) || !isIndex(c.row, rows) || !isIndex(c.col, cols) || typeof c.input !== 'string') continue
      let input = c.input
      const blocked = c.blocked === true || (input.startsWith('=') && !checkFormula(input).ok)
      if (blocked && input.startsWith('=')) input = engineInputForValue(input)
      const cell: A1Cell = { row: c.row, col: c.col, input, id: `p${si}:${c.row}:${c.col}`, mark: '00000000' }
      const numFmt = readNumFmt(c.numFmt)
      if (numFmt) cell.numFmt = numFmt
      if (blocked) cell.blocked = ['engine_crash']
      cells.set(posOf(c.row, c.col), cell)
    }
    const styles = new Map<number, CellStyle>()
    for (const x of Array.isArray(s.styles) ? s.styles.slice(0, MAX_STYLES) : []) {
      if (!isRecord(x) || !isIndex(x.row, rows) || !isIndex(x.col, cols)) continue
      const st = parseStyleCode(x.style)
      if (st) styles.set(posOf(x.row, x.col), st)
    }
    const widths = new Array<number>(cols).fill(DEFAULT_COL_WIDTH)
    for (const x of Array.isArray(s.widths) ? s.widths.slice(0, MAX_COLS) : [])
      if (isRecord(x) && isIndex(x.col, cols) && isColWidth(x.width)) widths[x.col] = x.width
    sheets.push({
      name: typeof s.name === 'string' ? s.name : `Sheet${si + 1}`,
      rows,
      cols,
      cells,
      looks: { styles, widths },
    })
  })
  return { timezone, sheets }
}

/** 読むだけの写し（計算の出どころと、格子の出どころ）。 */
export class StaticSource implements CalcSource, GridSource {
  readonly timezone: string
  readonly sheets: StaticSheet[]
  readonly localExcluded = new Map<string, string>()
  excludeAll = false
  readonly #listeners = new Set<(c: MirrorChange) => void>()

  constructor(raw: unknown) {
    const book = readPublicBook(raw)
    this.timezone = book.timezone
    this.sheets = book.sheets
  }

  get usesTime(): boolean {
    return this.sheets.some((s) => [...s.cells.values()].some((c) => /\b(NOW|TODAY)\s*\(/i.test(c.input)))
  }

  excluded(cell: A1Cell): boolean {
    if (!cell.input.startsWith('=')) return false
    return this.excludeAll || (cell.id !== undefined && this.localExcluded.has(cell.id))
  }

  toA1Book(): A1Book {
    const sheets = this.sheets.map((s) => ({
      name: s.name,
      rows: s.rows,
      cols: s.cols,
      cells: [...s.cells.values()]
        .map((c) =>
          this.excluded(c) ? { ...c, input: engineInputForValue(c.input), blocked: ['engine_crash' as const] } : c,
        )
        .sort((x, y) => x.row - y.row || x.col - y.col),
    }))
    return { timezone: this.timezone, sheets }
  }

  cellAt(si: number, row: number, col: number): A1Cell | undefined {
    return this.sheets[si]?.cells.get(posOf(row, col))
  }

  looks(si: number) {
    return this.sheets[si]?.looks ?? { styles: new Map<number, CellStyle>(), widths: [] }
  }

  editText(si: number, row: number, col: number): string {
    const c = this.cellAt(si, row, col)
    if (!c) return ''
    if (c.input.startsWith("'")) return c.input.slice(1)
    return c.input
  }

  setExcludeAll(on: boolean): void {
    this.excludeAll = on
    for (const fn of this.#listeners) fn({ full: true })
  }

  subscribe(fn: (c: MirrorChange) => void): () => void {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }
}

export default function PublicSheet({ book }: { book: unknown }) {
  const createWorker = useContext(CalcWorkerContext)
  const source = useMemo(() => new StaticSource(book), [book])
  // 計算の Worker は効果の中で作って捨てる（StrictMode の2回の効果でも、捨てたものを使わない）。
  const [calc, setCalc] = useState<CalcClient | null>(null)
  useEffect(() => {
    const c = new CalcClient({ mirror: source, createWorker, ...calcTimes() })
    setCalc(c)
    return () => {
      setCalc(null)
      c.destroy()
    }
  }, [source, createWorker])
  if (!calc) return null
  return <PublicSheetView source={source} calc={calc} />
}

function PublicSheetView({ source, calc }: { source: StaticSource; calc: CalcClient }) {
  const [tick, setTick] = useState(0)
  useEffect(() => calc.subscribe(() => setTick((n) => n + 1)), [calc])
  const [sheet, setSheet] = useState(0)
  const [sel, setSel] = useState<Selection>({ active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 } })
  const [link, setLink] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const range = rangeOf(sel)
  const { r1, r2, c1, c2 } = range
  useEffect(() => {
    calc.setSelection({ sheet, r1, r2, c1, c2 })
  }, [calc, sheet, r1, r2, c1, c2])

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は正と計算が変わった合図
  const show = useCallback(
    (row: number, col: number) => {
      const cell = source.cellAt(sheet, row, col)
      return showCell(cell, calc.valueAt(sheet, row, col), cell ? source.excluded(cell) : false, () =>
        source.editText(sheet, row, col),
      )
    },
    [source, calc, sheet, tick],
  )
  const describe = useCallback(
    (p: Pos) => {
      const s = show(p.r, p.c)
      const parts = [addressOf(p), s.text === '' ? t('sheet.cell.empty') : s.text]
      const edit = source.editText(sheet, p.r, p.c)
      if (edit.startsWith('=')) parts.push(t('sheet.cell.formula', { formula: edit }))
      if (s.blocked) parts.push(t('sheet.cell.blocked'))
      if (s.link) parts.push(t('sheet.cell.link'))
      return parts.join('、')
    },
    [show, source, sheet],
  )
  const onView = useCallback(
    (v: { r1: number; r2: number; c1: number; c2: number }) => calc.setView({ sheet, ...v }),
    [calc, sheet],
  )

  const copy = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    const box = { sheet, ...range }
    if (!calc.hasValues(box) && calc.status.kind === 'ready') return
    const values: string[][] = []
    const texts: string[][] = []
    for (let r = box.r1; r <= Math.min(box.r2, box.r1 + 999); r++) {
      const vr: string[] = []
      const tr: string[] = []
      for (let c = box.c1; c <= box.c2; c++) {
        vr.push(show(r, c).text)
        tr.push(source.editText(sheet, r, c))
      }
      values.push(vr)
      texts.push(tr)
    }
    const tsv = toTsv(values)
    e.clipboardData.setData('text/plain', tsv)
    rememberCopy({ tsv, row: box.r1, col: box.c1, texts })
  }

  const current = source.sheets[sheet]
  if (!current) return <p className="text-muted-foreground">{t('sheet.empty.title')}</p>
  return (
    <div className="flex h-[calc(100dvh-10rem)] min-h-96 flex-col gap-2" data-testid="public-sheet">
      <CalcNotice
        status={calc.status}
        gaveUp={calc.gaveUp}
        excluded={0}
        marked={0}
        canType={false}
        onStop={() => calc.stop()}
        onRestart={() => calc.restart()}
        onUnmark={() => {}}
      />
      <FormulaBar
        address={addressOf(sel.active)}
        text={source.editText(sheet, sel.active.r, sel.active.c)}
        canType={false}
        error={null}
        onJump={(p) => {
          if (p.r >= current.rows || p.c >= current.cols) return false
          setSel({ active: p, anchor: p })
          inputRef.current?.focus()
          return true
        }}
        onStart={() => {}}
        onChange={() => {}}
        onCommit={() => true}
        onCancel={() => inputRef.current?.focus()}
        onLeave={() => {}}
      />
      <Grid
        mirror={source}
        sheet={sheet}
        tick={tick}
        canType={false}
        sel={sel}
        setSel={setSel}
        editing={null}
        setEditing={() => {}}
        onCommit={() => true}
        onClear={() => {}}
        onCopy={copy}
        onPaste={(e) => e.preventDefault()}
        onUndo={() => {}}
        onRedo={() => {}}
        onLink={setLink}
        onToolbar={() => {}}
        show={show}
        describe={describe}
        peers={[]}
        inputRef={inputRef}
        onView={onView}
      />
      {source.sheets.length > 1 ? (
        <SheetTabs
          sheets={source.sheets.map((s, i) => ({ id: String(i), name: s.name }))}
          current={String(sheet)}
          onSelect={(id) => {
            setSheet(Number(id))
            setSel({ active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 } })
          }}
        />
      ) : null}
      {link ? <LeaveConfirm href={link} onDone={() => setLink(null)} returnFocus={() => inputRef.current} /> : null}
      <span hidden data-testid="sheet-calc-status" data-status={calc.status.kind} />
    </div>
  )
}
