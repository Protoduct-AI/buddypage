// スライドの当て直し（「軽くする」TC-2。lib/rebase.ts の種類ごとの所）。
//   - スライドの並び・型・消した印（`@app/ykv` の配列 `slides` の項目。キー `<スライド>:o|l|x`）は、単位ごとに当て直す
//     （ボードの要素と同じ）。
//   - **欄の文（根の断片 `body:<タブ>`）は当て直さず**、新しい文書と違う欄の文を「送れなかった文字」として見せる（文書の
//     立て直しと同じ。欄はまるごとの文なので、ほかの人が同じ時に直した文を、まるごと上書きしないため）。仮の決め（申し送り）。
import { BODY_PREFIX } from '@app/editor'
import { SLIDES_KEY, slidesKv } from '@app/slides'
import * as Y from 'yjs'
import { changedItems, entryKeys, parentOf, type RebaseAdapter, rootName, sameValue } from '@/lib/rebase'
import type { YType } from '@/lib/rebase'

/** 型の根（いちばん上の型）の名前。 */
function rootOf(doc: Y.Doc, type: YType | null): string | null {
  let t = type
  for (let i = 0; t && i < 1000; i++) {
    if (t._item === null) return rootName(doc, t)
    t = parentOf(t._item)
  }
  return null
}

/** 断片の見える文字（段落ごとに改行）。 */
export function fragmentText(fragment: Y.XmlFragment): string {
  const parts: string[] = []
  const walk = (node: Y.XmlElement | Y.XmlText | Y.XmlHook | Y.XmlFragment) => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert?: unknown }[]) if (typeof op.insert === 'string') parts.push(op.insert)
      return
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child as Y.XmlElement | Y.XmlText)
      if (node instanceof Y.XmlElement && parts.length > 0 && !parts.at(-1)!.endsWith('\n')) parts.push('\n')
    }
  }
  walk(fragment)
  return parts.join('').trim()
}

export const slidesRebase: RebaseAdapter = {
  touched(tr) {
    const out = new Set<string>()
    const { added, deleted } = changedItems(tr)
    for (const item of [...added, ...deleted]) {
      const parent = parentOf(item)
      if (rootName(tr.doc, parent) === SLIDES_KEY) {
        for (const key of entryKeys(item)) out.add(`k|${key}`)
        continue
      }
      const root = rootOf(tr.doc, parent)
      if (root?.startsWith(BODY_PREFIX)) out.add(`t|${root}`)
    }
    return out
  },
  apply(from, to, keys, origin) {
    const fromKv = slidesKv(from)
    const toKv = slidesKv(to)
    const sets: [string, unknown][] = []
    const dels: string[] = []
    const lost: string[] = []
    let dropped = 0
    for (const k of keys) {
      if (k.startsWith('k|')) {
        const key = k.slice(2)
        const mine = fromKv.get(key)
        const theirs = toKv.get(key)
        if (sameValue(mine, theirs)) continue
        if (mine === undefined) dels.push(key)
        else sets.push([key, JSON.parse(JSON.stringify(mine)) as unknown])
        continue
      }
      if (k.startsWith('t|')) {
        const name = k.slice(2)
        const mine = from.share.has(name) ? fragmentText(from.getXmlFragment(name)) : ''
        const theirs = to.share.has(name) ? fragmentText(to.getXmlFragment(name)) : ''
        if (mine === theirs) continue
        dropped++
        if (mine) lost.push(mine)
      }
    }
    if (sets.length > 0 || dels.length > 0) {
      to.transact(() => {
        if (dels.length > 0) toKv.deleteMany(dels, origin)
        if (sets.length > 0) toKv.setMany(sets, origin)
      }, origin)
    }
    const result = { reapplied: sets.length + dels.length, dropped }
    return lost.length > 0 ? { ...result, droppedText: lost.join('\n\n') } : result
  },
}
