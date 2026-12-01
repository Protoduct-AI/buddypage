import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { setLocale } from '@/i18n'
import { LoginUnavailableError, SignupClosedError } from '../slots'
import { DeletionPendingError } from './login'
import { STARTUP_FAILURE_ID, showDeletionPending, showStartupFailure, startApp } from './startup'

// 直しの一覧の 79（SPEC v04 10.2a の小さな直し）: 画面の起動で予想外の失敗が起きても、白い画面にしない。

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('起動の失敗', () => {
  // SPEC v08 の G2 (c): ログインの部品を読めなかったときは「ログインの準備ができませんでした」。一覧の殻は描かない。
  test('ログインの部品を読めない（LoginUnavailableError）ときは、ログインの準備の文を出し、描かない', async () => {
    const original = console.error
    console.error = () => {}
    let drew = false
    try {
      await startApp({
        ensureSignedIn: async () => {
          throw new LoginUnavailableError('load_failed')
        },
        draw: () => {
          drew = true
        },
      })
    } finally {
      console.error = original
    }
    const screen = document.getElementById(STARTUP_FAILURE_ID)
    expect(drew).toBe(false)
    expect(screen?.dataset.kind).toBe('login')
    expect(screen?.querySelector('[role="alert"] h1')?.textContent).toBe('ログインの準備ができませんでした')
    expect(screen?.textContent).not.toContain('一覧')
    expect(screen?.querySelector('button')?.textContent).toBe('やり直す')
    expect(document.getElementById('root')?.hidden).toBe(true)
    expect(document.getElementById('root')?.childElementCount).toBe(0)
  })

  test('ログインの確かめが投げたら、失敗の画面に落とす（描かない）', async () => {
    const failed: unknown[] = []
    let drew = false
    await startApp({
      ensureSignedIn: async () => {
        throw new Error('boom')
      },
      draw: () => {
        drew = true
      },
      fail: (error) => failed.push(error),
    })
    expect(drew).toBe(false)
    expect(failed).toHaveLength(1)
  })

  test('描画が投げても、失敗の画面に落とす', async () => {
    const failed: unknown[] = []
    await startApp({
      ensureSignedIn: async () => true,
      draw: () => {
        throw new TypeError('render')
      },
      fail: (error) => failed.push(error),
    })
    expect(failed.map((error) => (error as Error).name)).toEqual(['TypeError'])
  })

  test('ログインの画面へ送るとき（false）は描かず、失敗にもしない', async () => {
    const failed: unknown[] = []
    let drew = false
    await startApp({
      ensureSignedIn: async () => false,
      draw: () => {
        drew = true
      },
      fail: (error) => failed.push(error),
    })
    expect([drew, failed.length]).toEqual([false, 0])
  })

  test('既定の失敗の扱いは、分かる言葉と「やり直す」を出す', async () => {
    const original = console.error
    console.error = () => {}
    try {
      await startApp({
        ensureSignedIn: async () => {
          throw new Error('boom')
        },
        draw: () => {},
      })
    } finally {
      console.error = original
    }
    const screen = document.getElementById(STARTUP_FAILURE_ID)
    expect(screen?.textContent).toContain('画面を開けませんでした')
    expect(screen?.querySelector('button')?.textContent).toBe('やり直す')
  })

  test('失敗の画面: 見出しと説明は知らせ（role=alert）、#root は隠す、見出しに焦点、ボタンで読み直す', () => {
    let reloaded = 0
    showStartupFailure(document, () => {
      reloaded += 1
    })
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.tagName).toBe('MAIN')
    expect((document.getElementById('root') as HTMLElement).hidden).toBe(true)
    const alert = screen.querySelector('[role="alert"]') as HTMLElement
    expect(alert.querySelector('h1')?.textContent).toBe('画面を開けませんでした')
    expect(alert.textContent).toContain('もう一度ためしてください')
    expect(document.activeElement).toBe(alert.querySelector('h1'))
    const button = screen.querySelector('button') as HTMLButtonElement
    expect(button.type).toBe('button')
    expect(button.className).toContain('rounded-(--radius-btn)')
    button.click()
    expect(reloaded).toBe(1)
  })

  test('何度呼んでも1つだけ。英語でも出す', () => {
    setLocale('en')
    showStartupFailure(document, () => {})
    showStartupFailure(document, () => {})
    expect(document.querySelectorAll(`#${STARTUP_FAILURE_ID}`)).toHaveLength(1)
    expect(document.getElementById(STARTUP_FAILURE_ID)?.textContent).toContain('The page could not open')
    expect(document.querySelector(`#${STARTUP_FAILURE_ID} button`)?.textContent).toBe('Try again')
  })

  test('文字は textContent だけで入れる（HTML として読ませない）', () => {
    showStartupFailure(document, () => {})
    expect(document.querySelectorAll(`#${STARTUP_FAILURE_ID} script, #${STARTUP_FAILURE_ID} a`)).toHaveLength(0)
  })
})

// TK-7: 申し込みの門（クラウド版の招待制）に入れなかった人の画面。理由は分けない。ボタンは「別のアカウントでログイン」。
describe('いまは招待制です（TK-7）', () => {
  test('SignupClosedError では招待制の画面を出し、描かない。ボタンは別のアカウントでのログイン（読み直しではない）', async () => {
    let drew = false
    let switched = 0
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      await startApp({
        ensureSignedIn: async () => {
          throw new SignupClosedError()
        },
        draw: () => {
          drew = true
        },
        switchAccount: () => {
          switched++
        },
      })
    } finally {
      console.error = original
    }
    expect(drew).toBe(false)
    expect(errors).toEqual([])
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.dataset.kind).toBe('signupClosed')
    const alert = screen.querySelector('[role="alert"]') as HTMLElement
    expect(alert.querySelector('h1')?.textContent).toBe('いまは招待制です')
    expect(alert.textContent).toContain('招待のメールを受け取った方は')
    expect(document.activeElement).toBe(alert.querySelector('h1'))
    expect(document.getElementById('root')?.hidden).toBe(true)
    const button = screen.querySelector('button') as HTMLButtonElement
    expect(button.textContent).toBe('別のアカウントでログイン')
    expect(button.className).toContain('rounded-(--radius-btn)')
    button.click()
    expect(switched).toBe(1)
  })

  test('英語でも出す。利用者が居るか・許したメールか・招待があるか、を言わない', () => {
    setLocale('en')
    showStartupFailure(
      document,
      () => {},
      'signupClosed',
      () => {},
    )
    const text = document.getElementById(STARTUP_FAILURE_ID)?.textContent ?? ''
    expect(text).toContain('Sign-ups are by invitation only')
    expect(document.querySelector(`#${STARTUP_FAILURE_ID} button`)?.textContent).toBe('Sign in with another account')
    for (const word of ['already', 'exists', 'not on', 'allow', 'expired', 'revoked']) expect(text).not.toContain(word)
  })
})

// TK-5: 退会の猶予の間の画面。消える日、「退会を取り消す」（主ボタン）と「ログアウト」。一覧の殻は描かない。
describe('退会の手続き中（TK-5）', () => {
  const PURGE = Date.UTC(2026, 11, 30, 12)

  test('DeletionPendingError なら描かずに、消える日と2つのボタンを出す。取り消せたら読み直す', async () => {
    let drew = false
    let reloaded = 0
    let cancelled = 0
    await startApp({
      ensureSignedIn: async () => {
        throw new DeletionPendingError(PURGE)
      },
      draw: () => {
        drew = true
      },
      deletionPending: {
        cancel: async () => {
          cancelled++
          return true
        },
        signOut: () => {},
        reload: () => {
          reloaded++
        },
      },
    })
    const screen = document.getElementById(STARTUP_FAILURE_ID)
    expect(drew).toBe(false)
    expect(screen?.dataset.kind).toBe('deletionPending')
    expect(screen?.querySelector('[role="alert"] h1')?.textContent).toBe('退会の手続き中です')
    expect(screen?.textContent).toContain('2026')
    expect(screen?.textContent).toContain('取り消すと、元どおり使えます')
    const buttons = [...(screen?.querySelectorAll('button') ?? [])].map((b) => b.textContent)
    expect(buttons).toEqual(['退会を取り消す', 'ログアウト'])
    expect(document.activeElement?.tagName).toBe('H1')
    ;(screen?.querySelector('button') as HTMLButtonElement | null)?.click()
    await new Promise((r) => setTimeout(r, 0))
    expect([cancelled, reloaded]).toEqual([1, 1])
  })

  test('取り消せなかったら、理由を出してボタンを戻す。ログアウトのボタンはログアウトを呼ぶ', async () => {
    let signedOut = 0
    showDeletionPending(document, PURGE, {
      cancel: async () => false,
      signOut: () => {
        signedOut++
      },
      reload: () => {
        throw new Error('should not reload')
      },
    })
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    const [cancel, signOut] = [...screen.querySelectorAll('button')] as HTMLButtonElement[]
    cancel?.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.textContent).toContain('取り消せませんでした')
    expect(cancel?.disabled).toBe(false)
    signOut?.click()
    expect(signedOut).toBe(1)
    // 2回目は出さない（1つだけ）。
    showDeletionPending(document, PURGE, { cancel: async () => true, signOut: () => {}, reload: () => {} })
    expect(document.querySelectorAll(`#${STARTUP_FAILURE_ID}`)).toHaveLength(1)
  })

  test('英語', () => {
    setLocale('en')
    showDeletionPending(document, PURGE, { cancel: async () => true, signOut: () => {}, reload: () => {} })
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.querySelector('h1')?.textContent).toBe('This account is scheduled for deletion')
    expect([...screen.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel the deletion', 'Sign out'])
  })
})
