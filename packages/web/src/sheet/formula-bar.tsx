// 式の欄（TS-4）: 左にセルの場所（打つと、そのセルへ移る）、右に選んだセルの中身（式は A1 の形）。
// 欄で直すときは Enter で確定、Esc でやめる（どちらも格子へ戻る）。欄は `data-sheet-keep-edit` を持つ（格子の入力から焦点が
// ここへ移っても、直している文字を確定しない）。読むだけの人は、見るだけ。
import { colToNumber } from '@app/sheet'
import { useState } from 'react'
import { t } from '@/i18n'
import type { Pos } from './grid'

/** `B3` の形をセルの位置にする（読めなければ null）。 */
export function parseAddress(text: string): Pos | null {
  const m = /^\s*\$?([A-Za-z]{1,3})\$?(\d{1,6})\s*$/.exec(text)
  if (!m) return null
  const c = colToNumber(m[1].toUpperCase()) - 1
  const r = Number(m[2]) - 1
  return r >= 0 && c >= 0 ? { r, c } : null
}

export interface FormulaBarProps {
  address: string
  text: string
  canType: boolean
  error: string | null
  onJump(p: Pos): boolean
  onStart(text: string): void
  onChange(text: string): void
  onCommit(text: string): boolean
  onCancel(): void
  /** 欄から、格子と式の欄の外へ焦点が出た（直していた文字を確定する）。 */
  onLeave(text: string): void
}

export function FormulaBar(props: FormulaBarProps) {
  const [where, setWhere] = useState<string | null>(null)
  return (
    <div className="grid gap-1">
      <div className="sheet-formula-bar" data-sheet-keep-edit="">
        <input
          className="sheet-name-box"
          aria-label={t('sheet.nameBox')}
          data-testid="sheet-name-box"
          data-sheet-keep-edit=""
          value={where ?? props.address}
          spellCheck={false}
          autoComplete="off"
          onFocus={(e) => {
            setWhere(props.address)
            e.currentTarget.select()
          }}
          onBlur={() => setWhere(null)}
          onChange={(e) => setWhere(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              const p = parseAddress(e.currentTarget.value)
              if (p && props.onJump(p)) setWhere(null)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setWhere(null)
              props.onCancel()
            }
          }}
        />
        <span aria-hidden="true" className="sheet-fx">
          fx
        </span>
        <input
          className="sheet-formula-input"
          aria-label={t('sheet.formulaBar', { address: props.address })}
          data-testid="sheet-formula"
          data-sheet-keep-edit=""
          value={props.text}
          readOnly={!props.canType}
          aria-readonly={props.canType ? undefined : true}
          aria-invalid={props.error ? true : undefined}
          aria-describedby={props.error ? 'sheet-error' : undefined}
          spellCheck={false}
          autoComplete="off"
          onFocus={() => {
            if (props.canType) props.onStart(props.text)
          }}
          onBlur={(e) => {
            const to = e.relatedTarget as HTMLElement | null
            if (to?.closest('[data-sheet-keep-edit]') || to?.dataset.testid === 'sheet-input') return
            if (props.canType) props.onLeave(e.currentTarget.value)
          }}
          onChange={(e) => props.canType && props.onChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' && props.canType) {
              e.preventDefault()
              props.onCommit(e.currentTarget.value)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              props.onCancel()
            }
          }}
        />
      </div>
      {props.error ? (
        <p id="sheet-error" role="alert" className="sheet-error" data-testid="sheet-error">
          {props.error}
        </p>
      ) : null}
    </div>
  )
}
