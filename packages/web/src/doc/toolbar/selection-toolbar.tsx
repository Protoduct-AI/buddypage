// 文字を選ぶと出る浮く帯（見本 U-C_19）。並び: コメント ｜ 太字・斜体・取り消し線・コード ｜ リンク。
// 画像を選んでいるときは「代替の文字」だけ（T2b-5）。
// コメント（T2a-8）は、コメントを書ける人だけ。打てない人（コメントの役割、閲覧するを選んだ人）は、コメントだけの帯。
// 「AI に頼む」は段4まで出さない（SPEC v04 4.2 の決まり5）。
// 置き場所は選んだ範囲の上（上が狭ければ下）。位置は描いた後に測って、要素に直に置く（描き直しを繰り返さない）。
import type { DocEditor, SelectionBox } from '@app/editor/browser'
import { Bold, Code, Italic, MessageSquarePlus, Strikethrough } from 'lucide-react'
import { useLayoutEffect } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { ImageAltPopover } from './image-alt-popover'
import { ImageCaptionPopover } from './image-caption-popover'
import { ImageRowMenu } from './image-row-menu'
import { LinkPopover } from './link-popover'
import { ToolButton, ToolSeparator, toolLook } from './parts'
import type { Roving } from './roving'

const GAP = 8

/** 帯を置く位置（ビューポートの座標）。上に入らなければ下。左右は画面の中に収める。 */
export function placeBubble(
  box: SelectionBox,
  size: { width: number; height: number },
  view: { width: number; height: number; top: number },
): { top: number; left: number } {
  const above = box.top - size.height - GAP
  const top = above >= view.top + GAP ? above : box.bottom + GAP
  const left = Math.min(Math.max(GAP, box.left), Math.max(GAP, view.width - size.width - GAP))
  return { top: Math.round(top), left: Math.round(left) }
}

interface Props {
  editor: DocEditor
  roving: Roving
  barRef: React.RefObject<HTMLDivElement | null>
  /** この線より上には置かない（上の帯の下の端。ビューポートの座標）。 */
  topLimit(): number
  showLabels: boolean
  link: { open: boolean; byKey: boolean; onOpenChange(open: boolean): void }
  tick: number
  /** 書式とリンクのボタンを出すか（打てる人だけ）。 */
  formatting?: boolean
  /** 選んだ文字にコメントを書き始める（無ければ、コメントのボタンを出さない）。 */
  onComment?: () => void
  /** 画像を選んでいるときの、代替の文字の窓（T2b-5）。 */
  alt: { open: boolean; onOpenChange(open: boolean): void }
  /** 画像を選んでいるときの、キャプションの窓と並びのメニュー（TE-3）。 */
  caption: { open: boolean; onOpenChange(open: boolean): void }
  row: { open: boolean; onOpenChange(open: boolean): void }
  /** 画像を選ぶ窓（並びの「画像を足す」。上げられるときだけ）。 */
  onImage?: () => void
}

export function SelectionToolbar({
  editor,
  roving,
  barRef,
  topLimit,
  showLabels,
  link,
  tick,
  formatting = true,
  onComment,
  alt,
  caption,
  row,
  onImage,
}: Props) {
  // 画像を1つ選んでいる（T2b-5）: 書式とリンクの代わりに、代替の文字を出す（画像には書式を付けられない）。
  const image = editor.selectedImage() !== null
  // 選んだ範囲・中身・画面の大きさ・巻き取りが変わるたびに、置き直す。
  // biome-ignore lint/correctness/useExhaustiveDependencies: tick はエディターが変わった合図（置き直すため）
  useLayoutEffect(() => {
    const el = barRef.current
    if (!el) return
    const place = () => {
      const box = editor.selectionBox()
      if (!box) return
      const { top, left } = placeBubble(
        box,
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight, top: topLimit() },
      )
      el.style.top = `${top}px`
      el.style.left = `${left}px`
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [editor, barRef, topLimit, tick])

  const mark = (type: 'bold' | 'italic' | 'strike' | 'code') => ({
    pressed: editor.isActive({ type }),
    enabled: editor.can({ type }),
    onRun: () => editor.run({ type }),
  })

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={t('toolbar.selection.label')}
      aria-orientation="horizontal"
      data-testid="doc-selection-toolbar"
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      // マウスで押しても本文の焦点と選んだ範囲を保つ（押すと消える帯にしない）。
      onMouseDown={(event) => event.preventDefault()}
      className="fixed z-40 flex items-center gap-0.5 rounded-(--radius-bar) border border-(--color-line-float) bg-(--color-bg-paper) p-1 shadow-(--shadow-float)"
    >
      {onComment ? (
        <Button
          type="button"
          variant="quiet"
          data-tool="comment"
          title={t('toolbar.comment.hint')}
          aria-keyshortcuts="Control+Alt+M Meta+Alt+M"
          className={cn(toolLook, 'gap-1.5 px-3')}
          onClick={onComment}
        >
          <MessageSquarePlus aria-hidden="true" />
          <span>{t('toolbar.comment')}</span>
        </Button>
      ) : null}
      {onComment && formatting && !image ? <ToolSeparator /> : null}
      {formatting && image ? (
        <>
          <ImageAltPopover editor={editor} {...alt} />
          <ImageCaptionPopover editor={editor} {...caption} />
          <ImageRowMenu editor={editor} {...row} onImage={onImage} />
        </>
      ) : null}
      {formatting && !image ? (
        <>
          <ToolButton tool="bold" label={t('toolbar.bold')} showLabel={showLabels} {...mark('bold')}>
            <Bold aria-hidden="true" />
          </ToolButton>
          <ToolButton tool="italic" label={t('toolbar.italic')} showLabel={showLabels} {...mark('italic')}>
            <Italic aria-hidden="true" />
          </ToolButton>
          <ToolButton tool="strike" label={t('toolbar.strike')} showLabel={showLabels} {...mark('strike')}>
            <Strikethrough aria-hidden="true" />
          </ToolButton>
          <ToolButton tool="code" label={t('toolbar.code')} showLabel={showLabels} {...mark('code')}>
            <Code aria-hidden="true" />
          </ToolButton>
          <ToolSeparator />
          <LinkPopover editor={editor} tool="link" showLabel={showLabels} {...link} />
        </>
      ) : null}
    </div>
  )
}
