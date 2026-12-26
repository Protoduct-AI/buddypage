// シートの画面（段S。TS-4）。道は /t/:id（router.tsx。種類の表 lib/kinds.ts）。
//
//   上: 道具の帯（取り消し・やり直し、数の形・小数の桁、太字・斜体・色・そろえ、行と列（TS-5）と、計算の様子。本人の決め
//       「帯は上」）
//       その下に、式の欄（セルの場所と、選んだセルの中身。式は A1 の形で見せる）
//   中央: 格子（grid.tsx。見えている所だけ描く。入力は選んだセルの上の1つの textarea）
//   下: シートのタブ（移る。直せる人は、足す・名前・並べ替え・消す。TS-5）
// - TS-5 のキー: Ctrl+Alt+= で行（列を全部選んでいれば列）を入れる、Ctrl+Alt+- で消す、Alt+↑・↓（Ctrl+Shift+PageUp・Down）で
//   シートを移る、Shift+Space・Ctrl+Space で行・列を選ぶ、Ctrl+B・Ctrl+I、Shift+F10・メニューのキーで行と列のメニュー。
//
// - 部屋への入口は文書・ボード・スライドと共通（doc/use-room.ts）。シートの決まりの版 `SHEET_RULES_TARGET`（IronCalc の版を
//   含む。S12）を名乗る。違えば、部屋が書き込みを断って読み直しを頼む（今の部屋の仕組み）。
// - 計算は Web Worker（calc/）。正は Yjs。止める決まりは 6.2（5 秒で「計算中」、30 秒で止めて切り分け）。
// - 取り消しは、この画面が書いたセルだけ（write.ts）。ほかの人が後から書いたセルは戻さない。
// - 閲覧・コメントの人、部屋が書くのを止めているときは、読むだけ（帯を出さない。選ぶ・コピーはできる）。
import { SHEET_RULES_TARGET, MAX_CELL_CHARS } from '@app/sheet'
import { CompactButton, RebaseNotice } from '@/doc/compact'
import { sheetRebase } from './rebase'
import {
  crashMarkKey,
  MAX_CRASH_MARKS,
  parseCellKey,
  readCrashMarks,
  setCrashMarks,
  addSheet,
  clearCrashMarks,
  sheetsGone,
  sheetsMap,
  type AxisName,
  type CellStyle,
  MAX_COLS,
  MAX_DECIMALS,
  MAX_ROWS,
  MAX_SHEETS,
  type NumFmt,
  type NumFmtKind,
  numberToCol,
  type StylePatch,
  DEFAULT_COL_WIDTH,
} from '@app/sheet'
import {
  type ClipboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useParams } from 'react-router'
import { toast } from 'sonner'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { Button } from '@/components/ui/button'
import { t, formatNumber, type MessageKey } from '@/i18n'
import { RoomHint, RoomStopped } from '@/doc/room-notice'
import { toneOf } from '@/doc/tones'
import { UnsentText } from '@/doc/unsent'
import { isStopped, type RoomFactory, RoomFactoryContext, useArtifactRoom } from '@/doc/use-room'
import { usePreferences } from '@/lib/preferences'
import { useArtifactFrame } from '@/shell/topbar'
import { shownTitle } from '@/shell/topbar/title-menu'
import { LeaveConfirm } from '@/slides/present/leave'
import '@/slides/slides.css'
import { CalcClient, type CalcStatus } from './calc/client'
import { CalcWorkerContext, calcTimes } from './calc/worker-context'
import { pasteCells, rememberCopy, toTsv } from './clipboard'
import { exportSheetCsv, importCsvFile, type SheetCsvHandlers, usePublishSheetCsv } from './csv'
import { CsvImportDialog } from './csv-dialog'
import { FormulaBar } from './formula-bar'
import { DeleteSheetDialog, PointMenu, RenameDialog, WidthDialog } from './dialogs'
import { addressOf, errorHint, Grid, type PeerBox, type Pos, rangeOf, type Selection } from './grid'
import { SheetMirror } from './mirror'
import { announceCell, peerCells } from './presence'
import { showCell } from './show'
import {
  addSheetOp,
  deleteLines,
  deleteSheetOp,
  insertLines,
  moveLines,
  moveSheetOp,
  renameSheetOp,
  setWidths,
} from './structure'
import { styleWords } from './style-words'
import { CalcNotice, type LineAction, SheetTabs, SheetToolbar } from './toolbar'
import {
  clearCells,
  formatCells,
  type HistoryEntry,
  SheetHistory,
  styleCells,
  type WriteError,
  writeTexts,
} from './write'

/** 書式・数の形を一度に変えられるセルの数（TS-5。貼り付けと同じ）。 */
const MAX_FORMAT_CELLS = 20_000

type DialogState =
  | { kind: 'width'; cols: number[]; returnTo: HTMLElement | null }
  | { kind: 'rename'; sheetId: string; returnTo: HTMLElement | null }
  | { kind: 'delete'; sheetId: string; returnTo: HTMLElement | null }
  | null
import './sheet.css'

export function Component() {
  const { id = '' } = useParams()
  return (
    <SheetRules>
      <SheetScreen artifactId={id} />
    </SheetRules>
  )
}

/** 部屋の入口に、シートの決まりの版を名乗らせる（入口の作りは文書・ボード・スライドと共通のまま）。 */
export function SheetRules({ children }: { children: ReactNode }) {
  const parent = useContext(RoomFactoryContext)
  const factory = useMemo<RoomFactory>(
    () => (options) => parent({ ...options, rulesVersion: SHEET_RULES_TARGET }),
    [parent],
  )
  return <RoomFactoryContext.Provider value={factory}>{children}</RoomFactoryContext.Provider>
}

const SHEET_ROOM = { rebase: sheetRebase }

export function SheetScreen({ artifactId }: { artifactId: string }) {
  const frame = useArtifactFrame()
  // 「軽くする」（TC-2。TS-2c）で部屋の世代が替わったら、未送信のセルを当て直す。
  const room = useArtifactRoom(artifactId, SHEET_ROOM)
  const title = frame.artifact ? shownTitle(frame.artifact) : t('frame.untitled.sheet')
  const stopped = isStopped(room.state.status) ? room.state.status : null
  const capacity = room.refusedFull ? 'full' : room.capacity === 'ok' ? null : room.capacity
  return (
    <section
      aria-label={t('sheet.label')}
      className="sheet-screen relative flex h-[calc(100dvh-3.75rem)] min-h-96 flex-col"
    >
      <h1 className="sr-only">{title}</h1>
      <div className="grid gap-2 px-4 empty:hidden">
        {stopped ? <RoomStopped status={stopped} onReconnect={room.reconnect} /> : null}
        {room.discarded.map((lost, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 捨てた順に積む。閉じたら詰める
          <UnsentText key={i} text={lost.text} onDismiss={() => room.dismissDiscarded(i)} />
        ))}
        {room.frozen ? <RoomHint text={t('doc.room.frozen')} /> : null}
        {room.state.status === 'retrying' && room.loaded ? <RoomHint text={t('doc.room.retrying')} /> : null}
        {room.rebaseDropped > 0 ? <RebaseNotice count={room.rebaseDropped} onDismiss={room.dismissRebase} /> : null}
        {capacity && room.canType ? (
          <div
            role={capacity === 'full' ? 'alert' : 'status'}
            data-testid={`sheet-capacity-${capacity}`}
            className="sheet-note flex flex-wrap items-center gap-3"
          >
            <p className="flex-1">{t(capacity === 'full' ? 'sheet.capacity.full' : 'sheet.capacity.near')}</p>
            <CompactButton artifactId={artifactId} />
          </div>
        ) : null}
      </div>
      {stopped ? null : room.loaded && room.doc && room.awareness ? (
        <SheetEditor
          key={room.docKey}
          artifactId={artifactId}
          title={title}
          doc={room.doc}
          awareness={room.awareness}
          canType={room.canType && !stopped}
          meId={frame.me?.id ?? null}
        />
      ) : (
        <div aria-busy="true" className="grid flex-1 place-items-center">
          <p role="status" className="text-small text-muted-foreground">
            {t('sheet.loading')}
          </p>
        </div>
      )}
    </section>
  )
}

/** 書けなかった理由を、人に見せる文にする。 */
export function writeErrorText(error: WriteError): string {
  if (error.code === 'ref_out_of_range') return t('sheet.error.outOfRange')
  const e = error.error
  if (e.code === 'formula') {
    const code = e.problems[0]?.code
    const reason = code ? t(`sheet.formulaProblem.${code}` as MessageKey, { max: formatNumber(MAX_CELL_CHARS) }) : ''
    return t('sheet.error.formula', { address: addressOf({ r: error.row, c: error.col }), reason })
  }
  if (e.code === 'ref_out_of_range' || e.code === 'needs_growth') return t('sheet.error.outOfRange')
  if (e.code === 'too_many_refs') return t('sheet.error.tooManyRefs')
  return t('sheet.error.generic')
}

interface EditorProps {
  artifactId: string
  /** 題（書き出すファイルの名前）。 */
  title: string
  doc: Y.Doc
  awareness: Awareness
  canType: boolean
  meId: string | null
}

/** 描き直しの合図（正・計算・相手の変化。1回の描画の間に何度変わっても1回）。 */
function useBump(): [number, () => void] {
  const [tick, setTick] = useState(0)
  const frame = useRef(0)
  const bump = useCallback(() => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      setTick((n) => n + 1)
    })
  }, [])
  useEffect(() => () => cancelAnimationFrame(frame.current), [])
  return [tick, bump]
}

/**
 * 計算の写し（SheetMirror）と計算の Worker（CalcClient）を、効果の中で作って、閉じるときに捨てる（React の StrictMode は
 * 開発の時に効果を2回動かすので、描画の中で作ると、捨てた後のものを使ってしまう）。
 */
function SheetEditor(props: EditorProps) {
  const { doc } = props
  const createWorker = useContext(CalcWorkerContext)
  const origin = useMemo(() => ({ sheetScreen: true }), [])
  const canTypeRef = useRef(props.canType)
  canTypeRef.current = props.canType
  const meRef = useRef(props.meId)
  meRef.current = props.meId
  const [engine, setEngine] = useState<{ mirror: SheetMirror; calc: CalcClient } | null>(null)
  useEffect(() => {
    const mirror = new SheetMirror(doc)
    const calc = new CalcClient({
      mirror,
      createWorker,
      ...calcTimes(),
      // 切り分けで見つけた式: 編集の人なら部屋に印を付ける（次から、だれが開いても先に外す。S22）。上限を越える分と、
      // 閲覧の人は、この画面だけで外す（client が localExcluded に入れてある）。
      onFound: (cells) => {
        const user = meRef.current
        if (!canTypeRef.current || !user) return
        const have = readCrashMarks(doc).size
        const space = Math.max(0, MAX_CRASH_MARKS - have)
        const marks = cells.slice(0, space).flatMap((c) => {
          const k = c.id ? parseMarkId(c.id) : null
          return k && c.mark
            ? [
                [
                  crashMarkKey(k.sheetId, k.rowId, k.colId),
                  { mark: c.mark, by: 'person' as const, user, at: Date.now() },
                ] as const,
              ]
            : []
        })
        if (marks.length) setCrashMarks(doc, marks, origin)
      },
    })
    setEngine({ mirror, calc })
    // 文書が替わっても（世代替え。TC-2）、新しい写しができるまで前の写しで描き続ける（空にすると、打っている途中の入力が消える）。
    return () => {
      calc.destroy()
      mirror.destroy()
    }
  }, [doc, createWorker, origin])
  if (!engine) return null
  return <SheetEditorView {...props} mirror={engine.mirror} calc={engine.calc} origin={origin} />
}

function SheetEditorView({
  artifactId,
  title,
  doc,
  awareness,
  canType,
  meId,
  mirror,
  calc,
  origin,
}: EditorProps & { mirror: SheetMirror; calc: CalcClient; origin: object }) {
  const { toolbarLabels } = usePreferences()
  const [tick, bump] = useBump()
  const history = useMemo(() => new SheetHistory(doc, origin), [doc, origin])
  useEffect(() => {
    const off1 = mirror.subscribe(bump)
    const off2 = calc.subscribe(bump)
    const off3 = mirror.subscribeLooks(bump)
    return () => {
      off1()
      off2()
      off3()
    }
  }, [mirror, calc, bump])
  useEffect(() => {
    awareness.on('change', bump)
    return () => awareness.off('change', bump)
  }, [awareness, bump])

  // 開いているシート（ID で持つ。並びが変わっても同じシート）。
  const [sheetId, setSheetId] = useState<string | null>(null)
  const sheetIndex = Math.max(
    0,
    mirror.sheets.findIndex((s) => s.id === sheetId),
  )
  const current = mirror.sheets[sheetIndex] ?? null
  useEffect(() => {
    if (!current || current.id === sheetId) return
    // 足したばかりのシート（写しの組み立て直しの前）は、まだ並びに無い。正にあって消していなければ、待つ。
    if (sheetId && sheetsMap(doc).has(sheetId) && sheetsGone(doc).get(sheetId) !== true) return
    setSheetId(current.id)
  }, [current, sheetId, doc])

  const [sel, setSelRaw] = useState<Selection>({ active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 } })
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  /**
   * メニューの項目から開く窓（列の幅）。メニューが閉じ切ってから開く（閉じる途中で窓を開くと、Radix のメニューが閉じかけの
   * まま残り、次に開けなくなる。e2e で再現）。
   */
  const pendingDialog = useRef<DialogState>(null)
  const setSel = useCallback((s: Selection) => {
    setSelRaw(s)
    setError(null)
  }, [])

  // 行・列が減ったら、選んだセルをシートの中へ戻す。
  const nRows = current?.rows ?? 0
  const nCols = current?.cols ?? 0
  useEffect(() => {
    if (nRows === 0 || nCols === 0) return
    const fit = (p: Pos) => ({ r: Math.min(p.r, nRows - 1), c: Math.min(p.c, nCols - 1) })
    if (sel.active.r >= nRows || sel.active.c >= nCols || sel.anchor.r >= nRows || sel.anchor.c >= nCols)
      setSelRaw({ active: fit(sel.active), anchor: fit(sel.anchor) })
  }, [nRows, nCols, sel])

  // 自分の選んでいるセルを、ID で知らせる（画面を閉じたら消す）。
  const sv = current ? mirror.view.byId.get(current.id) : undefined
  const activeRowId = sv?.rows.live[sel.active.r]
  const activeColId = sv?.cols.live[sel.active.c]
  useEffect(() => {
    announceCell(
      awareness,
      current && activeRowId && activeColId ? { s: current.id, r: activeRowId, c: activeColId } : null,
    )
  }, [awareness, current, activeRowId, activeColId])
  useEffect(() => () => announceCell(awareness, null), [awareness])

  // 選んだ範囲の値を、計算に頼んでおく（コピーで、見えていないセルの値も出すため）。
  const range = rangeOf(sel)
  const { r1, r2, c1, c2 } = range
  useEffect(() => {
    calc.setSelection({ sheet: sheetIndex, r1, r2, c1, c2 })
  }, [calc, sheetIndex, r1, r2, c1, c2])

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は相手が変わった合図
  const peers: PeerBox[] = useMemo(() => {
    if (!sv) return []
    return peerCells(awareness, meId).flatMap(({ peer, cell }) => {
      if (cell.s !== sv.id) return []
      const row = sv.rows.index.get(cell.r)
      const col = sv.cols.index.get(cell.c)
      if (row === undefined || col === undefined) return []
      const name = peer.name ?? t('doc.someone')
      return [{ key: String(peer.clientId), name, row, col, tone: toneOf(peer.userId) }]
    })
  }, [awareness, meId, sv, tick])

  const onView = useCallback(
    (v: { r1: number; r2: number; c1: number; c2: number }) => calc.setView({ sheet: sheetIndex, ...v }),
    [calc, sheetIndex],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick は正と計算が変わった合図
  const show = useCallback(
    (row: number, col: number) => {
      const cell = mirror.cellAt(sheetIndex, row, col)
      return showCell(cell, calc.valueAt(sheetIndex, row, col), cell ? mirror.excludedWhy(cell) !== null : false, () =>
        mirror.editText(sheetIndex, row, col),
      )
    },
    [mirror, calc, sheetIndex, tick],
  )

  const describe = useCallback(
    (p: Pos) => {
      const s = show(p.r, p.c)
      const parts = [addressOf(p), s.text === '' ? t('sheet.cell.empty') : s.text]
      const edit = mirror.editText(sheetIndex, p.r, p.c)
      if (edit.startsWith('=')) parts.push(t('sheet.cell.formula', { formula: edit }))
      if (s.blocked) parts.push(t('sheet.cell.blocked'))
      if (s.error) {
        const hint = errorHint(s.text)
        if (hint) parts.push(t('sheet.cell.error', { hint }))
      }
      const st = mirror.looks(sheetIndex).styles.get(p.r * 16_384 + p.c)
      if (st) parts.push(t('sheet.cell.styled', { words: styleWords(st) }))
      if (s.link) parts.push(t('sheet.cell.link'))
      const here = peers.filter((x) => x.row === p.r && x.col === p.c).map((x) => x.name)
      if (here.length) parts.push(t('sheet.cell.peers', { names: here.join('、') }))
      return parts.join('、')
    },
    [show, mirror, sheetIndex, peers],
  )

  const commitAt = (p: Pos, text: string): boolean => {
    if (!current || !canType) return true
    if (text === mirror.editText(sheetIndex, p.r, p.c)) return true
    const r = writeTexts(doc, current.id, mirror.view, [{ row: p.r, col: p.c, text }], origin)
    if (!r.ok) {
      setError(writeErrorText(r.error))
      return false
    }
    history.push(r.entry)
    setError(null)
    return true
  }

  const clearSelection = () => {
    if (!current || !canType) return
    const cells: { row: number; col: number }[] = []
    for (const p of current.entries.keys()) {
      const row = Math.floor(p / 16_384)
      const col = p % 16_384
      if (row >= range.r1 && row <= range.r2 && col >= range.c1 && col <= range.c2) cells.push({ row, col })
    }
    history.push(clearCells(doc, current.id, mirror.view, cells, origin))
  }

  const copy = (e: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    if (!current) return
    e.preventDefault()
    // 中身のある所までに切る（全部を選んでも、空の行・列を写さない）。
    let lastRow = range.r1
    let lastCol = range.c1
    for (const p of current.entries.keys()) {
      const row = Math.floor(p / 16_384)
      const col = p % 16_384
      if (row >= range.r1 && row <= range.r2 && col >= range.c1 && col <= range.c2) {
        lastRow = Math.max(lastRow, row)
        lastCol = Math.max(lastCol, col)
      }
    }
    const box = { sheet: sheetIndex, r1: range.r1, r2: lastRow, c1: range.c1, c2: lastCol }
    if (!calc.hasValues(box) && calc.status.kind === 'ready') {
      toast.message(t('sheet.copy.tooBig'), { id: 'sheet-copy' })
      return
    }
    const values: string[][] = []
    const texts: string[][] = []
    for (let r = box.r1; r <= box.r2; r++) {
      const vr: string[] = []
      const tr: string[] = []
      for (let c = box.c1; c <= box.c2; c++) {
        vr.push(show(r, c).text)
        tr.push(mirror.editText(sheetIndex, r, c))
      }
      values.push(vr)
      texts.push(tr)
    }
    const tsv = toTsv(values)
    e.clipboardData.setData('text/plain', tsv)
    rememberCopy({ tsv, row: box.r1, col: box.c1, texts })
    if (cut) clearSelection()
  }

  const paste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!current || !canType) return
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    if (!text) return
    const cells = pasteCells(text, range.r1, range.c1)
    if (cells.length > 20_000) {
      setError(t('sheet.paste.tooBig'))
      return
    }
    const r = writeTexts(doc, current.id, mirror.view, cells, origin)
    if (!r.ok) {
      setError(writeErrorText(r.error))
      return
    }
    history.push(r.entry)
    const maxR = Math.max(...cells.map((c) => c.row))
    const maxC = Math.max(...cells.map((c) => c.col))
    setSel({ anchor: { r: range.r1, c: range.c1 }, active: { r: maxR, c: maxC } })
  }

  const undoRedo = (which: 'undo' | 'redo') => {
    if (!canType) return
    const r = which === 'undo' ? history.undo() : history.redo()
    bump()
    if (r && r.skipped > 0)
      toast.message(r.op ? t('sheet.undo.opSkipped') : t('sheet.undo.skipped', { n: r.skipped }), { id: 'sheet-undo' })
  }

  const focusToolbar = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="sheet-toolbar"] [data-tool][tabindex="0"]')
    el?.focus()
  }
  const focusGrid = () => inputRef.current?.focus({ preventScroll: true })

  // ---------------------------------------------------------------- TS-5: 書式・行と列・シート

  const [dialog, setDialog] = useState<DialogState>(null)
  const [menu, setMenu] = useState<{ kind: 'row' | 'col' | 'cell'; x: number; y: number } | null>(null)
  const record = (entry: HistoryEntry | null) => {
    if (entry) history.push(entry)
    bump()
  }
  const rangeCells = (): { row: number; col: number }[] | null => {
    const n = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
    if (n > MAX_FORMAT_CELLS) {
      toast.message(t('sheet.format.tooBig'), { id: 'sheet-format' })
      return null
    }
    const out: { row: number; col: number }[] = []
    for (let row = range.r1; row <= range.r2; row++)
      for (let col = range.c1; col <= range.c2; col++) out.push({ row, col })
    return out
  }
  const activeStyle: CellStyle =
    (current && mirror.looks(sheetIndex).styles.get(sel.active.r * 16_384 + sel.active.c)) || {}
  const activeFmt: NumFmt | null = mirror.entryAt(sheetIndex, sel.active.r, sel.active.c)?.numFmt ?? null
  const applyStyle = (patch: StylePatch) => {
    if (!current || !canType) return
    const cells = rangeCells()
    if (!cells) return
    record(styleCells(doc, current.id, mirror.view, cells, patch, origin))
  }
  const applyNumFmt = (f: NumFmt | null) => {
    if (!current || !canType) return
    const cells = rangeCells()
    if (!cells) return
    record(formatCells(doc, current.id, mirror.view, cells, f, origin))
  }
  const onNumFmt = (kind: NumFmtKind) => {
    if (kind === 'general') return applyNumFmt(null)
    const keep = activeFmt?.kind === kind ? activeFmt : null
    applyNumFmt(keep ? keep : ({ kind } as NumFmt))
  }
  const onDecimals = (delta: 1 | -1) => {
    const f = activeFmt ?? { kind: 'number' as const, decimals: 0 }
    const kind = f.kind === 'general' ? 'number' : f.kind
    if (kind !== 'number' && kind !== 'percent' && kind !== 'currency') return
    const d = Math.max(0, Math.min(MAX_DECIMALS, (f.decimals ?? 0) + delta))
    applyNumFmt({ kind, decimals: d })
  }

  const fullRows = range.c1 === 0 && range.c2 === nCols - 1
  const fullCols = range.r1 === 0 && range.r2 === nRows - 1
  const nR = range.r2 - range.r1 + 1
  const nC = range.c2 - range.c1 + 1
  const lines = (axis: AxisName, op: 'insertBefore' | 'insertAfter' | 'delete' | 'back' | 'forward') => {
    if (!current || !canType) return
    const rows = axis === 'rows'
    const lo = rows ? range.r1 : range.c1
    const hi = rows ? range.r2 : range.c2
    const n = hi - lo + 1
    const size = rows ? nRows : nCols
    let entry: HistoryEntry | null = null
    if (op === 'insertBefore' || op === 'insertAfter') {
      // 行（1万）・列（200）の上限。越える書き込みは部屋が断るので、書く前に止める。
      if (size + n > (rows ? MAX_ROWS : MAX_COLS)) {
        toast.message(t('sheet.error.outOfRange'), { id: 'sheet-lines' })
        return
      }
      const at = op === 'insertBefore' ? lo : hi + 1
      entry = insertLines(doc, current.id, axis, at, n, origin)
      // 入れた行・列を選ぶ。
      if (entry) {
        const a = rows ? { r: at, c: range.c1 } : { r: range.r1, c: at }
        const b = rows ? { r: at + n - 1, c: range.c2 } : { r: range.r2, c: at + n - 1 }
        setSel({ anchor: a, active: b })
      }
    } else if (op === 'delete') {
      if (n >= size) {
        toast.message(t('sheet.lines.cantDeleteAll'), { id: 'sheet-lines' })
        return
      }
      entry = deleteLines(doc, current.id, axis, lo, n, origin)
    } else {
      const forward = op === 'forward'
      if (forward ? hi >= size - 1 : lo <= 0) return
      entry = moveLines(doc, current.id, axis, lo, n, forward ? hi + 2 : lo - 1, origin)
      if (entry) {
        const d = forward ? 1 : -1
        const sh = (p: Pos) => (rows ? { r: p.r + d, c: p.c } : { r: p.r, c: p.c + d })
        setSel({ anchor: sh(sel.anchor), active: sh(sel.active) })
      }
    }
    record(entry)
  }
  const colsOfRange = () => Array.from({ length: nC }, (_, i) => range.c1 + i)
  const openWidth = () => {
    if (!canType) return
    pendingDialog.current = { kind: 'width', cols: colsOfRange(), returnTo: inputRef.current }
  }
  const rowActions: LineAction[] = [
    { id: 'insert-above', label: t('sheet.lines.insertAbove', { n: nR }), run: () => lines('rows', 'insertBefore') },
    { id: 'insert-below', label: t('sheet.lines.insertBelow', { n: nR }), run: () => lines('rows', 'insertAfter') },
    {
      id: 'delete-rows',
      label: t('sheet.lines.deleteRows', { n: nR }),
      run: () => lines('rows', 'delete'),
      disabled: nR >= nRows,
    },
    { id: 'move-up', label: t('sheet.lines.moveUp'), run: () => lines('rows', 'back'), disabled: range.r1 <= 0 },
    {
      id: 'move-down',
      label: t('sheet.lines.moveDown'),
      run: () => lines('rows', 'forward'),
      disabled: range.r2 >= nRows - 1,
    },
  ]
  const colActions: LineAction[] = [
    { id: 'insert-left', label: t('sheet.lines.insertLeft', { n: nC }), run: () => lines('cols', 'insertBefore') },
    { id: 'insert-right', label: t('sheet.lines.insertRight', { n: nC }), run: () => lines('cols', 'insertAfter') },
    {
      id: 'delete-cols',
      label: t('sheet.lines.deleteCols', { n: nC }),
      run: () => lines('cols', 'delete'),
      disabled: nC >= nCols,
    },
    { id: 'move-left', label: t('sheet.lines.moveLeft'), run: () => lines('cols', 'back'), disabled: range.c1 <= 0 },
    {
      id: 'move-right',
      label: t('sheet.lines.moveRight'),
      run: () => lines('cols', 'forward'),
      disabled: range.c2 >= nCols - 1,
    },
    { id: 'width', label: t('sheet.lines.width'), run: openWidth },
    {
      id: 'reset-width',
      label: t('sheet.lines.resetWidth'),
      run: () => current && record(setWidths(doc, current.id, colsOfRange(), null, origin)),
    },
  ]
  const clearStyle: LineAction = {
    id: 'clear-style',
    label: t('sheet.lines.clearStyle'),
    run: () => {
      if (!current || !canType) return
      const cells = rangeCells()
      if (cells)
        record(
          styleCells(
            doc,
            current.id,
            mirror.view,
            cells,
            { bold: false, italic: false, color: null, fill: null, align: null },
            origin,
          ),
        )
    },
  }
  const allActions: LineAction[] = [...rowActions, null, ...colActions, null, clearStyle]
  const menuActions = menu?.kind === 'row' ? rowActions : menu?.kind === 'col' ? colActions : allActions
  const sheetsList = mirror.sheets.map((s) => ({ id: s.id, name: s.name }))
  const switchSheet = (id: string) => {
    setSheetId(id)
    setEditing(null)
    setSelRaw({ active: { r: 0, c: 0 }, anchor: { r: 0, c: 0 } })
  }
  const focusTab = () =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus())
  const tabFocusTarget = () =>
    document.activeElement instanceof HTMLElement &&
    document.activeElement.closest('[data-testid="sheet-tabs"],[data-testid="sheet-tab-menu"]')
      ? document.activeElement
      : null

  /**
   * メニューが閉じた後の焦点: 行き先が無い（body に落ちた・閉じるメニューの中に残った）ときだけ格子へ。人がもう別の所（次の
   * メニュー、窓、セル）へ動いていたら、そのままにする（閉じる動きの後に呼ばれるので、すぐ開いた次のメニューを閉じない）。
   */
  const menuClosed = (e: Event) => {
    e.preventDefault()
    const next = pendingDialog.current
    pendingDialog.current = null
    if (next) {
      setDialog(next)
      return
    }
    const active = document.activeElement
    // 閉じた（閉じかけの）メニューの中に残った焦点だけを戻す。開いたばかりの次のメニューの中なら、そのまま。
    const menu = active?.closest('[role="menu"]')
    if (
      !active ||
      active === document.body ||
      !active.isConnected ||
      (menu && menu.getAttribute('data-state') !== 'open')
    )
      focusGrid()
  }

  // ---------------------------------------------------------------- TS-6: CSV の書き出し・取り込み（上の帯の「…」から）

  const [csvOpen, setCsvOpen] = useState(false)
  const csvReturn = useRef<HTMLElement | null>(null)
  const csvLatest = useRef({ sheetIndex, title, canType })
  csvLatest.current = { sheetIndex, title, canType }
  const csvHandlers = useMemo<SheetCsvHandlers>(
    () => ({
      exportCsv: async () => {
        const id = toast.loading(t('sheet.csv.working'))
        try {
          const r = await exportSheetCsv(mirror, calc, csvLatest.current.sheetIndex, csvLatest.current.title)
          if (!r) toast.error(t('sheet.csv.failed'), { id })
          else if (r.calculated) toast.success(t('sheet.csv.done', { file: r.file }), { id })
          else toast.warning(t('sheet.csv.doneInputs', { file: r.file }), { id })
        } catch {
          toast.error(t('sheet.csv.failed'), { id })
        }
      },
      // メニューが閉じ切ってから開く（閉じる途中で窓を開くと、メニューが閉じかけのまま残る）。閉じたら「…」のボタンへ戻す。
      openImport: canType
        ? (returnTo: HTMLElement | null) => {
            csvReturn.current = returnTo
            requestAnimationFrame(() => setCsvOpen(true))
          }
        : null,
    }),
    [mirror, calc, canType],
  )
  usePublishSheetCsv(artifactId, csvHandlers)

  const marked = mirror.markedIds()
  const excluded = mirror.excludedCount()
  const status: CalcStatus = calc.status

  if (!current) {
    return (
      <div className="grid flex-1 place-items-center text-center" data-testid="sheet-empty">
        <div className="grid gap-3">
          <p className="text-ui font-semibold">{t('sheet.empty.title')}</p>
          {canType ? (
            <Button type="button" onClick={() => addSheet(doc, 'Sheet1')}>
              {t('sheet.empty.add')}
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pb-3">
      {canType ? (
        <div className="sticky top-15 z-20">
          <SheetToolbar
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            onUndo={() => undoRedo('undo')}
            onRedo={() => undoRedo('redo')}
            showLabels={toolbarLabels}
            onEscape={focusGrid}
            numFmt={activeFmt}
            style={activeStyle}
            onNumFmt={onNumFmt}
            onDecimals={onDecimals}
            onStyle={applyStyle}
            lines={allActions}
            onMenuClosed={menuClosed}
          />
        </div>
      ) : (
        <p className="sheet-note" data-testid="sheet-read-only">
          {t('sheet.readOnly')}
        </p>
      )}
      <CalcNotice
        status={status}
        gaveUp={calc.gaveUp}
        excluded={excluded}
        marked={marked.length}
        canType={canType}
        onStop={() => calc.stop()}
        onRestart={() => calc.restart()}
        onUnmark={() => {
          clearCrashMarks(doc, marked, origin)
          calc.restart()
        }}
      />
      <FormulaBar
        address={addressOf(sel.active)}
        text={editing ?? mirror.editText(sheetIndex, sel.active.r, sel.active.c)}
        canType={canType}
        error={error}
        onJump={(p) => {
          if (p.r < nRows && p.c < nCols) {
            setSel({ active: p, anchor: p })
            focusGrid()
            return true
          }
          return false
        }}
        onStart={(text) => setEditing(text)}
        onChange={(text) => {
          setEditing(text)
          if (inputRef.current) inputRef.current.value = text
        }}
        onCommit={(text) => {
          if (!commitAt(sel.active, text)) return false
          setEditing(null)
          focusGrid()
          return true
        }}
        onCancel={() => {
          setEditing(null)
          focusGrid()
        }}
        onLeave={(text) => {
          if (editing !== null && commitAt(sel.active, text)) setEditing(null)
        }}
      />
      <Grid
        mirror={mirror}
        sheet={sheetIndex}
        tick={tick}
        canType={canType}
        sel={sel}
        setSel={setSel}
        editing={editing}
        setEditing={(text) => {
          setEditing(text)
          if (text === null) setError(null)
        }}
        onCommit={(text) => commitAt(sel.active, text)}
        onClear={clearSelection}
        onCopy={copy}
        onPaste={paste}
        onUndo={() => undoRedo('undo')}
        onRedo={() => undoRedo('redo')}
        onLink={setLink}
        onToolbar={focusToolbar}
        show={show}
        describe={describe}
        peers={peers}
        inputRef={inputRef}
        onView={onView}
        onResizeColumn={(col, width) => {
          if (!current || !canType) return
          const cols = range.c1 <= col && col <= range.c2 && fullCols ? colsOfRange() : [col]
          record(setWidths(doc, current.id, cols, width, origin))
        }}
        onMenu={(at) => setMenu({ kind: at.kind, x: at.x, y: at.y })}
        onInsertLines={() => (fullCols && !fullRows ? lines('cols', 'insertBefore') : lines('rows', 'insertBefore'))}
        onDeleteLines={() => (fullCols && !fullRows ? lines('cols', 'delete') : lines('rows', 'delete'))}
        onSwitchSheet={(d) => {
          const to = mirror.sheets[sheetIndex + d]
          if (to) switchSheet(to.id)
        }}
        onToggleStyle={(which) => applyStyle({ [which]: !activeStyle[which] })}
      />
      {(() => {
        const cell = show(sel.active.r, sel.active.c)
        const hint = cell.error ? errorHint(cell.text) : undefined
        return hint ? (
          <p className="sheet-error-hint" data-testid="sheet-error-hint" aria-hidden="true">
            <span className="font-mono">{cell.text}</span> {hint}
          </p>
        ) : null
      })()}
      {menu && canType ? (
        <PointMenu x={menu.x} y={menu.y} actions={menuActions} onClose={() => setMenu(null)} onClosed={menuClosed} />
      ) : null}
      {dialog?.kind === 'width' ? (
        <WidthDialog
          cols={
            dialog.cols.length === 1
              ? numberToCol(dialog.cols[0]! + 1)
              : t('sheet.width.cols', {
                  from: numberToCol(dialog.cols[0]! + 1),
                  to: numberToCol(dialog.cols.at(-1)! + 1),
                })
          }
          width={mirror.looks(sheetIndex).widths[dialog.cols[0]!] ?? DEFAULT_COL_WIDTH}
          returnTo={dialog.returnTo}
          onFallbackFocus={focusGrid}
          onClose={() => setDialog(null)}
          onApply={(w) => current && record(setWidths(doc, current.id, dialog.cols, w, origin))}
        />
      ) : null}
      {dialog?.kind === 'rename' ? (
        <RenameDialog
          name={mirror.sheets.find((s) => s.id === dialog.sheetId)?.name ?? ''}
          taken={(name) =>
            mirror.sheets.some((s) => s.id !== dialog.sheetId && s.name.toUpperCase() === name.toUpperCase())
          }
          returnTo={dialog.returnTo}
          onFallbackFocus={focusTab}
          onClose={() => setDialog(null)}
          onApply={(name) => record(renameSheetOp(doc, dialog.sheetId, name, origin))}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteSheetDialog
          name={mirror.sheets.find((s) => s.id === dialog.sheetId)?.name ?? ''}
          returnTo={dialog.returnTo}
          onFallbackFocus={focusTab}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const i = mirror.sheets.findIndex((s) => s.id === dialog.sheetId)
            const entry = deleteSheetOp(doc, dialog.sheetId, origin)
            if (entry) {
              const next = mirror.sheets[i + 1] ?? mirror.sheets[i - 1]
              if (next) switchSheet(next.id)
            }
            record(entry)
          }}
        />
      ) : null}
      {mirror.sheets.length > 1 || canType ? (
        <SheetTabs
          sheets={sheetsList}
          current={current.id}
          onSelect={switchSheet}
          canEdit={canType}
          onAdd={() => {
            if (!canType) return
            // ブックのシートの上限（20）。越える書き込みは部屋が断り、接続が止まるので、書く前に止める。
            if (mirror.sheets.length >= MAX_SHEETS) {
              toast.message(t('sheet.tabs.tooMany', { n: MAX_SHEETS }), { id: 'sheet-tabs' })
              return
            }
            const { id, entry } = addSheetOp(doc, origin)
            record(entry)
            switchSheet(id)
            focusTab()
          }}
          onRename={(id) => {
            setDialog({ kind: 'rename', sheetId: id, returnTo: tabFocusTarget() })
          }}
          onMove={(id, d) => {
            const i = mirror.sheets.findIndex((s) => s.id === id)
            record(moveSheetOp(doc, id, i + d, origin))
            focusTab()
          }}
          onDelete={(id) => {
            setDialog({ kind: 'delete', sheetId: id, returnTo: tabFocusTarget() })
          }}
        />
      ) : null}
      {link ? <LeaveConfirm href={link} onDone={() => setLink(null)} returnFocus={() => inputRef.current} /> : null}
      {canType ? (
        <CsvImportDialog
          open={csvOpen}
          onOpenChange={setCsvOpen}
          run={(file, formulas) => importCsvFile(doc, file, { formulas, origin })}
          onDone={(r) => {
            record(r.entry)
            switchSheet(r.sheetId)
            toast.success(t('sheet.csv.import.done', { name: r.name, cells: formatNumber(r.cells) }))
            if (r.formulaTexts > 0) toast.message(t('sheet.csv.import.formulaTexts', { n: r.formulaTexts }))
          }}
          returnFocus={() => {
            const back = csvReturn.current
            csvReturn.current = null
            // 戻り先が消えた・body なら、格子へ（Safari はマウスで押したボタンに焦点を移さない）。
            return back?.isConnected ? back : inputRef.current
          }}
        />
      ) : null}
      <span hidden data-testid="sheet-calc-status" data-status={status.kind} data-roundtrip={calc.lastRoundTripMs} />
    </div>
  )
}

/** セルの ID（`シートID|行ID:列ID`）を分ける。 */
function parseMarkId(id: string) {
  const bar = id.indexOf('|')
  if (bar < 0) return null
  const k = parseCellKey(id.slice(bar + 1))
  return k ? { sheetId: id.slice(0, bar), ...k } : null
}
