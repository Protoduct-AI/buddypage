// 断る関数（SPEC v07 S6）と、時刻の関数（S7）。
//
// **名前は、呼び出し（`名前(`）だけでなく、式の中の語のどこに出ても断る。** 理由（TS-1 で IronCalc 0.9.1 を確かめた）:
//   - IronCalc は、名前とかっこの間の空白（全角の空白 U+3000、NBSP、U+2003、改行を含む）を読み飛ばして、関数として呼ぶ
//     （`=RAND　()` は乱数になる）。
//   - `_xlfn.` を前に付けても同じ関数になる（`=_xlfn.RAND()`、`=_xlfn._xlfn.RAND()`）。`@` を付けても呼ぶ。
//   - 大文字にする時に Unicode の決まりを使う（`=ınfo("system")`。ı は点の無い i で、大文字にすると I）。
//   - 関数を値として渡す形（`=MAKEARRAY(1,1,RAND)`、`=LET(f,RAND,f())`）は、今の版では `#NAME?` だが、版を上げると動きうる。
// だから語ごとに、大文字にした形・NFKC にして大文字にした形・`_xlfn.` などを外した形・`.` で分けた各部分を見て、
// どれか1つでも断る名前なら断る。名前が同じ別のもの（`LET` の変数名 `rand` など）も断るが、それでよい（まれ。断る理由を返す）。

import type { Scan, Word } from './refs'

/**
 * 断る関数の名前（大文字）。乱数（全員で同じ結果にならない）、`INFO`（動かす所で値が違う。画面では "browser"）、外を読む名前
 * （今の版には無い。版を上げたときの備え）、`INDIRECT`・`OFFSET`（S17）。
 * **シートの名前は別**（S15）: `Info!A1`・`'RAND'!A1` のシート名は語として数えない（refs.ts がシート名つきの参照として読む）。
 */
export const FORBIDDEN_FUNCTIONS: readonly string[] = [
  'RAND',
  'RANDBETWEEN',
  'RANDARRAY',
  'INFO',
  'WEBSERVICE',
  'IMPORTDATA',
  'IMPORTXML',
  'IMPORTRANGE',
  'IMPORTHTML',
  'IMPORTFEED',
  'FILTERXML',
  'IMAGE',
  'RTD',
  'CALL',
  'REGISTER.ID',
  // S17（v07 6.7）: 実行の時に作った文字や大きさで、列全体・巨大な範囲を作れる（書く時に範囲を直す S16 が効かない）。
  // TS-1 で確かめた: `=INDIRECT("AB:CD")` と `=OFFSET(A1,0,0,1048576,200)` を1行目に置くと、IronCalc が wasm の中で止まる。
  // `INDIRECT` の指す先は ID で持てない、のも理由。
  'INDIRECT',
  'OFFSET',
]
const FORBIDDEN = new Set(FORBIDDEN_FUNCTIONS)

/** 時刻で値が変わる関数（S7。使える。計算の間だけ時刻を差し替える）。 */
export const TIME_FUNCTIONS: readonly string[] = ['NOW', 'TODAY']
const TIME = new Set(TIME_FUNCTIONS)

const PREFIX = /^(?:_XLFN\.|_XLWS\.|_XLUDF\.|_XLPM\.)+/

/** 語から、名前として比べる形を全部出す。 */
export function nameForms(word: string): string[] {
  const out = new Set<string>()
  for (const base of [word.toUpperCase(), word.normalize('NFKC').toUpperCase()]) {
    const bare = base.replaceAll('$', '')
    for (const w of [bare, bare.replace(PREFIX, '')]) {
      out.add(w)
      for (const part of w.split('.')) if (part) out.add(part)
    }
  }
  return [...out]
}

function hits(words: readonly Word[], set: Set<string>): string[] {
  const found = new Set<string>()
  for (const w of words) {
    for (const form of nameForms(w.text)) if (set.has(form)) found.add(form)
  }
  return [...found]
}

/** 式の中の、断る関数の名前（無ければ空）。 */
export function forbiddenNames(scan: Pick<Scan, 'words'>): string[] {
  return hits(scan.words, FORBIDDEN)
}

/** 式が時刻の関数を使うか（S7: 画面は1分ごとに計算し直す。`sheet_read` は印を返す）。 */
export function usesTimeFunctions(scan: Pick<Scan, 'words'>): boolean {
  return hits(scan.words, TIME).length > 0
}
