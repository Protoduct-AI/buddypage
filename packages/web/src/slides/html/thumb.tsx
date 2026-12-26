// HTML のスライドの、枠を使わない絵（TG-5。v02 の 4.1）。並びの縮んだ絵・公開リンクで今は描かない1枚・描けないときの代わりに使う。
// テーマの地の色と文字の色の上に、題（`slideHtmlTitle`）と、あれば本文の行（`slideHtmlLines`）。右上に「HTML」の印。
// 中身は文字として描くだけ（ソースを HTML として扱わない）。
import { slideHtmlLines, slideHtmlTitle } from '@app/shared'
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '@app/slides'
import { useMemo } from 'react'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import type { DeckLook } from './look'

// 1280×720 の紙の上の大きさ（縮める前）。型のスライドの題と本文に近い大きさ。
const SHEET_PAD = 80
const TITLE_PX = 56
const LINE_PX = 30
// lint-tokens-ignore: スライドの紙（1280×720）の上の大きさ。画面の文字の段ではない
const TITLE_STYLE = { fontSize: TITLE_PX }
// lint-tokens-ignore: スライドの紙（1280×720）の上の大きさ。画面の文字の段ではない
const LINE_STYLE = { fontSize: LINE_PX }

export function HtmlThumb({
  html,
  look,
  width,
  lines = 0,
  badge = true,
  className,
}: {
  html: string
  look: Pick<DeckLook, 'bg' | 'text'>
  /** 描く幅（px）。 */
  width: number
  /** 題の下に出す本文の行の数（0 なら題だけ）。 */
  lines?: number
  badge?: boolean
  className?: string
}) {
  const { title, body } = useMemo(() => {
    const all = slideHtmlLines(html, lines + 1)
    const title = slideHtmlTitle(html)
    return { title, body: all.filter((l) => l !== title).slice(0, lines) }
  }, [html, lines])
  const scale = width / SLIDE_WIDTH
  return (
    <div
      aria-hidden="true"
      className={cn('slide-html-thumb relative overflow-hidden', className)}
      style={{ width: SLIDE_WIDTH * scale, height: SLIDE_HEIGHT * scale, background: look.bg, color: look.text }}
      data-testid="slide-html-thumb"
    >
      <div
        className="slide-html-thumb-sheet absolute top-0 left-0"
        style={{
          width: SLIDE_WIDTH,
          height: SLIDE_HEIGHT,
          padding: SHEET_PAD,
          transform: `scale(${scale})`,
          transformOrigin: '0 0',
        }}
      >
        <p className="slide-html-thumb-title" style={TITLE_STYLE}>
          {title || t('slides.rail.untitled')}
        </p>
        {body.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: ソースの順の行（並べ替えない）
          <p key={i} className="slide-html-thumb-line" style={LINE_STYLE}>
            {line}
          </p>
        ))}
      </div>
      {badge ? <span className="slide-html-badge">{t('slides.layout.html')}</span> : null}
    </div>
  )
}
