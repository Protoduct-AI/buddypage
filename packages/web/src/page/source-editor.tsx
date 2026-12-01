// ページのソースの欄（TP-4）: 素の文字の欄（textarea）を、部屋の Y.Text（根 `source`）につなぐ。
// 段1の文書の欄（T1-9 の doc/plain-text.tsx。T2a-5 で文書からは外した）と同じ作りで、計算は doc/text-binding.ts を使う。
//
// - 人が書いた文字は、textarea の値と、React の文字としてだけ出す（HTML として入れない。v07 4.3）。
// - 自分の打った分は、1か所の置き換えとして Y.Text に入れる（`LOCAL` の印）。相手・エージェントの分は、カーソルの位置を
//   ずらして textarea に写す。
// - 日本語入力の守り: 変換中は、部屋から届いた更新を受け口（room-provider の IncomingGate）でためて、確定の後に当てる
//   （変換中に textarea の値を書き換えると、変換が壊れる）。変換中に外へ出た・5 秒を越えたときも当てる。
// - 上限（ソース 1 MiB。v07 4.3）を越える入力・貼り付けは、送る前に止めて理由を出す（送ると部屋が断り、書いた分を失う）。
// - 読むだけの人: 欄は readOnly（選んで写すことはできる）。
// - 相手のカーソル: awareness の `cursor`（Y.RelativePosition。文書と同じ欄の名前）。透明の層（鏡）に、名前の札つきの
//   縦線で出す。名前は部屋が入れたものだけ（doc/presence.ts）。
import { PAGE_LIMITS, PAGE_SOURCE_KEY } from '@app/shared'
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { t } from '@/i18n'
import type { IncomingGate } from '@/lib/room-provider'
import { cn } from '@/lib/utils'
import type { Peer } from '@/doc/presence'
import { diffText, formatBytes, transformIndex, utf8Bytes } from '@/doc/text-binding'
import { toneOf } from '@/doc/tones'

/** 自分が打った変更の印（相手の変更と見分ける）。 */
export const LOCAL = Symbol('page-source-typing')

/** 変換中に、部屋からの更新をためておく長さの上限。 */
export const IME_HOLD_MAX_MS = 5000

export interface SourceGate {
  setGate(gate: IncomingGate | null): void
  release(): void
}

export interface SourceEditorProps {
  doc: Y.Doc
  awareness: Awareness | null
  canType: boolean
  peers: Peer[]
  gate: SourceGate | null
  className?: string
}

interface Caret {
  clientId: number
  userId: string
  name: string
  index: number
}

/** 相手のカーソルの位置（相手が送った値は信じない。読めない・ソースの外なら出さない）。 */
function caretIndex(doc: Y.Doc, ytext: Y.Text, json: unknown): number | null {
  try {
    const relative = Y.createRelativePositionFromJSON(json)
    const absolute = Y.createAbsolutePositionFromRelativePosition(relative, doc)
    if (!absolute || absolute.type !== ytext) return null
    return Math.max(0, Math.min(absolute.index, ytext.length))
  } catch {
    return null
  }
}

/** 打った後のソースが上限を越えるか（1字は UTF-8 で 3 バイトまで。それでも届かない長さなら数えない）。 */
export function overSourceLimit(next: string): boolean {
  return next.length * 3 > PAGE_LIMITS.sourceBytes && utf8Bytes(next) > PAGE_LIMITS.sourceBytes
}

export function SourceEditor({ doc, awareness, canType, peers, gate, className }: SourceEditorProps) {
  const ytext = useMemo(() => doc.getText(PAGE_SOURCE_KEY), [doc])
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(() => ytext.toString())
  const [tooBig, setTooBig] = useState(false)
  const hintId = useId()
  const composing = useRef(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** 自分のカーソルを部屋に知らせる（名前は入れない。部屋が利用者の ID と名前を入れる）。 */
  const publishCursor = useCallback(() => {
    const el = ref.current
    if (!awareness || !el || document.activeElement !== el) return
    const backward = el.selectionDirection === 'backward'
    const anchor = Y.createRelativePositionFromTypeIndex(ytext, backward ? el.selectionEnd : el.selectionStart)
    const head = Y.createRelativePositionFromTypeIndex(ytext, backward ? el.selectionStart : el.selectionEnd)
    awareness.setLocalStateField('cursor', {
      anchor: Y.relativePositionToJSON(anchor),
      head: Y.relativePositionToJSON(head),
    })
  }, [awareness, ytext])

  const hideCursor = useCallback(() => {
    if (awareness && awareness.getLocalState() !== null) awareness.setLocalStateField('cursor', null)
  }, [awareness])

  // 相手の変更を textarea に写す（自分のカーソルは、相手の変更に合わせてずらす）。
  useLayoutEffect(() => {
    const el = ref.current
    const initial = ytext.toString()
    if (el && el.value !== initial) el.value = initial
    setText(initial)
    const onChange = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin === LOCAL) return
      const node = ref.current
      const next = ytext.toString()
      if (node && node.value !== next) {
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
      setText(next)
    }
    ytext.observe(onChange)
    return () => ytext.unobserve(onChange)
  }, [ytext])

  // 日本語入力の守り: 変換中は、部屋からの更新をためる。
  const releaseHeld = useCallback(() => {
    composing.current = false
    if (holdTimer.current !== null) clearTimeout(holdTimer.current)
    holdTimer.current = null
    gate?.release()
  }, [gate])

  useEffect(() => {
    if (!gate) return
    gate.setGate({
      holding: () => composing.current,
      held: () => {
        if (holdTimer.current === null) holdTimer.current = setTimeout(releaseHeld, IME_HOLD_MAX_MS)
      },
    })
    return () => {
      if (holdTimer.current !== null) clearTimeout(holdTimer.current)
      holdTimer.current = null
      composing.current = false
      gate.setGate(null)
    }
  }, [gate, releaseHeld])

  // 閉じるとき・中身が替わるときは、自分のカーソルを消す。
  useEffect(() => hideCursor, [hideCursor])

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
    if (overSourceLimit(next)) {
      el.value = prev
      el.setSelectionRange(change.index, change.index)
      setTooBig(true)
      return
    }
    setTooBig(false)
    doc.transact(() => {
      if (change.remove > 0) ytext.delete(change.index, change.remove)
      if (change.insert) ytext.insert(change.index, change.insert)
    }, LOCAL)
    setText(next)
    publishCursor()
  }

  // Tab は字下げ（2つの空白）として入れる。Esc の後の Tab は、ふつうに次へ動く（キーボードで欄から出られるように）。
  const escaped = useRef(false)
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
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

  const carets = useMemo<Caret[]>(() => {
    const list: Caret[] = []
    for (const peer of peers) {
      if (!peer.cursor) continue
      const index = caretIndex(doc, ytext, peer.cursor.head)
      if (index === null) continue
      list.push({
        clientId: peer.clientId,
        userId: peer.userId,
        name: peer.name ?? t('doc.someone'),
        index: Math.min(index, text.length),
      })
    }
    return list.sort((a, b) => a.index - b.index)
  }, [peers, doc, ytext, text])

  // 欄の高さを中身に合わせる（欄の中で巻かず、外の箱で巻く。鏡の層と位置をそろえるため）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 中身（text）が変わるたびに測り直す
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`
  }, [text])

  return (
    <div
      className={cn(
        'page-source relative min-h-0 overflow-auto rounded-(--radius-box) bg-(--color-bg-sunken)',
        className,
      )}
    >
      <div className="relative min-h-full px-5 py-4">
        <textarea
          ref={ref}
          aria-label={t('page.source.label')}
          aria-describedby={hintId}
          readOnly={!canType}
          placeholder={canType ? t('page.source.placeholder') : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap="soft"
          rows={12}
          onInput={onInput}
          onSelect={publishCursor}
          onFocus={publishCursor}
          onBlur={() => {
            hideCursor()
            releaseHeld()
          }}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            // 確定した文字は、この後の input で入る。ためた更新は、その後に当てる。
            setTimeout(releaseHeld, 0)
          }}
          className={cn(
            'page-source-text block w-full resize-none overflow-hidden border-0 bg-transparent p-0 font-mono text-mono text-foreground',
            'whitespace-pre-wrap break-words outline-none placeholder:text-(--color-text-muted)',
          )}
        />
        <Mirror text={text} carets={carets} />
      </div>
      <p
        id={hintId}
        role={tooBig ? 'alert' : undefined}
        className={cn('px-5 pb-3 text-small', tooBig ? 'text-destructive' : 'sr-only')}
      >
        {tooBig
          ? t('page.source.tooBig', { limit: formatBytes(PAGE_LIMITS.sourceBytes) })
          : canType
            ? t('page.source.hint')
            : t('page.source.readOnly')}
      </p>
    </div>
  )
}

/**
 * 鏡の層: textarea と同じ字の並びで、文字を透明にして重ね、相手のカーソルの所に縦線と名前の札を置く。
 * 札と線は飾り（読み上げは、上の帯の「開いている人」が名前を読む）。
 */
function Mirror({ text, carets }: { text: string; carets: Caret[] }) {
  if (carets.length === 0) return null
  const parts: ReactNode[] = []
  let at = 0
  for (const caret of carets) {
    if (caret.index > at) parts.push(text.slice(at, caret.index))
    at = Math.max(at, caret.index)
    parts.push(<CaretMark key={caret.clientId} caret={caret} />)
  }
  parts.push(text.slice(at))
  parts.push('⁠')
  return (
    <div
      aria-hidden="true"
      data-testid="page-source-mirror"
      className="pointer-events-none absolute inset-x-5 top-4 font-mono text-mono break-words whitespace-pre-wrap text-transparent select-none"
    >
      {parts}
    </div>
  )
}

function CaretMark({ caret }: { caret: Caret }) {
  const tone = toneOf(caret.userId)
  return (
    <span className="relative" data-cursor={caret.userId} title={t('doc.cursor', { name: caret.name })}>
      {'⁠'}
      <span className={cn('absolute inset-y-0 start-0 w-0.5', tone.bg)} />
      <span
        className={cn(
          'absolute bottom-full start-0 whitespace-nowrap rounded-(--radius-flag) px-1.5 py-0.5 font-sans text-caption font-semibold leading-none text-(--color-on-person)',
          tone.bg,
        )}
      >
        {caret.name}
      </span>
    </span>
  )
}
