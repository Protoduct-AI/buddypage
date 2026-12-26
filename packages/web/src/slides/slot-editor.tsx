// 欄1つのエディター（TL-4）。欄＝文書のタブ（`body:<スライドの ID>-<欄>`。3b 章 V6・L2）なので、文書と同じ
// `createDocEditor` を、その欄のタブにつなぐ。決まりは欄の種類に狭める（`narrow`。`@app/slides` の slotAllowsStoredChild・
// slotAllowsMark。題・副題は1行、字数は slotCharLimit）。狭めた所で止めた編集は、短い知らせで伝える。
// 発表者ノート（TQ-12）も同じ部品で、欄 `notes`・種類 `notes` のタブにつなぐ。
//
// - 同時編集・カーソルの札・取り消し（その欄の中で、自分が打った分）は、文書のエディターのまま。
// - 日本語入力の守り（doc/ime-guard.ts）は、部屋の受け口が1つなので、**最後に焦点のあった欄**だけに掛ける（`guarded`）。
// - Esc で、左の並びの今のスライドへ戻る（変換中は戻らない）。
import {
  slotTabId,
  type SlotKind,
  type TabSlot,
  slotAllowsMark,
  slotAllowsStoredChild,
  slotCharLimit,
  slotChars,
  slotShapeOver,
} from '@app/slides'
import { createDocEditor, type DocEditor, type EditorNarrow } from '@app/editor/browser'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import { caret, MAX_CHANGE_BYTES } from '@/doc/editor'
import { diagramOptions } from '@/doc/diagram/render'
import { useColorScheme } from '@/tokens/color-scheme'
import { type GateTarget, guardComposition } from '@/doc/ime-guard'
import { cn } from '@/lib/utils'

/**
 * 欄の狭め。置ける部品は、部屋が持てる部品と同じ（`slotAllowsStoredChild`。TQ-12 で、本文の表とグラフを画面でも作れる
 * ようにした）。表の大きさ・グラフの数・グラフでないコードの塊は、部屋と同じ数え（`slotShapeOver`）で、増やす手元の編集を
 * 止める（```js と打つ、2つめのグラフ、9行め・6列めなど。部屋は断って接続を閉じるので、画面で先に止める）。
 */
export function narrowOf(kind: SlotKind): EditorNarrow {
  return {
    allowsChild: (ancestors, child) => slotAllowsStoredChild(kind, ancestors, child),
    allowsMark: (mark) => slotAllowsMark(kind, mark),
    ...(kind === 'line' ? { maxBlocks: 1 } : {}),
    maxChars: slotCharLimit(kind),
    // 字数は、部屋と同じ数え方（L9 (5)）。
    chars: (nodes) => slotChars(nodes),
    ...(kind === 'text' ? { shape: (nodes) => slotShapeOver(kind, nodes), shapeNodes: ['table', 'codeBlock'] } : {}),
  }
}

export interface SlotEditorProps {
  doc: Y.Doc
  awareness: Awareness
  slideId: string
  /** 欄（ノートの欄は `notes`。TQ-12）。 */
  slot: TabSlot
  kind: Exclude<SlotKind, 'image'>
  canType: boolean
  /** 欄の箱の飾り（ノートの欄は、紙の上の欄でない）。 */
  className?: string
  /** 読み上げの名前（「2 枚めの本文」）。 */
  label: string
  /** 読み上げの説明（ノートの欄の「公開リンクには出ません」。要素の ID）。 */
  describedBy?: string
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
  // カーソルがグラフの文の中にある（欄にグラフは1つまで）。そのときは文を絵の上に重ねて見せる（見えない所に打たせない）。
  const [inChart, setInChart] = useState(false)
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
      // 本文のグラフ（TQ-12）。絵と文の形で描く（言語 `chart` だけが入る。決まりは narrow が見る）。
      ...(kind === 'text' ? { diagrams: diagramOptions() } : {}),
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
      made.on('selection', () => setInChart(made.isActive({ type: 'codeBlock' }))),
      made.on('notAllowed', () => toast.message(t('slides.notAllowed'), { id: 'slides-narrow' })),
      made.on('narrowed', () => toast.message(t('slides.narrowed'), { id: 'slides-narrow' })),
      made.on('tooLong', () =>
        toast.message(t('slides.tooLong', { max: slotCharLimit(kind) }), { id: 'slides-narrow' }),
      ),
      made.on('tooLarge', () =>
        toast.message(t('slides.tooLong', { max: slotCharLimit(kind) }), { id: 'slides-narrow' }),
      ),
    ]
    return () => {
      for (const off of offs) off()
      latest.current.onEditor?.(null)
      made.destroy()
      setEditor(null)
    }
    // 名前（label）は、並びの番号が変わると替わる。作り直さず、下で付け直す。
  }, [doc, awareness, tabId, narrow, kind])

  // 明るい・暗いを替えたら、グラフを描き直す（紙の色に合わせる）。
  const scheme = useColorScheme()
  useEffect(() => {
    void scheme
    editor?.refreshDiagrams()
  }, [editor, scheme])

  // 読み上げの名前（並びの番号が変わったとき）。
  useEffect(() => {
    if (!editor) return
    const box = hostRef.current?.querySelector('[role="textbox"]')
    box?.setAttribute('aria-label', label)
    if (props.describedBy) box?.setAttribute('aria-describedby', props.describedBy)
  }, [label, editor, props.describedBy])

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
        className={cn('slide-slot h-full', kind === 'line' && 'slide-slot-line', props.className)}
        data-slot={slot}
        data-in-chart={inChart ? '' : undefined}
        data-testid={`slot-${slot}`}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || editor?.isComposing()) return
          if (event.altKey && event.key === 'F10') {
            event.preventDefault()
            latest.current.onToolbar()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            // 表の中: まず表の後ろへ出る（表の中の Tab は次の升へ動くので、そこから Tab で欄の外へ出られるように）。
            // 表の外でもう一度 Esc で、左の並びへ。
            if (editor?.isActive({ type: 'table' }) && editor.run({ type: 'leaveTable' })) return
            latest.current.onEscape()
          }
        }}
      />
    </div>
  )
}
