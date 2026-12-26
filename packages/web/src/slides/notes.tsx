// 発表者ノートの欄（TQ-12）。スライド1枚に1つ。中身は文書のタブ `body:<スライドの ID>-notes`（SPEC v02。欄と同じ形）なので、
// 欄と同じエディター（`SlotEditor`。種類 `notes`: 段落・箇条書き・太字・斜体・リンク、5000 字まで）をつなぐ。
// 同時編集・カーソルの札・取り消しは、欄と同じ。見せる画面・公開リンク・印刷には出さない（部屋の外へは出さない）。
// 読むだけの人には、中身を読むだけで見せる（空なら「ノートはありません」）。
import type { DocEditor } from '@app/editor/browser'
import { NOTES_SLOT, readSlotNodes, slotCharLimit, slotChars } from '@app/slides'
import { useId } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { t } from '@/i18n'
import type { GateTarget } from '@/doc/ime-guard'
import { SlotEditor } from './slot-editor'

export interface SpeakerNotesProps {
  doc: Y.Doc
  awareness: Awareness
  slideId: string
  /** スライドの番号（読み上げの名前）。 */
  number: number
  canType: boolean
  room: GateTarget | null
  guarded: boolean
  /** 中身が変わった合図（字数の残りを読み直す）。 */
  tick: number
  onFocusEditor(editor: DocEditor): void
  onChange(): void
  onEscape(): void
  onToolbar(): void
  onEditor?(editor: DocEditor | null): void
  onReverted?(text: string): void
}

export function SpeakerNotes(props: SpeakerNotesProps) {
  const { doc, slideId, canType } = props
  const headingId = useId()
  const hintId = useId()
  // tick で描き直されるたびに読む（字数の残りと、空かどうか）。
  void props.tick
  const nodes = readSlotNodes(doc, slideId, NOTES_SLOT)
  const max = slotCharLimit('notes')
  const used = slotChars(nodes)
  const empty = nodes.every((n) => !(n.content?.length ?? 0))
  return (
    <section aria-labelledby={headingId} className="slides-notes" data-testid="slides-notes">
      <h2 id={headingId} className="slides-notes-title">
        {t('slides.notes.title')}
      </h2>
      {!canType && empty ? (
        <p className="slides-note" data-testid="slides-notes-empty">
          {t('slides.notes.empty')}
        </p>
      ) : (
        <SlotEditor
          doc={doc}
          awareness={props.awareness}
          slideId={slideId}
          slot={NOTES_SLOT}
          kind="notes"
          canType={canType}
          className="slides-notes-editor"
          label={t('slides.notes.label', { n: props.number })}
          placeholder={t('slides.notes.placeholder')}
          room={props.room}
          guarded={props.guarded}
          onFocusEditor={props.onFocusEditor}
          onChange={props.onChange}
          onEscape={props.onEscape}
          onToolbar={props.onToolbar}
          onEditor={props.onEditor}
          onReverted={props.onReverted}
          describedBy={hintId}
        />
      )}
      <p id={hintId} className="slides-note">
        {t('slides.notes.hint')}
      </p>
      {used >= max * 0.9 ? (
        <p data-testid="slides-notes-chars-left" className="slides-note slides-note-warn">
          {t('slides.notes.charsLeft', { n: Math.max(0, max - used), max })}
        </p>
      ) : null}
    </section>
  )
}
