// 書体のファイル（woff2）から、文字ごとの送り幅を取り出して、src/font-metrics.generated.ts を作る。
// 開発のときだけ動かす（fontkit は配る束に入れない）。`cd packages/board && bun run metrics`。
//
// 見た目 C の書体（Inter と Noto Sans JP）は、画面が配っているファイル（packages/web/public/fonts/v<番号>/）を
// そのまま読む。書体を替えたら（フォルダの番号が変わったら）、これを回し直して表を作り直す
// （test/metrics.test.ts が、表が今のファイルと合っているかを見張る）。
//
// 表に入れる書体（どれで描かれても、はみ出さないように、いちばん広いものを取る）:
//   - Inter（可変。weight 400）       … 画面で Excalidraw の書体の名前に結びつけたとき、英数字
//   - Noto Sans JP（可変。weight 400）… 同じく、かな・漢字・全角（結びつけの順によっては英数字も）
//   - Arimo 400（@fontsource/arimo） … 結びつけが無い場所（書き出した .excalidraw を外で開く、書体の読み込み前）で
//                                        出る Helvetica・Arial の代わり。Arimo は Arial と同じ幅に作られた書体
// 試作C（board-sync/scripts/build-font-metrics.ts）の作りを、見た目 C の書体に替えて書き直した。
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as fontkit from 'fontkit'

export const PKG = join(import.meta.dir, '..')
const ROOT = join(PKG, '..', '..')
const WEB_FONTS = join(ROOT, 'packages', 'web', 'public', 'fonts')

/** 画面が配っている書体の版のフォルダ（v1 など。1つだけのはず。web の src/fonts.test.ts が見張る）。 */
export function webFontDir(): string {
  const dirs = readdirSync(WEB_FONTS).filter((d) => /^v\d+$/.test(d))
  if (dirs.length !== 1) throw new Error(`packages/web/public/fonts の版のフォルダが1つでない: ${dirs.join(', ')}`)
  return join(WEB_FONTS, dirs[0]!)
}

function arimoDir(): string {
  return join(dirname(Bun.resolveSync('@fontsource/arimo/package.json', PKG)), 'files')
}

export interface FontSource {
  key: string
  label: string
  files: string[]
  /** 可変の書体の軸の値（weight 400）。固定の書体は null */
  variation: Record<string, number> | null
}

function list(dir: string, re: RegExp): string[] {
  return readdirSync(dir)
    .filter((f) => re.test(f))
    .sort()
    .map((f) => join(dir, f))
}

export function fontSources(): FontSource[] {
  const web = webFontDir()
  return [
    {
      key: 'inter',
      label: `Inter (variable, wght 400) — ${web.slice(ROOT.length + 1)}/inter`,
      files: list(join(web, 'inter'), /\.woff2$/),
      variation: { wght: 400 },
    },
    {
      key: 'notoSansJp',
      label: `Noto Sans JP (variable, wght 400) — ${web.slice(ROOT.length + 1)}/noto-sans-jp`,
      files: list(join(web, 'noto-sans-jp'), /\.woff2$/),
      variation: { wght: 400 },
    },
    {
      key: 'arimo',
      label: 'Arimo 400 (@fontsource/arimo 5.3.0; the same widths as Arial / Helvetica)',
      files: list(arimoDir(), /-400-normal\.woff2$/),
      variation: null,
    },
  ]
}

interface FontkitGlyph {
  id: number
  advanceWidth: number
}
interface FontkitFont {
  unitsPerEm: number
  characterSet: number[]
  glyphForCodePoint(cp: number): FontkitGlyph
  getVariation(v: Record<string, number>): FontkitFont
  layout(s: string): { advanceWidth: number }
  hasGlyphForCodePoint(cp: number): boolean
}

/** カーニングと文脈の字形（calt など）で広がる組を調べる文字（ASCII と Latin-1 の印字できる字）。 */
const PAIR_RANGE: number[] = []
for (let c = 0x21; c < 0x7f; c++) PAIR_RANGE.push(c)
for (let c = 0xa1; c <= 0xff; c++) PAIR_RANGE.push(c)

/**
 * 1つの書体の、文字コード → 送り幅（1em の千分率。切り上げ）。字形を持たない文字は入らない。
 * pairPlus: 2文字を並べたとき、1つずつの幅の和より広がる組と、その量（キーは 左 * 0x10000 + 右）。
 */
export function readWidths(src: FontSource): {
  widths: Map<number, number>
  pairPlus: Map<number, number>
  maxPositiveKern: number
} {
  const widths = new Map<number, number>()
  const pairPlus = new Map<number, number>()
  let maxPositiveKern = 0
  for (const file of src.files) {
    const base = fontkit.create(readFileSync(file)) as unknown as FontkitFont
    const font = src.variation ? base.getVariation(src.variation) : base
    const upm = base.unitsPerEm
    for (const cp of base.characterSet) {
      const g = font.glyphForCodePoint(cp)
      if (!g || g.id === 0) continue
      // 切り上げ: 表の値が実寸より小さくならないように
      const w = Math.ceil((g.advanceWidth / upm) * 1000)
      widths.set(cp, Math.max(w, widths.get(cp) ?? 0))
    }
    const chars = PAIR_RANGE.filter((c) => base.hasGlyphForCodePoint(c))
    if (chars.length < 40) continue
    for (const a of chars)
      for (const b of chars) {
        const run = font.layout(String.fromCodePoint(a, b)).advanceWidth
        const plain = font.glyphForCodePoint(a).advanceWidth + font.glyphForCodePoint(b).advanceWidth
        const d = Math.ceil(((run - plain) / upm) * 1000)
        if (d <= 0) continue
        maxPositiveKern = Math.max(maxPositiveKern, d)
        const key = a * 0x10000 + b
        pairPlus.set(key, Math.max(d, pairPlus.get(key) ?? 0))
      }
  }
  return { widths, pairPlus, maxPositiveKern }
}

/**
 * 表: 文字ごとに「どの書体で出ても足りる幅」= 書体ごとの幅の最大。どれかの書体が字形を持たない文字は、
 * その書体では代わりの書体（1em とみなす）で出るので 1000。1000 でない文字だけを残す。
 */
export function mergeWidths(tables: Map<number, number>[]): Map<number, number> {
  const all = new Set<number>()
  for (const t of tables) for (const cp of t.keys()) all.add(cp)
  const out = new Map<number, number>()
  for (const cp of [...all].sort((a, b) => a - b)) {
    let best = 0
    for (const t of tables) best = Math.max(best, t.get(cp) ?? 1000)
    if (best !== 1000) out.set(cp, best)
  }
  return out
}

/**
 * 書体のファイルの版（SPEC v06 3a 章 R8）: 書体ごとに、ファイル名と中身の SHA-256 を並べたものの SHA-256。
 * 表はこの値と結ぶ。ファイルが1つでも替われば値が変わり、test/pins.test.ts が落ちる（→ bun run metrics）。
 */
export function sourceHashes(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of fontSources()) {
    const h = createHash('sha256')
    for (const f of s.files) {
      const name = f.slice(f.lastIndexOf('/') + 1)
      h.update(`${name}\0${createHash('sha256').update(readFileSync(f)).digest('hex')}\n`)
    }
    out[s.key] = h.digest('hex')
  }
  return out
}

/** 表のファイルの中身を作る（テストが、今の書体のファイルから作り直したものと比べる）。 */
export function generate(): {
  text: string
  log: string[]
  advances: number[]
  pairPlus: number[]
  maxPositiveKern: number
  hashes: Record<string, string>
} {
  const log: string[] = []
  const sources = fontSources()
  const read = sources.map((s) => ({ s, ...readWidths(s) }))
  for (const r of read)
    log.push(`${r.s.key}: files=${r.s.files.length} glyphs=${r.widths.size} maxKern+=${r.maxPositiveKern}`)
  const merged = mergeWidths(read.map((r) => r.widths))
  const flat: number[] = []
  for (const [cp, w] of merged) flat.push(cp, w)
  const maxKern = Math.max(...read.map((r) => r.maxPositiveKern))
  const plus = new Map<number, number>()
  for (const r of read) for (const [cp, d] of r.pairPlus) plus.set(cp, Math.max(d, plus.get(cp) ?? 0))
  const plusFlat: number[] = []
  for (const key of [...plus.keys()].sort((a, b) => a - b))
    plusFlat.push(Math.floor(key / 0x10000), key % 0x10000, plus.get(key)!)
  log.push(`merged: non-1em=${merged.size} maxPositiveKern=${maxKern} widenedPairs=${plus.size}`)
  const plusLines: string[] = []
  for (let i = 0; i < plusFlat.length; i += 24) plusLines.push(`  ${plusFlat.slice(i, i + 24).join(', ')},`)
  const lines: string[] = []
  for (let i = 0; i < flat.length; i += 24) lines.push(`  ${flat.slice(i, i + 24).join(', ')},`)
  const hashes = sourceHashes()
  const text = `// 自動で作ったファイル。手で直さない。作り方: cd packages/board && bun run metrics
// 中身は、書体のファイルから取り出した「文字ごとの送り幅」の、書体どうしの最大。単位は 1em の千分率（切り上げ）。
// 表に無い文字は 1em（1000）として扱う。元の書体はどれも SIL Open Font License 1.1。ここにあるのは寸法の数字だけで、
// 字形は入っていない。
${sources.map((s) => `//   - ${s.label}`).join('\n')}

/** 1em でない文字の幅。[文字コード, 千分率, 文字コード, 千分率, ...]。文字コードの小さい順。 */
export const ADVANCES: readonly number[] = [
${lines.join('\n')}
]

/**
 * 2文字を並べると、1つずつの幅の和より広がる組（カーニングと、文脈で替わる字形）。[左, 右, 千分率, ...]。
 * 書体ごとの最大。ASCII と Latin-1 の印字できる字どうしの組だけを調べた。
 */
export const PAIR_PLUS: readonly number[] = [
${plusLines.join('\n')}
]

/** 1組あたりの広がりの最大（参考）。 */
export const MAX_POSITIVE_KERN = ${maxKern}

/**
 * この表を作った書体のファイルの版（書体ごとの SHA-256。scripts/build-font-metrics.ts の sourceHashes）。
 * 書体のファイルが替わると、test/pins.test.ts が落ちる。表を作り直すまで、見積もりは古い書体のまま。
 */
export const FONT_SOURCES_SHA256: Readonly<Record<string, string>> = ${JSON.stringify(hashes)}
`
  return { text, log, advances: flat, pairPlus: plusFlat, maxPositiveKern: maxKern, hashes }
}

if (import.meta.main) {
  const { text, log } = generate()
  for (const l of log) console.log(l)
  const out = join(PKG, 'src', 'font-metrics.generated.ts')
  writeFileSync(out, text)
  // リポジトリの書式（biome）にそろえる。中身の数字は変わらない（test/pins.test.ts は数字で比べる）
  Bun.spawnSync(['bunx', 'biome', 'format', '--write', out], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' })
  console.log('wrote src/font-metrics.generated.ts', text.length, 'bytes')
}
