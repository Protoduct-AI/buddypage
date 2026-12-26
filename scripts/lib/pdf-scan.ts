// PDF の中の文字を、公開してはいけない文字の探し（scripts/oss-boundary.ts の scanPublic）に渡す形に読む（TD-3。
// レビュー1回目の必須1・2回目・3回目の必須）。**読み切れないものは、読めないこと自体を問題として返す（fail-closed）。**
//
// **知っている限り（SPEC_files_v02 の 0a）:**
// - 主の門は、この読み手ではなく、見本の PDF の SHA-256 の固定（scripts/export-oss.ts の PDF_FIXTURE_HASHES）。一覧に
//   無い PDF・ハッシュの違う PDF は、ここで読めても通らない。この読み手は2つめの守り。
// - 絵の縮め方（DCT・JPX・CCITT・JBIG2）の流れの中は読まない。スキャンの PDF の絵に書いた字は、この検査には見えない
//   （見本の scan.pdf は絵だけの PDF。だからハッシュで固定する）。
// - 字の形（書体の字形・線で描いた字）で見せる字、PDF の頭が 1,024 バイトより後ろにあるファイルは見ていない。
// - 書体の読み替えは、許すものの一覧（/Encoding は /WinAnsiEncoding と /UniJIS-UCS2-H の名前だけ）で止める。
// - レビュー4回目で見つかった、この読み手が見逃す形（固定の外なので、書き出しは pdf-not-pinned で止まる。直していない）:
//   1. UCS-2 の文字列の長さが奇数だと UTF-16BE で読まない（例: Type0・/UniJIS-UCS2-H で `<005A…7800> Tj`。pdf.js は
//      "Zorblax\u0000" を出す）。
//   2. 頭が FF FE・FE FF の文字列は UTF-16 だけで読み、UTF-8・Latin-1 の読みをしない（例: /WinAnsiEncoding で
//      `<FFFE5A6F72626C6178> Tj`。pdf.js は "ÿþZorblax"）。
//   3. /Length が間接の参照のとき長さを確かめない（縮めていない流れの途中に endstream を置くと、その後ろを見逃す）。
//   4. Type0 の確かめは入力によって二乗の時間がかかる（2 MB で約16秒）。深い入れ子は再帰の上限で例外（止まる側）。
//
// - PDF の頭が 1,024 バイトより後ろのファイルは PDF と見なさないが、pdf.js はそれも開く（下の looksLikePdf の限り）。
//
// - 流れ（stream）の縮め方は、無しか FlateDecode だけを読む。ほかの縮め方（ASCIIHex・ASCII85・LZW・RunLength・Crypt、
//   重ねたもの、間接の参照で書いたもの）は問題。DCT・JPX・CCITT・JBIG2 は、辞書に /Subtype /Image がある流れだけ。
// - FlateDecode がほどけない（壊れた・切れた・調べの数が合わない）、ほどいた大きさが PDF_INFLATE_LIMIT を越える、
//   予測子（/Predictor）付き、endstream が無い、閉じない文字列も問題。
// - /Encrypt があれば問題（暗号の中は読めない）。
// - 字は、16 進の文字列 `<...>`（空白・奇数の桁も）と字の文字列 `(...)`（逃がし・入れ子の括弧も）を、1つずつと、
//   BT..ET の中・TJ の配列の中でつないだもの（`[(Zor) -20 (blax)] TJ`、1字ずつの Tj）の両方で読む。読み方は UTF-8・
//   Latin-1・UTF-16BE（BOM FE FF）・BOM の無い UCS-2。
// - 字を読むのは、流れの外（辞書）と、縮め方が無しか FlateDecode の流れの中身（ほどいた後。/Subtype /Image でも読む。
//   pdf.js は /Contents の流れの名札を見ないため）。画像の縮め方の流れの中は字として読まない（生のバイトは、呼ぶ側が
//   UTF-8・Latin-1 でも探す）。予測子（/Predictor）付きの FlateDecode は、名札によらず問題。
// - 字句の読みは1回の前向きの読み（endstream が無ければ、そこでやめる）。ただし Type0 の確かめは上の限り4のとおり。
// - 書体の符号で字を読み替える書き方（/ToUnicode・/Differences・埋め込んだ書体・Type3・許す名前でない /Encoding）は、
//   バイトのとおりの字にならないので問題（3回目の必須。Chromium の page.pdf() の Identity-H もここで止まる）。
// - 流れの辞書は、pdf.js と同じく鍵と値の組で読む。直に書いた /Length が endstream と合わないもの、縮めていない流れの中に
//   obj・endobj・stream の語があるもの、ほどいた大きさの合計が PDF_TOTAL_INFLATE_LIMIT を越えるものも問題。

import { inflateSync } from 'node:zlib'

/** FlateDecode をほどいた大きさの上限（1つの流れごと）。越えるものは読めない（問題）。 */
export const PDF_INFLATE_LIMIT = 64 * 1024 * 1024

/** 画像の流れだけに許す縮め方。 */
const IMAGE_FILTERS = new Set(['DCTDecode', 'JPXDecode', 'CCITTFaxDecode', 'JBIG2Decode'])

/** 1バイトを1字に（0x80〜0x9f も、そのままの字。TextDecoder の latin1 は windows-1252 なので使わない）。 */
export const latin1 = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')

/**
 * PDF か（頭の 1,024 バイトの中に `%PDF-`。pdf.js も、この範囲で頭を探す）。拡張子は見ない。
 * 限り: 頭の 1,024 バイトより後ろに `%PDF-` を置いたファイルは PDF と見なさない。pdf.js 6.5 は、頭が無い PDF や
 * 頭が後ろにある PDF も開く（レビュー4回目で確かめた）。見本は SHA-256 の固定が主の門。
 */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return latin1(bytes.subarray(0, 1024)).includes('%PDF-')
}

type Tok =
  | { k: 'name'; v: string }
  | { k: 'str'; b: number[] }
  | { k: 'kw'; v: string }
  | { k: '<<' | '>>' | '[' | ']' }

const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32
const DELIMS = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)))
const isRegular = (c: number) => !isWhite(c) && !DELIMS.has(c)
const hexVal = (c: number) =>
  c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1

/** 1回の前向きの読みで、字句に分ける（pdf.js の Lexer に合わせる）。閉じない文字列は problems に足す。 */
function tokenize(s: string, problems: string[]): Tok[] {
  const out: Tok[] = []
  const n = s.length
  let i = 0
  while (i < n) {
    const c = s.charCodeAt(i)
    if (isWhite(c)) {
      i++
    } else if (c === 37 /* % */) {
      while (i < n && s.charCodeAt(i) !== 10 && s.charCodeAt(i) !== 13) i++
    } else if (c === 40 /* ( */) {
      const b: number[] = []
      let depth = 1
      i++
      while (i < n) {
        const ch = s.charCodeAt(i)
        if (ch === 92 /* \ */) {
          const e = s.charCodeAt(i + 1)
          i += 2
          if (Number.isNaN(e)) break
          if (e === 110) b.push(10)
          else if (e === 114) b.push(13)
          else if (e === 116) b.push(9)
          else if (e === 98) b.push(8)
          else if (e === 102) b.push(12)
          else if (e >= 48 && e <= 55) {
            let v = e - 48
            for (let k = 0; k < 2 && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 55; k++)
              v = v * 8 + s.charCodeAt(i++) - 48
            b.push(v & 0xff)
          } else if (e === 13) {
            if (s.charCodeAt(i) === 10) i++
          } else if (e !== 10) b.push(e & 0xff)
          continue
        }
        i++
        if (ch === 40) depth++
        else if (ch === 41 && --depth === 0) break
        b.push(ch & 0xff)
      }
      if (depth > 0) problems.push('a string is not closed')
      out.push({ k: 'str', b })
    } else if (c === 60 /* < */) {
      if (s.charCodeAt(i + 1) === 60) {
        out.push({ k: '<<' })
        i += 2
        continue
      }
      // pdf.js は 16 進でない字を飛ばして読み続ける。同じにする（飛ばした字で隠せないように）。
      const b: number[] = []
      let hi = -1
      i++
      while (i < n && s.charCodeAt(i) !== 62) {
        const v = hexVal(s.charCodeAt(i++))
        if (v < 0) continue
        if (hi < 0) hi = v
        else {
          b.push(hi * 16 + v)
          hi = -1
        }
      }
      if (i >= n) problems.push('a hex string is not closed')
      if (hi >= 0) b.push(hi * 16)
      i++
      out.push({ k: 'str', b })
    } else if (c === 62 /* > */) {
      if (s.charCodeAt(i + 1) === 62) {
        out.push({ k: '>>' })
        i += 2
      } else i++
    } else if (c === 91) {
      out.push({ k: '[' })
      i++
    } else if (c === 93) {
      out.push({ k: ']' })
      i++
    } else if (c === 47 /* / */) {
      i++
      const start = i
      while (i < n && isRegular(s.charCodeAt(i))) i++
      const v = s
        .slice(start, i)
        .replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
      out.push({ k: 'name', v })
    } else if (isRegular(c)) {
      const start = i
      while (i < n && isRegular(s.charCodeAt(i))) i++
      out.push({ k: 'kw', v: s.slice(start, i) })
    } else i++ // { }
  }
  return out
}

/** バイトを文字に（頭が FE FF なら UTF-16BE、FF FE なら UTF-16LE。そうでなければ UTF-8・Latin-1 と、BOM の無い UCS-2）。 */
function decodeBytes(bytes: number[]): string[] {
  const u = Uint8Array.from(bytes)
  if (u.length >= 2 && u[0] === 0xfe && u[1] === 0xff)
    return [new TextDecoder('utf-16be', { fatal: false }).decode(u.subarray(2))]
  if (u.length >= 2 && u[0] === 0xff && u[1] === 0xfe)
    return [new TextDecoder('utf-16le', { fatal: false }).decode(u.subarray(2))]
  const out = [new TextDecoder('utf-8', { fatal: false }).decode(u), latin1(u)]
  if (u.length >= 2 && u.length % 2 === 0) out.push(new TextDecoder('utf-16be', { fatal: false }).decode(u))
  return out
}

/** 配列の後ろに足す（`push(...b)` は長い文字列で RangeError になるので、1つずつ）。 */
const append = (to: number[], b: number[]) => {
  for (const x of b) to.push(x)
}

/**
 * 字句から字を読む（1つずつと、BT..ET の中・配列の中でつないだもの）。つなぐ先は、今の BT..ET と、いちばん外の配列の
 * 2つだけ（入れ子の配列ごとに写さない。どの入力でも長さに比例する）。
 */
function tokenStrings(toks: Tok[]): string[] {
  const out: string[] = []
  let inText: number[] | null = null
  let arr: number[] | null = null
  let depth = 0
  for (const t of toks) {
    if (t.k === 'str') {
      out.push(...decodeBytes(t.b))
      if (inText) append(inText, t.b)
      if (arr) append(arr, t.b)
    } else if (t.k === 'kw' && t.v === 'BT') {
      if (inText && inText.length > 0) out.push(...decodeBytes(inText))
      inText = []
    } else if (t.k === 'kw' && t.v === 'ET' && inText) {
      out.push(...decodeBytes(inText))
      inText = null
    } else if (t.k === '[') {
      if (depth++ === 0) arr = []
    } else if (t.k === ']' && depth > 0) {
      if (--depth === 0 && arr) {
        if (arr.length > 0) out.push(...decodeBytes(arr))
        arr = null
      }
    }
  }
  if (inText && inText.length > 0) out.push(...decodeBytes(inText))
  if (arr && arr.length > 0) out.push(...decodeBytes(arr))
  return out.map((s) => s.replace(/\r/g, '\n'))
}

/** 辞書・配列の中の1つの値（pdf.js の Parser.getObj に合わせる。`n g R` は参照）。 */
type Val =
  | { t: 'name'; v: string }
  | { t: 'ref' }
  | { t: 'num'; v: string }
  | { t: 'other' }
  | { t: 'array'; items: Val[]; closed: boolean }
  | { t: 'dict'; entries: Map<string, Val>; closed: boolean }

const isInt = (t: Tok | undefined): t is { k: 'kw'; v: string } => t?.k === 'kw' && /^\d+$/.test(t.v)

/** toks[i] から1つの値を読む。[値, 次の位置]。 */
function readVal(toks: Tok[], i: number): [Val, number] {
  const t = toks[i]
  if (!t) return [{ t: 'other' }, i + 1]
  if (t.k === 'name') return [{ t: 'name', v: t.v }, i + 1]
  if (t.k === 'kw') {
    const g = toks[i + 1]
    const r = toks[i + 2]
    if (isInt(t) && isInt(g) && r?.k === 'kw' && r.v === 'R') return [{ t: 'ref' }, i + 3]
    return [{ t: 'num', v: t.v }, i + 1]
  }
  if (t.k === '[') {
    const items: Val[] = []
    let j = i + 1
    while (j < toks.length && toks[j]?.k !== ']') {
      const [v, next] = readVal(toks, j)
      items.push(v)
      j = next
    }
    return [{ t: 'array', items, closed: j < toks.length }, j + 1]
  }
  if (t.k === '<<') return readDict(toks, i)
  return [{ t: 'other' }, i + 1]
}

/** toks[i] が `<<` の辞書を、鍵と値の組で読む（鍵の位置に名前でないものがあれば、pdf.js と同じく1つ飛ばす。後の鍵が勝つ）。 */
function readDict(toks: Tok[], i: number): [Val, number] {
  const entries = new Map<string, Val>()
  let j = i + 1
  while (j < toks.length && toks[j]?.k !== '>>') {
    const key = toks[j] as Tok
    if (key.k !== 'name') {
      j++
      continue
    }
    const [v, next] = readVal(toks, j + 1)
    entries.set(key.v, v)
    j = next
  }
  return [{ t: 'dict', entries, closed: j < toks.length }, j + 1]
}

/** 値の中に、1 でない /Predictor があるか（参照で書いたものは、分からないので有りとする）。 */
function hasPredictor(v: Val | undefined): boolean {
  if (!v) return false
  if (v.t === 'ref') return true
  if (v.t === 'array') return v.items.some(hasPredictor)
  if (v.t !== 'dict') return false
  const p = v.entries.get('Predictor')
  if (p && !(p.t === 'num' && p.v === '1')) return true
  return [...v.entries.values()].some((x) =>
    x.t === 'dict' || x.t === 'array' || x.t === 'ref' ? hasPredictor(x) : false,
  )
}

interface StreamDict {
  filters: string[] | null
  subtype: string | null
  predictor: boolean
  /** 直に書いた /Length（参照なら null）。 */
  length: number | null
}

/** 字句の終わりにある辞書（流れの辞書）を読む。無ければ null。 */
function lastDict(toks: Tok[]): StreamDict | null {
  if (toks[toks.length - 1]?.k !== '>>') return null
  let depth = 0
  let start = -1
  for (let i = toks.length - 1; i >= 0; i--) {
    const k = toks[i]?.k
    if (k === '>>') depth++
    else if (k === '<<' && --depth === 0) {
      start = i
      break
    }
  }
  if (start < 0) return null
  const [d] = readDict(toks, start)
  if (d.t !== 'dict') return null
  const f = d.entries.get('Filter')
  let filters: string[] | null
  if (f === undefined || (f.t === 'num' && f.v === 'null')) filters = []
  else if (f.t === 'name') filters = [f.v]
  else if (f.t === 'array' && f.closed && f.items.every((x) => x.t === 'name'))
    filters = f.items.map((x) => (x as { v: string }).v)
  else filters = null
  const sub = d.entries.get('Subtype')
  const len = d.entries.get('Length')
  return {
    filters,
    subtype: sub?.t === 'name' ? sub.v : null,
    predictor: hasPredictor(d.entries.get('DecodeParms')) || hasPredictor(d.entries.get('DP')),
    length: len?.t === 'num' && /^\d+$/.test(len.v) ? Number(len.v) : null,
  }
}

/**
 * 字の読み替え（書体の符号）で、バイトのとおりでない字になる書き方。これがあれば、中の字を読み切れない（問題）。
 * /ToUnicode（字の番号 → 字の表。Chromium の page.pdf() の Identity-H もこれ）、/Differences（符号の差し替え）、
 * 埋め込んだ書体（書体の中の符号の表）、Type3 の書体と /CharProcs（字の形を命令で描く）。
 */
const FONT_REMAP_NAMES = new Set([
  'ToUnicode',
  'Differences',
  'FontFile',
  'FontFile2',
  'FontFile3',
  'CharProcs',
  'Type3',
])

/**
 * 許す /Encoding（名前で書いたものだけ。許すものの一覧。SPEC_files_v02 の 0a の B）。今の見本が使う2つだけ:
 * WinAnsiEncoding（1バイトのラテン字）と UniJIS-UCS2-H（バイトが UCS-2）。ほかの名前（Identity-H・V など）、参照、
 * 辞書（/Differences）は問題。
 */
export const PDF_ALLOWED_ENCODINGS = new Set(['WinAnsiEncoding', 'UniJIS-UCS2-H'])

/** ほどいた大きさの、PDF 全体の上限。越えるものは読めない（問題）。 */
export const PDF_TOTAL_INFLATE_LIMIT = 128 * 1024 * 1024

/** 縮めていない流れの中に、PDF の物の区切りの語があるか（/Length と endstream のずれで、流れの外の物を隠す手）。 */
const hasObjectKeywords = (toks: Tok[]) =>
  toks.some((t) => t.k === 'kw' && (t.v === 'obj' || t.v === 'endobj' || t.v === 'stream' || t.v === 'endstream'))

/**
 * PDF を読む。`text` は探す字（ほどいた流れの中身と、読んだ字。改行で区切る）。`problems` は読み切れない理由（1つでも
 * あれば、書き出さない・見張りが拒む）。
 */
export function scanPdf(bytes: Uint8Array): { text: string; problems: string[] } {
  const raw = latin1(bytes)
  const problems: string[] = []
  const segments: string[] = []
  const tokens: Tok[][] = []
  const re = /(?<![A-Za-z0-9])stream(?![A-Za-z0-9])/g
  let pos = 0
  let inflatedTotal = 0
  for (;;) {
    re.lastIndex = pos
    const m = re.exec(raw)
    if (!m) break
    const head = tokenize(raw.slice(pos, m.index), problems)
    tokens.push(head)
    const dict = lastDict(head)
    // pdf.js と同じく、stream の後ろの行の終わりまで飛ばす。
    let start = m.index + 6
    while (start < raw.length && raw[start] !== '\r' && raw[start] !== '\n') start++
    if (raw[start] === '\r') start++
    if (raw[start] === '\n') start++
    const end = raw.indexOf('endstream', start)
    if (end < 0) {
      problems.push('a stream has no endstream')
      pos = raw.length
      break
    }
    pos = end + 9
    const data = bytes.subarray(start, end)
    if (!dict) {
      problems.push('a stream has no dictionary')
      continue
    }
    // 直に書いた /Length は、endstream の前（行の終わりの空白だけを残して）と合うこと（pdf.js は /Length を使う）。
    if (dict.length !== null && (dict.length > data.length || /[^\s]/.test(raw.slice(start + dict.length, end))))
      problems.push('a stream /Length does not match endstream')
    const image = dict.subtype === 'Image'
    const f = dict.filters
    if (f === null) problems.push('a stream /Filter is not a name or an array of names')
    else if (f.length === 0) {
      const seg = latin1(data)
      if (hasObjectKeywords(tokenize(seg, [])))
        problems.push('an uncompressed stream contains obj/endobj/stream keywords')
      segments.push(seg)
    } else if (f.length === 1 && f[0] === 'FlateDecode') {
      let inflated: Uint8Array | null = null
      const room = PDF_TOTAL_INFLATE_LIMIT - inflatedTotal
      try {
        inflated = new Uint8Array(
          inflateSync(data, { maxOutputLength: Math.max(1, Math.min(PDF_INFLATE_LIMIT, room)) }),
        )
        inflatedTotal += inflated.length
      } catch (e) {
        problems.push(
          !(e instanceof RangeError)
            ? 'a FlateDecode stream does not inflate'
            : room < PDF_INFLATE_LIMIT
              ? `the FlateDecode streams are larger than ${PDF_TOTAL_INFLATE_LIMIT} bytes in total`
              : `a FlateDecode stream is larger than ${PDF_INFLATE_LIMIT} bytes`,
        )
      }
      // /Subtype /Image・/Type /XRef でも読む（pdf.js は /Contents の流れの種類を見ないので、名札で読まずに済ませない）。
      if (dict.predictor) problems.push('a FlateDecode stream has a /Predictor')
      else if (inflated) segments.push(latin1(inflated))
    } else if (image && f.length === 1 && IMAGE_FILTERS.has(f[0] as string)) {
      // 画像の縮め方（中は字として読まない）。
    } else problems.push(`a ${image ? 'image ' : ''}stream uses /Filter ${f.map((x) => `/${x}`).join(' ')}`)
  }
  tokens.push(tokenize(raw.slice(pos), problems))
  for (const s of segments) tokens.push(tokenize(s, problems))
  for (const ts of tokens) {
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i] as Tok
      if (t.k !== 'name') continue
      if (t.v === 'Encrypt') problems.push('the PDF is encrypted')
      else if (FONT_REMAP_NAMES.has(t.v)) problems.push(`a font uses /${t.v} (text is not the bytes as written)`)
      else if (t.v === 'Encoding') {
        const next = ts[i + 1]
        if (next?.k !== 'name' || !PDF_ALLOWED_ENCODINGS.has(next.v))
          problems.push(
            `a font /Encoding is not one of the allowed names (${next?.k === 'name' ? `/${next.v}` : (next?.k ?? 'none')})`,
          )
      }
    }
  }
  // /Type0 の書体は、許す名前の /Encoding を持つこと（無いときの読み替えを当てにしない）。
  let type0 = 0
  for (const ts of tokens) {
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i] as Tok
      if (t.k !== 'name' || t.v !== 'Type0') continue
      if (++type0 > 1000) {
        problems.push('too many /Type0 fonts')
        break
      }
      let depth = 0
      let start = -1
      for (let j = i; j >= 0; j--) {
        const k = ts[j]?.k
        if (k === '>>') depth++
        else if (k === '<<' && depth-- === 0) {
          start = j
          break
        }
      }
      const d = start >= 0 ? readDict(ts, start)[0] : null
      const enc = d?.t === 'dict' ? d.entries.get('Encoding') : undefined
      if (enc?.t !== 'name' || !PDF_ALLOWED_ENCODINGS.has(enc.v))
        problems.push('a /Type0 font has no allowed /Encoding')
    }
  }
  const strings = tokens.flatMap(tokenStrings)
  return { text: [...segments, ...strings].join('\n'), problems: [...new Set(problems)] }
}
