// 見えない字の扱い（SPEC v04 7.2、付録C の B123。v05 の T2a-4）。
//
// エージェントに読ませるときは、見えない字（幅の無い字、方向を変える字、タグの字、異体字を選ぶ印など）を取り除く
// （`stripInvisible`。mcp/untrusted.ts の枠が、答えの全部の文字に当てる）。**これは見せるためだけの加工**で、
// 文書の中身は変えない。エージェントが読んだ文字を元に「置き換え」や「差し替え」を頼んできたときは、
// 見える文字の上で探し・比べ、書くのは元の文字の位置にする（`visibleOf` の対応表）。こうすると、書き戻しで
// 文書から異体字の印（人名の字形など）が消えない。
//
// **取り除く字の決まりは、ここの1つだけ**（読ませる加工と、照合が、同じ字を「見えない」と数えるため）。

/**
 * 取り除く字は、Unicode が「見えない字として扱ってよい」とする Default_Ignorable_Code_Point（幅の無い字、
 * ZWJ、タグの字、異体字セレクタ U+FE00〜FE0F・U+E0100〜E01EF、CGJ U+034F、モンゴル文字のセレクタ、
 * ハングルの空白の字 U+3164・U+FFA0 など）と、書式の字（Cf）と、改行・タブ以外の制御文字（Cc）。
 * 並べると、見えないまま文を隠せる（バイトとして読ませる隠し方）ので、続いた並びごと消す。
 * 残すのは、絵文字か文字かの指定（U+FE0E・FE0F）が**1つだけ**で、すぐ前が絵文字のとき、または数字・#・*
 * のすぐ後で、次にキーキャップの印 U+20E3 が続くときだけ（1つ残しても運べるのは実質0）。
 * 分かっている動き: ZWJ も消すので、つないだ絵文字は分かれて見える。漢字の異体字の指定（IVS）が消えるので、
 * 名前の字形が標準の形に見えることがある（MCP の答えだけ。文書と画面の字は変わらない）。
 */
const INVISIBLE_RUN = /(?:\p{Default_Ignorable_Code_Point}|\p{Cf}|[^\P{Cc}\n\t])+/gu
const EMOJI_BEFORE = /\p{Extended_Pictographic}$/u
const KEYCAP_BASE_BEFORE = /[0-9#*]$/u

/** 見えない字の並び `run`（`whole` の `offset` から）を、読ませるときに残すか。 */
function keepRun(run: string, offset: number, whole: string): boolean {
  if (run !== '︎' && run !== '️') return false
  const before = whole.slice(0, offset)
  if (EMOJI_BEFORE.test(before)) return true
  return KEYCAP_BASE_BEFORE.test(before) && whole[offset + run.length] === '⃣'
}

/** 読ませるための加工（見えない字を取り除く）。 */
export const stripInvisible = (text: string): string =>
  text.replace(INVISIBLE_RUN, (run: string, offset: number, whole: string) => (keepRun(run, offset, whole) ? run : ''))

/** 見える文字と、元の文字の位置の対応。 */
export interface Visible {
  /** 見える文字（`stripInvisible(raw)` と同じ）。 */
  text: string
  /**
   * `map[k]` は、見える文字の k 番目（UTF-16 の単位）が、元の文字の何番目か。`map[text.length]` は `raw.length`。
   * 見える文字の [a, b) は、元の文字の [map[a], map[b])。b の前の見えない字（a〜b の最後の字に付いた異体字の印など）は
   * その範囲に入り、a の前の見えない字（前の字に付いた印）は入らない。
   */
  map: number[]
}

/** 元の文字 → 見える文字と、位置の対応。見えない字が無ければ、そのまま（対応は 0, 1, 2, …）。 */
export function visibleOf(raw: string): Visible {
  const map: number[] = []
  let text = ''
  let last = 0
  const take = (from: number, to: number) => {
    text += raw.slice(from, to)
    for (let i = from; i < to; i++) map.push(i)
  }
  for (const m of raw.matchAll(INVISIBLE_RUN)) {
    const at = m.index ?? 0
    take(last, at)
    if (keepRun(m[0], at, raw)) take(at, at + m[0].length)
    last = at + m[0].length
  }
  take(last, raw.length)
  map.push(raw.length)
  return { text, map }
}
