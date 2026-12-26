// 選んだ画像のキャプションを書く小さな窓（TE-3。SPEC_doc_rich_v01 4.2）。画像を選ぶと出る浮く帯から開く。
// キャプションは画像の下に出る1行の素の文字（`MAX_CAPTION` 字まで。空白はまとめる。空にすると外す）。文字は文字のまま
// 入れる（HTML にしない）。代替の文字（読み上げ用）とは別。キャプションだけで代替の文字が空なら、代替の文字も勧める（止めない）。
// 直すのは `@app/editor` の setImageCaption（選んでいる画像だけ）。
import { MAX_CAPTION } from '@app/editor'
import type { DocEditor } from '@app/editor/browser'
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { closeToEditor, toolLook } from './parts'

interface Props {
  editor: DocEditor
  open: boolean
  onOpenChange(open: boolean): void
}

export function ImageCaptionPopover({ editor, open, onOpenChange }: Props) {
  const toEditor = useRef(false)
  const [session, setSession] = useState(0)
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setSession((n) => n + 1)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) toEditor.current = false
        onOpenChange(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="quiet"
          data-tool="image-caption"
          aria-haspopup="dialog"
          className={cn(toolLook, 'gap-1.5 px-3')}
        >
          <span>{t('doc.image.caption')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80"
        aria-label={t('doc.image.caption.title')}
        data-testid="image-caption-popover"
        onCloseAutoFocus={(event) => {
          // 保存した → 本文へ（画像を選んだまま）。やめた → ボタンへ（Radix の既定）。
          if (!toEditor.current) return
          toEditor.current = false
          closeToEditor(event, editor)
        }}
      >
        <CaptionForm
          key={session}
          editor={editor}
          onDone={() => {
            toEditor.current = true
            onOpenChange(false)
          }}
          onCancel={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  )
}

function CaptionForm({ editor, onDone, onCancel }: { editor: DocEditor; onDone(): void; onCancel(): void }) {
  const ids = { input: useId(), hint: useId(), alt: useId(), error: useId() }
  const [value, setValue] = useState(() => editor.selectedImage()?.caption ?? '')
  // 開いた時に選んでいた画像。保存の時に別の画像を選んでいたら、直さない（選び直した画像を書き換えない）。
  const [block] = useState(() => editor.selectedImage()?.block ?? null)
  const [error, setError] = useState<string | null>(null)
  const noAlt = !editor.selectedImage()?.alt
  const showAltHint = noAlt && value.trim() !== ''
  const submit = (event: FormEvent) => {
    event.preventDefault()
    // 窓を開いている間に、ほかの所を選んだ（画像の選びが外れた）ときは、別の所を直さない。
    const now = editor.selectedImage()
    // ID の無い画像（まれ）は、開いた時と同じ画像かを確かめられないので断る。
    if (!now || block === null || (now.block ?? null) !== block || !editor.run({ type: 'setImageCaption', caption: value })) {
      setError(t('doc.image.caption.failed'))
      return
    }
    onDone()
  }
  const described = [ids.hint, showAltHint ? ids.alt : null, error ? ids.error : null].filter(Boolean).join(' ')
  return (
    <form className="grid gap-3" onSubmit={submit}>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.input}>{t('doc.image.caption.title')}</Label>
        <Input
          id={ids.input}
          value={value}
          autoFocus
          maxLength={MAX_CAPTION}
          aria-describedby={described}
          aria-invalid={error ? true : undefined}
          data-testid="image-caption-input"
          onChange={(e) => {
            setValue(e.currentTarget.value)
            setError(null)
          }}
        />
        <p id={ids.hint} className="text-small text-(--color-text-sub)">
          {t('doc.image.caption.hint', { max: MAX_CAPTION })}
        </p>
        {showAltHint ? (
          <p id={ids.alt} className="text-small text-(--color-text-sub)" data-testid="image-caption-alt-hint">
            {t('doc.image.caption.altHint')}
          </p>
        ) : null}
        {error ? (
          <p id={ids.error} role="alert" className="text-small text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="quiet" onClick={onCancel}>
          {t('doc.image.alt.cancel')}
        </Button>
        <Button type="submit">{t('doc.image.alt.save')}</Button>
      </div>
    </form>
  )
}
