// 公開リンクの画面の、スライドの所（TL-5）。描く部品は、スライドのときだけ読み込む（slides/present/public-deck.tsx。束を分ける）。
// 読むだけ。部屋にはつながない。
import { Component as ReactComponent, type ReactNode, Suspense, lazy } from 'react'
import { t } from '@/i18n'
import type { ImageSource } from '@/slides/present/picture'

const PublicDeck = lazy(() => import('@/slides/present/public-deck'))

export function PublicSlides({ slides, title, images }: { slides: unknown; title: string; images: ImageSource }) {
  return (
    <Failed>
      <Suspense
        fallback={
          <p role="status" className="text-small text-muted-foreground">
            {t('slides.loading')}
          </p>
        }
      >
        <PublicDeck slides={slides} title={title} images={images} />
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
