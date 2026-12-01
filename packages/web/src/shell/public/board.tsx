// 公開リンクの画面の、ボードの所（T3a-5）。描く部品（Excalidraw）は、ボードのときだけ読み込む（board/public-view.tsx。束を分ける）。
// 読むだけ。部屋にはつながない。
import { Component as ReactComponent, type ReactNode, Suspense, lazy } from 'react'
import { t } from '@/i18n'

const PublicBoardView = lazy(() => import('@/board/public-view'))

export function PublicBoard({ elements }: { elements: unknown[] }) {
  return (
    <section aria-label={t('board.public.label')}>
      <Failed>
        <Suspense
          fallback={
            <p role="status" className="text-small text-muted-foreground">
              {t('board.canvas.loading')}
            </p>
          }
        >
          <PublicBoardView elements={elements} />
        </Suspense>
      </Failed>
    </section>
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
        {t('board.canvas.failed')}
      </p>
    )
  }
}
