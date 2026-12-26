// HTML のスライドのソースの欄（TG-5。v02 の 4.2）。素の文字の欄（textarea）を、部屋の Y.Text（根 `html:<ID>`）につなぐ。
// 作りはページのソースの欄（page/source-editor.tsx）と同じ（計算は doc/text-binding.ts）。違うのは次の所だけ。
//
// - 上限は 1 枚のソース（MAX_HTML_BYTES）。越える入力は送る前に止めて理由を出す。
// - 相手のカーソルは出さない（スライドの欄の在りかの知らせに合わせない。今は在りかを送らない）。
// - 日本語入力の守り（部屋からの更新をためる受け口）は、この欄に焦点がある間だけ持つ（ほかの欄と取り合わない）。
// - 読むだけの人: 欄は readOnly。
import { MAX_HTML_BYTES, slideHtmlText } from '@app/slides'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import type { IncomingGate } from '@/lib/room-provider'
import { cn } from '@/lib/utils'
import { diffText, formatBytes, transformIndex, utf8Bytes } from '@/doc/text-binding'

/** 自分が打った変更の印。 */
export const HTML_LOCAL = Symbol('slide-html-typing')

const IME_HOLD_MAX_MS = 5000

export interface HtmlSourceGate {
  setGate(gate: IncomingGate | null): void
  release(): void
}

export function overHtmlLimit(next: string): boolean {
  return next.length * 3 > MAX_HTML_BYTES && utf8Bytes(next) > MAX_HTML_BYTES
}

export interface HtmlSourceProps {
  doc: Y.Doc
  slideId: string
  number: number
  canType: boolean
  gate: HtmlSourceGate | null
  /** 打ったとき（ロックの見張りなど）。 */
  onTyped?(): void
  /** Esc の後の Esc（欄から並びへ戻る）。 */
  onEscape?(): void
  textareaRef?: React.Ref<HTMLTextAreaElement>
  className?: string
}

export function HtmlSource({
  doc,
  slideId,
  number,
  canType,
  gate,
  onTyped,
  onEscape,
  textareaRef,
  className,
}: HtmlSourceProps) {
  const ytext = useMemo(() => slideHtmlText(doc, slideId), [doc, slideId])
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const [tooBig, setTooBig] = useState(false)
  const hintId = useId()
  const composing = useRef(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const holdingGate = useRef(false)

  const setRefs = useCallback(
    (el: HTMLTextAreaElement | null) => {
      ref.current = el
      if (typeof textareaRef === 'function') textareaRef(el)
      else if (textareaRef) (textareaRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = el
    },
    [textareaRef],
  )

  // 相手の変更を textarea に写す（自分のカーソルは、相手の変更に合わせてずらす）。
  useLayoutEffect(() => {
    const el = ref.current
    const initial = ytext.toString()
    if (el && el.value !== initial) el.value = initial
    const onChange = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === HTML_LOCAL) return
      const node = ref.current
      const next = ytext.toString()
      if (!node || node.value === next) return
      const focused = document.activeElement === node
      const start = node.selectionStart
      const end = node.selectionEnd
      const direction = node.selectionDirection
      node.value = next
      if (focused) {
        const delta = event.delta as { retain?: number; insert?: unknown; delete?: number }[]
        node.setSelectionRange(transformIndex(start, delta), transformIndex(end, delta), direction)
      }
    }
    ytext.observe(onChange)
    return () => ytext.unobserve(onChange)
  }, [ytext])

  const releaseHeld = useCallback(() => {
    composing.current = false
    if (holdTimer.current !== null) clearTimeout(holdTimer.current)
    holdTimer.current = null
    gate?.release()
  }, [gate])

  const takeGate = useCallback(() => {
    if (!gate || holdingGate.current) return
    holdingGate.current = true
    gate.setGate({
      holding: () => composing.current,
      held: () => {
        if (holdTimer.current === null) holdTimer.current = setTimeout(releaseHeld, IME_HOLD_MAX_MS)
      },
    })
  }, [gate, releaseHeld])

  const dropGate = useCallback(() => {
    releaseHeld()
    if (!gate || !holdingGate.current) return
    holdingGate.current = false
    gate.setGate(null)
  }, [gate, releaseHeld])

  useEffect(() => dropGate, [dropGate])

  const onInput = () => {
    const el = ref.current
    if (!el) return
    const prev = ytext.toString()
    if (!canType) {
      el.value = prev
      return
    }
    const next = el.value
    const change = diffText(prev, next, el.selectionEnd)
    if (!change) return
    if (overHtmlLimit(next)) {
      el.value = prev
      el.setSelectionRange(change.index, change.index)
      setTooBig(true)
      return
    }
    setTooBig(false)
    doc.transact(() => {
      if (change.remove > 0) ytext.delete(change.index, change.remove)
      if (change.insert) ytext.insert(change.index, change.insert)
    }, HTML_LOCAL)
    onTyped?.()
  }

  // Tab は字下げ（2つの空白）。Esc の後の Tab は、ふつうに次へ動く。Esc を2回で並びへ戻る。
  const escaped = useRef(false)
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      if (escaped.current) {
        escaped.current = false
        event.preventDefault()
        onEscape?.()
        return
      }
      escaped.current = true
      return
    }
    if (event.key !== 'Tab' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) {
      escaped.current = false
      return
    }
    if (escaped.current || !canType || event.nativeEvent.isComposing) {
      escaped.current = false
      return
    }
    event.preventDefault()
    const el = event.currentTarget
    el.setRangeText('  ', el.selectionStart, el.selectionEnd, 'end')
    onInput()
  }

  return (
    <div
      className={cn('slide-html-source flex min-h-0 flex-col rounded-(--radius-box) bg-(--color-bg-sunken)', className)}
      data-testid="slide-html-source"
    >
      <textarea
        ref={setRefs}
        defaultValue={ytext.toString()}
        aria-label={t('slides.html.sourceLabel', { n: number })}
        aria-describedby={hintId}
        readOnly={!canType}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="soft"
        onInput={onInput}
        onFocus={takeGate}
        onBlur={dropGate}
        onKeyDown={onKeyDown}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          setTimeout(releaseHeld, 0)
        }}
        className={cn(
          'block min-h-64 w-full flex-1 resize-none border-0 bg-transparent px-4 py-3 font-mono text-mono text-foreground',
          'break-words whitespace-pre-wrap outline-none placeholder:text-(--color-text-muted)',
          'focus-visible:outline-2 focus-visible:outline-ring',
        )}
        data-testid="slide-html-source-text"
      />
      <p
        id={hintId}
        role={tooBig ? 'alert' : undefined}
        className={cn('px-4 pb-2 text-small', tooBig ? 'text-destructive' : 'sr-only')}
      >
        {tooBig
          ? t('slides.html.tooBig', { limit: formatBytes(MAX_HTML_BYTES) })
          : canType
            ? t('slides.html.sourceHint')
            : t('slides.html.sourceReadOnly')}
      </p>
    </div>
  )
}
