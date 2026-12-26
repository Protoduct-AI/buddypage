// ブラウザーのテストの見本の PDF を、手で組む小さな書き手（TD-3。他人の PDF は使わない）。TD-0 (1) の試作の書き手を
// 小さく直したもの。見本のファイルは make-samples.ts が作ってリポジトリに置き、壊れた・パスワード付き・ページの多すぎる
// PDF は、テストがその場で作る（下の関数）。
import { deflateSync } from 'node:zlib'

type Obj = string | { dict: string; stream: Uint8Array }

const enc = new TextEncoder()

export class PdfWriter {
  private objs: Obj[] = []
  add(o: Obj): number {
    this.objs.push(o)
    return this.objs.length
  }
  set(n: number, o: Obj) {
    this.objs[n - 1] = o
  }
  reserve(): number {
    return this.add('null')
  }
  build(rootRef: number, trailerExtra = ''): Uint8Array {
    const parts: Uint8Array[] = []
    let len = 0
    const push = (b: Uint8Array | string) => {
      const u = typeof b === 'string' ? enc.encode(b) : b
      parts.push(u)
      len += u.length
    }
    push('%PDF-1.7\n%~~~~\n')
    const offsets: number[] = []
    this.objs.forEach((o, i) => {
      offsets.push(len)
      push(`${i + 1} 0 obj\n`)
      if (typeof o === 'string') push(o)
      else {
        push(`${o.dict.replace(/>>\s*$/, '')} /Length ${o.stream.length} >>\nstream\n`)
        push(o.stream)
        push('\nendstream')
      }
      push('\nendobj\n')
    })
    const xref = len
    push(`xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`)
    for (const off of offsets) push(`${String(off).padStart(10, '0')} 00000 n \n`)
    push(
      `trailer\n<< /Size ${this.objs.length + 1} /Root ${rootRef} 0 R ${trailerExtra}>>\nstartxref\n${xref}\n%%EOF\n`,
    )
    const out = new Uint8Array(len)
    let p = 0
    for (const u of parts) {
      out.set(u, p)
      p += u.length
    }
    return out
  }
}

/** 中身の流れ（字の命令）を Flate で縮めて置く。 */
export const flate = (body: string) => ({
  dict: '<< /Filter /FlateDecode >>',
  stream: new Uint8Array(deflateSync(enc.encode(body))),
})

/** UCS-2（BMP の字だけ）の 16 進の文字列。UniJIS-UCS2-H 用。 */
export const ucs2hex = (s: string) =>
  `<${[...s].map((c) => (c.codePointAt(0) ?? 0).toString(16).padStart(4, '0')).join('')}>`

/** 埋め込まない日本語の書体（Type0 + CIDFontType0、Adobe-Japan1、UniJIS-UCS2-H）。描くには cMap が要る。 */
export function addJapaneseFont(w: PdfWriter, baseFont: string): number {
  const desc = w.add(
    `<< /Type /FontDescriptor /FontName /${baseFont} /Flags 4 /FontBBox [-100 -200 1100 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>`,
  )
  const cid = w.add(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${baseFont} /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor ${desc} 0 R /DW 1000 >>`,
  )
  return w.add(
    `<< /Type /Font /Subtype /Type0 /BaseFont /${baseFont}-UniJIS-UCS2-H /Encoding /UniJIS-UCS2-H /DescendantFonts [${cid} 0 R] >>`,
  )
}

export function addPage(w: PdfWriter, pagesRef: number, resources: string, content: Obj, mediaBox = '[0 0 595 842]') {
  const c = w.add(content)
  return w.add(
    `<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox ${mediaBox} /Resources ${resources} /Contents ${c} 0 R >>`,
  )
}

export function finish(w: PdfWriter, pageRefs: number[], pagesRef: number, trailerExtra = ''): Uint8Array {
  w.set(pagesRef, `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(' ')}] /Count ${pageRefs.length} >>`)
  const catalog = w.add(`<< /Type /Catalog /Pages ${pagesRef} 0 R >>`)
  return w.build(catalog, trailerExtra)
}

/** ページだけが多い PDF（各ページは空。`too_many_pages` の確かめ）。 */
export function manyPagesPdf(count: number): Uint8Array {
  const w = new PdfWriter()
  const pages = w.reserve()
  const content = w.add({ dict: '<< >>', stream: enc.encode('') })
  const refs: number[] = []
  for (let i = 0; i < count; i++)
    refs.push(w.add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 200 200] /Contents ${content} 0 R >>`))
  return finish(w, refs, pages)
}

/**
 * パスワードの要る PDF（`password` の確かめ）。標準の暗号の辞書（R2）に、でたらめの /O と /U を置く。空のパスワードでは
 * どちらも合わないので、pdf.js はパスワードを求める（中身を本当に暗号にする必要は無い）。
 */
export function passwordPdf(): Uint8Array {
  const w = new PdfWriter()
  const pages = w.reserve()
  const page = addPage(w, pages, '<< >>', { dict: '<< >>', stream: enc.encode('') })
  const hex = (seed: number) =>
    `<${Array.from({ length: 32 }, (_, i) => ((i * 37 + seed) & 255).toString(16).padStart(2, '0')).join('')}>`
  const encrypt = w.add(`<< /Filter /Standard /V 1 /R 2 /O ${hex(11)} /U ${hex(91)} /P -4 >>`)
  return finish(
    w,
    [page],
    pages,
    `/Encrypt ${encrypt} 0 R /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>] `,
  )
}

/** 頭だけが PDF の、壊れたもの（`broken` の確かめ）。 */
export function brokenPdf(): Uint8Array {
  const bytes = enc.encode(`%PDF-1.7\n${'this is not a pdf body\n'.repeat(40)}`)
  return bytes
}

/**
 * 標準の 14 書体のうち5つ（Helvetica・Times-Roman・Courier・Symbol・ZapfDingbats）を、埋め込まずに使う1ページ。標準の書体は
 * 配らない（src/pdf/files.ts）ので、枠はシステムの書体で描く。書体を取りに行かない・CSP の違反が出ないことの確かめ。
 */
export function standardFontsPdf(): Uint8Array {
  const w = new PdfWriter()
  const pages = w.reserve()
  const fonts = ['Helvetica', 'Times-Roman', 'Courier', 'Symbol', 'ZapfDingbats']
  const refs = fonts.map((name) => w.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} >>`))
  const ops = ['BT']
  ops.push('/F0 24 Tf 1 0 0 1 60 760 Tm (Helvetica sample) Tj')
  ops.push('/F1 24 Tf 1 0 0 1 60 720 Tm (Times sample) Tj')
  ops.push('/F2 24 Tf 1 0 0 1 60 680 Tm (Courier sample) Tj')
  ops.push('/F3 24 Tf 1 0 0 1 60 640 Tm (abgd) Tj')
  ops.push('/F4 24 Tf 1 0 0 1 60 600 Tm (3456) Tj')
  ops.push('ET')
  const resources = `<< /Font << ${refs.map((r, i) => `/F${i} ${r} 0 R`).join(' ')} >> >>`
  const page = addPage(w, pages, resources, flate(ops.join('\n')))
  return finish(w, [page], pages)
}
