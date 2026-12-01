// 書式を言葉にする（TS-5。セルの読み上げと、承認の画面の下見）。色は名前で言う（色だけで伝えない。WCAG 2.2 の 1.4.1）。
import type { CellStyle, SheetColor } from '@app/sheet'
import { type MessageKey, t } from '@/i18n'

export const colorName = (c: SheetColor) => t(`sheet.color.${c}` as MessageKey)

export function styleWords(st: CellStyle | null | undefined): string {
  if (!st) return ''
  const parts: string[] = []
  if (st.bold) parts.push(t('sheet.bold'))
  if (st.italic) parts.push(t('sheet.italic'))
  if (st.color) parts.push(`${t('sheet.textColor')} ${colorName(st.color)}`)
  if (st.fill) parts.push(`${t('sheet.fillColor')} ${colorName(st.fill)}`)
  if (st.align) parts.push(t(`sheet.align.${st.align}` as MessageKey))
  return parts.join('、')
}
