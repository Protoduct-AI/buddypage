// 描く部品（Excalidraw 0.18.1）が、ページに付けるものを止める所。部品そのものは変えない（パッチは当てない）。
// ボードの束が読み込まれたときに、1回だけ付ける（canvas.tsx・public-view.tsx が読む guards-install.ts）。
// **付けた後は、ページを読み直すまで、アプリ全体に効く**（文書の画面などにも）: window.FontFace（同じ出どころでない URL を
// 外す）、document.fonts.add（下の一覧の書体の名前を入れない）、window の unload の聞き手。今のアプリのほかの所は、外の
// 出どころの書体も、一覧の書体の名前も、unload も使わないので、動きは変わらない（レビュー1回目の軽。packages/web と
// editor を探して確かめた）。ほかの所でこれらを使うときは、ここを見直す。
//
// 1. 書体を、自分の所（同じ出どころ）以外から読ませない。
//    Excalidraw は、開くと自分の書体（Virgil・Excalifont・Xiaolai など、全部で約230ファイル）の FontFace を、外の配布元
//    （https://esm.sh/@excalidraw/excalidraw@0.18.1/…。自分の所の道を決めても、予備としていつも後ろに付く）の URL で作る。
//    Chromium は、外の出どころの URL で FontFace を**作っただけで** CSP を確かめ、通信を試みてコンソールに違反を出す
//    （T3a-5 で見た。同じ出どころの URL なら、作っただけでは何もしない）。CSP の font-src 'self' が止めるので中身は来ないが、
//    「外の配布元への通信が無い」を守るため、FontFace を作るときに、外の出どころの url(…) を外す（残りが無ければ、
//    手元の書体の名前に替える。見つからないので代わりの書体で出る）。
//    さらに、Excalidraw の書体の FontFace は document.fonts に入れさせない（段3a で配る書体は、fonts.ts が「Helvetica」の
//    名前に結びつけた見た目 C の1つだけ。ほかの書体を使う要素は、代わりの書体で出る）。書体を足すときは、ファイルを
//    自分の所から配り（window.EXCALIDRAW_ASSET_PATH）、ここの一覧から外す。
// 2. window の unload の聞き手を付けさせない。本体の Permissions-Policy（unload=()）で unload は動かない。Excalidraw が
//    付けようとすると、Chromium がそのたびにコンソールへ違反を出す（room-provider.ts の withoutUnloadListener と同じ理由）。
//    unload は、もともと動かないので、止めても動きは変わらない。

/** Excalidraw 0.18.1 が document.fonts に足す書体の名前（手元の書体 Helvetica・Segoe UI Emoji は足さない）。 */
export const EXCALIDRAW_FONT_NAMES: ReadonlySet<string> = new Set([
  'Virgil',
  'Excalifont',
  'Cascadia',
  'Comic Shanns',
  'Liberation Sans',
  'Lilita One',
  'Nunito',
  'Xiaolai',
])

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '')

let installed = false

/**
 * FontFace の src の文字から、同じ出どころでない url(…) を外す。外すものが無ければ、そのまま返す。全部外れたら
 * 見つからない手元の書体の名前にする（その FontFace は読み込まれず、代わりの書体で出る）。
 */
export function sameOriginFontSource(source: string, origin: string): string {
  const parts = source.split(/,(?![^()]*\))/).map((p) => p.trim())
  const kept = parts.filter((part) => {
    const m = /url\(\s*(["']?)([^"')]*)\1\s*\)/i.exec(part)
    if (!m) return true
    try {
      return new URL(m[2]!, `${origin}/`).origin === origin
    } catch {
      return false
    }
  })
  if (kept.length === parts.length) return source
  return kept.length > 0 ? kept.join(', ') : 'local("board-font-not-served")'
}

export function installBoardGuards(): void {
  if (installed || typeof document === 'undefined' || typeof window === 'undefined') return
  installed = true
  const Native = window.FontFace
  if (typeof Native === 'function') {
    const origin = window.location.origin
    const Guarded = function guardedFontFace(
      family: string,
      source: string | BufferSource,
      descriptors?: FontFaceDescriptors,
    ) {
      const src = typeof source === 'string' ? sameOriginFontSource(source, origin) : source
      return new Native(family, src, descriptors)
    } as unknown as typeof FontFace
    Guarded.prototype = Native.prototype
    window.FontFace = Guarded
  }
  const fonts = document.fonts as FontFaceSet | undefined
  if (fonts && typeof fonts.add === 'function') {
    const add = fonts.add.bind(fonts)
    fonts.add = (face: FontFace) => (EXCALIDRAW_FONT_NAMES.has(unquote(face.family)) ? fonts : add(face))
  }
  const original = window.addEventListener
  window.addEventListener = function (this: Window, type: string, ...rest: unknown[]) {
    if (type === 'unload') return
    return (original as (...args: unknown[]) => void).call(this, type, ...rest)
  } as typeof window.addEventListener
}
