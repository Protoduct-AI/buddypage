// 手元だけの段落（`oss-export:private-start` の行から `oss-export:private-end` の行まで）を落とす決まり。
// scripts/export-oss.ts（公開用の木の書き出し。手元だけの道具）と scripts/i18n-docs.ts（手引きの訳の古さ。公開用の木にも載る）が使う。
// 公開用の木では、印はもう落ちているので、何もしない。

const PRIVATE_START = 'oss-export:private-start'
const PRIVATE_END = 'oss-export:private-end'
const MARK_LINE = /^\s*(?:\/\/|#|<!--)?\s*(oss-export:[\w-]*)\s*(?:-->)?\s*$/

/** `oss-export:private-start`〜`oss-export:private-end` の行を落とす。合わなければ投げる。 */
export function stripPrivate(path: string, text: string): string {
  if (!text.includes('oss-export:')) return text
  const out: string[] = []
  let inside = -1
  text.split('\n').forEach((line, i) => {
    // 印は、その行に印だけ（行の注記の形 `//`・`#`・`<!-- -->` は問わない）。文の中で印の名前を書くのは印ではない。
    const mark = MARK_LINE.exec(line)?.[1]
    const start = mark === PRIVATE_START
    const end = mark === PRIVATE_END
    if (mark !== undefined && !start && !end) throw new Error(`export-oss: ${path}:${i + 1}: 知らない印（${mark}）`)
    if (start) {
      if (inside >= 0) throw new Error(`export-oss: ${path}:${i + 1}: 始めの印が重なっている（${inside + 1} 行目から）`)
      inside = i
      return
    }
    if (end) {
      if (inside < 0) throw new Error(`export-oss: ${path}:${i + 1}: 始めの無い終わりの印`)
      inside = -1
      return
    }
    if (inside < 0) out.push(line)
  })
  if (inside >= 0) throw new Error(`export-oss: ${path}:${inside + 1}: 終わりの印が無い`)
  return out.join('\n')
}
