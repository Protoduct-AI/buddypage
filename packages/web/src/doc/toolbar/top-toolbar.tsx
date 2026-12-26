// 道具の帯（上。本人の決定 2026-11-26。見本 U-C_04）。
// 並び: 元に戻す・やり直す ｜ 文字のスタイル（本文・見出し）｜ 太字・斜体・取り消し線・コード ｜ 箇条書き・番号つき・
// チェックリスト ｜ リンク・表 ｜ そのほか（引用、コードのかたまり、区切り線）。
// 画像（T2a-7）は、リンク・表の並び。上げられるとき（`onImage` がある）だけ出す。
// 囲み（TE-3）は、表の後ろ。種類（5種）・引用にする・囲みを外す。囲みの頭を押したときにも開く（`callout.open`）。
// 「画像の並び」（TE-3）は、そのほかのメニュー（画像をいくつか選んで、横並びで入れる）。
// 見本から外したもの（SPEC v04 4.2 の決まり5「まだ無いボタンは出さない」）: 下線（文書の決まりに無い）、「AI に頼む」（段4）。
import { CALLOUT_KINDS } from '@app/editor'
import type { DocEditor, EditorCommand, HeadingLevel } from '@app/editor/browser'
import {
  Bold,
  ChevronDown,
  Code,
  Ellipsis,
  ImagePlus,
  Images,
  Info,
  Italic,
  Lightbulb,
  List,
  ListChecks,
  ListOrdered,
  MessageSquareWarning,
  OctagonAlert,
  Redo2,
  Strikethrough,
  Table,
  TriangleAlert,
  Undo2,
} from 'lucide-react'
import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { LinkPopover } from './link-popover'
import { barLook, closeToEditor, ToolButton, ToolSeparator, toolLook } from './parts'
import type { Roving } from './roving'

/** 帯に出す見出しの段（文書は 1〜6 を持てる。帯から作るのは 1〜3）。 */
const STYLE_LEVELS: HeadingLevel[] = [1, 2, 3]

export interface ToolbarProps {
  editor: DocEditor
  roving: Roving
  barRef: React.RefObject<HTMLDivElement | null>
  hintId: string
  showLabels: boolean
  link: { open: boolean; byKey: boolean; onOpenChange(open: boolean): void }
  /** 画像を選ぶ窓を開く（T2a-7）。無ければ、画像のボタンを出さない。 */
  onImage?: () => void
  /** 画像の一覧（T2b-5）。 */
  onImages?: () => void
  /** 画像をいくつか選んで横並びで入れる（TE-3）。無ければ、メニューに出さない。 */
  onImageRow?: () => void
  /** 囲みのメニューの開け閉め（TE-3。囲みの頭を押すと開くため、外が持つ）。 */
  callout: { open: boolean; onOpenChange(open: boolean): void }
}

/** 囲みの種類の絵（飾り。名前と一緒に出す）。 */
const CALLOUT_ICONS = {
  note: Info,
  tip: Lightbulb,
  important: MessageSquareWarning,
  warning: TriangleAlert,
  caution: OctagonAlert,
} as const

/** 今の段落の種類（帯の「文字のスタイル」に出す名前と、選ばれている値）。 */
export function currentStyle(editor: DocEditor): { value: string; name: string } {
  for (const level of [1, 2, 3, 4, 5, 6] as HeadingLevel[]) {
    if (editor.isActive({ type: 'heading', level })) {
      return { value: `h${level}`, name: t('toolbar.style.heading', { level }) }
    }
  }
  return { value: 'p', name: t('toolbar.style.paragraph') }
}

export function TopToolbar({
  editor,
  roving,
  barRef,
  hintId,
  showLabels,
  link,
  onImage,
  onImages,
  onImageRow,
  callout,
}: ToolbarProps) {
  // メニューは、焦点を閉じ込めない形（modal でない）。閉じる動きの間に人が動いた焦点を、引き戻さないため。
  // メニューで操作を選んだら、閉じた後は本文へ（Radix の既定はメニューのボタンへ戻す。Esc でやめたときは既定のまま）。
  const chose = useRef(false)
  const runFromMenu = (command: EditorCommand) => {
    chose.current = true
    editor.run(command)
  }
  const closeFocus = (event: Event) => {
    if (!chose.current) return
    chose.current = false
    closeToEditor(event, editor)
  }
  const mark = (type: 'bold' | 'italic' | 'strike' | 'code') => ({
    pressed: editor.isActive({ type }),
    enabled: editor.can({ type }),
    onRun: () => editor.run({ type }),
  })
  const block = (type: 'bulletList' | 'orderedList' | 'taskList') => ({
    pressed: editor.isActive({ type }),
    enabled: editor.can({ type }),
    onRun: () => editor.run({ type }),
  })
  const style = currentStyle(editor)
  const inTable = editor.isActive({ type: 'table' })
  const calloutKind = editor.calloutKind()
  const tableOps = [
    'addRowBefore',
    'addRowAfter',
    'addColumnBefore',
    'addColumnAfter',
    'deleteRow',
    'deleteColumn',
    'deleteTable',
  ] as const

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t('toolbar.label')}
      aria-orientation="horizontal"
      aria-describedby={hintId}
      data-testid="doc-toolbar"
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      className={barLook}
    >
      <ToolButton
        tool="undo"
        label={t('toolbar.undo')}
        showLabel={showLabels}
        enabled={editor.can({ type: 'undo' })}
        onRun={() => editor.run({ type: 'undo' })}
        aria-keyshortcuts="Control+Z Meta+Z"
      >
        <Undo2 aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="redo"
        label={t('toolbar.redo')}
        showLabel={showLabels}
        enabled={editor.can({ type: 'redo' })}
        onRun={() => editor.run({ type: 'redo' })}
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
      >
        <Redo2 aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="quiet"
            data-tool="style"
            aria-label={t('toolbar.style', { current: style.name })}
            className={cn(toolLook, 'gap-1 px-3 text-(--color-text)')}
          >
            {style.name}
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44 p-1.5" onCloseAutoFocus={closeFocus}>
          <DropdownMenuRadioGroup
            value={style.value}
            onValueChange={(value) => {
              if (value === style.value) {
                chose.current = true
                return
              }
              if (value === 'p') runFromMenu({ type: 'paragraph' })
              else runFromMenu({ type: 'heading', level: Number(value.slice(1)) as HeadingLevel })
            }}
          >
            <DropdownMenuRadioItem value="p" disabled={style.value !== 'p' && !editor.can({ type: 'paragraph' })}>
              {t('toolbar.style.paragraph')}
            </DropdownMenuRadioItem>
            {STYLE_LEVELS.map((level) => (
              <DropdownMenuRadioItem key={level} value={`h${level}`} disabled={!editor.can({ type: 'heading', level })}>
                {t('toolbar.style.heading', { level })}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ToolSeparator />
      <ToolButton
        tool="bold"
        label={t('toolbar.bold')}
        showLabel={showLabels}
        aria-keyshortcuts="Control+B Meta+B"
        {...mark('bold')}
      >
        <Bold aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="italic"
        label={t('toolbar.italic')}
        showLabel={showLabels}
        aria-keyshortcuts="Control+I Meta+I"
        {...mark('italic')}
      >
        <Italic aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="strike"
        label={t('toolbar.strike')}
        showLabel={showLabels}
        aria-keyshortcuts="Control+Shift+S Meta+Shift+S"
        {...mark('strike')}
      >
        <Strikethrough aria-hidden="true" />
      </ToolButton>
      <ToolButton
        tool="code"
        label={t('toolbar.code')}
        showLabel={showLabels}
        aria-keyshortcuts="Control+E Meta+E"
        {...mark('code')}
      >
        <Code aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <ToolButton tool="bulletList" label={t('toolbar.bulletList')} showLabel={showLabels} {...block('bulletList')}>
        <List aria-hidden="true" />
      </ToolButton>
      <ToolButton tool="orderedList" label={t('toolbar.orderedList')} showLabel={showLabels} {...block('orderedList')}>
        <ListOrdered aria-hidden="true" />
      </ToolButton>
      <ToolButton tool="taskList" label={t('toolbar.taskList')} showLabel={showLabels} {...block('taskList')}>
        <ListChecks aria-hidden="true" />
      </ToolButton>
      <ToolSeparator />
      <LinkPopover editor={editor} tool="link" showLabel={showLabels} {...link} />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolButton
            tool="table"
            label={t('toolbar.table')}
            showLabel={showLabels}
            pressed={inTable}
            aria-haspopup="menu"
          >
            <Table aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-52 p-1.5" onCloseAutoFocus={closeFocus}>
          <DropdownMenuItem
            // 表の中には表を入れない（セルの中身は段落だけ。Tiptap の can はここで true を返すため、自分で止める）。
            disabled={inTable || !editor.can({ type: 'insertTable', rows: 3, cols: 3 })}
            onSelect={() => runFromMenu({ type: 'insertTable', rows: 3, cols: 3 })}
          >
            {t('toolbar.table.insert')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {tableOps.map((type) => (
            <DropdownMenuItem
              key={type}
              disabled={!inTable || !editor.can({ type })}
              variant={type.startsWith('delete') ? 'destructive' : 'default'}
              onSelect={() => runFromMenu({ type })}
            >
              {t(`toolbar.table.${type}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu modal={false} open={callout.open} onOpenChange={callout.onOpenChange}>
        <DropdownMenuTrigger asChild>
          <ToolButton
            tool="callout"
            label={t('toolbar.callout')}
            showLabel={showLabels}
            pressed={calloutKind !== null}
            aria-haspopup="menu"
          >
            <Info aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-52 p-1.5"
          data-testid="callout-menu"
          onCloseAutoFocus={closeFocus}
        >
          <DropdownMenuRadioGroup
            value={calloutKind ?? ''}
            onValueChange={(kind) => {
              if (kind === calloutKind) {
                chose.current = true
                return
              }
              runFromMenu({ type: 'setCallout', kind })
            }}
          >
            {CALLOUT_KINDS.map((kind) => {
              const Icon = CALLOUT_ICONS[kind]
              return (
                <DropdownMenuRadioItem
                  key={kind}
                  value={kind}
                  disabled={kind !== calloutKind && !editor.can({ type: 'setCallout', kind })}
                  className="gap-2"
                >
                  <Icon aria-hidden="true" className="doc-callout-menu-icon" data-callout={kind} />
                  {t(`doc.callout.${kind}`)}
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!editor.can({ type: 'calloutToQuote' })}
            onSelect={() => runFromMenu({ type: 'calloutToQuote' })}
          >
            {t('toolbar.callout.toQuote')}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!editor.can({ type: 'unsetCallout' })}
            onSelect={() => runFromMenu({ type: 'unsetCallout' })}
          >
            {t('toolbar.callout.remove')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {onImage ? (
        <ToolButton
          tool="image"
          label={t('toolbar.image')}
          showLabel={showLabels}
          // 画像を入れられる所か（ID の形だけを見る。実際の ID は、上げた後に決まる）。
          enabled={editor.can({ type: 'insertImage', attachment: '0'.repeat(32) })}
          onRun={onImage}
        >
          <ImagePlus aria-hidden="true" />
        </ToolButton>
      ) : null}
      {onImages ? (
        <ToolButton
          tool="images"
          label={t('doc.images.open')}
          showLabel={showLabels}
          aria-haspopup="dialog"
          onRun={onImages}
        >
          <Images aria-hidden="true" />
        </ToolButton>
      ) : null}
      <ToolSeparator />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolButton tool="more" label={t('toolbar.more')} showLabel={showLabels} aria-haspopup="menu">
            <Ellipsis aria-hidden="true" />
          </ToolButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-52 p-1.5" onCloseAutoFocus={closeFocus}>
          <DropdownMenuCheckboxItem
            checked={editor.isActive({ type: 'blockquote' })}
            disabled={!editor.can({ type: 'blockquote' })}
            onSelect={() => runFromMenu({ type: 'blockquote' })}
          >
            {t('toolbar.blockquote')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={editor.isActive({ type: 'codeBlock' })}
            disabled={!editor.can({ type: 'codeBlock' })}
            onSelect={() => runFromMenu({ type: 'codeBlock' })}
          >
            {t('toolbar.codeBlock')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem
            disabled={!editor.can({ type: 'horizontalRule' })}
            onSelect={() => runFromMenu({ type: 'horizontalRule' })}
          >
            {t('toolbar.horizontalRule')}
          </DropdownMenuItem>
          {onImageRow ? (
            <DropdownMenuItem
              // 表のセルには並びを置けない（縦に積むだけになる）ので、押せなくする。
              disabled={inTable || !editor.can({ type: 'insertImage', attachment: '0'.repeat(32) })}
              onSelect={() => {
                // 画像を選ぶ窓は、メニューが閉じてから開く（焦点の取り合いをしない）。
                chose.current = true
                setTimeout(onImageRow, 0)
              }}
            >
              {t('toolbar.imageRow')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
