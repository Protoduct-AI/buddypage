// シートの道具の帯（上。TS-4・TS-5）と、計算の様子の知らせ、シートのタブ。
// 帯は文書の帯の部品（ToolButton・区切り・矢印で動く形）を借りる。並び: 取り消し・やり直し | 数の形・小数の桁 | 太字・斜体 |
// 文字の色・塗りの色 | そろえ | 行と列。色は名前の決まった7色だけ（トークン。暗い画面でも 4.5:1 以上）。
// 「行と列」のメニューの項目は、右クリック・Shift+F10 のメニューと同じもの（LinesMenuItems）。
import {
  type CellStyle,
  H_ALIGNS,
  type HAlign,
  type NumFmt,
  type NumFmtKind,
  SHEET_COLORS,
  type SheetColor,
  type StylePatch,
  USER_NUM_FMT_KINDS,
} from '@app/sheet'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  ChevronDown,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  Ellipsis,
  Italic,
  PaintBucket,
  Plus,
  Redo2,
  Rows3,
  Undo2,
} from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { type MessageKey, t } from '@/i18n'
import { ToolButton, ToolSeparator, toolLook } from '@/doc/toolbar/parts'
import { useRoving } from '@/doc/toolbar/roving'
import { cn } from '@/lib/utils'
import type { CalcStatus } from './calc/client'
import { colorName } from './style-words'

/** 「行と列」のメニューの1項目（null は区切り）。 */
export type LineAction = { id: string; label: string; run(): void; disabled?: boolean } | null

/** メニューの項目（帯の「行と列」と、右クリックのメニューで同じ）。 */
export function LinesMenuItems({ actions }: { actions: readonly LineAction[] }) {
  return (
    <>
      {actions.map((a, i) =>
        a === null ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: 区切りは並びの位置で決まる
          <DropdownMenuSeparator key={`sep-${i}`} />
        ) : (
          <DropdownMenuItem key={a.id} data-action={a.id} disabled={a.disabled} onSelect={() => a.run()}>
            {a.label}
          </DropdownMenuItem>
        ),
      )}
    </>
  )
}

const ALIGN_ICONS: Record<HAlign, ReactNode> = {
  left: <AlignLeft aria-hidden="true" />,
  center: <AlignCenter aria-hidden="true" />,
  right: <AlignRight aria-hidden="true" />,
}

const numFmtName = (k: NumFmtKind) => t(`sheet.numFmt.${k}` as MessageKey)

export interface SheetToolbarProps {
  canUndo: boolean
  canRedo: boolean
  onUndo(): void
  onRedo(): void
  showLabels: boolean
  /** Esc で戻る先（格子）。 */
  onEscape(): void
  /** 選んだセル（範囲の左上）の数の形と書式（押されている・今の形の表示）。 */
  numFmt: NumFmt | null
  style: CellStyle
  onNumFmt(kind: NumFmtKind): void
  onDecimals(delta: 1 | -1): void
  onStyle(patch: StylePatch): void
  lines: readonly LineAction[]
  /** メニューが閉じた後の焦点（格子へ）。 */
  onMenuClosed(event: Event): void
}

function ColorMenu({
  tool,
  label,
  icon,
  value,
  onPick,
  onClosed,
}: {
  tool: string
  label: string
  icon: ReactNode
  value: SheetColor | undefined
  onPick(c: SheetColor | null): void
  onClosed(event: Event): void
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="quiet"
          data-tool={tool}
          aria-label={`${label}: ${value ? colorName(value) : t('sheet.color.none')}`}
          className={cn(toolLook, 'gap-1 px-2')}
        >
          <span className="relative grid place-items-center">
            {icon}
            <span
              aria-hidden="true"
              className="sheet-swatch-bar"
              style={value ? { background: `var(--color-sheet-${value}${tool === 'fill' ? '-fill' : ''})` } : undefined}
            />
          </span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40 p-1.5" onCloseAutoFocus={onClosed}>
        <DropdownMenuRadioGroup value={value ?? ''} onValueChange={(v) => onPick(v === '' ? null : (v as SheetColor))}>
          <DropdownMenuRadioItem value="">{t('sheet.color.none')}</DropdownMenuRadioItem>
          {SHEET_COLORS.map((c) => (
            <DropdownMenuRadioItem key={c} value={c} data-color={c}>
              <span
                aria-hidden="true"
                className="sheet-swatch"
                style={{ background: `var(--color-sheet-${c}${tool === 'fill' ? '-fill' : ''})` }}
              />
              {colorName(c)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SheetToolbar(props: SheetToolbarProps) {
  const barRef = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const roving = useRoving(barRef, props.onEscape)
  const kind = props.numFmt?.kind ?? 'general'
  const decimalsOk = kind === 'number' || kind === 'percent' || kind === 'currency' || kind === 'general'
  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t('sheet.tools.label')}
      aria-orientation="horizontal"
      aria-describedby={hintId}
      data-testid="sheet-toolbar"
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      className="mx-auto flex w-fit min-w-0 max-w-full flex-wrap items-center justify-center gap-0.5 rounded-(--radius-bar) border border-(--color-line-btn) bg-(--color-bg-sunken) p-1"
    >
      <p id={hintId} className="sr-only">
        {t('toolbar.hint')}
      </p>
      <ToolButton
        tool="undo"
        label={t('sheet.undo')}
        showLabel={props.showLabels}
        enabled={props.canUndo}
        onRun={props.onUndo}
        aria-keyshortcuts="Control+Z Meta+Z"
      >
        <Undo2 aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="redo"
        label={t('sheet.redo')}
        showLabel={props.showLabels}
        enabled={props.canRedo}
        onRun={props.onRedo}
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
      >
        <Redo2 aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="quiet"
            data-tool="numfmt"
            aria-label={t('sheet.numFmt', { current: numFmtName(kind) })}
            className={cn(toolLook, 'gap-1 px-3 text-(--color-text)')}
          >
            <span className="max-w-28 truncate">{numFmtName(kind).replace(/[（(].*$/, '')}</span>
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-52 p-1.5" onCloseAutoFocus={props.onMenuClosed}>
          <DropdownMenuRadioGroup value={kind} onValueChange={(v) => props.onNumFmt(v as NumFmtKind)}>
            {USER_NUM_FMT_KINDS.map((k) => (
              <DropdownMenuRadioItem key={k} value={k} data-numfmt={k}>
                {numFmtName(k)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ToolButton
        tool="decimals-less"
        label={t('sheet.decimals.less')}
        showLabel={props.showLabels}
        enabled={decimalsOk}
        onRun={() => props.onDecimals(-1)}
      >
        <DecimalsArrowLeft aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="decimals-more"
        label={t('sheet.decimals.more')}
        showLabel={props.showLabels}
        enabled={decimalsOk}
        onRun={() => props.onDecimals(1)}
      >
        <DecimalsArrowRight aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <ToolButton
        tool="bold"
        label={t('sheet.bold')}
        showLabel={props.showLabels}
        pressed={!!props.style.bold}
        onRun={() => props.onStyle({ bold: !props.style.bold })}
        aria-keyshortcuts="Control+B Meta+B"
      >
        <Bold aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="italic"
        label={t('sheet.italic')}
        showLabel={props.showLabels}
        pressed={!!props.style.italic}
        onRun={() => props.onStyle({ italic: !props.style.italic })}
        aria-keyshortcuts="Control+I Meta+I"
      >
        <Italic aria-hidden="true" />
      </ToolButton>
      <ColorMenu
        tool="color"
        label={t('sheet.textColor')}
        icon={<Baseline aria-hidden="true" />}
        value={props.style.color}
        onPick={(c) => props.onStyle({ color: c })}
        onClosed={props.onMenuClosed}
      />
      <ColorMenu
        tool="fill"
        label={t('sheet.fillColor')}
        icon={<PaintBucket aria-hidden="true" />}
        value={props.style.fill}
        onPick={(c) => props.onStyle({ fill: c })}
        onClosed={props.onMenuClosed}
      />
      <ToolSeparator />
      {H_ALIGNS.map((a) => (
        <ToolButton
          key={a}
          tool={`align-${a}`}
          label={t(`sheet.align.${a}` as MessageKey)}
          showLabel={props.showLabels}
          pressed={props.style.align === a}
          onRun={() => props.onStyle({ align: props.style.align === a ? null : a })}
        >
          {ALIGN_ICONS[a]}
        </ToolButton>
      ))}
      <ToolSeparator />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="quiet"
            data-tool="lines"
            aria-label={t('sheet.lines')}
            className={cn(toolLook, 'gap-1 px-3 text-(--color-text)')}
          >
            <Rows3 aria-hidden="true" />
            {props.showLabels ? t('sheet.lines') : null}
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-56 p-1.5 data-[state=closed]:animate-none"
          data-testid="sheet-lines-menu"
          onCloseAutoFocus={props.onMenuClosed}
        >
          <LinesMenuItems actions={props.lines} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export interface CalcNoticeProps {
  status: CalcStatus
  gaveUp: { count: number } | null
  /** 計算から外している式の数（印・この画面・全部）。 */
  excluded: number
  /** そのうち、部屋の印のもの。 */
  marked: number
  canType: boolean
  onStop(): void
  onRestart(): void
  onUnmark(): void
}

/** 計算の様子（6.2・6.8）。何も無ければ出さない。 */
export function CalcNotice(p: CalcNoticeProps) {
  let text: string | null = null
  let action: { label: string; run(): void; testid: string } | null = null
  let urgent = false
  switch (p.status.kind) {
    case 'busy':
      text = t('sheet.calc.busy')
      action = { label: t('sheet.calc.stop'), run: p.onStop, testid: 'sheet-calc-stop' }
      break
    case 'isolating':
      text = t('sheet.calc.isolating', { n: p.status.tries })
      action = { label: t('sheet.calc.stop'), run: p.onStop, testid: 'sheet-calc-stop' }
      break
    case 'stopped':
      text = t('sheet.calc.stopped')
      action = { label: t('sheet.calc.restart'), run: p.onRestart, testid: 'sheet-calc-restart' }
      break
    case 'failed':
      text = t('sheet.calc.failed')
      urgent = true
      action = { label: t('sheet.calc.restart'), run: p.onRestart, testid: 'sheet-calc-restart' }
      break
    case 'unavailable':
      text = t('sheet.calc.unavailable')
      urgent = true
      break
    default:
      if (p.gaveUp) {
        text = t('sheet.calc.gaveUp', { n: p.gaveUp.count })
        urgent = true
        action = { label: t('sheet.calc.restart'), run: p.onRestart, testid: 'sheet-calc-restart' }
      } else if (p.excluded > 0) {
        text = t('sheet.calc.excluded', { n: p.excluded })
        if (p.marked > 0 && p.canType)
          action = { label: t('sheet.calc.unmark'), run: p.onUnmark, testid: 'sheet-calc-unmark' }
        else if (p.marked < p.excluded)
          action = { label: t('sheet.calc.restart'), run: p.onRestart, testid: 'sheet-calc-restart' }
      }
  }
  if (!text) return null
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      data-testid="sheet-calc-notice"
      data-status={p.status.kind}
      className={cn('sheet-calc-notice', urgent && 'sheet-calc-notice-warn')}
    >
      <p className="min-w-0 flex-1">{text}</p>
      {action ? (
        <Button type="button" size="sm" variant="secondary" data-testid={action.testid} onClick={action.run}>
          {action.label}
        </Button>
      ) : null}
    </div>
  )
}

export interface SheetTabsProps {
  sheets: { id: string; name: string }[]
  current: string
  onSelect(id: string): void
  /** 直せる人だけ（TS-5）。 */
  canEdit?: boolean
  onAdd?(): void
  onRename?(id: string): void
  onMove?(id: string, delta: -1 | 1): void
  onDelete?(id: string): void
}

/**
 * シートのタブ（左右の矢印で動き、Enter・Space で開く）。直せる人には「＋」（足す）と、選んだタブの「…」（名前・並べ替え・
 * 消す）。タブの上の右クリック・Shift+F10・メニューのキーでも、同じメニューを開く。Alt+Shift+←・→ で並べ替える。
 */
export function SheetTabs({ sheets, current, onSelect, canEdit, onAdd, onRename, onMove, onDelete }: SheetTabsProps) {
  const listRef = useRef<HTMLDivElement>(null)
  // メニューは開け閉めを自分で持つ（Shift+F10・右クリックから開くため。Radix の開くボタンは、作った click では開かない）。
  const [menuOpen, setMenuOpen] = useState(false)
  /** メニューの項目で選んだこと（名前・消すの窓）。メニューが閉じ切ってから行う（窓と重ねない）。 */
  const afterClose = useRef<(() => void) | null>(null)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tabs = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])]
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    const id = sheets[at]?.id
    if (canEdit && id && e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      onMove?.(id, e.key === 'ArrowLeft' ? -1 : 1)
      return
    }
    if (canEdit && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
      e.preventDefault()
      if (id !== current && id) onSelect(id)
      setMenuOpen(true)
      return
    }
    const to =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : null
    if (to === null) return
    e.preventDefault()
    tabs[(to + tabs.length) % tabs.length]?.focus()
  }
  const at = sheets.findIndex((s) => s.id === current)
  const currentName = sheets[at]?.name ?? ''
  return (
    <div className="sheet-tabs-bar">
      <div
        ref={listRef}
        role="tablist"
        aria-label={t('sheet.tabs.label')}
        className="sheet-tabs"
        data-testid="sheet-tabs"
        onKeyDown={onKeyDown}
      >
        {sheets.map((s) => {
          const on = s.id === current
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              data-sheet-tab={s.name}
              className={cn('sheet-tab', on && 'sheet-tab-on')}
              aria-keyshortcuts={canEdit ? 'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Shift+F10' : undefined}
              onClick={() => onSelect(s.id)}
              onDoubleClick={() => canEdit && onRename?.(s.id)}
              onContextMenu={(e) => {
                if (!canEdit) return
                e.preventDefault()
                if (!on) onSelect(s.id)
                setMenuOpen(true)
              }}
            >
              {s.name}
            </button>
          )
        })}
      </div>
      {canEdit ? (
        <>
          <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="quiet"
                data-testid="sheet-tab-menu"
                aria-label={t('sheet.tabs.menu', { name: currentName })}
              >
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="top"
              // 窓を開く項目があるメニューは、閉じる動きを付けない（窓が開くと、閉じる動きの途中で止まり、メニューが
              // 閉じたまま残って、次に開けなくなるため。手元の Chromium・Firefox で再現）。
              className="min-w-48 p-1.5 data-[state=closed]:animate-none"
              onCloseAutoFocus={(e) => {
                const run = afterClose.current
                afterClose.current = null
                if (!run) return
                e.preventDefault()
                run()
              }}
            >
              <DropdownMenuItem
                data-action="rename"
                onSelect={() => {
                  afterClose.current = () => onRename?.(current)
                }}
              >
                {t('sheet.tabs.rename')}
              </DropdownMenuItem>
              <DropdownMenuItem data-action="move-left" disabled={at <= 0} onSelect={() => onMove?.(current, -1)}>
                {t('sheet.tabs.moveLeft')}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-action="move-right"
                disabled={at < 0 || at >= sheets.length - 1}
                onSelect={() => onMove?.(current, 1)}
              >
                {t('sheet.tabs.moveRight')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-action="delete"
                disabled={sheets.length < 2}
                onSelect={() => {
                  afterClose.current = () => onDelete?.(current)
                }}
              >
                {t('sheet.tabs.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            size="icon"
            variant="quiet"
            data-testid="sheet-tab-add"
            aria-label={t('sheet.tabs.add')}
            onClick={() => onAdd?.()}
          >
            <Plus aria-hidden="true" />
          </Button>
        </>
      ) : null}
    </div>
  )
}
