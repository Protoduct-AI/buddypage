// 欄1つのエディター（TL-4）。欄＝文書のタブ（`body:<スライドの ID>-<欄>`。3b 章 V6・L2）なので、文書と同じ
// `createDocEditor` を、その欄のタブにつなぐ。決まりは欄の種類に狭める（`narrow`。`@app/slides` の slotAllowsChild・
// slotAllowsMark。題・副題は1行、字数は MAX_SLOT_CHARS）。狭めた所で止めた編集は、短い知らせで伝える。
//
// - 同時編集・カーソルの札・取り消し（その欄の中で、自分が打った分）は、文書のエディターのまま。
// - 日本語入力の守り（doc/ime-guard.ts）は、部屋の受け口が1つなので、**最後に焦点のあった欄**だけに掛ける（`guarded`）。
// - Esc で、左の並びの今のスライドへ戻る（変換中は戻らない）。
import {
  slotTabId,
  type SlotKind,
  type SlotName,
  MAX_SLOT_CHARS,
  slotAllowsChild,
  slotAllowsMark,
  slotChars,
} from '@app/slides'
import { createDocEditor, type DocEditor, type EditorNarrow } from '@app/editor/browser'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import { caret, MAX_CHANGE_BYTES } from '@/doc/editor'
import { type GateTarget, guardComposition } from '@/doc/ime-guard'
import { cn } from '@/lib/utils'

export function narrowOf(kind: SlotKind): EditorNarrow {
  return {
    allowsChild: (ancestors, child) => slotAllowsChild(kind, ancestors, child),
    allowsMark: (mark) => slotAllowsMark(kind, mark),
    ...(kind === 'line' ? { maxBlocks: 1 } : {}),
    maxChars: MAX_SLOT_CHARS,
    // 字数は、部屋と同じ数え方（L9 (5)）。
    chars: (nodes) => slotChars(nodes),
  }
}

export interface SlotEditorProps {
  doc: Y.Doc
  awareness: Awareness
  slideId: string
  slot: SlotName
  kind: Exclude<SlotKind, 'image'>
  canType: boolean
  /** 読み上げの名前（「2 枚めの本文」）。 */
  label: string
  placeholder: string
  /** 部屋の受け口（日本語入力の守り）。この欄が最後に焦点のあった欄のときだけ掛ける。 */
  room: GateTarget | null
  guarded: boolean
  onFocusEditor(editor: DocEditor): void
  /** 中身が変わった（はみ出しの見積もりを、描き直す）。 */
  onChange(): void
  onEscape(): void
  /** Alt+F10: 道具の帯へ（文書と同じキー）。 */
  onToolbar(): void
  /** テストが、エディターを受け取る口。 */
  onEditor?(editor: DocEditor | null): void
  /** 日本語入力の確定の後に、決まりを越えたので戻した自分の字（SPEC v07 L13。画面が「保存できなかった文字」に入れる）。 */
  onReverted?(text: string): void
}

export function SlotEditor(props: SlotEditorProps) {
  const { doc, awareness, slideId, slot, kind, canType, label, room, guarded } = props
  const hostRef = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<DocEditor | null>(null)
  const [empty, setEmpty] = useState(false)
  const latest = useRef(props)
  latest.current = props
  const canTypeRef = useRef(canType)
  canTypeRef.current = canType
  const labelRef = useRef(label)
  labelRef.current = label
  const tabId = slotTabId(slideId, slot)
  const narrow = useMemo(() => narrowOf(kind), [kind])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const made = createDocEditor({
      element: host,
      doc,
      tabId,
      awareness,
      editable: canTypeRef.current,
      label: labelRef.current,
      caret,
      maxChangeBytes: MAX_CHANGE_BYTES,
      narrow,
      onNarrowRevert: (text) => latest.current.onReverted?.(text),
    })
    setEditor(made)
    setEmpty(made.isEmpty())
    latest.current.onEditor?.(made)
    const offs = [
      made.on('change', () => {
        setEmpty(made.isEmpty())
        latest.current.onChange()
      }),
      made.on('focus', () => latest.current.onFocusEditor(made)),
      made.on('notAllowed', () => toast.message(t('slides.notAllowed'), { id: 'slides-narrow' })),
      made.on('narrowed', () => toast.message(t('slides.narrowed'), { id: 'slides-narrow' })),
      made.on('tooLong', () => toast.message(t('slides.tooLong', { max: MAX_SLOT_CHARS }), { id: 'slides-narrow' })),
      made.on('tooLarge', () => toast.message(t('slides.tooLong', { max: MAX_SLOT_CHARS }), { id: 'slides-narrow' })),
    ]
    return () => {
      for (const off of offs) off()
      latest.current.onEditor?.(null)
      made.destroy()
      setEditor(null)
    }
    // 名前（label）は、並びの番号が変わると替わる。作り直さず、下で付け直す。
  }, [doc, awareness, tabId, narrow])

  // 読み上げの名前（並びの番号が変わったとき）。
  useEffect(() => {
    if (!editor) return
    hostRef.current?.querySelector('[role="textbox"]')?.setAttribute('aria-label', label)
  }, [label, editor])

  useEffect(() => {
    if (editor && editor.isEditable() !== canType) editor.setEditable(canType)
  }, [editor, canType])

  useEffect(() => {
    if (!editor || !room || !guarded) return
    return guardComposition(editor, room)
  }, [editor, room, guarded])

  return (
    <div className="relative h-full">
      {editor && empty ? (
        <p aria-hidden="true" className="slide-placeholder pointer-events-none absolute inset-x-0 top-0">
          {canType ? props.placeholder : ''}
        </p>
      ) : null}
      <div
        ref={hostRef}
        className={cn('slide-slot h-full', kind === 'line' && 'slide-slot-line')}
        data-slot={slot}
        data-testid={`slot-${slot}`}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || editor?.isComposing()) return
          if (event.altKey && event.key === 'F10') {
            event.preventDefault()
            latest.current.onToolbar()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            latest.current.onEscape()
          }
        }}
      />
    </div>
  )
}
