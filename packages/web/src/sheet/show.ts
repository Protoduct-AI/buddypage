// セルに出す文字と見た目（直す画面と、公開リンクの画面で同じ）。
// - 計算の値があれば、それ（IronCalc の表示。日付・時刻は当方の形）。まだ無い・計算しないときは、入力をそのまま（式は式の文字）。
// - 計算できない式（印・この画面で外した・全部外した）と、検査を通らない式は、式の文字を出し、印を付ける。
// - リンク（S8）: 式が `=HYPERLINK("http(s)://…", …)` の形（行き先が文字で書いてある）のときだけ、リンクとして出す。
//   行き先は http・https だけ（userinfo・向きを変える字のあるものは出さない。slides/render.tsx の outsideHref）。
//   行き先を、ほかのセルや式から作るものは、リンクにしない（開く前に行き先を確かめられないため。仮の決め）。
import type { A1Cell } from '@app/sheet'
import { outsideHref } from '@/slides/render'
import type { CellShow } from './grid'

/** IronCalc のセルの種類（`getCellType`）。 */
export const CELL_KIND = { number: 1, text: 2, boolean: 4, error: 16 } as const

const HYPERLINK = /^=\s*HYPERLINK\s*\(\s*"((?:[^"]|"")*)"/i

/** 式のセルのリンクの行き先（無ければ null）。式の文字は、人に見せる形（A1）。 */
export function linkOf(formula: string | null | undefined): string | null {
  if (!formula) return null
  const m = HYPERLINK.exec(formula)
  return m ? outsideHref(m[1].replaceAll('""', '"')) : null
}

/** 計算の値が無いときに出す文字（入力の `'` を外す。式は人に見せる形）。 */
export function fallbackText(cell: A1Cell, editText: string): string {
  if (cell.input.startsWith('=')) return editText
  return cell.input.startsWith("'") ? cell.input.slice(1) : cell.input
}

export function showCell(
  cell: A1Cell | undefined,
  value: { text: string; kind: number } | undefined,
  excluded: boolean,
  editText: () => string,
): CellShow {
  if (!cell) return { text: value?.text ?? '', align: 'start', blocked: false, link: null, error: false }
  const formula = cell.input.startsWith('=') || (cell.blocked?.length ?? 0) > 0
  const blocked = excluded || (cell.blocked?.length ?? 0) > 0
  const text = blocked ? editText() : value ? value.text : fallbackText(cell, editText())
  const kind = blocked ? CELL_KIND.text : value?.kind
  return {
    text,
    align: kind === CELL_KIND.number ? 'end' : kind === CELL_KIND.boolean ? 'center' : 'start',
    blocked,
    link: !blocked && formula ? linkOf(editText()) : null,
    error: !blocked && kind === CELL_KIND.error,
  }
}
