// 承認の画面で、人やエージェントが書いた文字を見せる形（見えない字を `⟦U+202E⟧` の形に）。文書・ボード・スライドの部品が使う
// （T2a-13 で ContentChange.tsx に書いたものを、TL-3 でここへ移した。中身は同じ）。

/** 書式の印（Cf）と、ふつうは表示しない字（Default_Ignorable_Code_Point。ハングルの詰め物、CGJ など）。 */
const HIDDEN_CHAR = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u

/** 異体字を選ぶ印（字の一部。見える形にしない）。 */
const isVariationSelector = (cp: number) =>
  (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef) || (cp >= 0x180b && cp <= 0x180d)

/** 見えない字か（上の2つと、改行・タブ以外の制御文字、行と段落の区切り、点字の空白）。 */
function invisible(ch: string, cp: number): boolean {
  if (cp === 0x09 || cp === 0x0a || isVariationSelector(cp)) return false
  return (
    cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029 || cp === 0x2800 || HIDDEN_CHAR.test(ch)
  )
}

/** 見えない字を、見える形にする。置き換えたら `changed` が true。 */
export function shownText(text: string): { text: string; changed: boolean } {
  let changed = false
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (invisible(ch, cp)) {
      changed = true
      out += `⟦U+${cp.toString(16).toUpperCase().padStart(4, '0')}⟧`
    } else {
      out += ch
    }
  }
  return { text: out, changed }
}
