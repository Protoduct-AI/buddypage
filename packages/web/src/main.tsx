import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { Toaster } from './components/ui/sonner'
import { getLocale, loadMessages } from './i18n'
import { cancelDeletion, login } from './lib/login'
import { showStartupFailure, startApp } from './lib/startup'
import { routeConfig } from './router'
import { applyTheme } from './tokens/color-scheme'
import './tailwind.css'

// 見た目と言葉を、描く前に <html> に当てる（見た目の既定は index.html にも入っている）。
applyTheme()
document.documentElement.lang = getLocale()

// 差し込んだログイン（画面の差し込み口 slots.ts）で未ログインなら、描かずにそのログインの画面へ送る（戻ったら同じ道。
// lib/login.ts）。Access と公開リンクは、そのまま描く。ログインの部品を読めなければ、「ログインの準備ができませんでした」。
// 起動の途中で予想外に投げても、白い画面にしない（lib/startup.ts。分かる言葉と「やり直す」を出す）。
// 画面の言語の辞書を読んでから始める（言語ごとに別のかたまり。SPEC_i18n_v01 8.2）。読めなければ英語、
// それも読めなければ、決まった文の「画面を開けませんでした」（lib/startup.ts）。
void loadMessages()
  .then(start)
  .catch((error) => {
    console.error(error)
    showStartupFailure()
  })

function start(): void {
  void startApp({
    ensureSignedIn: () => login.ensureSignedIn(),
    // 招待制の画面（TK-7）: ログアウトして、同じ道（招待のリンクなら、その #）へ戻る → ログインの画面へ。
    switchAccount: () => void login.signOut(window.location.href),
    // 退会の猶予の間の画面（TK-5）: 取り消すと読み直す。ログアウトは一覧へ戻る。
    deletionPending: {
      cancel: () => cancelDeletion(),
      signOut: () => void login.signOut(),
      reload: () => window.location.reload(),
    },
    // 招待のリンクを未ログインで開いた人（TV-1）: 登録かログインかを選ぶ。どちらも同じ道（招待の #）へ戻る。
    inviteChoice: {
      signUp: () => login.signUp(window.location.href),
      signIn: () => login.signIn(window.location.href),
      reload: () => window.location.reload(),
    },
    // 規約などの同意の画面（TK-6）: 同意しない人はログアウトだけできる。
    signOut: () => void login.signOut(),
    draw: () => {
      const router = createBrowserRouter(routeConfig)
      createRoot(document.getElementById('root') as HTMLElement, {
        // 道ごとの ErrorBoundary（router.tsx）に届かない失敗。React は木を外すので、そのままだと白い画面になる。
        onUncaughtError: (error) => {
          console.error(error)
          showStartupFailure()
        },
      }).render(
        <StrictMode>
          <RouterProvider router={router} />
          <Toaster richColors closeButton />
        </StrictMode>,
      )
    },
  })
}
