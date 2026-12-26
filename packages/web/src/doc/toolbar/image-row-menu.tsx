// 選んだ画像の「並び」のメニュー（TE-3。SPEC_doc_rich_v01 4.3）。画像を選ぶと出る浮く帯から開く。
// - 並びの外の画像: 「次の画像と並べる」（すぐ後ろが画像か並びのときだけ押せる）。
// - 並びの中の画像: 「画像を足す」（選んだ画像の後ろに入る）、「前へ」「後ろへ」（引きずらなくても並べ替えられる。
//   WCAG 2.2 の 2.5.7）、列の数（自動・2〜6）、「並びをほどく」。
// どれもキーボードだけで届く（Radix のメニュー。上下の矢印・Enter・Esc）。操作は `@app/editor` の操作だけを通す。
import { GALLERY_MAX_COLUMNS, GALLERY_MIN_COLUMNS } from '@app/editor'
import type { DocEditor, EditorCommand } from '@app/editor/browser'
import { ChevronDown } from 'lucide-react'
import { useRef } from 'react'
import { Button } from '@/components/ui/button'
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
import { cn } from '@/lib/utils'
import { closeToEditor, toolLook } from './parts'

interface Props {
  editor: DocEditor
  open: boolean
  onOpenChange(open: boolean): void
  /** 画像を選ぶ窓を開く（上げられるときだけ。無ければ「画像を足す」を出さない）。 */
  onImage?: () => void
}

const COLUMN_CHOICES = Array.from(
  { length: GALLERY_MAX_COLUMNS - GALLERY_MIN_COLUMNS + 1 },
  (_, i) => GALLERY_MIN_COLUMNS + i,
)

export function ImageRowMenu({ editor, open, onOpenChange, onImage }: Props) {
  const chose = useRef(false)
  const run = (command: EditorCommand) => {
    chose.current = true
    editor.run(command)
  }
  const image = editor.selectedImage()
  const row = image?.gallery ?? null
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="quiet"
          data-tool="image-row"
          aria-haspopup="menu"
          className={cn(toolLook, 'gap-1 px-3')}
        >
          <span>{t('doc.image.row')}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-52 p-1.5"
        data-testid="image-row-menu"
        onCloseAutoFocus={(event) => {
          // 操作を選んだ → 本文へ（画像を選んだまま。続けて並べ替えられる）。Esc でやめた → ボタンへ（Radix の既定）。
          if (!chose.current) return
          chose.current = false
          closeToEditor(event, editor)
        }}
      >
        {row ? (
          <>
            <DropdownMenuLabel className="text-small text-(--color-text-sub)">
              {t('doc.image.row.position', { index: row.index + 1, count: row.count })}
            </DropdownMenuLabel>
            {onImage ? (
              <DropdownMenuItem
                onSelect={() => {
                  // 画像を選ぶ窓は、メニューが閉じてから開く（焦点の取り合いをしない）。
                  chose.current = true
                  setTimeout(onImage, 0)
                }}
              >
                {t('doc.image.row.add')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              disabled={!editor.can({ type: 'moveInGallery', dir: -1 })}
              onSelect={() => run({ type: 'moveInGallery', dir: -1 })}
            >
              {t('doc.image.row.earlier')}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!editor.can({ type: 'moveInGallery', dir: 1 })}
              onSelect={() => run({ type: 'moveInGallery', dir: 1 })}
            >
              {t('doc.image.row.later')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-small text-(--color-text-sub)">
              {t('doc.image.row.columns')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={row.columns === null ? 'auto' : String(row.columns)}
              onValueChange={(value) => run({ type: 'galleryColumns', columns: value === 'auto' ? null : Number(value) })}
            >
              <DropdownMenuRadioItem value="auto">{t('doc.image.row.columns.auto')}</DropdownMenuRadioItem>
              {COLUMN_CHOICES.map((n) => (
                <DropdownMenuRadioItem key={n} value={String(n)}>
                  {t('doc.image.row.columns.n', { count: n })}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => run({ type: 'unwrapGallery' })}>
              {t('doc.image.row.unwrap')}
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem
            disabled={!editor.can({ type: 'joinGallery' })}
            onSelect={() => run({ type: 'joinGallery' })}
          >
            {t('doc.image.row.join')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
