// 帯の部品: 道具のボタン（絵だけ。名前は必ず。SPEC v04 4.2 の決まり2）、区切り、エディターの様子を読み直す合図。
import type { DocEditor } from '@app/editor/browser'
import type * as React from 'react'
import { useEffect, useState } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { cn } from '@/lib/utils'

/** エディターの中身・選んだ所・焦点が変わるたびに、帯を描き直す（押された・押せないの表示のため）。 */
export function useEditorTick(editor: DocEditor | null): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!editor) return
    const bump = () => setTick((n) => n + 1)
    const offs = (['change', 'selection', 'focus', 'blur'] as const).map((e) => editor.on(e, bump))
    return () => {
      for (const off of offs) off()
    }
  }, [editor])
  return tick
}

/** 押された道具（見本 C: 黒地に白）と、押せない道具（焦点は止まる。読み上げは「使用不可」）。 */
export const toolLook =
  'aria-pressed:bg-(--color-on) aria-pressed:text-(--color-on-text) aria-pressed:hover:bg-(--color-on) aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent'

type ToolButtonProps = Omit<React.ComponentProps<typeof IconButton>, 'label'> & {
  /** 帯の中で重ならない名前（キーボードの動きとテストが使う）。 */
  tool: string
  label: string
  /** 押されている（書式が入っている）か。トグルでない道具は undefined。 */
  pressed?: boolean
  /** 今その操作ができるか。できないときも焦点は止まる（aria-disabled）。 */
  enabled?: boolean
  onRun?(): void
}

export function ToolButton({
  tool,
  label,
  pressed,
  enabled = true,
  onRun,
  onClick,
  className,
  ...rest
}: ToolButtonProps) {
  return (
    <IconButton
      type="button"
      data-tool={tool}
      label={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      aria-disabled={enabled ? undefined : true}
      className={cn(toolLook, className)}
      {...rest}
      // 押せない道具は、メニューや窓の開閉（Radix が asChild で渡す onClick）も止める。
      onClick={(event) => {
        if (!enabled) {
          event.preventDefault()
          return
        }
        onClick?.(event)
        onRun?.()
      }}
    />
  )
}

export function ToolSeparator() {
  return <span aria-hidden="true" className="mx-1.5 h-5 w-px flex-none bg-(--color-bg-pressed)" />
}

/**
 * メニュー・窓が閉じた後の焦点（Radix の onCloseAutoFocus）。既定の戻し先（開いたボタン）を止め、焦点の行き先が
 * 無い（body に落ちた・閉じる中身の中に残った）ときだけ本文へ戻す。閉じる動きの間に、人がもう別の所（Alt+F10 で
 * 帯へ、など）へ動いていたら、そのままにする。
 */
export function closeToEditor(event: Event, editor: DocEditor) {
  event.preventDefault()
  const active = document.activeElement
  const from = event.currentTarget instanceof Node ? event.currentTarget : null
  if (!active || active === document.body || from?.contains(active)) editor.focus()
}
