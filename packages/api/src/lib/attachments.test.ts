// ファイルの種類の判定・断る一覧・名前の掃除・返す種類の表（TD-1。SPEC_files_v02 の 5.2・5.3・6.2、S5・S6）。
// **断る一覧（中身・名前の終わり）は、全部をここで通す**（一覧に足したら、ここでも当たる）。

import { describe, expect, test } from 'bun:test'
import {
  FALLBACK_FILE_NAME,
  IMAGE_MEDIA_TYPES,
  MP4_VIDEO_BRANDS,
  REFUSED_EXECUTABLE_HEADS,
  REFUSED_EXTENSIONS,
  REFUSED_MARKUP_HEADS,
  cleanUploadName,
  deliveryOf,
  encodeFilenameStar,
  fileClassOf,
  refusedByName,
  sniffFile,
  sniffImage,
} from './attachments'

const enc = (s: string) => new TextEncoder().encode(s)
const cat = (...parts: (Uint8Array | number[])[]) => {
  const all = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)))
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of all) {
    out.set(p, at)
    at += p.length
  }
  return out
}
/** ISO の箱（`ftyp` と主の種類）。 */
const ftyp = (brand: string) => cat([0, 0, 0, 0x18], enc('ftyp'), enc(brand), [0, 0, 0, 0], enc('isommp41'))
/** EBML の頭と DocType。 */
const ebml = (docType: string) =>
  cat([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x80 | docType.length], enc(docType))
const utf16 = (s: string, little: boolean) => {
  const out = new Uint8Array(2 + s.length * 2)
  out.set(little ? [0xff, 0xfe] : [0xfe, 0xff])
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    out[2 + i * 2] = little ? c & 0xff : c >> 8
    out[3 + i * 2] = little ? c >> 8 : c & 0xff
  }
  return out
}

const IMAGES: [string, Uint8Array][] = [
  ['image/png', cat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], enc('x'))],
  ['image/jpeg', cat([0xff, 0xd8, 0xff, 0xe0], enc('x'))],
  ['image/gif', enc('GIF89a....')],
  ['image/webp', enc('RIFF\0\0\0\0WEBPVP8 ')],
  ['image/avif', ftyp('avif')],
]

describe('the type comes from the first bytes (5.2)', () => {
  test('the five images are still images (the same answer as the image route)', () => {
    for (const [type, bytes] of IMAGES) {
      expect(sniffImage(bytes)).toBe(type as never)
      expect(sniffFile(bytes)).toEqual({ ok: true, mediaType: type as never, fileClass: 'image' })
    }
    expect(sniffFile(ftyp('avis'))).toEqual({ ok: true, mediaType: 'image/avif', fileClass: 'image' })
    expect(IMAGE_MEDIA_TYPES).toHaveLength(5)
  })

  test('PDF: starts with %PDF-', () => {
    expect(sniffFile(enc('%PDF-1.7\n%\xe2\xe3'))).toEqual({ ok: true, mediaType: 'application/pdf', fileClass: 'pdf' })
    // 頭でなければ PDF ではない（そのほか）。
    expect(sniffFile(enc(' %PDF-1.7')).ok && sniffFile(enc(' %PDF-1.7'))).toMatchObject({ fileClass: 'file' })
  })

  test('MP4: every video brand in the list, and 3gp/3g2; QuickTime is qt; M4A and heic are other files', () => {
    for (const brand of MP4_VIDEO_BRANDS) {
      expect(sniffFile(ftyp(brand))).toEqual({ ok: true, mediaType: 'video/mp4', fileClass: 'video' })
    }
    for (const brand of ['3gp4', '3gp5', '3g2a'])
      expect(sniffFile(ftyp(brand))).toMatchObject({ mediaType: 'video/mp4' })
    expect(sniffFile(ftyp('qt  '))).toEqual({ ok: true, mediaType: 'video/quicktime', fileClass: 'video' })
    for (const brand of ['M4A ', 'heic', 'mif1', 'crx ', 'mp4x'])
      expect(sniffFile(ftyp(brand))).toEqual({ ok: true, mediaType: 'application/octet-stream', fileClass: 'file' })
  })

  test('WebM: the EBML head with DocType webm; Matroska (mkv) is another file', () => {
    expect(sniffFile(ebml('webm'))).toEqual({ ok: true, mediaType: 'video/webm', fileClass: 'video' })
    expect(sniffFile(ebml('matroska'))).toMatchObject({ mediaType: 'application/octet-stream' })
    expect(sniffFile(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))).toMatchObject({ mediaType: 'application/octet-stream' })
  })

  test('anything else that is not refused is application/octet-stream (ZIP, text, CSV, unknown bytes)', () => {
    for (const bytes of [
      cat([0x50, 0x4b, 0x03, 0x04], enc('zip')),
      enc('hello, world'),
      enc('a,b\n1,2'),
      new Uint8Array([0, 1, 2]),
    ]) {
      expect(sniffFile(bytes)).toEqual({ ok: true, mediaType: 'application/octet-stream', fileClass: 'file' })
    }
  })

  test('the declared type and the name play no part: only the bytes (an HTML page named .pdf is refused)', () => {
    // sniffFile は名前を受け取らない。HTML の中身はどの名前でも断る（経路のテストでも `.pdf` で確かめる）。
    expect(sniffFile(enc('<!DOCTYPE html><title>x</title>'))).toEqual({ ok: false, reason: 'markup' })
  })
})

describe('refused content: every head in the list (S6)', () => {
  test('each markup head, in any case, after spaces and a BOM, is refused', () => {
    expect(REFUSED_MARKUP_HEADS).toHaveLength(8)
    for (const head of REFUSED_MARKUP_HEADS) {
      const variants = [
        head,
        head.toUpperCase(),
        `  \n\t\r${head}`,
        `\ufeff${head}`, // UTF-8 の BOM（TextEncoder が EF BB BF にする）
      ]
      for (const v of variants) expect(sniffFile(enc(`${v} x="1">`))).toEqual({ ok: false, reason: 'markup' })
      expect(sniffFile(utf16(` ${head}>`, true))).toEqual({ ok: false, reason: 'markup' })
      expect(sniffFile(utf16(` ${head}>`, false))).toEqual({ ok: false, reason: 'markup' })
    }
  })

  test('an SVG with a script is refused, also when it begins with an XML declaration', () => {
    expect(sniffFile(enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toEqual({
      ok: false,
      reason: 'markup',
    })
    expect(sniffFile(enc('<?xml version="1.0"?><svg/>'))).toEqual({ ok: false, reason: 'markup' })
  })

  test('each executable head is refused (MZ, ELF, the four Mach-O marks, #!)', () => {
    expect(REFUSED_EXECUTABLE_HEADS).toHaveLength(7)
    for (const sig of REFUSED_EXECUTABLE_HEADS) {
      expect(sniffFile(cat(sig, enc('rest of the program')))).toEqual({ ok: false, reason: 'executable' })
    }
    expect(sniffFile(enc('#!/bin/sh\nrm -rf /'))).toEqual({ ok: false, reason: 'executable' })
  })

  test('markup that does not start the file is not refused (a text that mentions <html> later)', () => {
    expect(sniffFile(enc('notes: <html> is a tag'))).toMatchObject({ ok: true, fileClass: 'file' })
  })
})

describe('refused names: every extension in the list (S6)', () => {
  test('each extension, in any case, is refused; the last extension decides', () => {
    expect(REFUSED_EXTENSIONS.size).toBe(29)
    for (const ext of REFUSED_EXTENSIONS) {
      expect(refusedByName(`report.${ext}`)).toBe(true)
      expect(refusedByName(`REPORT.${ext.toUpperCase()}`)).toBe(true)
      expect(refusedByName(`archive.zip.${ext}`)).toBe(true)
      // 掃除で末尾の点・空白が消えるので、`a.exe.` や `a.exe ` も断る。
      expect(refusedByName(cleanUploadName(`a.${ext}. . `))).toBe(true)
    }
  })

  test('app installers and disk images are not refused (the provisional decision); double extensions are not either', () => {
    for (const ext of ['dmg', 'pkg', 'apk', 'ipa', 'iso', 'deb', 'rpm', 'pdf', 'mp4', 'zip', 'docx']) {
      expect(refusedByName(`x.${ext}`)).toBe(false)
    }
    expect(refusedByName('a.exe.zip')).toBe(false)
    expect(refusedByName('README')).toBe(false)
  })
})

describe('the name is cleaned (5.3)', () => {
  const RLO = String.fromCodePoint(0x202e)
  const LRI = String.fromCodePoint(0x2066)
  const PDI = String.fromCodePoint(0x2069)
  const RLM = String.fromCodePoint(0x200f)

  test('control characters, path separators and direction characters are removed', () => {
    expect(cleanUploadName(`in\u0000voice\u0007\n.pdf`)).toBe('invoice.pdf')
    expect(cleanUploadName('../../etc/passwd')).toBe('etcpasswd')
    expect(cleanUploadName('C:\\docs\\me\\a.pdf')).toBe('C:docsmea.pdf')
    expect(cleanUploadName(`photo${RLO}gpj.exe`)).toBe('photogpj.exe')
    expect(refusedByName(cleanUploadName(`photo${RLO}gpj.exe`))).toBe(true)
    expect(cleanUploadName(`${LRI}a${PDI}${RLM}.zip`)).toBe('a.zip')
    expect(cleanUploadName('a\u0085b')).toBe('ab')
  })

  test('spaces and dots at both ends are removed; 200 characters at most (by code point); empty is "file"', () => {
    expect(cleanUploadName('  ..report.pdf.. ')).toBe('report.pdf')
    expect([...cleanUploadName('あ'.repeat(300))]).toHaveLength(200)
    expect([...cleanUploadName('😀'.repeat(250))]).toHaveLength(200)
    expect(cleanUploadName(`${'a'.repeat(199)} .pdf`)).toBe('a'.repeat(199))
    for (const empty of ['', '   ', '...', '/\\', null, undefined])
      expect(cleanUploadName(empty)).toBe(FALLBACK_FILE_NAME)
    expect(cleanUploadName('日本語の資料.pdf')).toBe('日本語の資料.pdf')
  })
})

describe('the answer types (6.2, S5)', () => {
  const id = '0123456789abcdef0123456789abcdef'
  test('PDF is always application/octet-stream and attachment, also without ?download=1', () => {
    for (const download of [false, true]) {
      expect(deliveryOf({ mediaType: 'application/pdf', fileName: '見積.pdf', id }, download)).toEqual({
        contentType: 'application/octet-stream',
        contentDisposition: `attachment; filename*=UTF-8''%E8%A6%8B%E7%A9%8D.pdf`,
      })
    }
  })

  test('video and images are inline with their own type; ?download=1 makes them attachments with a name', () => {
    for (const type of ['video/mp4', 'video/quicktime', 'video/webm']) {
      expect(deliveryOf({ mediaType: type, fileName: 'clip.mov', id }, false)).toEqual({
        contentType: type,
        contentDisposition: 'inline',
      })
      expect(deliveryOf({ mediaType: type, fileName: 'clip.mov', id }, true).contentDisposition).toBe(
        `attachment; filename*=UTF-8''clip.mov`,
      )
    }
    for (const type of IMAGE_MEDIA_TYPES) {
      expect(deliveryOf({ mediaType: type, fileName: 'secret-name.png', id }, false)).toEqual({
        contentType: type,
        contentDisposition: 'inline',
      })
      // 画像の名前は出さない（ID の頭から作る）。
      const d = deliveryOf({ mediaType: type, fileName: 'secret-name.png', id }, true).contentDisposition
      expect(d).toStartWith(`attachment; filename*=UTF-8''image-01234567.`)
      expect(d).not.toContain('secret')
    }
  })

  test('other files and unknown stored types (an SVG row from elsewhere) are octet-stream attachments', () => {
    for (const type of ['application/octet-stream', 'image/svg+xml', 'text/html', 'application/zip']) {
      expect(deliveryOf({ mediaType: type, fileName: null, id }, false)).toEqual({
        contentType: 'application/octet-stream',
        contentDisposition: `attachment; filename*=UTF-8''file`,
      })
    }
    expect(fileClassOf('image/svg+xml')).toBe('file')
  })

  test('filename* escapes every character outside letters, digits and -._~ (quotes, spaces, semicolons)', () => {
    expect(encodeFilenameStar(`a "b";c'd(e)*!.pdf`)).toBe(`UTF-8''a%20%22b%22%3Bc%27d%28e%29%2A%21.pdf`)
    expect(encodeFilenameStar('x\r\ny')).toBe(`UTF-8''x%0D%0Ay`)
    expect(/^UTF-8''[A-Za-z0-9\-._~%]*$/.test(encodeFilenameStar('ﾃｽﾄ 😀 <>&.zip'))).toBe(true)
  })
})
