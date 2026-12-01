// 選んだ画像の代替の文字を直す小さな窓（T2b-5）。画像を選ぶと出る浮く帯から開く。
// 代替の文字は、<img alt> として読み上げに出る（@app/editor の画像の描き方）。`MAX_ALT` 字まで。空なら外す（飾りの画像）。
// 文字は文字のまま入れる（HTML にしない）。直すのは `@app/editor` の setImageAlt（選んでいる画像だけ）。
import { MAX_ALT } from '@app/editor'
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

export function ImageAltPopover({ editor, open, onOpenChange }: Props) {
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
          data-tool="image-alt"
          aria-haspopup="dialog"
          className={cn(toolLook, 'gap-1.5 px-3')}
        >
          <span>{t('doc.image.alt')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80"
        aria-label={t('doc.image.alt.title')}
        data-testid="image-alt-popover"
        onCloseAutoFocus={(event) => {
          // 保存した → 本文へ（画像を選んだまま）。やめた → ボタンへ（Radix の既定）。
          if (!toEditor.current) return
          toEditor.current = false
          closeToEditor(event, editor)
        }}
      >
        <AltForm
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

function AltForm({ editor, onDone, onCancel }: { editor: DocEditor; onDone(): void; onCancel(): void }) {
  const ids = { input: useId(), hint: useId(), error: useId() }
  const [value, setValue] = useState(() => editor.selectedImage()?.alt ?? '')
  const [error, setError] = useState<string | null>(null)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    // 窓を開いている間に、ほかの所を選んだ（画像の選びが外れた）ときは、別の所を直さない。
    if (!editor.selectedImage() || !editor.run({ type: 'setImageAlt', alt: value })) {
      setError(t('doc.image.alt.failed'))
      return
    }
    onDone()
  }
  return (
    <form className="grid gap-3" onSubmit={submit}>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.input}>{t('doc.image.alt.title')}</Label>
        <Input
          id={ids.input}
          value={value}
          autoFocus
          maxLength={MAX_ALT}
          aria-describedby={error ? `${ids.hint} ${ids.error}` : ids.hint}
          aria-invalid={error ? true : undefined}
          data-testid="image-alt-input"
          onChange={(e) => {
            setValue(e.currentTarget.value)
            setError(null)
          }}
        />
        <p id={ids.hint} className="text-small text-(--color-text-sub)">
          {t('doc.image.alt.hint', { max: MAX_ALT })}
        </p>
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
