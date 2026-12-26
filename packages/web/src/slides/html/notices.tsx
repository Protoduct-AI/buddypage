// HTML のスライドの下に出す知らせ（TG-5。v02 の 4.2）。枠が描いた後に返す数（`removed`・`overflow`）から作る。
// 「スクリプトは動きません（n 個）」「外の画像・書体は出ません（n 個）」「見つからない画像（n 個）」と、はみ出しの印。
// はみ出しの本当の測り（measure）は TG-8。今は枠の答えの `overflow` だけを見る。
import { AlertTriangle, Info } from 'lucide-react'
import { t } from '@/i18n'
import type { SlideRendered } from './frame'

export function HtmlNotices({ result }: { result: SlideRendered | null }) {
  if (!result) return null
  const items: { key: string; text: string; warn: boolean }[] = []
  if (result.overflow) items.push({ key: 'overflow', text: t('slides.html.overflow'), warn: true })
  if (result.removed.scripts > 0)
    items.push({ key: 'scripts', text: t('slides.html.scripts', { count: result.removed.scripts }), warn: false })
  if (result.removed.external > 0)
    items.push({ key: 'external', text: t('slides.html.external', { count: result.removed.external }), warn: false })
  if (result.removed.missing > 0)
    items.push({ key: 'missing', text: t('slides.html.missing', { count: result.removed.missing }), warn: true })
  if (items.length === 0) return null
  return (
    <ul className="grid gap-1 text-start" data-testid="slide-html-notices">
      {items.map((item) => (
        <li
          key={item.key}
          className="flex items-center gap-2 text-small text-(--color-text-sub)"
          data-notice={item.key}
        >
          {item.warn ? (
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-warning" />
          ) : (
            <Info aria-hidden="true" className="size-4 shrink-0" />
          )}
          {item.text}
        </li>
      ))}
    </ul>
  )
}
