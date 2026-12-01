// 公開リンクの画面の、シートの所（TS-4）。描く部品と計算は、シートのときだけ読み込む（sheet/public-sheet.tsx。束を分ける）。
// 読むだけ。部屋にはつながない。
import { Component as ReactComponent, type ReactNode, Suspense, lazy } from 'react'
import { t } from '@/i18n'

const PublicSheetView = lazy(() => import('@/sheet/public-sheet'))

export function PublicSheet({ book }: { book: unknown }) {
  return (
    <Failed>
      <Suspense
        fallback={
          <p role="status" className="text-small text-muted-foreground">
            {t('sheet.loading')}
          </p>
        }
      >
        <PublicSheetView book={book} />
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
