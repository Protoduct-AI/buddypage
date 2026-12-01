// 自作の格子（SPEC v07 S5。TS-4）。見えている行と列だけを描く（1万行 × 200 列でも、描くのは数百のセル）。
//
// 入力は、選んだセルの上に置いた**1つの textarea** で受ける。選んだだけの時も、焦点はいつもこの textarea にある
// （値は空、見えない）。だから、選んだ状態から速く打っても、日本語入力の変換を始めても、最初の字は textarea に入って
// 落ちない（試作 TS-0 で確かめた形。Glide Data Grid の落ちる問題を避けた理由）。字が入ったら、そのまま「直す」に替わる。
// 変換中のキー（isComposing、keyCode 229）は、格子は何もしない（確定もしない）。
//
// 読み上げ: 格子は role="grid"（行・列の数と番号つき）。焦点の textarea は「セル B3」の名前と、値・式・ここに居る人の
// 説明を持ち、選んだセルが変わるたびに、丁寧な知らせ（aria-live）で「B3、70」と読む。見出しの行と列は、見た目だけ。
import { type CellStyle, clampColWidth, DEFAULT_COL_WIDTH, numberToCol } from '@app/sheet'
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'

export const ROW_H = 32
export const COL_W = DEFAULT_COL_WIDTH
export const HEAD_W = 56
export const HEAD_H = 32
const OVERSCAN_ROWS = 6
const OVERSCAN_COLS = 2

export interface Pos {
  r: number
  c: number
}
export interface Selection {
  active: Pos
  anchor: Pos
}

export const addressOf = (p: Pos) => `${numberToCol(p.c + 1)}${p.r + 1}`

export function rangeOf(sel: Selection) {
  return {
    r1: Math.min(sel.active.r, sel.anchor.r),
    r2: Math.max(sel.active.r, sel.anchor.r),
    c1: Math.min(sel.active.c, sel.anchor.c),
    c2: Math.max(sel.active.c, sel.anchor.c),
  }
}

export interface PeerBox {
  key: string
  name: string
  row: number
  col: number
  /** 線と札の色（doc/tones.ts）。 */
  tone: { bg: string; text: string }
}

/** セルに出す文字と見た目（計算の値が無いときは、入力をそのまま出す。式は式の文字）。 */
export interface CellShow {
  text: string
  align: 'start' | 'end' | 'center'
  blocked: boolean
  link: string | null
  error: boolean
}

/** 格子が読むもの（直す画面は SheetMirror、公開リンクの画面は読むだけの写し）。 */
export interface GridSource {
  readonly sheets: readonly { name: string; rows: number; cols: number }[]
  editText(si: number, row: number, col: number): string
  /** 書式と列の幅（TS-5。無ければ既定）。位置は `row * 16384 + col`。 */
  looks?(si: number): { styles: ReadonlyMap<number, CellStyle>; widths: readonly number[] }
}

const POS = (row: number, col: number) => row * 16_384 + col

/** 列の左端（見出しの幅を含まない）の並び。長さは列の数 + 1。 */
export function columnEdges(widths: readonly number[], nCols: number): number[] {
  const x = new Array<number>(nCols + 1)
  x[0] = 0
  for (let c = 0; c < nCols; c++) x[c + 1] = x[c]! + (widths[c] ?? COL_W)
  return x
}

/** 横の位置 px（見出しの幅を含まない）にある列（二分探し）。 */
function colAt(edges: readonly number[], px: number): number {
  let lo = 0
  let hi = edges.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (edges[mid]! <= px) lo = mid
    else hi = mid - 1
  }
  return Math.max(0, lo)
}

/** 書式から、セルの見た目のクラスと style（色は名前のトークンだけ。値を CSS に入れない）。 */
export function styleLook(st: CellStyle | undefined): { className: string; style: React.CSSProperties } {
  if (!st) return { className: '', style: {} }
  const style: React.CSSProperties = {}
  if (st.color) style.color = `var(--color-sheet-${st.color})`
  if (st.fill) style.background = `var(--color-sheet-${st.fill}-fill)`
  return {
    className: cn(st.bold && 'font-semibold', st.italic && 'italic'),
    style,
  }
}

export interface GridProps {
  mirror: GridSource
  sheet: number
  /** 描き直しの合図（正・計算・相手が変わった）。 */
  tick: number
  canType: boolean
  sel: Selection
  setSel(sel: Selection): void
  /** 直している文字（null は直していない）。 */
  editing: string | null
  setEditing(text: string | null): void
  /** 確定（打った文字を書く）。書けなかったら false（直すのを続ける）。 */
  onCommit(text: string): boolean
  onClear(): void
  onCopy(e: ClipboardEvent<HTMLTextAreaElement>, cut: boolean): void
  onPaste(e: ClipboardEvent<HTMLTextAreaElement>): void
  onUndo(): void
  onRedo(): void
  onLink(href: string): void
  onToolbar(): void
  show(row: number, col: number): CellShow
  /** 選んだセルの説明（値・式・ここに居る人。読み上げ）。 */
  describe(p: Pos): string
  peers: PeerBox[]
  inputRef: RefObject<HTMLTextAreaElement | null>
  /** 見えている範囲が変わった（計算の値を頼む）。 */
  onView(view: { r1: number; r2: number; c1: number; c2: number }): void
  /** 列の幅を変えた（見出しの右の端を引いた。TS-5）。null は既定へ（端をダブルクリック）。 */
  onResizeColumn?(col: number, width: number | null): void
  /** 見出し・セルのメニューを開く（右クリック、Shift+F10、メニューのキー。TS-5）。 */
  onMenu?(at: { kind: 'row' | 'col' | 'cell'; index: number; x: number; y: number }): void
  /** 行・列を入れる・消す（Ctrl+Alt+=、Ctrl+Alt+-。TS-5）。 */
  onInsertLines?(): void
  onDeleteLines?(): void
  /** 前・次のシートへ（Alt+↑・Alt+↓、Ctrl+Shift+PageUp・PageDown。TS-5）。 */
  onSwitchSheet?(delta: number): void
  /** 太字・斜体（Ctrl+B・Ctrl+I。TS-5）。 */
  onToggleStyle?(which: 'bold' | 'italic'): void
}

export function Grid(props: GridProps) {
  const { mirror, sheet, sel, setSel, editing, setEditing, canType, inputRef } = props
  const ms = mirror.sheets[sheet]
  const nRows = ms?.rows ?? 0
  const nCols = ms?.cols ?? 0
  const scroller = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ top: 0, left: 0, width: 800, height: 480 })
  const [announce, setAnnounce] = useState('')
  const describeId = `sheet-describe-${sheet}`
  const dragging = useRef(false)

  // 大きさと位置を測る（スクロールは、描画の1回にまとめる）。
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () =>
      setBox({ top: el.scrollTop, left: el.scrollLeft, width: el.clientWidth, height: el.clientHeight })
    measure()
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  const looks = mirror.looks?.(sheet)
  const [dragW, setDragW] = useState<{ col: number; width: number } | null>(null)
  const widths = looks?.widths ?? []
  const shownWidths = dragW ? widths.map((w, i) => (i === dragW.col ? dragW.width : w)) : widths
  const edges = columnEdges(shownWidths, nCols)
  const colX = (c: number) => edges[c] ?? c * COL_W
  const colW = (c: number) => (edges[c + 1] ?? (c + 1) * COL_W) - colX(c)
  const totalW = edges[nCols] ?? nCols * COL_W
  const r1 = Math.max(0, Math.floor(box.top / ROW_H) - OVERSCAN_ROWS)
  const r2 = Math.min(nRows - 1, Math.ceil((box.top + box.height) / ROW_H) + OVERSCAN_ROWS)
  const c1 = Math.max(0, colAt(edges, box.left) - OVERSCAN_COLS)
  const c2 = Math.min(nCols - 1, colAt(edges, box.left + box.width) + OVERSCAN_COLS)
  const onView = props.onView
  useEffect(() => {
    if (nRows > 0 && nCols > 0) onView({ r1, r2, c1, c2 })
  }, [onView, r1, r2, c1, c2, nRows, nCols])

  const focusInput = useCallback(() => inputRef.current?.focus({ preventScroll: true }), [inputRef])

  // 選んだセルが見えるように、スクロールする（見出しの下に隠れないように）。
  const edgesRef = useRef(edges)
  edgesRef.current = edges
  const ensureVisible = useCallback((p: Pos) => {
    const el = scroller.current
    if (!el) return
    const e = edgesRef.current
    const top = p.r * ROW_H
    const left = e[p.c] ?? p.c * COL_W
    const width = (e[p.c + 1] ?? left + COL_W) - left
    const viewH = el.clientHeight - HEAD_H
    const viewW = el.clientWidth - HEAD_W
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_H > el.scrollTop + viewH) el.scrollTop = top + ROW_H - viewH
    if (left < el.scrollLeft) el.scrollLeft = left
    else if (left + width > el.scrollLeft + viewW) el.scrollLeft = Math.min(left, left + width - viewW)
  }, [])

  // 選んだセルが替わったら、見えるようにする（キー・名前の欄・貼り付けの後、どこから替わっても）。
  useEffect(() => {
    ensureVisible({ r: sel.active.r, c: sel.active.c })
  }, [ensureVisible, sel.active.r, sel.active.c])

  // 選んだセルが変わったら読み上げる（「B3、70」）。
  const describe = props.describe
  useEffect(() => {
    setAnnounce(describe(sel.active))
  }, [describe, sel.active])

  // 直していない間、textarea は空（次に打つ字を、そのまま受ける）。
  useEffect(() => {
    const ta = inputRef.current
    if (ta && editing === null && ta.value !== '') ta.value = ''
  }, [editing, inputRef])

  const clampPos = (p: Pos): Pos => ({
    r: Math.max(0, Math.min(nRows - 1, p.r)),
    c: Math.max(0, Math.min(nCols - 1, p.c)),
  })
  const select = (p: Pos, extend = false) => {
    const q = clampPos(p)
    setSel({ active: q, anchor: extend ? sel.anchor : q })
    ensureVisible(q)
  }
  const move = (dr: number, dc: number, extend = false) =>
    select({ r: sel.active.r + dr, c: sel.active.c + dc }, extend)
  const pageRows = Math.max(1, Math.floor((box.height - HEAD_H) / ROW_H) - 1)

  const startEdit = (text: string) => {
    if (!canType) return
    const ta = inputRef.current
    if (ta) {
      ta.value = text
      ta.setSelectionRange(text.length, text.length)
    }
    setEditing(text)
  }

  const commit = (dr: number, dc: number) => {
    const text = inputRef.current?.value ?? editing ?? ''
    if (!props.onCommit(text)) return
    setEditing(null)
    if (inputRef.current) inputRef.current.value = ''
    if (dr || dc) move(dr, dc)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 日本語入力の変換中のキーは、入力のもの。格子は何もしない（確定もしない）。
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const mod = e.ctrlKey || e.metaKey
    if (e.altKey && e.key === 'F10') {
      e.preventDefault()
      props.onToolbar()
      return
    }
    if (editing !== null) {
      if (e.key === 'Enter' && e.altKey) {
        // Alt+Enter: セルの中の改行。
        e.preventDefault()
        const ta = e.currentTarget
        const at = ta.selectionStart
        ta.setRangeText('\n', at, ta.selectionEnd, 'end')
        setEditing(ta.value)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        commit(e.shiftKey ? -1 : 1, 0)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        commit(0, e.shiftKey ? -1 : 1)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        setEditing(null)
        e.currentTarget.value = ''
      }
      return
    }
    // TS-5: 行・列・シート・書式のキー。
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      const el = scroller.current
      const rect = el?.getBoundingClientRect()
      props.onMenu?.({
        kind: 'cell',
        index: 0,
        x: (rect?.left ?? 0) + HEAD_W + colX(sel.active.c) - (el?.scrollLeft ?? 0) + 8,
        y: (rect?.top ?? 0) + HEAD_H + (sel.active.r + 1) * ROW_H - (el?.scrollTop ?? 0),
      })
      return
    }
    if (mod && e.altKey && (e.key === '=' || e.key === '+' || e.code === 'Equal')) {
      e.preventDefault()
      if (canType) props.onInsertLines?.()
      return
    }
    if (mod && e.altKey && (e.key === '-' || e.code === 'Minus')) {
      e.preventDefault()
      if (canType) props.onDeleteLines?.()
      return
    }
    if (
      (e.altKey && !mod && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) ||
      (mod && e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp'))
    ) {
      e.preventDefault()
      props.onSwitchSheet?.(e.key === 'ArrowDown' || e.key === 'PageDown' ? 1 : -1)
      return
    }
    if (e.key === ' ' && e.shiftKey && !mod) {
      e.preventDefault()
      setSel({ anchor: { r: sel.active.r, c: nCols - 1 }, active: { r: sel.active.r, c: 0 } })
      return
    }
    if (e.key === ' ' && mod && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      setSel({ anchor: { r: nRows - 1, c: sel.active.c }, active: { r: 0, c: sel.active.c } })
      return
    }
    if (mod && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'b' || e.key.toLowerCase() === 'i')) {
      e.preventDefault()
      if (canType) props.onToggleStyle?.(e.key.toLowerCase() === 'b' ? 'bold' : 'italic')
      return
    }
    const arrows: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    }
    const arrow = arrows[e.key]
    if (arrow) {
      e.preventDefault()
      if (mod) {
        // Ctrl+矢印: その向きの端へ。
        const to = {
          r: arrow[0] < 0 ? 0 : arrow[0] > 0 ? nRows - 1 : sel.active.r,
          c: arrow[1] < 0 ? 0 : arrow[1] > 0 ? nCols - 1 : sel.active.c,
        }
        select(to, e.shiftKey)
      } else move(arrow[0], arrow[1], e.shiftKey)
      return
    }
    switch (e.key) {
      case 'Tab':
        e.preventDefault()
        move(0, e.shiftKey ? -1 : 1)
        return
      case 'Enter':
        e.preventDefault()
        if (e.altKey) {
          const link = props.show(sel.active.r, sel.active.c).link
          if (link) props.onLink(link)
          return
        }
        if (canType) startEdit(mirror.editText(sheet, sel.active.r, sel.active.c))
        else move(e.shiftKey ? -1 : 1, 0)
        return
      case 'F2':
        e.preventDefault()
        startEdit(mirror.editText(sheet, sel.active.r, sel.active.c))
        return
      case 'Home':
        e.preventDefault()
        select(mod ? { r: 0, c: 0 } : { r: sel.active.r, c: 0 }, e.shiftKey)
        return
      case 'End':
        e.preventDefault()
        select(mod ? { r: nRows - 1, c: nCols - 1 } : { r: sel.active.r, c: nCols - 1 }, e.shiftKey)
        return
      case 'PageDown':
        e.preventDefault()
        move(pageRows, 0, e.shiftKey)
        return
      case 'PageUp':
        e.preventDefault()
        move(-pageRows, 0, e.shiftKey)
        return
      case 'Delete':
      case 'Backspace':
        e.preventDefault()
        if (canType) props.onClear()
        return
      case 'Escape':
        if (sel.anchor.r !== sel.active.r || sel.anchor.c !== sel.active.c) {
          e.preventDefault()
          setSel({ active: sel.active, anchor: sel.active })
        }
        return
    }
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault()
        props.onUndo()
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault()
        props.onRedo()
      } else if (k === 'a') {
        e.preventDefault()
        setSel({ anchor: { r: 0, c: 0 }, active: { r: nRows - 1, c: nCols - 1 } })
      }
    }
  }

  // 選んだだけの状態で字（変換の始まりを含む）が来たら、直すに替わる。textarea に入った字は、そのまま残る。
  const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    if (!canType) {
      e.currentTarget.value = ''
      return
    }
    setEditing(e.currentTarget.value)
  }
  const onCompositionStart = () => {
    if (canType && editing === null) setEditing(inputRef.current?.value ?? '')
  }

  const pick = (e: MouseEvent, p: Pos) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (editing !== null) {
      // 直している途中で別のセルを押した: 確定してから移る（書けなければ、移らない）。
      const text = inputRef.current?.value ?? editing
      if (!props.onCommit(text)) return
      setEditing(null)
      if (inputRef.current) inputRef.current.value = ''
    }
    select(p, e.shiftKey)
    dragging.current = true
    focusInput()
  }

  useEffect(() => {
    const up = () => {
      dragging.current = false
    }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  const range = rangeOf(sel)
  const rows: React.ReactNode[] = []
  for (let r = r1; r <= r2; r++) {
    const cells: React.ReactNode[] = []
    for (let c = c1; c <= c2; c++) {
      const s = props.show(r, c)
      const inRange = r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2
      const isActive = r === sel.active.r && c === sel.active.c
      const st = looks?.styles.get(POS(r, c))
      const look = styleLook(st)
      const align =
        st?.align === 'left' ? 'start' : st?.align === 'right' ? 'end' : st?.align === 'center' ? 'center' : s.align
      cells.push(
        // biome-ignore lint/a11y/useSemanticElements: 見える所だけを置く格子（位置は絶対）。表の要素では、行と列を飛ばして置けない
        <div
          key={c}
          role="gridcell"
          tabIndex={-1}
          aria-colindex={c + 1}
          aria-selected={inRange}
          data-cell={addressOf({ r, c })}
          data-style={st ? 'styled' : undefined}
          className={cn(
            'sheet-cell',
            look.className,
            inRange && !isActive && 'sheet-cell-range',
            align === 'end' && 'text-end',
            align === 'center' && 'text-center',
            s.blocked && 'sheet-cell-blocked',
            s.error && 'sheet-cell-error',
          )}
          style={{ top: HEAD_H + r * ROW_H, left: HEAD_W + colX(c), width: colW(c), height: ROW_H, ...look.style }}
          title={s.blocked ? t('sheet.cell.blocked') : s.error ? errorHint(s.text) : undefined}
          onMouseDown={(e) => pick(e, { r, c })}
          onContextMenu={(e) => {
            e.preventDefault()
            if (!inRange) select({ r, c })
            focusInput()
            props.onMenu?.({ kind: 'cell', index: 0, x: e.clientX, y: e.clientY })
          }}
          onMouseEnter={(e) => {
            if (dragging.current && e.buttons === 1) setSel({ active: { r, c }, anchor: sel.anchor })
          }}
          onDoubleClick={() => startEdit(mirror.editText(sheet, r, c))}
        >
          {s.link ? (
            <span
              className="sheet-link"
              onMouseDown={(e) => {
                if (e.button !== 0 || e.shiftKey) return
                e.preventDefault()
                e.stopPropagation()
                select({ r, c })
                focusInput()
                props.onLink(s.link!)
              }}
            >
              {s.text}
            </span>
          ) : (
            s.text
          )}
        </div>,
      )
    }
    rows.push(
      // biome-ignore lint/a11y/useSemanticElements: 見える所だけを置く格子（上と同じ）。行は display: contents
      // biome-ignore lint/a11y/useFocusableInteractive: 行には焦点を置かない（焦点は、選んだセルの上の入力）
      <div key={r} role="row" aria-rowindex={r + 1} className="contents">
        {cells}
      </div>,
    )
  }

  const colHeads: React.ReactNode[] = []
  for (let c = c1; c <= c2; c++) {
    const on = c >= range.c1 && c <= range.c2
    colHeads.push(
      <div
        key={c}
        data-col-head={numberToCol(c + 1)}
        className={cn('sheet-head sheet-col-head', on && 'sheet-head-on')}
        style={{ left: HEAD_W + colX(c), width: colW(c), height: HEAD_H }}
        onMouseDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          if (e.shiftKey) setSel({ anchor: { r: nRows - 1, c: sel.anchor.c }, active: { r: 0, c } })
          else setSel({ anchor: { r: nRows - 1, c }, active: { r: 0, c } })
          focusInput()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!(on && range.r1 === 0 && range.r2 === nRows - 1))
            setSel({ anchor: { r: nRows - 1, c }, active: { r: 0, c } })
          focusInput()
          props.onMenu?.({ kind: 'col', index: c, x: e.clientX, y: e.clientY })
        }}
      >
        {numberToCol(c + 1)}
        {canType && props.onResizeColumn ? (
          <span
            className="sheet-col-resize"
            data-testid="sheet-col-resize"
            data-col={numberToCol(c + 1)}
            onMouseDown={(e) => {
              if (e.button !== 0) return
              e.preventDefault()
              e.stopPropagation()
              const startX = e.clientX
              const startW = colW(c)
              let w = startW
              const move = (ev: globalThis.MouseEvent) => {
                w = clampColWidth(startW + ev.clientX - startX)
                setDragW({ col: c, width: w })
              }
              const up = () => {
                window.removeEventListener('mousemove', move)
                window.removeEventListener('mouseup', up)
                setDragW(null)
                if (w !== startW) props.onResizeColumn?.(c, w)
                focusInput()
              }
              window.addEventListener('mousemove', move)
              window.addEventListener('mouseup', up)
            }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              props.onResizeColumn?.(c, null)
            }}
          />
        ) : null}
      </div>,
    )
  }
  const rowHeads: React.ReactNode[] = []
  for (let r = r1; r <= r2; r++) {
    const on = r >= range.r1 && r <= range.r2
    rowHeads.push(
      <div
        key={r}
        className={cn('sheet-head sheet-row-head', on && 'sheet-head-on')}
        data-row-head={r + 1}
        style={{ top: r * ROW_H, width: HEAD_W, height: ROW_H }}
        onMouseDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          if (e.shiftKey) setSel({ anchor: { r: sel.anchor.r, c: nCols - 1 }, active: { r, c: 0 } })
          else setSel({ anchor: { r, c: nCols - 1 }, active: { r, c: 0 } })
          focusInput()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!(on && range.c1 === 0 && range.c2 === nCols - 1))
            setSel({ anchor: { r, c: nCols - 1 }, active: { r, c: 0 } })
          focusInput()
          props.onMenu?.({ kind: 'row', index: r, x: e.clientX, y: e.clientY })
        }}
      >
        {r + 1}
      </div>,
    )
  }

  const activeTop = HEAD_H + sel.active.r * ROW_H
  const activeLeft = HEAD_W + colX(sel.active.c)
  const activeW = colW(sel.active.c)
  const editWidth =
    editing === null
      ? activeW
      : Math.min(Math.max(activeW, COL_W * 4), Math.max(activeW, Math.ceil(longestLine(editing) * 8.5) + 24))
  const editLines = editing === null ? 1 : Math.min(6, editing.split('\n').length)

  return (
    <div className="sheet-grid-wrap">
      {/* biome-ignore lint/a11y/useSemanticElements: 見える所だけを置く格子（上と同じ） */}
      <div
        ref={scroller}
        role="grid"
        tabIndex={-1}
        aria-label={t('sheet.grid.label', { name: ms?.name ?? '' })}
        aria-rowcount={nRows}
        aria-colcount={nCols}
        aria-multiselectable="true"
        aria-readonly={canType ? undefined : true}
        data-testid="sheet-grid"
        className="sheet-scroller"
        onMouseDown={(e) => {
          // セルの外（余白）を押しても、焦点を入力に保つ。
          if (e.target === e.currentTarget) {
            e.preventDefault()
            focusInput()
          }
        }}
      >
        <div className="sheet-sizer" style={{ width: HEAD_W + totalW, height: HEAD_H + nRows * ROW_H }}>
          <div className="sheet-col-heads" aria-hidden="true" style={{ height: HEAD_H }}>
            <div className="sheet-corner" style={{ width: HEAD_W, height: HEAD_H }} />
            {colHeads}
          </div>
          <div className="sheet-row-heads" aria-hidden="true" style={{ width: HEAD_W, height: nRows * ROW_H }}>
            {rowHeads}
          </div>
          {rows}
          {range.r1 !== range.r2 || range.c1 !== range.c2 ? (
            <div
              aria-hidden="true"
              className="sheet-range-box"
              style={{
                top: HEAD_H + range.r1 * ROW_H,
                left: HEAD_W + colX(range.c1),
                width: colX(range.c2 + 1) - colX(range.c1),
                height: (range.r2 - range.r1 + 1) * ROW_H,
              }}
            />
          ) : null}
          {props.peers.map((p) => (
            <div
              key={p.key}
              aria-hidden="true"
              data-testid="sheet-peer"
              data-peer-cell={addressOf({ r: p.row, c: p.col })}
              className={cn('sheet-peer', p.tone.text)}
              style={{ top: HEAD_H + p.row * ROW_H, left: HEAD_W + colX(p.col), width: colW(p.col), height: ROW_H }}
            >
              <span className={cn('sheet-peer-tag', p.tone.bg)}>{p.name}</span>
            </div>
          ))}
          <div
            aria-hidden="true"
            className="sheet-active-box"
            style={{ top: activeTop, left: activeLeft, width: activeW, height: ROW_H }}
          />
          <textarea
            ref={inputRef}
            data-testid="sheet-input"
            aria-label={t('sheet.cell.input', { address: addressOf(sel.active) })}
            aria-describedby={describeId}
            aria-readonly={canType ? undefined : true}
            readOnly={!canType}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            rows={1}
            className={cn('sheet-input', editing !== null && 'sheet-input-editing')}
            style={{
              top: activeTop,
              left: activeLeft,
              width: editWidth,
              height: editing === null ? ROW_H : Math.max(ROW_H, editLines * 22 + 10),
            }}
            onKeyDown={onKeyDown}
            onInput={onInput}
            onCompositionStart={onCompositionStart}
            onCopy={(e) => editing === null && props.onCopy(e, false)}
            onCut={(e) => editing === null && props.onCopy(e, true)}
            onPaste={(e) => editing === null && props.onPaste(e)}
            onBlur={(e) => {
              // 格子の外へ焦点が出た（帯、式の欄など）: 直していた文字は確定する（書けなければ、直すのを続ける）。
              if (editing !== null && !e.relatedTarget?.closest?.('[data-sheet-keep-edit]')) {
                const text = e.currentTarget.value
                if (props.onCommit(text)) {
                  setEditing(null)
                  e.currentTarget.value = ''
                }
              }
            }}
          />
        </div>
      </div>
      <p id={describeId} className="sr-only">
        {announce}
      </p>
      <p className="sr-only" aria-live="polite" data-testid="sheet-announce">
        {announce}
      </p>
    </div>
  )
}

/** エラーの値の短い説明（TS-5。読み上げと、乗せたときの説明）。知らない値は null。 */
export function errorHint(text: string): string | undefined {
  const key = ERROR_KEYS[text.trim().toUpperCase()]
  return key ? t(key) : undefined
}

const ERROR_KEYS: Record<string, Parameters<typeof t>[0]> = {
  '#DIV/0!': 'sheet.errorValue.div0',
  '#REF!': 'sheet.errorValue.ref',
  '#NAME?': 'sheet.errorValue.name',
  '#VALUE!': 'sheet.errorValue.value',
  '#N/A': 'sheet.errorValue.na',
  '#NUM!': 'sheet.errorValue.num',
  '#NULL!': 'sheet.errorValue.null',
  '#CIRC!': 'sheet.errorValue.circ',
  '#SPILL!': 'sheet.errorValue.spill',
  '#ERROR!': 'sheet.errorValue.error',
  '#CALC!': 'sheet.errorValue.calc',
  '#N/IMPL!': 'sheet.errorValue.nimpl',
}

function longestLine(s: string): number {
  let n = 0
  for (const line of s.split('\n')) {
    let w = 0
    // 全角の字は2つ分に数える（だいたいの幅）。
    for (const ch of line) w += ch.charCodeAt(0) > 0x2e80 ? 2 : 1
    n = Math.max(n, w)
  }
  return n
}
