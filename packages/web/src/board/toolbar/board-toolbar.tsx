// 下の浮く道具の帯（T3a-6。SPEC v06 W2、2.4「道具の帯は下。絵だけのボタンには名前。キーボードだけで道具を選べる」）。
// 並び（見本のボードの下の帯を参考に。写していない）: 選択・手のひら ｜ 文字・枠・付箋・ペン・図形（▾ で形）・矢印。
// スタンプ・AI に頼むは出さない（段3b・段4）。コメントは、コメントの役割の人も使うので、帯ではなく右上のボタン
// （board/comments/。T3b-1）。
//
// キーボード（WAI-ARIA の toolbar の型。文書の帯と同じ `useRoving`）: 帯の中で Tab で止まるのは1つ（前に居た道具）。左右の矢印・
// Home・End で動き、Enter・Space で選ぶ。Esc でボードへ戻る。押されている道具は `aria-pressed`。
// この部品は Excalidraw を読み込まない（何を押したかを渡すだけ。canvas.tsx が Excalidraw に伝える）。
import {
  ArrowUpRight,
  ChevronDown,
  Circle,
  Diamond,
  Frame,
  Hand,
  MousePointer2,
  Pencil,
  Square,
  StickyNote,
  Type,
} from 'lucide-react'
import { useId, useRef } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { ToolButton, ToolSeparator } from '@/doc/toolbar/parts'
import { useRoving } from '@/doc/toolbar/roving'
import { BOARD_SHAPES, type BoardShape, type BoardTool } from './tools'

export interface BoardToolbarProps {
  /** 押されている道具（Excalidraw の今の道具。帯に無い道具なら null）。 */
  active: BoardTool | null
  /** 図形のボタンが選ぶ形（最後に選んだ形）。 */
  shape: BoardShape
  /** 道具を選んだ。`byKeyboard` は、キーボードで押したか（付箋は、画面の真ん中にすぐ置く）。 */
  onChoose(tool: BoardTool, how: { byKeyboard: boolean }): void
  /** 図形の形を選んだ（図形の道具も選ぶ）。 */
  onShape(shape: BoardShape): void
  /** Esc: ボードへ焦点を戻す。 */
  onEscape(): void
}

const SHAPE_ICON = { rectangle: Square, ellipse: Circle, diamond: Diamond } as const

export function BoardToolbar({ active, shape, onChoose, onShape, onEscape }: BoardToolbarProps) {
  const barRef = useRef<HTMLDivElement | null>(null)
  const roving = useRoving(barRef, onEscape)
  const hintId = useId()
  const ShapeIcon = SHAPE_ICON[shape]
  // キーボードで押したか: マウス・指で押した click は detail が 1 以上。Enter・Space は 0。
  const choose = (tool: BoardTool) => (event: React.MouseEvent) => onChoose(tool, { byKeyboard: event.detail === 0 })
  const tool = (name: Exclude<BoardTool, 'shape'>, label: string, icon: React.ReactNode, shortcut?: string) => (
    <ToolButton
      tool={name}
      label={label}
      pressed={active === name}
      onClick={choose(name)}
      aria-keyshortcuts={shortcut}
      data-testid={`board-tool-${name}`}
    >
      {icon}
    </ToolButton>
  )

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-4">
      <p id={hintId} className="sr-only">
        {t('board.toolbar.hint')}
      </p>
      <div
        ref={barRef}
        role="toolbar"
        aria-label={t('board.toolbar.label')}
        aria-orientation="horizontal"
        aria-describedby={hintId}
        data-testid="board-toolbar"
        onKeyDown={roving.onKeyDown}
        onFocus={roving.onFocus}
        className="pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-(--radius-float) border border-(--color-line-float) bg-(--color-bg-paper) p-1.5 shadow-(--shadow-float)"
      >
        {tool('selection', t('board.tool.selection'), <MousePointer2 aria-hidden="true" />, 'V')}
        {tool('hand', t('board.tool.hand'), <Hand aria-hidden="true" />, 'H')}
        <ToolSeparator />
        {tool('text', t('board.tool.text'), <Type aria-hidden="true" />, 'T')}
        {tool('frame', t('board.tool.frame'), <Frame aria-hidden="true" />, 'F')}
        {tool('note', t('board.tool.note'), <StickyNote aria-hidden="true" />)}
        {tool('freedraw', t('board.tool.freedraw'), <Pencil aria-hidden="true" />, 'P')}
        <ToolButton
          tool="shape"
          label={t('board.tool.shape', { shape: t(`board.shape.${shape}`) })}
          pressed={active === 'shape'}
          onClick={choose('shape')}
          data-testid="board-tool-shape"
        >
          <ShapeIcon aria-hidden="true" />
        </ToolButton>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <ToolButton
              tool="shape-menu"
              label={t('board.tool.shapeMenu')}
              size="icon-sm"
              className="-ml-1 w-6"
              data-testid="board-tool-shape-menu"
            >
              <ChevronDown aria-hidden="true" />
            </ToolButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" sideOffset={10}>
            <DropdownMenuRadioGroup value={shape} onValueChange={(value) => onShape(value as BoardShape)}>
              {BOARD_SHAPES.map((s) => {
                const Icon = SHAPE_ICON[s]
                return (
                  <DropdownMenuRadioItem key={s} value={s}>
                    <Icon aria-hidden="true" />
                    {t(`board.shape.${s}`)}
                  </DropdownMenuRadioItem>
                )
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {tool('arrow', t('board.tool.arrow'), <ArrowUpRight aria-hidden="true" />, 'A')}
      </div>
    </div>
  )
}
