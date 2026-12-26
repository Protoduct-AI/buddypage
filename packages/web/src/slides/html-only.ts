// 型のスライドをやめた後（M4。決まりの版 5 = `html_only`）の、画面の側の決め（TJ-12。SPEC_slides_ext_v03 4.6 の M4 の行）。
//
// - 部屋の中（直す画面）は、部屋が名乗る版（`room.rulesVersion`）で分ける。部屋の外は web-rules.ts の `slidesWeb.rules`。
// - 新しいスライドは、HTML の見本（`SLIDE_TEMPLATES`。7.4）だけ。見本は土台の CSS（`STARTER_CSS`）のクラスで組んである。
//   デッキの共通の CSS に土台が無い時（移し替えたデッキなど）は、土台をその1枚の `<style>` に入れる（共通の CSS は替えない:
//   今ある枚の見た目を変えず、取り消しは1枚を消すだけで済む。枠は1枚ずつなので、ほかの枚には効かない）。
// - 変えられなかったデッキ（部屋が書くのを止めている）は、メモリーの中の写しを HTML に変えて、読むだけで見せる（5.5 の 6）。
//   部屋の文書は変えない。
import {
  isHtmlLayout,
  isLayoutName,
  type LayoutName,
  layoutSlideToHtml,
  NOTES_SLOT,
  parseSlideKey,
  readAllSlides,
  readDeckCss,
  setDeckCss,
  setSlideHtml,
  SLIDE_TEMPLATES,
  type SlideTemplateName,
  SLIDES_KEY,
  slideKey,
  slidesKv,
  slotRootName,
  STARTER_CSS,
  TAB_SLOTS,
  withLayoutCss,
} from '@app/slides'
import * as Y from 'yjs'

/** 土台の CSS の頭の行（デッキの共通の CSS に土台が入っているかの印）。 */
export const STARTER_CSS_HEAD = STARTER_CSS.slice(0, STARTER_CSS.indexOf('\n'))

/** 見本1枚のソース。共通の CSS に土台が無ければ、土台を `<style>` で頭に入れる。 */
export function templateHtml(name: SlideTemplateName, deckCss: string): string {
  const template = SLIDE_TEMPLATES.find((x) => x.name === name)
  if (!template) throw new Error(`unknown template ${name}`)
  return deckCss.includes(STARTER_CSS_HEAD) ? template.html : `<style>\n${STARTER_CSS}</style>\n${template.html}`
}

/** 型をやめた後（版 5）の、一覧の「新しいデッキ」の本文（見本「題」と、共通の CSS に土台の CSS）。 */
export function htmlOnlyNewDeckBody(): { slides: Record<string, unknown>[]; css: string } {
  return { slides: [{ html: templateHtml('title', STARTER_CSS) }], css: STARTER_CSS }
}

/** 生きた型のスライドがあるか（版 5 の部屋でこれが真なら、部屋は変えられずに止めている）。 */
export const hasLiveLayoutSlides = (doc: Y.Doc): boolean => readAllSlides(doc).some((s) => !isHtmlLayout(s.layout))

/**
 * 部屋の文書の写しを作り、型のスライドを HTML のスライドに変える（部屋の移し替えと同じ形: `:l` を html に、見せている欄を
 * `layoutToHtml` で HTML に、ノートでない欄を空に、共通の CSS の末尾に `LAYOUT_CSS`）。上限と文字の比べはしない（見せるだけ）。
 * 元の文書は変えない。
 */
export function convertedCopy(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  const live = readAllSlides(copy).filter((s): s is typeof s & { layout: LayoutName } => isLayoutName(s.layout))
  const all: string[] = []
  if (copy.share.has(SLIDES_KEY)) {
    const kv = slidesKv(copy)
    for (const key of kv.keys()) {
      const k = parseSlideKey(key)
      const v = kv.get(key) as { layout?: unknown } | undefined
      if (k?.field === 'l' && v && typeof v === 'object' && isLayoutName(v.layout)) all.push(k.slideId)
    }
  }
  if (all.length === 0) return copy
  const built = live.map((s) => ({ id: s.id, html: layoutSlideToHtml(copy, s) }))
  copy.transact(() => {
    slidesKv(copy).setMany(all.map((id) => [slideKey(id, 'l'), { layout: 'html' }] as const))
    for (const id of all)
      for (const slot of TAB_SLOTS) {
        if (slot === NOTES_SLOT) continue
        const name = slotRootName(id, slot)
        if (!copy.share.has(name)) continue
        const root = copy.getXmlFragment(name)
        if (root.length) root.delete(0, root.length)
      }
    for (const b of built) setSlideHtml(copy, b.id, b.html)
    if (live.length > 0) setDeckCss(copy, withLayoutCss(readDeckCss(copy)))
  })
  return copy
}
