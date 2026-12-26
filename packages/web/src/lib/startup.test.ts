import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { APP_LOCALES, loadMessages, setLocale } from '@/i18n'
import { LoginUnavailableError, SignupClosedError, SignupLimitedError } from '../slots'
import { AccountSuspendedError, DeletionPendingError, InviteSignInChoiceError } from './login'
import {
  STARTUP_FAILURE_ID,
  showAccountSuspended,
  showDeletionPending,
  showInviteSignInChoice,
  showStartupFailure,
  startApp,
} from './startup'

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

// TU-6: 同じ接続元からの登録が多すぎたとき。待つ目安を言い、ボタンは「やり直す」。
describe('新しい登録を受け付けられません（TU-6）', () => {
  test('SignupLimitedError では描かずに、待つ目安と「やり直す」を出す', async () => {
    let drew = false
    await startApp({
      ensureSignedIn: async () => {
        throw new SignupLimitedError()
      },
      draw: () => {
        drew = true
      },
    })
    expect(drew).toBe(false)
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.dataset.kind).toBe('signupLimited')
    expect(screen.querySelector('h1')?.textContent).toBe('新しい登録を、いまは受け付けられません')
    expect(screen.textContent).toContain('1時間')
    expect(screen.querySelector('button')?.textContent).toBe('やり直す')
  })

  test('英語でも出し、ボタンは読み直す', () => {
    setLocale('en')
    let retried = 0
    showStartupFailure(document, () => retried++, 'signupLimited')
    const en = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(en.textContent).toContain('hour')
    en.querySelector('button')?.click()
    expect(retried).toBe(1)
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
    expect([...screen.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Cancel the deletion',
      'Sign out',
    ])
  })
})

// TU-2: 運営が無効にしたアカウントの画面。理由の言葉・申し立ての宛先・ログアウトだけ。殻は描かない。
describe('運営の無効（TU-2）', () => {
  test('AccountSuspendedError なら描かずに、理由と「申し立てる」とログアウトを出す', async () => {
    let drew = false
    let signedOut = 0
    await startApp({
      ensureSignedIn: async () => {
        throw new AccountSuspendedError('phishing', 'mailto:appeals@example.com')
      },
      draw: () => {
        drew = true
      },
      signOut: () => {
        signedOut++
      },
    })
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(drew).toBe(false)
    expect(screen.dataset.kind).toBe('accountSuspended')
    expect(screen.querySelector('[role="alert"] h1')?.textContent).toBe('このアカウントは、運営が止めています')
    expect(screen.textContent).toContain('なりすまし・詐欺')
    const link = screen.querySelector('a') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('mailto:appeals@example.com')
    expect(link.textContent).toBe('申し立てる')
    expect(document.activeElement?.tagName).toBe('H1')
    ;(screen.querySelector('button') as HTMLButtonElement).click()
    expect(signedOut).toBe(1)
  })

  test('宛先が無い・形が悪い（javascript: など）ときは、リンクにせず「サポートに連絡」。知らない理由は「そのほか」', () => {
    showAccountSuspended(document, 'made-up', 'javascript:alert(1)', () => {})
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.querySelector('a')).toBeNull()
    expect(screen.textContent).toContain('申し立ては、サポートに連絡してください。')
    expect(screen.textContent).toContain('そのほか')
    expect(screen.innerHTML).not.toContain('javascript:')
  })

  test('英語', () => {
    setLocale('en')
    showAccountSuspended(document, 'spam', null, () => {})
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.querySelector('h1')?.textContent).toBe('This account has been suspended by the service operator')
    expect([...screen.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Sign out'])
  })
})

describe('運営の無効の画面（TU-2）は 10 言語の辞書で出る', () => {
  test('どの言語でも、題・理由・申し立て・ログアウトが辞書の文（決まった日英の文に落ちない）', async () => {
    expect(APP_LOCALES).toHaveLength(10)
    const titles = new Set<string>()
    for (const locale of APP_LOCALES) {
      await loadMessages(locale)
      setLocale(locale)
      document.body.innerHTML = '<div id="root"></div>'
      showAccountSuspended(document, 'spam', 'https://support.example/appeal', () => {})
      const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
      const title = screen.querySelector('h1')?.textContent ?? ''
      expect(title.length).toBeGreaterThan(0)
      expect(title).not.toContain(' / ')
      expect(screen.querySelector('p')?.textContent).not.toContain('{reason}')
      expect(screen.querySelector('a')?.textContent?.length).toBeGreaterThan(0)
      expect(screen.querySelector('button')?.textContent).not.toContain(' / ')
      titles.add(title)
    }
    expect(titles.size).toBe(10)
  })
})

// TV-1（12/9 本番の通し試験のつまずき1）: 招待のリンクを未ログインで開いた人に、登録かログインかを選ばせる。
describe('招待のリンクの「初めて／もうある」（TV-1）', () => {
  test('InviteSignInChoiceError なら描かずに選ぶ画面。主ボタンは登録、もう1つはログイン。押すと両方止まる', async () => {
    let drew = false
    const calls: string[] = []
    await startApp({
      ensureSignedIn: async () => {
        throw new InviteSignInChoiceError()
      },
      draw: () => {
        drew = true
      },
      inviteChoice: {
        signUp: () => {
          calls.push('signUp')
        },
        signIn: () => {
          calls.push('signIn')
        },
        reload: () => {},
      },
    })
    expect(drew).toBe(false)
    const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
    expect(screen.dataset.kind).toBe('inviteChoice')
    expect(screen.querySelector('h1')?.textContent).toBe('招待が届いています')
    expect(document.activeElement).toBe(screen.querySelector('h1'))
    expect(document.getElementById('root')?.hidden).toBe(true)
    expect(screen.textContent).toContain('英語')
    expect(screen.textContent).toContain('Sign up')
    // 1c: すでに使っている人が登録の画面に来たとき（「初めて」を押した、Google で入った）の道も書く。
    expect(screen.textContent).toContain('"Sign in" から入って')
    const [signUp, signIn] = Array.from(screen.querySelectorAll('div button')) as HTMLButtonElement[]
    expect(signUp.textContent).toBe('初めて使う（登録する）')
    expect(signIn.textContent).toBe('もうアカウントがある（ログイン）')
    expect(signIn.className).not.toBe(signUp.className)
    signUp.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toEqual(['signUp'])
    expect(signUp.disabled).toBe(true)
    expect(signIn.disabled).toBe(true)
  })

  test('送れなかったら、ボタンを戻す（もう一度押せる）', async () => {
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      showInviteSignInChoice(document, {
        signUp: async () => {},
        signIn: async () => {
          throw new Error('redirect failed')
        },
        reload: () => {},
      })
      const [, signIn] = Array.from(
        document.querySelectorAll(`#${STARTUP_FAILURE_ID} div button`),
      ) as HTMLButtonElement[]
      signIn.click()
      for (let i = 0; i < 5; i++) await Promise.resolve()
      expect(signIn.disabled).toBe(false)
      expect(errors).toHaveLength(1)
    } finally {
      console.error = original
    }
  })

  test('10 言語の辞書で出る（決まった日英の文に落ちない）', async () => {
    const titles = new Set<string>()
    for (const locale of APP_LOCALES) {
      await loadMessages(locale)
      setLocale(locale)
      document.body.innerHTML = '<div id="root"></div>'
      showInviteSignInChoice(document, { signUp: () => {}, signIn: () => {}, reload: () => {} })
      const screen = document.getElementById(STARTUP_FAILURE_ID) as HTMLElement
      const title = screen.querySelector('h1')?.textContent ?? ''
      expect(title).not.toContain(' / ')
      for (const button of Array.from(screen.querySelectorAll('div button'))) {
        expect(button.textContent).not.toContain(' / ')
      }
      expect(screen.textContent).toContain('Sign up')
      expect(screen.textContent).toContain('Sign in')
      titles.add(title)
    }
    expect(titles.size).toBe(10)
  })
})
