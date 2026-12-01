// 画面の起動（main.tsx）。起動の途中で予想外の失敗が起きても、白い画面にしない（直しの一覧の 79。SPEC v04 10.2a）。
//
// - ログインの確かめ（login.ensureSignedIn）か、最初の描画が投げたとき。
// - React の根で、道ごとの ErrorBoundary（router.tsx の RootError）に届かない失敗が起きたとき（React 19 は、
//   捕まえられなかった失敗で木を外すので、白い画面になる。`onUncaughtError` から、ここを呼ぶ）。
//
// どちらも、分かる言葉と「やり直す」（画面の読み直し）を出す。
// ログインの部品を読めなかったとき（LoginUnavailableError）は、「ログインの準備ができませんでした」を出し、一覧の殻は描かない
// （SPEC v08 の G2 (c)。殻を描くと、API の 401 で「一覧を読めませんでした」と出て、原因を取り違える）。React が動かない場合にも出せるように、
// 素の DOM で描く（文字は textContent だけ。HTML として読ませない）。

import { buttonVariants } from '@/components/ui/button'
import { t } from '@/i18n'
import { LoginUnavailableError, SignupClosedError } from '../slots'
import { DeletionPendingError } from './login'
import { TermsRequiredError, acceptTerms, readPendingTerms, showTermsGate } from './terms-gate'

export const STARTUP_FAILURE_ID = 'startup-failure'

/** 言葉を引けないとき（言葉の表そのものが壊れたとき）の、決まった文。 */
const FALLBACK = {
  'app.startFailed.title': '画面を開けませんでした / The page could not open',
  'app.startFailed.body': 'もう一度ためしてください。 / Please try again.',
  'app.startFailed.retry': 'やり直す / Try again',
  'app.loginUnavailable.title': 'ログインの準備ができませんでした / Sign-in could not get ready',
  'app.loginUnavailable.body': 'もう一度ためしてください。 / Please try again.',
  'app.signupClosed.title': 'いまは招待制です / Sign-ups are by invitation only',
  'app.signupClosed.body':
    '招待されたメールのアカウントでログインしてください。 / Sign in with the email address that was invited.',
  'app.signupClosed.switch': '別のアカウントでログイン / Sign in with another account',
  'app.deletionPending.title': '退会の手続き中です / This account is scheduled for deletion',
  'app.deletionPending.body':
    '{date} に、このアカウントのものがすべて消えます。 / On {date}, everything in this account will be erased.',
  'app.deletionPending.cancel': '退会を取り消す / Cancel the deletion',
  'app.deletionPending.signOut': 'ログアウト / Sign out',
  'app.deletionPending.failed': '取り消せませんでした。 / The deletion could not be cancelled.',
} as const

function text(key: keyof typeof FALLBACK, vars: Record<string, string> = {}): string {
  try {
    return t(key, vars)
  } catch {
    return FALLBACK[key].replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole)
  }
}

/**
 * 失敗の種類。`login` は、ログインの部品を読めなかったとき。`signupClosed` は、ログインはできたが申し込みの門（招待制。
 * TK-7）に入れなかったとき（ボタンは「別のアカウントでログイン」。理由は分けない）。
 */
export type StartupFailureKind = 'start' | 'login' | 'signupClosed'

const TITLE: Record<StartupFailureKind, keyof typeof FALLBACK> = {
  start: 'app.startFailed.title',
  login: 'app.loginUnavailable.title',
  signupClosed: 'app.signupClosed.title',
}
const BODY: Record<StartupFailureKind, keyof typeof FALLBACK> = {
  start: 'app.startFailed.body',
  login: 'app.loginUnavailable.body',
  signupClosed: 'app.signupClosed.body',
}

/**
 * 起動の失敗を知らせる画面を出す。何度呼んでも1つだけ（後の呼び出しは何もしない）。
 * `#root` の中には描かない（React が持っている所なので）。`#root` は隠して、隣に置く。
 */
export function showStartupFailure(
  doc: Document = document,
  reload: () => void = () => window.location.reload(),
  kind: StartupFailureKind = 'start',
  switchAccount?: () => void,
) {
  if (doc.getElementById(STARTUP_FAILURE_ID)) return
  const root = doc.getElementById('root')
  if (root) root.hidden = true

  const main = doc.createElement('main')
  main.id = STARTUP_FAILURE_ID
  main.className = 'flex min-h-screen flex-col items-center justify-center px-6 text-center'

  const title = doc.createElement('h1')
  title.className = 'text-h2 outline-none'
  title.tabIndex = -1
  main.dataset.kind = kind
  title.textContent = text(TITLE[kind])

  const body = doc.createElement('p')
  body.className = 'mt-3 max-w-120 text-muted-foreground'
  body.textContent = text(BODY[kind])

  const button = doc.createElement('button')
  button.type = 'button'
  button.className = `mt-6 ${buttonVariants({ size: 'big' })}`
  button.textContent = text(kind === 'signupClosed' ? 'app.signupClosed.switch' : 'app.startFailed.retry')
  // 招待制の画面では、ボタンは別のアカウントでのログイン（ログアウトして、同じ道へ戻る）。
  button.addEventListener('click', () => (kind === 'signupClosed' && switchAccount ? switchAccount() : reload()))

  // 読み上げにも届くように、見出しと説明を「知らせ」の中に入れる。
  const alert = doc.createElement('div')
  alert.setAttribute('role', 'alert')
  alert.append(title, body)
  main.append(alert, button)
  doc.body.append(main)
  title.focus()
}

/** 退会の猶予の間の画面の動き（TK-5）。 */
export interface DeletionPendingActions {
  /** 退会を取り消す（取り消せたら true）。 */
  cancel(): Promise<boolean>
  /** ログアウトする。 */
  signOut(): void
  /** 取り消せた後に、画面を読み直す。 */
  reload(): void
}

/**
 * 退会の猶予の間（TK-5）の画面を出す。消える日と、「退会を取り消す」（黒地に白文字の主ボタン）と「ログアウト」。
 * 一覧の殻は描かない。何度呼んでも1つだけ。文字は textContent だけ（HTML として読ませない）。
 */
export function showDeletionPending(doc: Document, purgeAt: number, actions: DeletionPendingActions) {
  if (doc.getElementById(STARTUP_FAILURE_ID)) return
  const root = doc.getElementById('root')
  if (root) root.hidden = true

  const main = doc.createElement('main')
  main.id = STARTUP_FAILURE_ID
  main.dataset.kind = 'deletionPending'
  main.className = 'flex min-h-screen flex-col items-center justify-center px-6 text-center'

  const title = doc.createElement('h1')
  title.className = 'text-h2 outline-none'
  title.tabIndex = -1
  title.textContent = text('app.deletionPending.title')

  let date: string
  try {
    date = new Intl.DateTimeFormat(doc.documentElement.lang || undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date(purgeAt))
  } catch {
    date = new Date(purgeAt).toISOString().slice(0, 10)
  }
  const body = doc.createElement('p')
  body.className = 'mt-3 max-w-120 text-muted-foreground'
  body.textContent = text('app.deletionPending.body', { date })

  const problem = doc.createElement('p')
  problem.className = 'mt-3 text-(--color-danger)'
  problem.hidden = true

  const alert = doc.createElement('div')
  alert.setAttribute('role', 'alert')
  alert.append(title, body, problem)

  const row = doc.createElement('div')
  row.className = 'mt-6 flex flex-wrap items-center justify-center gap-3'
  const cancel = doc.createElement('button')
  cancel.type = 'button'
  cancel.className = buttonVariants({ size: 'big' })
  cancel.textContent = text('app.deletionPending.cancel')
  const signOut = doc.createElement('button')
  signOut.type = 'button'
  signOut.className = buttonVariants({ size: 'big', variant: 'secondary' })
  signOut.textContent = text('app.deletionPending.signOut')
  cancel.addEventListener('click', () => {
    cancel.disabled = true
    cancel.setAttribute('aria-busy', 'true')
    problem.hidden = true
    actions
      .cancel()
      .then((ok) => {
        if (!ok) throw new Error('not cancelled')
        actions.reload()
      })
      .catch(() => {
        cancel.disabled = false
        cancel.removeAttribute('aria-busy')
        problem.textContent = text('app.deletionPending.failed')
        problem.hidden = false
      })
  })
  signOut.addEventListener('click', () => actions.signOut())
  row.append(cancel, signOut)
  main.append(alert, row)
  doc.body.append(main)
  title.focus()
}

export interface StartDeps {
  /** 描いてよいか（クラウド版で未ログインなら、ログインの画面へ送って false）。 */
  ensureSignedIn(): Promise<boolean>
  /** 画面を描く。 */
  draw(): void
  /** 失敗の画面を出す（テストで差し替える）。 */
  fail?(error: unknown): void
  /** 招待制の画面の「別のアカウントでログイン」（ログアウトして、同じ道へ戻る）。 */
  switchAccount?(): void
  /** 退会の猶予の間の画面の動き（TK-5）。無ければ、その画面のボタンは読み直しとログアウトの道だけ。 */
  deletionPending?: DeletionPendingActions
  /** 規約などの同意の画面の「ログアウト」（TK-6）。 */
  signOut?(): void
}

/** 起動する。どこで投げても、失敗の画面に落とす（白い画面にしない）。 */
export async function startApp(deps: StartDeps): Promise<void> {
  const fail =
    deps.fail ??
    ((error: unknown) => {
      if (error instanceof TermsRequiredError) {
        // 規約などへの同意（TK-6）。同意したら、同じ道のまま殻を描く（招待のリンクなら、そのまま受け取りへ。K8）。
        showTermsGate(error.pending, {
          accept: (docs) => acceptTerms(docs),
          reload: () => readPendingTerms(),
          signOut: () => deps.signOut?.(),
          done: () => {
            try {
              deps.draw()
            } catch (drawError) {
              console.error(drawError)
              showStartupFailure()
            }
          },
        })
        return
      }
      if (error instanceof SignupClosedError) {
        showStartupFailure(document, undefined, 'signupClosed', deps.switchAccount)
        return
      }
      if (error instanceof DeletionPendingError) {
        showDeletionPending(
          document,
          error.purgeAt,
          deps.deletionPending ?? {
            cancel: async () => false,
            signOut: () => window.location.assign('/'),
            reload: () => window.location.reload(),
          },
        )
        return
      }
      console.error(error)
      showStartupFailure(document, undefined, error instanceof LoginUnavailableError ? 'login' : 'start')
    })
  try {
    if (!(await deps.ensureSignedIn())) return
    deps.draw()
  } catch (error) {
    fail(error)
  }
}
