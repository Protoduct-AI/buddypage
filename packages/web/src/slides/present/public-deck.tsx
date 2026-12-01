// 公開リンクの画面の、スライドの所（TL-5）。上に「発表する」、下に全部のスライドを縦に並べた絵（直す画面と同じ組み方）。
// 読むだけ。部屋にはつながない。中身は公開リンクの答えだけ（サーバーが選んだ、型が見せている欄だけ。v07 の L4）。
// shell/public/slides.tsx が、スライドのときだけ読み込む（束を分ける）。
// リンク（TL-6a の Q10。仮）: http・https のリンクは押せる。外へ出る前に確かめを出す（leave.tsx）。1枚を押すと発表する
// ボタンは、絵の上に重ねる（リンクをボタンの中に入れない。リンクは重ねたボタンより上に描く。slides.css）。
import { Play } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { t } from '@/i18n'
import '../slides.css'
import { LeaveConfirm } from './leave'
import { pictureLabel, SlidePicture } from './picture'
import { Presenter } from './presenter'
import type { ImageSource } from './picture'
import { publicSlides } from './public'

/** 幅を測る前（と測れない所）の幅。画面の中の欄の幅（max-w-5xl の中身）に近い値。 */
const FALLBACK_WIDTH = 960

/** `images` は、公開の答えの署名の道から画像の URL を引く関数（T2b-8。shell/public/index.tsx の `publicImageSource`）。 */
export default function PublicDeck({
  slides: raw,
  title,
  images: imageSrc,
}: {
  slides: unknown
  title: string
  images: ImageSource
}) {
  const slides = useMemo(() => publicSlides(raw), [raw])
  const [presenting, setPresenting] = useState<number | null>(null)
  const [leaving, setLeaving] = useState<{ href: string; at: number } | null>(null)
  const list = useRef<HTMLOListElement | null>(null)
  const [width, setWidth] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)
  const measure = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    if (!el) return
    const read = () => setWidth(el.clientWidth)
    read()
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(read)
      observer.current.observe(el)
    }
  }, [])

  if (slides.length === 0) return <p className="text-muted-foreground">{t('public.emptySlides')}</p>
  return (
    // 列は縮められる幅（minmax(0,1fr)）。最初の描画の仮の幅（960px）で列が広がり、そのまま測って狭い画面で横にはみ出すのを
    // 防ぐ（TC-8 で、版の画面の狭い画面で見つけた。公開リンクの画面も同じ部品）。
    <section
      aria-label={t('public.slides.label')}
      className="grid grid-cols-[minmax(0,1fr)] gap-6"
      data-testid="public-slides"
    >
      <div>
        <Button type="button" onClick={() => setPresenting(0)} data-testid="public-present">
          <Play aria-hidden="true" />
          {t('slides.present.fromStart')}
        </Button>
      </div>
      <ol
        ref={(el) => {
          list.current = el
          measure(el)
        }}
        className="grid grid-cols-[minmax(0,1fr)] gap-8"
      >
        {slides.map((slide, i) => (
          <li key={slide.key} className="grid gap-2">
            <div className="slide-public-item relative">
              <SlidePicture
                slide={slide}
                width={width > 0 ? width : FALLBACK_WIDTH}
                imageSrc={imageSrc}
                className="slide-public"
                links={{ onLink: (href: string) => setLeaving({ href, at: i }), bare: true }}
              />
              <button
                type="button"
                className="slide-public-open absolute inset-0 rounded-(--radius-card)"
                aria-label={`${pictureLabel(slide, i + 1)}（${t('slides.present.openHint')}）`}
                onClick={() => setPresenting(i)}
              />
            </div>
            <p aria-hidden="true" className="text-caption text-muted-foreground">
              {t('slides.count', { n: i + 1, total: slides.length })}
            </p>
          </li>
        ))}
      </ol>
      {presenting !== null ? (
        <Presenter
          slides={slides}
          start={presenting}
          title={title}
          imageSrc={imageSrc}
          confirmLinks
          onClose={() => setPresenting(null)}
        />
      ) : null}
      {leaving !== null && presenting === null ? (
        <LeaveConfirm
          href={leaving.href}
          onDone={() => setLeaving(null)}
          returnFocus={() => list.current?.querySelectorAll<HTMLElement>('.slide-public-open')[leaving.at]}
        />
      ) : null}
    </section>
  )
}
