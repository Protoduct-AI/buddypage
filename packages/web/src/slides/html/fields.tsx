// 調整の板の欄（TJ-4・TJ-5）。値は、焦点が無い時だけ今の値に合わせる（打っている途中に描き直しや相手の直しが来ても、
// 打った文字を消さない）。書くのは Enter か、欄から出た時（複数行の欄は、欄から出た時か Ctrl/⌘+Enter）。
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

interface CommitFieldProps {
  id: string
  value: string
  disabled: boolean
  testId: string
  /** 書く。書けなければ false（欄は今の値に戻す）。 */
  onCommit(raw: string): boolean
}

function useCommitField({ value, onCommit }: Pick<CommitFieldProps, 'value' | 'onCommit'>) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  // 書いた後（Enter）は、次に来た値（範囲で丸めた値など）を欄に出す。打ち始めたら、また打った文字を残す。
  const follow = useRef(false)
  // 最後に書いた文字（欄から出た時に、同じ文字をもう一度書かない: 取り消しの1歩を増やさない）。
  const committed = useRef<string | null>(null)
  useEffect(() => {
    if (!focused.current || follow.current) {
      setText(value)
      follow.current = false
    }
  }, [value])
  const commit = (raw: string) => {
    if (raw === committed.current) return
    if (onCommit(raw)) {
      committed.current = raw
      follow.current = true
    } else setText(value)
  }
  return {
    text,
    commit,
    onChange(next: string) {
      follow.current = false
      committed.current = null
      setText(next)
    },
    onFocus() {
      focused.current = true
      committed.current = null
    },
    onBlur(raw: string) {
      focused.current = false
      commit(raw)
    },
  }
}

/** 数字の欄。 */
export function NumberField({
  id,
  value,
  disabled,
  testId,
  onCommit,
}: Omit<CommitFieldProps, 'value'> & { value: number | null }) {
  const f = useCommitField({ value: value === null ? '' : String(value), onCommit })
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      step={1}
      value={f.text}
      disabled={disabled}
      className="slide-adjust-input"
      data-testid={testId}
      onChange={(e) => f.onChange(e.currentTarget.value)}
      onFocus={f.onFocus}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          f.commit(e.currentTarget.value)
        }
      }}
      onBlur={(e) => f.onBlur(e.currentTarget.value)}
    />
  )
}

/** 文字の欄（1行は Enter で、複数行は Ctrl/⌘+Enter で書く。どちらも欄から出た時にも書く）。 */
export function TextField({
  id,
  value,
  disabled,
  testId,
  onCommit,
  multiline = false,
  maxLength,
  placeholder,
  className,
}: CommitFieldProps & { multiline?: boolean; maxLength?: number; placeholder?: string; className?: string }) {
  const f = useCommitField({ value, onCommit })
  const common = {
    id,
    value: f.text,
    disabled,
    maxLength,
    placeholder,
    'data-testid': testId,
    onFocus: f.onFocus,
  }
  if (multiline)
    return (
      <textarea
        {...common}
        rows={3}
        className={cn('slide-adjust-input slide-adjust-textarea', className)}
        onChange={(e) => f.onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            f.commit(e.currentTarget.value)
          }
        }}
        onBlur={(e) => f.onBlur(e.currentTarget.value)}
      />
    )
  return (
    <input
      {...common}
      type="text"
      spellCheck={false}
      className={cn('slide-adjust-input', className)}
      onChange={(e) => f.onChange(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          f.commit(e.currentTarget.value)
        }
      }}
      onBlur={(e) => f.onBlur(e.currentTarget.value)}
    />
  )
}
