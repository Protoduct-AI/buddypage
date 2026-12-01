// スライドの道具の帯（上。TL-4）。文書の道具の帯（doc/toolbar）の部品（ToolButton・区切り・矢印で動く形・リンクの窓）を
// 借りて、2つの組を並べる:
//   スライドの操作: 足す（型を選ぶ）・複製・前へ・後ろへ・消す・レイアウト ｜ スライドの操作の取り消し・やり直し
//   文字（いま直している欄）: 取り消し・やり直し（その欄の中）・太字・斜体・コード・リンク・箇条書き・番号つき
// 文字の組は、欄の部品に狭めてある（`@app/slides` の欄の決まり。見出し・表・引用・チェックリスト・コードのかたまりは無い）。
// 題・副題の欄（1行の文字だけ）では、書式とリストを押せない札にする。読むだけの人には、帯を出さない。
import { LAYOUT_NAMES, type LayoutName, type SlotKind } from '@app/slides'
import type { DocEditor } from '@app/editor/browser'
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Code,
  Copy,
  Italic,
  LayoutTemplate,
  List,
  ListOrdered,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Trash2,
  Undo2,
} from 'lucide-react'
import { useId, useRef, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { LinkPopover } from '@/doc/toolbar/link-popover'
import { ToolButton, ToolSeparator, useEditorTick } from '@/doc/toolbar/parts'
import { useRoving } from '@/doc/toolbar/roving'

export const layoutName = (layout: LayoutName) => t(`slides.layout.${layout}`)

export interface DeckActions {
  add(layout: LayoutName): void
  duplicate(): void
  remove(): void
  moveBy(delta: -1 | 1): void
  setLayout(layout: LayoutName): void
  undo(): void
  redo(): void
}

export interface SlidesToolbarProps {
  actions: DeckActions
  /** 今のスライドの型（無ければ、スライドが無い）。 */
  layout: LayoutName | null
  canMoveUp: boolean
  canMoveDown: boolean
  canUndo: boolean
  canRedo: boolean
  /** いま直している欄のエディターと、その欄の種類。 */
  editor: DocEditor | null
  editorKind: SlotKind | null
  showLabels: boolean
  /** Esc で戻る先（並びの今のスライド）。 */
  onEscape(): void
}

export function SlidesToolbar(props: SlidesToolbarProps) {
  const { actions, layout, editor, editorKind, showLabels } = props
  const barRef = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const roving = useRoving(barRef, () => {
    if (editor) editor.focus()
    else props.onEscape()
  })
  useEditorTick(editor)
  const [linkOpen, setLinkOpen] = useState(false)
  // 足すメニューで型を選んだら、閉じた後の焦点は、足したスライドの最初の欄へ（画面が入れる）。Radix の既定（メニューの
  // ボタンへ戻す）を止める。Esc でやめたときは、既定のまま。
  const added = useRef(false)
  const hasSlide = layout !== null
  const text = editor !== null && editorKind === 'text'
  const mark = (type: 'bold' | 'italic' | 'code') => ({
    pressed: text && editor?.isActive({ type }) === true,
    enabled: text && editor?.can({ type }) === true,
    onRun: () => editor?.run({ type }),
  })
  const list = (type: 'bulletList' | 'orderedList') => ({
    pressed: text && editor?.isActive({ type }) === true,
    enabled: text && editor?.can({ type }) === true,
    onRun: () => editor?.run({ type }),
  })

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t('slides.tools.label')}
      aria-orientation="horizontal"
      aria-describedby={hintId}
      data-testid="slides-toolbar"
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      className="flex min-w-0 flex-wrap items-center justify-center gap-0.5 rounded-(--radius-bar) border border-(--color-line-btn) bg-(--color-bg-sunken) p-1"
    >
      <p id={hintId} className="sr-only">
        {t('toolbar.hint')}
      </p>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolButton tool="add" label={t('slides.add')} showLabel={showLabels} aria-haspopup="menu">
            <Plus aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-48 p-1.5"
          onCloseAutoFocus={(event) => {
            if (!added.current) return
            added.current = false
            event.preventDefault()
          }}
        >
          <DropdownMenuLabel className="text-caption text-muted-foreground">{t('slides.add.menu')}</DropdownMenuLabel>
          {LAYOUT_NAMES.map((name) => (
            <DropdownMenuItem
              key={name}
              onSelect={() => {
                added.current = true
                actions.add(name)
              }}
            >
              {layoutName(name)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ToolButton
        tool="duplicate"
        label={t('slides.duplicate')}
        showLabel={showLabels}
        enabled={hasSlide}
        onRun={actions.duplicate}
        aria-keyshortcuts="Control+D Meta+D"
      >
        <Copy aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="move-up"
        label={t('slides.moveUp')}
        showLabel={showLabels}
        enabled={props.canMoveUp}
        onRun={() => actions.moveBy(-1)}
        aria-keyshortcuts="Alt+ArrowUp"
      >
        <ArrowUp aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="move-down"
        label={t('slides.moveDown')}
        showLabel={showLabels}
        enabled={props.canMoveDown}
        onRun={() => actions.moveBy(1)}
        aria-keyshortcuts="Alt+ArrowDown"
      >
        <ArrowDown aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="delete"
        label={t('slides.delete')}
        showLabel={showLabels}
        enabled={hasSlide}
        onRun={actions.remove}
        aria-keyshortcuts="Delete"
      >
        <Trash2 aria-hidden="true" />
      </ToolButton>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolButton
            tool="layout"
            label={layout ? t('slides.layout.menu', { name: layoutName(layout) }) : t('slides.layout')}
            showLabel={showLabels}
            enabled={hasSlide}
            aria-haspopup="menu"
          >
            <LayoutTemplate aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48 p-1.5">
          <DropdownMenuLabel className="text-caption text-muted-foreground">{t('slides.layout')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={layout ?? ''} onValueChange={(v) => actions.setLayout(v as LayoutName)}>
            {LAYOUT_NAMES.map((name) => (
              <DropdownMenuRadioItem key={name} value={name}>
                {layoutName(name)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ToolButton
        tool="deck-undo"
        label={t('slides.undo')}
        showLabel={showLabels}
        enabled={props.canUndo}
        onRun={actions.undo}
      >
        <RotateCcw aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="deck-redo"
        label={t('slides.redo')}
        showLabel={showLabels}
        enabled={props.canRedo}
        onRun={actions.redo}
      >
        <RotateCw aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <ToolButton
        tool="undo"
        label={t('toolbar.undo')}
        showLabel={showLabels}
        enabled={editor?.can({ type: 'undo' }) === true}
        onRun={() => editor?.run({ type: 'undo' })}
        aria-keyshortcuts="Control+Z Meta+Z"
      >
        <Undo2 aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="redo"
        label={t('toolbar.redo')}
        showLabel={showLabels}
        enabled={editor?.can({ type: 'redo' }) === true}
        onRun={() => editor?.run({ type: 'redo' })}
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
      >
        <Redo2 aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <ToolButton
        tool="bold"
        label={t('toolbar.bold')}
        showLabel={showLabels}
        {...mark('bold')}
        aria-keyshortcuts="Control+B Meta+B"
      >
        <Bold aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="italic"
        label={t('toolbar.italic')}
        showLabel={showLabels}
        {...mark('italic')}
        aria-keyshortcuts="Control+I Meta+I"
      >
        <Italic aria-hidden="true" />
      </ToolButton>
      <ToolButton tool="code" label={t('toolbar.code')} showLabel={showLabels} {...mark('code')}>
        <Code aria-hidden="true" />
      </ToolButton>
      {text && editor ? (
        <LinkPopover
          editor={editor}
          tool="link"
          showLabel={showLabels}
          open={linkOpen}
          byKey={false}
          onOpenChange={setLinkOpen}
        />
      ) : null}
      <ToolSeparator />
      <ToolButton tool="bulletList" label={t('toolbar.bulletList')} showLabel={showLabels} {...list('bulletList')}>
        <List aria-hidden="true" />
      </ToolButton>
      <ToolButton tool="orderedList" label={t('toolbar.orderedList')} showLabel={showLabels} {...list('orderedList')}>
        <ListOrdered aria-hidden="true" />
      </ToolButton>
    </div>
  )
}
