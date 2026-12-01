import { Link, type RouteObject, useRouteError } from 'react-router'
import { Button } from './components/ui/button'
import { t } from './i18n'
import { ApiError } from './lib/api'
import { AppLayout } from './shell/nav'
import { ArtifactLayout } from './shell/topbar'

// 画面の差し込み口は、全部ここで付ける（SPEC 8.4、10.2 の T1-1）。
// **このファイルは T1-1 だけが触る。** 画面の作業は、付けてあるファイル（shell/*/index.tsx、
// doc/index.tsx、board/index.tsx）の中身を埋める。道の名前は案（SPEC 6.3 の「名前は案」と同じ扱い）。
//
// main.tsx から分けてあるのは、テスト（router.test.ts）が、描画の副作用なしに道を確かめるため。

function RootError() {
  const error = useRouteError()
  const status = error instanceof ApiError ? error.status : (error as { status?: number })?.status
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
      {status ? <p className="text-caption text-muted-foreground">{status}</p> : null}
      <h1 className="mt-4 text-h2">{t('app.error.title')}</h1>
      <p className="mt-3 text-muted-foreground">{t('app.error.body')}</p>
      <Button asChild className="mt-6">
        <Link to="/">{t('app.notFound.back')}</Link>
      </Button>
    </main>
  )
}

export const routeConfig: RouteObject[] = [
  // 一覧・ごみ箱・設定（左のメニューつき）。
  {
    path: '/',
    id: 'app',
    Component: AppLayout, // T1-5b
    ErrorBoundary: RootError,
    children: [
      { index: true, lazy: () => import('./shell/list') }, // T1-5b
      { path: 'trash', lazy: () => import('./shell/trash') }, // T1-5b
      { path: 'settings', lazy: () => import('./shell/settings') }, // T1-10
    ],
  },
  // 文書・ボード・スライド（上の帯つき）。
  {
    id: 'artifact',
    Component: ArtifactLayout, // T1-6b
    ErrorBoundary: RootError,
    children: [
      { path: '/d/:id', lazy: () => import('./doc') }, // T1-9
      { path: '/b/:id', lazy: () => import('./board') }, // T1-9
      // 種類を足すときは、ここに道を1行と、lib/kinds.ts の表に1行（TL-4）。
      { path: '/l/:id', lazy: () => import('./slides') }, // TL-4
      { path: '/t/:id', lazy: () => import('./sheet') }, // TS-4
      { path: '/p/:id', lazy: () => import('./page') }, // TP-4
    ],
  },
  // 外枠なしの画面。
  { path: '/approvals/:id', lazy: () => import('./shell/approval'), ErrorBoundary: RootError }, // T1-8b
  { path: '/invite', lazy: () => import('./shell/invite'), ErrorBoundary: RootError }, // TM-2（招待: /invite#<印>）
  { path: '/consent', lazy: () => import('./shell/consent'), ErrorBoundary: RootError }, // T1-8a1
  { path: '/oauth/authorize', lazy: () => import('./shell/consent'), ErrorBoundary: RootError }, // T1-8a1
  { path: '/s/:token', lazy: () => import('./shell/public'), ErrorBoundary: RootError }, // T1-6b（古い形のリンク）
  { path: '/s', lazy: () => import('./shell/public'), ErrorBoundary: RootError }, // T2b-8（新しい形: /s#<印>）
  { path: '*', lazy: () => import('./shell/not-found') },
]
