// スライドの道具の帯（上。TL-4）。文書の道具の帯（doc/toolbar）の部品（ToolButton・区切り・矢印で動く形・リンクの窓）を
// 借りて、2つの組を並べる:
//   スライドの操作: 足す（型を選ぶ）・複製・前へ・後ろへ・消す・レイアウト ｜ スライドの操作の取り消し・やり直し
//   文字（いま直している欄）: 取り消し・やり直し（その欄の中）・太字・斜体・コード・リンク・箇条書き・番号つき・表・グラフ
// 文字の組は、欄の部品に狭めてある（`@app/slides` の欄の決まり。見出し・引用・チェックリスト・ほかのコードのかたまりは無い）。
// 表とグラフ（TQ-12）は本文の欄だけ。押せるかは、エディターが狭めの決まりで試して答える（9行め・6列め・2つめのグラフは
// 押せない）。ノートの欄（TQ-12）は、太字・斜体・リンク・リストだけ。
// 題・副題の欄（1行の文字だけ）では、書式とリストを押せない札にする。読むだけの人には、帯を出さない。
// 型をやめた後（版 5。TJ-12）は、足すメニューは HTML の見本だけ。レイアウトのメニューは出さない。
import {
  CHART_LANGUAGE,
  LAYOUT_NAMES,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  type LayoutName,
  SLIDE_TEMPLATE_NAMES,
  type SlideTemplateName,
  type SlotKind,
} from '@app/slides'
import type { DocEditor, EditorCommand } from '@app/editor/browser'
import {
  ArrowDown,
  ArrowUp,
  Bold,
  ChartColumn,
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
  Table,
  Trash2,
  Undo2,
} from 'lucide-react'
import { type ReactNode, useId, useRef, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { LinkPopover } from '@/doc/toolbar/link-popover'
import { barLook, closeToEditor, ToolButton, ToolSeparator, useEditorTick } from '@/doc/toolbar/parts'
import { useRoving } from '@/doc/toolbar/roving'

export const layoutName = (layout: LayoutName | 'html') =>
  layout === 'html' ? t('slides.layout.html') : t(`slides.layout.${layout}`)

/** 本文に入れる表の大きさ（見出しの行を含む。上限は 8 行・5 列）。 */
export const NEW_TABLE = { rows: 3, cols: 3 } as const
const TABLE_OPS = [
  'addRowBefore',
  'addRowAfter',
  'addColumnBefore',
  'addColumnAfter',
  'deleteRow',
  'deleteColumn',
  'deleteTable',
] as const

const SAMPLE_VALUES = [120, 150, 180]

/** The sample chart: only the words are translated; the lines are joined here, since dictionary text may not hold line breaks. */
export const chartSample = (): string =>
  [
    'type: bar',
    `title: ${t('slides.chart.sampleTitle')}`,
    t('slides.chart.sampleColumns'),
    ...t('slides.chart.sampleMonths')
      .split(',')
      .map((month, i) => `${month},${SAMPLE_VALUES[i] ?? 0}`),
  ].join('\n')

/** グラフを入れる操作（見本の文つき。文は、入れた後に「文を見る」で直す）。 */
export const insertChart = (): EditorCommand => ({
  type: 'insertCodeBlock',
  language: CHART_LANGUAGE,
  source: chartSample(),
})

export interface DeckActions {
  /** `'html'` は HTML のスライド（TG-5。HTML を開いた部屋だけ）。 */
  add(layout: LayoutName | 'html'): void
  /** HTML の見本から1枚足す（型をやめた後。TJ-12）。 */
  addTemplate(name: SlideTemplateName): void
  duplicate(): void
  remove(): void
  moveBy(delta: -1 | 1): void
  setLayout(layout: LayoutName): void
  undo(): void
  redo(): void
}

export interface SlidesToolbarProps {
  actions: DeckActions
  /** 今のスライドの型（無ければ、スライドが無い）。HTML のスライドは `'html'`（型のメニューを使えない）。 */
  layout: LayoutName | 'html' | null
  /** 足すメニューに「HTML」を出すか（部屋が HTML のスライドを受けるときだけ。TG-5）。 */
  htmlEnabled?: boolean
  /** 型をやめた後（版 5。TJ-12）: 足すのは見本だけ、レイアウトのメニューは出さない。 */
  templatesOnly?: boolean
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
  /** HTML のスライドの「要素を足す」メニュー（TJ-5。HTML のスライドを直している時だけ）。 */
  htmlAdd?: ReactNode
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
  // 書式とリストを使える欄（本文とノート）。コードの書式は本文だけ。
  const rich = editor !== null && (editorKind === 'text' || editorKind === 'notes')
  const mark = (type: 'bold' | 'italic' | 'code') => {
    const on = type === 'code' ? text : rich
    return {
      pressed: on && editor?.isActive({ type }) === true,
      enabled: on && editor?.can({ type }) === true,
      onRun: () => editor?.run({ type }),
    }
  }
  const list = (type: 'bulletList' | 'orderedList') => ({
    pressed: rich && editor?.isActive({ type }) === true,
    enabled: rich && editor?.can({ type }) === true,
    onRun: () => editor?.run({ type }),
  })
  const inTable = text && editor?.isActive({ type: 'table' }) === true
  // メニューで操作を選んだら、閉じた後は欄へ（Esc でやめたときは、メニューのボタンへ戻る）。
  const chose = useRef(false)
  const runFromMenu = (command: EditorCommand) => {
    chose.current = true
    editor?.run(command)
  }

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
      className={barLook}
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
          <DropdownMenuLabel className="text-caption text-muted-foreground">
            {t(props.templatesOnly ? 'slides.add.templates' : 'slides.add.menu')}
          </DropdownMenuLabel>
          {props.templatesOnly
            ? SLIDE_TEMPLATE_NAMES.map((name) => (
                <DropdownMenuItem
                  key={name}
                  data-testid={`slides-add-template-${name}`}
                  onSelect={() => {
                    added.current = true
                    actions.addTemplate(name)
                  }}
                >
                  {t(`slides.template.${name}`)}
                </DropdownMenuItem>
              ))
            : null}
          {(props.templatesOnly ? [] : LAYOUT_NAMES).map((name) => (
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
          {props.htmlEnabled && !props.templatesOnly ? (
            // HTML のスライド（TG-5）。いちばん後ろ。足した後の焦点は、ソースの欄へ（画面が入れる）。
            <DropdownMenuItem
              data-testid="slides-add-html"
              onSelect={() => {
                added.current = true
                actions.add('html')
              }}
            >
              {layoutName('html')}
            </DropdownMenuItem>
          ) : null}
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
      {props.templatesOnly ? null : (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <ToolButton
              tool="layout"
              label={
                layout === 'html'
                  ? t('slides.layout.htmlFixed')
                  : layout
                    ? t('slides.layout.menu', { name: layoutName(layout) })
                    : t('slides.layout')
              }
              showLabel={showLabels}
              // HTML のスライドは型を替えない（HTML ⇄ 型の切り替えは無い。v02 の 4.1）。
              enabled={hasSlide && layout !== 'html'}
              aria-haspopup="menu"
            >
              <LayoutTemplate aria-hidden="true" />
            </ToolButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-48 p-1.5">
            <DropdownMenuLabel className="text-caption text-muted-foreground">{t('slides.layout')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={layout === 'html' ? '' : (layout ?? '')}
              onValueChange={(v) => actions.setLayout(v as LayoutName)}
            >
              {LAYOUT_NAMES.map((name) => (
                <DropdownMenuRadioItem key={name} value={name}>
                  {layoutName(name)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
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
      {props.htmlAdd ? (
        <>
          <ToolSeparator />
          {props.htmlAdd}
        </>
      ) : null}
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
      {rich && editor ? (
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
      <ToolSeparator />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolButton
            tool="table"
            label={t('toolbar.table')}
            showLabel={showLabels}
            enabled={text}
            pressed={inTable}
            aria-haspopup="menu"
          >
            <Table aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-52 p-1.5"
          data-testid="slides-table-menu"
          onCloseAutoFocus={(event) => {
            if (!chose.current || !editor) return
            chose.current = false
            closeToEditor(event, editor)
          }}
        >
          <DropdownMenuLabel className="text-caption text-muted-foreground">
            {t('slides.table.limit', { cols: MAX_TABLE_COLS, rows: MAX_TABLE_ROWS })}
          </DropdownMenuLabel>
          <DropdownMenuItem
            disabled={!text || inTable || editor?.can({ type: 'insertTable', ...NEW_TABLE }) !== true}
            onSelect={() => runFromMenu({ type: 'insertTable', ...NEW_TABLE })}
          >
            {t('toolbar.table.insert')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {TABLE_OPS.map((type) => (
            <DropdownMenuItem
              key={type}
              disabled={!inTable || editor?.can({ type }) !== true}
              variant={type.startsWith('delete') ? 'destructive' : 'default'}
              onSelect={() => runFromMenu({ type })}
            >
              {t(`toolbar.table.${type}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ToolButton
        tool="chart"
        label={t('slides.chart.insert')}
        showLabel={showLabels}
        enabled={text && !inTable && editor?.can(insertChart()) === true}
        onRun={() => editor?.run(insertChart())}
      >
        <ChartColumn aria-hidden="true" />
      </ToolButton>
    </div>
  )
}
