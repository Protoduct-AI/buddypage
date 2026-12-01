// 画面のエディターのチップ（T2b-7。メンションと日付）。browser.ts から使う（DOM が要る）。
//
// - 描き方: チップは ID・日付だけを持つ。名前と日付の言葉は、画面が渡す関数（`ChipOptions`）で、描くたびに決める。
//   **名前を引けない人（その文書を今見られない人、知らない ID）は、名前を出さずに `hiddenLabel`（「見られない人」）。**
//   名前を読み直したら `refresh()` で描き直す（文書は変えない）。
// - `@` の候補: カーソルの前の `@…`（メールのような `a@b` は除く）を、`mentionQuery()` で答える。変わったら `mention`
//   の出来事。候補の選び窓は画面が描き、選んだら `insertMention`・`insertDate` で、`@…` をチップに置き換える。
// - 選び窓が開いている間の上下・Enter・Tab・Esc は、`onKey` が受け取ったら、エディターに渡さない。
import type { Node as PMNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView, NodeView } from '@tiptap/pm/view'
import { isChipDate, isPersonId } from './rules'

export interface ChipOptions {
  /** その人の名前。引けない（見られない人・知らない ID）ときは null（`hiddenLabel` を出す）。 */
  personName(id: string): string | null
  /** 名前を出せない人のチップの言葉（例: 「見られない人」）。 */
  hiddenLabel: string
  /** 日付のチップの言葉（見る人の言葉で）。 */
  dateLabel(date: string): string
  /** 読み上げの名前（例: 「メンション: 梅野」）。無ければ描いた言葉のまま。 */
  mentionAria?(label: string): string
  dateAria?(label: string): string
  /**
   * `@` の候補を出しているときのキー（ArrowUp・ArrowDown・Enter・Tab・Escape）。true を返したら、エディターに渡さない。
   * 候補を出していないときは呼ばない。
   */
  onKey?(key: string): boolean
}

/** カーソルの前の `@…`（候補を出す元）。`from` は `@` の位置、`to` はカーソル。 */
export interface MentionQuery {
  query: string
  from: number
  to: number
}

/** `@` の直前に置けない字（メールの形 `a@b` で候補を出さない）。 */
const NOT_BEFORE_AT = /[A-Za-z0-9._%+\-@]/
/** 候補の文字に入れない字（空白で終わる）。 */
const QUERY_RE = /@([^\s@]{0,40})$/u

/** 今の選び方で、候補を出す `@…` があるか。 */
export function mentionQueryOf(state: EditorState): MentionQuery | null {
  const { selection } = state
  if (!selection.empty) return null
  const $from = selection.$from
  const parent = $from.parent
  if (!parent.isTextblock || parent.type.spec.code) return null
  if (!parent.type.contentMatch.matchType(state.schema.nodes.mention!)) return null
  // コードの書式の中では出さない。
  if ($from.marks().some((m) => m.type.name === 'code')) return null
  const before = parent.textBetween(0, $from.parentOffset, undefined, '￼')
  const m = QUERY_RE.exec(before)
  if (!m) return null
  const at = before.length - m[0].length
  if (at > 0 && NOT_BEFORE_AT.test(before[at - 1]!)) return null
  return { query: m[1] ?? '', from: $from.pos - m[0].length, to: $from.pos }
}

export const chipKey = new PluginKey<{ query: MentionQuery | null }>('chips')

interface ChipView extends NodeView {
  refresh(): void
}

function chipView(options: ChipOptions, views: Set<ChipView>) {
  return (node: PMNode): ChipView => {
    const dom = document.createElement('span')
    dom.contentEditable = 'false'
    let current = node
    const draw = () => {
      if (current.type.name === 'mention') {
        const id = current.attrs.person
        const name = isPersonId(id) ? options.personName(id) : null
        dom.className = name === null ? 'chip chip-mention chip-hidden' : 'chip chip-mention'
        const label = name === null ? options.hiddenLabel : name
        dom.textContent = `@${label}`
        dom.setAttribute('aria-label', options.mentionAria ? options.mentionAria(label) : `@${label}`)
        // ID は DOM に出す（写したときに、同じ人のチップとして貼れる。ID は秘密ではない）。名前は出さない。
        if (isPersonId(id)) dom.dataset.mention = id
        else delete dom.dataset.mention
      } else {
        const d = current.attrs.date
        const label = isChipDate(d) ? options.dateLabel(d) : ''
        dom.className = 'chip chip-date'
        dom.textContent = label
        dom.setAttribute('aria-label', options.dateAria ? options.dateAria(label) : label)
        if (isChipDate(d)) dom.dataset.date = d
        else delete dom.dataset.date
      }
    }
    draw()
    const view: ChipView = {
      dom,
      update(next) {
        if (next.type !== current.type) return false
        current = next
        draw()
        return true
      },
      ignoreMutation: () => true,
      stopEvent: () => false,
      refresh: draw,
      destroy() {
        views.delete(view)
      },
    }
    views.add(view)
    return view
  }
}

/** チップの描き方と、`@` の候補の見張り。`onQuery` は、`@…` が変わったときに呼ぶ。 */
export function chipsPlugin(options: ChipOptions, onQuery: () => void): { plugin: Plugin; refresh(): void } {
  const views = new Set<ChipView>()
  const same = (a: MentionQuery | null, b: MentionQuery | null) =>
    a === b || (a !== null && b !== null && a.query === b.query && a.from === b.from && a.to === b.to)
  const plugin = new Plugin<{ query: MentionQuery | null }>({
    key: chipKey,
    state: {
      init: (_config, state) => ({ query: mentionQueryOf(state) }),
      apply: (_tr, prev, _old, state) => {
        const query = mentionQueryOf(state)
        return same(query, prev.query) ? prev : { query }
      },
    },
    view: () => {
      let last: MentionQuery | null = null
      return {
        update(view: EditorView) {
          const q = chipKey.getState(view.state)?.query ?? null
          if (!same(q, last)) {
            last = q
            queueMicrotask(onQuery)
          }
        },
      }
    },
    props: {
      nodeViews: { mention: chipView(options, views), date: chipView(options, views) },
      handleKeyDown(view, event) {
        if (!options.onKey || !view.editable || view.composing) return false
        if (!chipKey.getState(view.state)?.query) return false
        if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(event.key)) return false
        if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false
        if (!options.onKey(event.key)) return false
        event.preventDefault()
        return true
      },
    },
  })
  return {
    plugin,
    refresh() {
      for (const v of views) v.refresh()
    },
  }
}
