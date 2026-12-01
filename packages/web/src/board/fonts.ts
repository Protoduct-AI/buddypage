// 見た目 C の書体を、Excalidraw の書体の名前「Helvetica」（番号 2。`@app/board` の FONT_FAMILY_BODY）に結びつける
// （SPEC v06 2.4「書体の入れ方」。Excalidraw に書体を足す公開の設定は無い）。
//
// 書体のファイルは、画面がもう配っているもの（`/fonts/v<番号>/fonts.css` の Inter と Noto Sans JP）をそのまま使う。
// ここでは、その CSS の @font-face を読み、同じファイル・同じ字の範囲で「Helvetica」という名前の FontFace を足すだけ
// （外の配布元へは行かない。書体の版のフォルダが替わっても、index.html が読んでいる fonts.css に付いていく）。
// 重なる字の範囲は、後に足したほうが先に使われる（CSS Fonts の決まり）ので、Noto Sans JP を先に、Inter を後に足す
// （英数字は Inter、かな・漢字は Noto Sans JP。文書と同じ）。
//
// Excalidraw 自身の「Helvetica」は手元の書体（local）として扱われ、document.fonts に足されない（0.18.1 で確かめた）。
// 文字の幅の見積もりの表（`@app/board` の font-metrics）は、この2つの書体と Arimo の広いほうで作ってある。

/** Excalidraw の書体の名前（番号 2）。 */
export const BOARD_FONT_NAME = 'Helvetica'
const SOURCES = ['Noto Sans JP', 'Inter'] as const

let added: Promise<number> | null = null

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '')

/** fonts.css の @font-face を読む（同じ出どころの CSS なので、規則を読める）。 */
function sourceFaces(): { family: string; src: string; unicodeRange: string; weight: string; style: string }[] {
  const out: { family: string; src: string; unicodeRange: string; weight: string; style: string }[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    const href = sheet.href
    if (!href || !/\/fonts\/v\d+\/fonts\.css$/.test(new URL(href).pathname)) continue
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue
      const family = unquote(rule.style.getPropertyValue('font-family'))
      if (!(SOURCES as readonly string[]).includes(family)) continue
      // 道は fonts.css からの相対。絶対の道に直す（同じ出どころだけ）。
      const src = rule.style.getPropertyValue('src').replace(/url\((["']?)([^"')]+)\1\)/g, (_all, _q, url: string) => {
        const abs = new URL(url, href)
        return abs.origin === location.origin ? `url("${abs.pathname}")` : 'url("about:invalid")'
      })
      out.push({
        family,
        src,
        unicodeRange: rule.style.getPropertyValue('unicode-range') || 'U+0-10FFFF',
        weight: rule.style.getPropertyValue('font-weight') || '400',
        style: rule.style.getPropertyValue('font-style') || 'normal',
      })
    }
  }
  return out
}

/** 結びつけを一度だけ足す。足した数を返す（0 なら、fonts.css が読めなかった）。 */
export function addBoardFonts(): Promise<number> {
  if (added) return added
  added = (async () => {
    if (typeof document === 'undefined' || typeof FontFace === 'undefined') return 0
    const faces = sourceFaces()
    faces.sort((a, b) => SOURCES.indexOf(a.family as never) - SOURCES.indexOf(b.family as never))
    for (const f of faces) {
      const face = new FontFace(BOARD_FONT_NAME, f.src, {
        unicodeRange: f.unicodeRange,
        weight: f.weight,
        style: f.style,
        display: 'swap',
      })
      document.fonts.add(face)
    }
    if (faces.length === 0) added = null // まだ CSS を読んでいない: 次に開いたときに足し直す
    return faces.length
  })()
  return added
}

/** よく使う字を先に読む（最初に打った文字の幅を、結びつけた書体で測るため）。 */
export async function preloadBoardFonts(sample = 'Aあ亜1'): Promise<void> {
  await addBoardFonts()
  try {
    await document.fonts.load(`20px ${BOARD_FONT_NAME}`, sample)
  } catch {
    // 読めなくても描ける（代わりの書体で出る）。
  }
}
