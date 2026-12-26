// ブラウザーのテストの見本の PDF を作る（TD-3。SPEC_files_v02 の S4。自作のもの）。作ったファイルはリポジトリに置く
// （テストのたびには作らない。スキャンの絵に macOS の `sips` を使うため）。
//
//   bun packages/content/e2e/pdf/make-samples.ts      → packages/content/e2e/pdf/fixtures/ に 3 本
//
// - ja-noembed.pdf   日本語。書体を埋め込まない Type0（Adobe-Japan1、UniJIS-UCS2-H）。描くには cMap が要る（/pdfjs/cmaps/）。
// - scan.pdf         スキャン風の絵だけ。1 ページ目 JPEG（DCTDecode）、2 ページ目 JPEG 2000（JPXDecode。/pdfjs/wasm/openjpeg.wasm を通す）。
// - pages-100.pdf    100 ページ。各ページに英字（Helvetica。埋め込みなし → 標準の書体は配らないので、システムの書体）と日本語（埋め込みなし）。
//
// 50 MiB の見本はリポジトリに入れない（TD-0 (1) の試作で、3つのエンジンで描けることを確かめた）。

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addJapaneseFont, addPage, finish, flate, PdfWriter, ucs2hex } from './pdf-writer'

const OUT = join(import.meta.dir, 'fixtures')
const TMP = join(OUT, '.tmp')

/** 24 ビットの BMP（sips に渡す）。 */
function bmp24(width: number, height: number, pixel: (x: number, y: number) => number): Uint8Array {
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const size = 54 + rowSize * height
  const b = new Uint8Array(size)
  const dv = new DataView(b.buffer)
  b[0] = 0x42
  b[1] = 0x4d
  dv.setUint32(2, size, true)
  dv.setUint32(10, 54, true)
  dv.setUint32(14, 40, true)
  dv.setInt32(18, width, true)
  dv.setInt32(22, height, true)
  dv.setUint16(26, 1, true)
  dv.setUint16(28, 24, true)
  dv.setUint32(34, rowSize * height, true)
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * rowSize
    for (let x = 0; x < width; x++) {
      const v = pixel(x, y)
      b[row + x * 3] = v
      b[row + x * 3 + 1] = v
      b[row + x * 3 + 2] = v
    }
  }
  return b
}

/** スキャン風: 薄い灰の紙に、字の行のような黒い帯と、少しの雑音。 */
function scanLike(width: number, height: number): Uint8Array {
  let s = 7
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
  return bmp24(width, height, (x, y) => {
    const margin = width * 0.1
    const top = height * 0.1
    const line = Math.floor((y - top) / 14)
    const inLine = (y - top) % 14 < 6 && y > top && y < height * 0.9
    const lineEnd = width - margin - ((line * 7919) % 5) * width * 0.08
    if (inLine && x > margin && x < lineEnd && (Math.floor((x - margin) / 5) * 31 + line * 17) % 11 !== 0 && x % 5 < 4)
      return 40 + rnd() * 50
    return 232 + rnd() * 18
  })
}

function sips(src: string, format: 'jpeg' | 'jp2', dst: string, quality: number) {
  const r = spawnSync('sips', ['-s', 'format', format, '-s', 'formatOptions', String(quality), src, '--out', dst], {
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`sips failed (macOS only): ${r.stderr}`)
  return new Uint8Array(readFileSync(dst))
}

function jaNoEmbed(): Uint8Array {
  const w = new PdfWriter()
  const pages = w.reserve()
  const goth = addJapaneseFont(w, 'KozGoPr6N-Medium')
  const min = addJapaneseFont(w, 'KozMinPr6N-Regular')
  const lines: [string, number, string][] = [
    ['F1', 28, 'PDF の枠の見本'],
    ['F2', 16, 'これは書体を埋め込んでいない日本語の見本です。'],
    ['F2', 16, '字の層を選んで写せるかを確かめます。'],
    ['F1', 16, '東京都・大阪府・京都府、二〇二六年十二月六日。'],
  ]
  let y = 760
  const ops = ['BT']
  for (const [f, size, text] of lines) {
    ops.push(`/${f} ${size} Tf 1 0 0 1 60 ${y} Tm ${ucs2hex(text)} Tj`)
    y -= size * 2.2
  }
  ops.push('ET')
  const page = addPage(w, pages, `<< /Font << /F1 ${goth} 0 R /F2 ${min} 0 R >> >>`, flate(ops.join('\n')))
  return finish(w, [page], pages)
}

function scan(): Uint8Array {
  const W = 496
  const H = 702 // A4 を 60dpi
  mkdirSync(TMP, { recursive: true })
  writeFileSync(join(TMP, 'scan.bmp'), scanLike(W, H))
  const jpg = sips(join(TMP, 'scan.bmp'), 'jpeg', join(TMP, 'scan.jpg'), 40)
  const jp2 = sips(join(TMP, 'scan.bmp'), 'jp2', join(TMP, 'scan.jp2'), 25)
  const w = new PdfWriter()
  const pages = w.reserve()
  const im1 = w.add({
    dict: `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode >>`,
    stream: jpg,
  })
  const im2 = w.add({
    dict: `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /Filter /JPXDecode >>`,
    stream: jp2,
  })
  const p1 = addPage(w, pages, `<< /XObject << /Im1 ${im1} 0 R >> >>`, flate('q 595 0 0 842 0 0 cm /Im1 Do Q'))
  const p2 = addPage(w, pages, `<< /XObject << /Im2 ${im2} 0 R >> >>`, flate('q 595 0 0 842 0 0 cm /Im2 Do Q'))
  return finish(w, [p1, p2], pages)
}

function pages100(): Uint8Array {
  const w = new PdfWriter()
  const pages = w.reserve()
  const helv = w.add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const ja = addJapaneseFont(w, 'KozGoPr6N-Medium')
  const refs: number[] = []
  for (let i = 1; i <= 100; i++) {
    const ops = ['BT', `/H 24 Tf 1 0 0 1 60 770 Tm (Page ${i} of 100) Tj`]
    ops.push(`/J 14 Tf 1 0 0 1 60 730 Tm ${ucs2hex(`${i} ページ目です。`)} Tj`)
    for (let l = 0; l < 20; l++)
      ops.push(
        `/H 10 Tf 1 0 0 1 60 ${700 - l * 20} Tm (Line ${l + 1}: The quick brown fox jumps over the lazy dog.) Tj`,
      )
    ops.push('ET')
    refs.push(addPage(w, pages, `<< /Font << /H ${helv} 0 R /J ${ja} 0 R >> >>`, flate(ops.join('\n'))))
  }
  return finish(w, refs, pages)
}

if (import.meta.main) {
  mkdirSync(OUT, { recursive: true })
  const made: Record<string, Uint8Array> = {
    'ja-noembed.pdf': jaNoEmbed(),
    'scan.pdf': scan(),
    'pages-100.pdf': pages100(),
  }
  rmSync(TMP, { recursive: true, force: true })
  for (const [name, bytes] of Object.entries(made)) {
    writeFileSync(join(OUT, name), bytes)
    console.log(`${name}\t${bytes.length} bytes`)
  }
}
