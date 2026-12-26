// リンクを付ける・直す・外す小さな窓（道具の帯と浮く帯の両方から開く）。
// リンク先は `@app/editor` の決まり（http・https・mailto・#…）だけ。決まりに合わない値は、付けずに理由を出す。
// 文字を選んでいない（カーソルだけ）でリンクの中でもないときは、表示する文字も聞いて、リンクつきの文字を入れる。
import type { DocEditor } from '@app/editor/browser'
import { Link } from 'lucide-react'
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { t } from '@/i18n'
import { readLinkInput } from './link'
import { closeToEditor, ToolButton } from './parts'

/**
 * 今の選んだ所にリンクを付けられるか（コードのかたまりの中などは付けられない。エディターが断る所では、帯のボタンも
 * 押せない札にする）。リンクの中なら、直す・外すために開ける。
 */
export function canLink(editor: DocEditor): boolean {
  if (editor.linkHref() !== null) return true
  const href = 'https://example.com/'
  return editor.hasSelection()
    ? editor.can({ type: 'setLink', href })
    : editor.can({ type: 'insertLink', text: 'x', href })
}

interface Props {
  editor: DocEditor
  tool: string
  open: boolean
  /** キー（Mod+K）で開いたか。閉じたら本文へ焦点を戻す（ボタンから開いたときは、やめるとボタンへ戻る）。 */
  byKey: boolean
  onOpenChange(open: boolean): void
  label?: string
  showLabel?: boolean
}

export function LinkPopover({ editor, tool, open, byKey, onOpenChange, label, showLabel }: Props) {
  const toEditor = useRef(false)
  // 開くたびに中身を作り直す（閉じる動きの間にもう一度開くと、Radix は中身を作り直さず、焦点も入れないため）。
  // 前の描画の open と比べて、開いた描画で番号を進める（React の「props から state を作り直す」形）。
  const [session, setSession] = useState(0)
  const [prevOpen, setPrevOpen] = useState(open)
  // キーで開いたかは、開いた時の値を覚えておく。閉じると親は byKey を false に戻すが、窓は閉じる動きの間も描き直され、
  // Radix はその後の props で onCloseAutoFocus を呼ぶ。開いた時の値で決めないと、⌘K で開いて Esc でやめたときに、
  // 閉じる動きが間に合った回だけ焦点が本文でなく帯のボタンへ行っていた（T2a-12 で揺れるテストの原因）。
  const [openedByKey, setOpenedByKey] = useState(open && byKey)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setSession((n) => n + 1)
      setOpenedByKey(byKey)
    }
  }
  const name = label ?? t('toolbar.link')
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) toEditor.current = false
        onOpenChange(next)
      }}
    >
      <PopoverTrigger asChild>
        <ToolButton
          tool={tool}
          label={name}
          showLabel={showLabel}
          pressed={editor.isActive({ type: 'link' })}
          enabled={canLink(editor)}
          aria-haspopup="dialog"
          aria-keyshortcuts="Control+K Meta+K"
        >
          <Link aria-hidden="true" />
        </ToolButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80"
        aria-label={t('toolbar.link.title')}
        data-testid="link-popover"
        onCloseAutoFocus={(event) => {
          // 付けた・外した・キーで開いた → 本文へ。ボタンから開いてやめた → ボタンへ（Radix の既定）。
          if (!toEditor.current && !openedByKey) return
          toEditor.current = false
          closeToEditor(event, editor)
        }}
      >
        <LinkForm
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

/** 窓の中身。開くたびに作り直す（今の選んだ所から読み直す）。スマホでリンクを押したときの吹き出し（link-tap.tsx）も使う。 */
export function LinkForm({ editor, onDone, onCancel }: { editor: DocEditor; onDone(): void; onCancel(): void }) {
  const ids = { url: useId(), text: useId(), error: useId(), rule: useId() }
  const [inLink] = useState(() => editor.linkHref() !== null)
  const [needsText] = useState(() => editor.linkHref() === null && !editor.hasSelection())
  const [url, setUrl] = useState(() => editor.linkHref() ?? '')
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const read = readLinkInput(url)
    if (!read.ok) {
      setError(read.reason === 'empty' ? t('toolbar.link.rule') : t('toolbar.link.bad'))
      return
    }
    if (needsText && text.trim() === '') {
      setError(t('toolbar.link.noText'))
      return
    }
    const ok = needsText
      ? editor.run({ type: 'insertLink', text: text.trim(), href: read.href })
      : editor.run({ type: 'setLink', href: read.href })
    if (!ok) {
      // リンク先は上で決まりに合うと分かっている（エディターも同じ決まり）。断られたのは場所のせい: 窓を開いた後に、
      // 選んだ所がリンクを付けられない所（コードのかたまりの中など）へ動いた。入れた値は残す。
      setError(t('toolbar.link.notHere'))
      return
    }
    onDone()
  }

  const remove = () => {
    editor.run({ type: 'unsetLink' })
    onDone()
  }

  return (
    <form className="grid gap-3" onSubmit={submit} noValidate>
      {needsText ? (
        <div className="grid gap-1.5">
          <Label htmlFor={ids.text}>{t('toolbar.link.text')}</Label>
          <Input
            id={ids.text}
            // 窓を開いた人が最初に打つ欄（開くたびに焦点を入れる）
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setError(null)
            }}
            autoComplete="off"
          />
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={ids.url}>{t('toolbar.link.url')}</Label>
        <Input
          id={ids.url}
          // 窓を開いた人が最初に打つ欄（開くたびに焦点を入れる）
          autoFocus={!needsText}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setError(null)
          }}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? ids.error : ids.rule}
        />
        {error ? (
          <p id={ids.error} role="alert" className="text-small text-destructive">
            {error}
          </p>
        ) : (
          <p id={ids.rule} className="text-caption text-(--color-text-sub)">
            {t('toolbar.link.rule')}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {inLink ? (
          <Button type="button" variant="ghost" className="me-auto" onClick={remove}>
            {t('toolbar.link.remove')}
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('toolbar.link.cancel')}
        </Button>
        <Button type="submit">{inLink ? t('toolbar.link.save') : t('toolbar.link.apply')}</Button>
      </div>
    </form>
  )
}
