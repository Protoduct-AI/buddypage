// 公開リンクの画面の、スライドの所（TL-5）。描く部品は、スライドのときだけ読み込む（slides/present/public-deck.tsx。束を分ける）。
// 読むだけ。部屋にはつながない。
import { Component as ReactComponent, type ReactNode, Suspense, lazy } from 'react'
import { t } from '@/i18n'
import type { ImageSource } from '@/slides/present/picture'
import { UserMadeBanner } from './page'

const PublicDeck = lazy(() => import('@/slides/present/public-deck'))

/** HTML のスライドがあるか（TG-5。あれば「利用者が作ったもの」の帯と組織の名前を出す）。 */
export const hasHtmlSlides = (slides: unknown): boolean =>
  Array.isArray(slides) &&
  slides.some((s) => typeof s === 'object' && s !== null && (s as { layout?: unknown }).layout === 'html')

export function PublicSlides({
  slides,
  title,
  images,
  theme,
  css,
  orgName,
}: {
  slides: unknown
  title: string
  images: ImageSource
  /** デッキのテーマ（変えた所だけ）と共通の CSS（HTML のスライドの枠に渡す。TG-5）。 */
  theme?: unknown
  css?: unknown
  orgName?: string | null
}) {
  const userMade = hasHtmlSlides(slides)
  return (
    <Failed>
      {userMade ? (
        <div className="mb-4">
          <UserMadeBanner orgName={orgName} text={t('slides.public.banner')} />
        </div>
      ) : null}
      <Suspense
        fallback={
          <p role="status" className="text-small text-muted-foreground">
            {t('slides.loading')}
          </p>
        }
      >
        <PublicDeck slides={slides} title={title} images={images} theme={theme} css={css} />
      </Suspense>
    </Failed>
  )
}

class Failed extends ReactComponent<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <p role="alert" className="text-ui">
        {t('public.error.body')}
      </p>
    )
  }
}
