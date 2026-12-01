// テストの物差し: 書体のファイルを fontkit で直接読んで、行の幅を「組んで」測る（カーニングと文脈の字形も入る）。
// 見積もり（src/measure.ts と幅の表）とは別の道で測るので、表が古い・式が違う、といった誤りを見つけられる。
// ブラウザーの実測の代わりにはならない（ブラウザーでの実測は T3a-7）。
//
// 物差しは3つ。画面で、Excalidraw の書体の名前（Helvetica）に見た目 C の書体を結びつけるとき、Inter と Noto Sans JP の
// どちらを先に見るかは @font-face の並びで決まる（T3a-5）。だから両方の順で測る。結びつけが無いときは Arimo
// （Arial・Helvetica と同じ幅）で測る。どの書体も持たない字は 1em（代わりの書体。かな・漢字の書体は 1em）。
// 絵文字は、書記素ごとに 1.25em（Apple Color Emoji の送り幅は 1em。ブラウザーで少し広く出ることがあるので足す）。
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as fontkit from 'fontkit'
import { graphemes, type MeasureLine } from '../../src/measure'
import { webFontDir } from '../../scripts/build-font-metrics'

interface Glyph {
  id: number
  advanceWidth: number
}
interface Font {
  unitsPerEm: number
  characterSet: number[]
  glyphForCodePoint(cp: number): Glyph
  getVariation(v: Record<string, number>): Font
  layout(s: string): { advanceWidth: number }
}

interface Face {
  font: Font
  upm: number
  covers: Set<number>
}

function loadFaces(dir: string, re: RegExp, variation: Record<string, number> | null): Face[] {
  return readdirSync(dir)
    .filter((f) => re.test(f))
    .sort()
    .map((f) => {
      const base = fontkit.create(readFileSync(join(dir, f))) as Font
      const font = variation ? base.getVariation(variation) : base
      const covers = new Set<number>()
      for (const cp of base.characterSet) {
        const g = base.glyphForCodePoint(cp)
        if (g && g.id !== 0) covers.add(cp)
      }
      return { font, upm: base.unitsPerEm, covers }
    })
}

let cache: { inter: Face[]; noto: Face[]; arimo: Face[] } | null = null
function faces() {
  if (cache) return cache
  const web = webFontDir()
  const arimo = join(
    dirname(Bun.resolveSync('@fontsource/arimo/package.json', join(import.meta.dir, '..', '..'))),
    'files',
  )
  cache = {
    inter: loadFaces(join(web, 'inter'), /\.woff2$/, { wght: 400 }),
    noto: loadFaces(join(web, 'noto-sans-jp'), /\.woff2$/, { wght: 400 }),
    arimo: loadFaces(arimo, /-400-normal\.woff2$/, null),
  }
  return cache
}

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣|️/u
/** 物差しの絵文字の幅（em）。見積もり（1.5em）とは別の値にする */
export const REFERENCE_EMOJI_EM = 1.25

/** 字を持つ最初の書体（の、字の範囲ごとのファイル）。無ければ null。 */
function faceFor(chain: Face[][], cp: number): Face | null {
  for (const group of chain) for (const f of group) if (f.covers.has(cp)) return f
  return null
}

function measureWith(chain: () => Face[][]): MeasureLine {
  return (line, fontSize) => {
    const c = chain()
    let em = 0
    // 同じファイルで出る字の並びを1つの「組」にして、組ごとに fontkit で組む（カーニングも入る）
    let run = ''
    let runFace: Face | null = null
    const flush = () => {
      if (run !== '' && runFace) em += runFace.font.layout(run).advanceWidth / runFace.upm
      run = ''
      runFace = null
    }
    for (const g of graphemes(line)) {
      if (EMOJI.test(g)) {
        flush()
        em += REFERENCE_EMOJI_EM
        continue
      }
      for (const ch of g) {
        const cp = ch.codePointAt(0)!
        const zero = (cp >= 0x300 && cp <= 0x36f) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x200d || cp === 0x200b
        if (zero) continue
        if (cp < 0x20) continue
        const face = faceFor(c, cp)
        if (!face) {
          flush()
          em += 1
          continue
        }
        if (face !== runFace) flush()
        runFace = face
        run += ch
      }
    }
    flush()
    return em * fontSize
  }
}

/** 結びつけあり、Inter を先に見る。 */
export const interFirst: MeasureLine = measureWith(() => [faces().inter, faces().noto])
/** 結びつけあり、Noto Sans JP を先に見る。 */
export const notoFirst: MeasureLine = measureWith(() => [faces().noto, faces().inter])
/** 結びつけなし（Helvetica・Arial と同じ幅の Arimo）。 */
export const helveticaLike: MeasureLine = measureWith(() => [faces().arimo])

export const REFERENCES: [string, MeasureLine][] = [
  ['inter-first', interFirst],
  ['noto-first', notoFirst],
  ['helvetica-like', helveticaLike],
]
