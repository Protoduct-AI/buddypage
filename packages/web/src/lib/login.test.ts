import { describe, expect, test } from 'bun:test'
import type { WebLoginSession, WebLoginSlot } from '../slots'
import {
  ACCESS_LOGOUT_PATH,
  createLogin,
  type LoginConfig,
  LoginUnavailableError,
  SignupClosedError,
  SignupLimitedError,
  type Admission,
  AccountSuspendedError,
  DeletionPendingError,
  cancelDeletion,
  readAdmission,
} from './login'
import { type TermsDocument, TermsRequiredError } from './terms-gate'

// ログインとログアウトの導線（直し H。T1-2a の追加の直し。TO-1b で、Access でないログインを差し込み口に分けた）。
//
// 「ログアウト」の3本は、Glance の `routes/auth-logout.test.ts`（止め置きの3本）を、新しい作りに合わせて
// 書き直したもの。Glance は自前のセッション（Cookie と KV）と CLI の券を持ち、`POST /api/auth/logout` が消していた。
// 本製品は自前のセッションを持たない（ログインの提供元が持つ）ので、「ログアウトが、提供元のセッションを
// 終わらせる道へ送る」ことと、「API キーを取り消さない」ことを確かめる。
//   元 1（Cookie のセッションを消す）   → Access のログアウトの道へ送る
//   元 2（CLI の Bearer の券を消す）    → 差し込んだログインのログアウトを呼ぶ（もう1つの提供元）
//   元 3（API キーではログアウトしない） → ログアウトは API に何も書かない（キーは設定の画面でだけ取り消す）
//
// 差し込んだログインは、ここでは作り物（`example`）。本物の差し込みは、それを差し込む配置の側のテストが、
// 同じ createLogin を通して確かめる。

const ORIGIN = 'https://pages.example.test'
const SLOT_CONFIG = { loginProvider: 'example', example: { key: 'pk_x' } }

function fakeSlot({ signedIn = true, fails = false } = {}) {
  const calls: { method: string; target?: string }[] = []
  const loads: LoginConfig[] = []
  const session: WebLoginSession = {
    get isSignedIn() {
      return signedIn
    },
    signIn: async (target) => {
      calls.push({ method: 'signIn', target })
    },
    signOut: async (home) => {
      calls.push({ method: 'signOut', target: home })
    },
  }
  const slot: WebLoginSlot = {
    provider: 'example',
    load: async (config) => {
      loads.push(config)
      if (fails) throw new Error('script blocked')
      return session
    },
  }
  return { slot, calls, loads }
}

function setup(
  config: LoginConfig | Error,
  {
    path = '/',
    signedIn = true,
    fails = false,
    withSlot = true,
    admission,
    terms,
  }: {
    path?: string
    signedIn?: boolean
    fails?: boolean
    withSlot?: boolean
    admission?: () => Promise<Admission>
    terms?: () => Promise<TermsDocument[]>
  } = {},
) {
  const went: string[] = []
  const requests: string[] = []
  const fake = fakeSlot({ signedIn, fails })
  const login = createLogin({
    config: async () => {
      requests.push('GET /api/config')
      if (config instanceof Error) throw config
      return config
    },
    slot: () => (withSlot ? fake.slot : undefined),
    go: (url) => went.push(url),
    here: () => new URL(path, ORIGIN),
    admission,
    terms,
  })
  return { login, went, requests, slotCalls: fake.calls, slotLoads: () => fake.loads.length, loads: fake.loads }
}

describe('ログアウト（止め置きの auth-logout の3本を書き直した）', () => {
  test('Access: Access のログアウトの道（アプリのホストの /cdn-cgi/access/logout）へ送る', async () => {
    const { login, went, slotLoads } = setup({ loginProvider: 'access' }, { path: '/settings' })
    await login.signOut()
    expect(ACCESS_LOGOUT_PATH).toBe('/cdn-cgi/access/logout')
    expect(went).toEqual(['/cdn-cgi/access/logout'])
    // Access の配置では、差し込んだログインを読まない。
    expect(slotLoads()).toBe(0)
  })

  test('差し込んだログイン: そのログアウトを呼び、終わったらこのオリジンの一覧へ戻す。自分では道を移らない', async () => {
    const { login, went, slotCalls, loads } = setup(SLOT_CONFIG, { path: '/d/a1' })
    await login.signOut()
    expect(slotCalls).toEqual([{ method: 'signOut', target: `${ORIGIN}/` }])
    expect(went).toEqual([])
    // 差し込んだログインには、/api/config の答えをそのまま渡す。
    expect(loads).toEqual([SLOT_CONFIG])
  })

  test('ログアウトは API に書き込まない（API キーや連携は取り消さない。読むのは設定だけ）', async () => {
    for (const config of [{ loginProvider: 'access' }, SLOT_CONFIG]) {
      const { login, requests, slotLoads } = setup(config)
      await login.signOut()
      await login.signOut()
      // 設定は1回だけ読み、ほかの API は呼ばない。差し込んだログインの部品も1回だけ読む。
      expect(requests).toEqual(['GET /api/config'])
      expect(slotLoads()).toBe(config.loginProvider === 'access' ? 0 : 1)
    }
  })

  test('提供元が分からない・合う差し込みが無いときは、どこへも送らず失敗を返す（画面が「できませんでした」を出す）', async () => {
    const unknown = setup({ loginProvider: 'google' })
    await expect(unknown.login.signOut()).rejects.toBeInstanceOf(LoginUnavailableError)
    expect(unknown.went).toEqual([])
    expect(unknown.slotLoads()).toBe(0)
    const noSlot = setup(SLOT_CONFIG, { withSlot: false })
    await expect(noSlot.login.signOut()).rejects.toBeInstanceOf(LoginUnavailableError)
    expect(noSlot.went).toEqual([])
    const broken = setup(SLOT_CONFIG, { fails: true })
    await expect(broken.login.signOut()).rejects.toBeInstanceOf(LoginUnavailableError)
    expect(broken.slotCalls).toEqual([])
  })
})

describe('ログイン（自前の画面は作らない）', () => {
  // 条件（SPEC v03 10.2 の T1-2a の行）: ログインの後に戻る先は、本体のオリジンの道だけ。外の URL を渡されても、
  // そこへは送らない（一覧 `/` に替える）。プロトコルを省いた形、バックスラッシュの形、利用者名の形、似た名前の
  // ホスト、javascript: と data: も。差し込んだログインにも、直した後の URL だけを渡す。
  test('the return address after sign-in is only ever a path on this origin, whatever form an outside URL takes', async () => {
    const outside = [
      'https://evil.example/steal',
      '//evil.example',
      '//evil.example/path?x=1',
      '/\\evil.example',
      '\\\\evil.example',
      '/\t/evil.example',
      'https://pages.example.test.evil.example/',
      'https://pages.example.test@evil.example/',
      'http://pages.example.test/',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
    ]
    for (const config of [{ loginProvider: 'access' }, SLOT_CONFIG]) {
      const { login, went, slotCalls } = setup(config, { path: '/settings' })
      for (const target of outside) await login.signIn(target)
      const sent = [...went, ...slotCalls.map((call) => call.target as string)]
      expect(sent).toHaveLength(outside.length)
      for (const url of sent) expect(url).toBe(`${ORIGIN}/`)
    }
    // 同じオリジンの道は、そのまま（問いと # も）。
    const { login, went } = setup({ loginProvider: 'access' })
    await login.signIn('/d/a1?v=2#c-1')
    await login.signIn(`${ORIGIN}/b/b1`)
    expect(went).toEqual([`${ORIGIN}/d/a1?v=2#c-1`, `${ORIGIN}/b/b1`])
  })

  test('差し込んだログインで未ログイン: 描かずにそのログインの画面へ送り、戻り先は元の道（問いと # も）', async () => {
    const { login, slotCalls } = setup(SLOT_CONFIG, { path: '/d/a1?v=2#c-1', signedIn: false })
    expect(await login.ensureSignedIn()).toBe(false)
    expect(slotCalls).toEqual([{ method: 'signIn', target: `${ORIGIN}/d/a1?v=2#c-1` }])
  })

  test('差し込んだログインでログイン済み・Access・設定を読めない・公開リンクは、そのまま描く', async () => {
    const signedIn = setup(SLOT_CONFIG)
    expect(await signedIn.login.ensureSignedIn()).toBe(true)
    expect(signedIn.slotCalls).toEqual([])

    const access = setup({ loginProvider: 'access' })
    expect(await access.login.ensureSignedIn()).toBe(true)
    expect(access.slotLoads()).toBe(0)

    const broken = setup(new Error('offline'))
    expect(await broken.login.ensureSignedIn()).toBe(true)

    const publicLink = setup(SLOT_CONFIG, { path: '/s/tok', signedIn: false })
    expect(await publicLink.login.ensureSignedIn()).toBe(true)
    expect(publicLink.requests).toEqual([])
    expect(publicLink.slotCalls).toEqual([])
  })

  // SPEC v08 の G2 (c): ログインの部品を読めなかったときは、殻を描かない（「ログインの準備ができませんでした」）。
  test('ログインの部品を読めない・合う差し込みが無い・ログインの画面へ送れないときは、描かずに LoginUnavailableError', async () => {
    const blocked = setup(SLOT_CONFIG, { fails: true, signedIn: false })
    await expect(blocked.login.ensureSignedIn()).rejects.toBeInstanceOf(LoginUnavailableError)
    // 失敗は覚えない（「やり直す」で、もう一度読む）。
    await expect(blocked.login.ensureSignedIn()).rejects.toBeInstanceOf(LoginUnavailableError)
    expect(blocked.slotLoads()).toBe(2)

    // 画面の束に、その提供元の差し込みが無い（組み方の取り違え）。
    const noSlot = setup(SLOT_CONFIG, { withSlot: false, signedIn: false })
    await expect(noSlot.login.ensureSignedIn()).rejects.toBeInstanceOf(LoginUnavailableError)
    const unknown = setup({ loginProvider: 'google' })
    await expect(unknown.login.ensureSignedIn()).rejects.toBeInstanceOf(LoginUnavailableError)

    // 読めたが、ログインの画面へ送れない。
    const failing = createLogin({
      config: async () => SLOT_CONFIG,
      slot: () => ({
        provider: 'example',
        load: async () => ({
          isSignedIn: false,
          signIn: async () => {
            throw new Error('redirect failed')
          },
          signOut: async () => {},
        }),
      }),
      go: () => {},
      here: () => new URL('/', ORIGIN),
    })
    await expect(failing.ensureSignedIn()).rejects.toBeInstanceOf(LoginUnavailableError)
  })

  test('「ログインする」: Access は同じ道を開き直し（Access が守る）、差し込んだログインはそのログインへ。戻り先はこのオリジンだけ', async () => {
    const access = setup({ loginProvider: 'access' }, { path: '/oauth/authorize?client_id=c' })
    await access.login.signIn()
    expect(access.went).toEqual([`${ORIGIN}/oauth/authorize?client_id=c`])

    const slot = setup(SLOT_CONFIG, { path: '/oauth/authorize?client_id=c' })
    await slot.login.signIn()
    await slot.login.signIn('https://evil.example/steal')
    await slot.login.signIn('/settings')
    expect(slot.slotCalls.map((call) => call.target)).toEqual([
      `${ORIGIN}/oauth/authorize?client_id=c`,
      `${ORIGIN}/`,
      `${ORIGIN}/settings`,
    ])
  })
})

// TK-7: 申し込みの門（クラウド版の招待制）。ログインはできたが利用者として入れなかった人には、殻を描かない。
describe('申し込みの門（TK-7）', () => {
  test('差し込んだログインでログイン済みでも、門が closed なら描かずに SignupClosedError', async () => {
    let asked = 0
    const { login } = setup(SLOT_CONFIG, {
      admission: async () => {
        asked++
        return 'closed'
      },
    })
    await expect(login.ensureSignedIn()).rejects.toBeInstanceOf(SignupClosedError)
    expect(asked).toBe(1)
  })

  test('TU-6: 登録の上限（limited）なら描かずに SignupLimitedError', async () => {
    const { login } = setup(SLOT_CONFIG, { admission: async () => 'limited' })
    await expect(login.ensureSignedIn()).rejects.toBeInstanceOf(SignupLimitedError)
  })

  test('門が ok・答えられない（投げる）ときは描く。未ログイン・Access・公開リンクでは門を聞かない', async () => {
    expect(await setup(SLOT_CONFIG, { admission: async () => 'ok' }).login.ensureSignedIn()).toBe(true)
    const offline = setup(SLOT_CONFIG, {
      admission: async () => {
        throw new Error('offline')
      },
    })
    expect(await offline.login.ensureSignedIn()).toBe(true)
    let asked = 0
    const count = async () => {
      asked++
      return 'closed' as const
    }
    expect(await setup(SLOT_CONFIG, { signedIn: false, admission: count }).login.ensureSignedIn()).toBe(false)
    expect(await setup({ loginProvider: 'access' }, { admission: count }).login.ensureSignedIn()).toBe(true)
    expect(await setup(SLOT_CONFIG, { path: '/s/tok', admission: count }).login.ensureSignedIn()).toBe(true)
    expect(asked).toBe(0)
  })

  test('別のアカウントでログイン: ログアウトの戻り先に、今の道（招待の # も）を渡せる。ほかのオリジンは一覧', async () => {
    const { login, slotCalls } = setup(SLOT_CONFIG, { path: '/invite#tok-1' })
    await login.signOut(`${ORIGIN}/invite#tok-1`)
    await login.signOut('https://evil.example/x')
    await login.signOut()
    expect(slotCalls).toEqual([
      { method: 'signOut', target: `${ORIGIN}/invite#tok-1` },
      { method: 'signOut', target: `${ORIGIN}/` },
      { method: 'signOut', target: `${ORIGIN}/` },
    ])
  })
})

// TK-5: 退会の猶予の間の人には、殻を描かない（「退会の手続き中」の画面へ）。
describe('退会の猶予（TK-5）', () => {
  test('門が「猶予の間」と答えたら、消える時刻つきの DeletionPendingError', async () => {
    const { login } = setup(SLOT_CONFIG, { admission: async () => ({ pending: 1_900_000_000_000 }) })
    const error = await login.ensureSignedIn().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DeletionPendingError)
    expect((error as DeletionPendingError).purgeAt).toBe(1_900_000_000_000)
  })

  test('/api/me の 403 を読み分ける: 招待制・猶予の間（時刻つき）・ほかの 403 と時刻の無い答えは ok', async () => {
    const answer = (status: number, body: unknown) =>
      (async () => Response.json(body, { status })) as unknown as typeof fetch
    expect(await readAdmission(answer(200, {}))).toBe('ok')
    expect(await readAdmission(answer(403, { error: 'signup_closed' }))).toBe('closed')
    // TU-6: 429 は signup_limited だけ。ほかの 429（頻度の上限など）は、各画面が案内を出す。
    expect(await readAdmission(answer(429, { error: 'signup_limited' }))).toBe('limited')
    expect(await readAdmission(answer(429, { error: 'rate_limited' }))).toBe('ok')
    expect(await readAdmission(answer(403, { error: 'signup_limited' }))).toBe('ok')
    expect(await readAdmission(answer(403, { error: 'account_deletion_pending', purgeAt: 5 }))).toEqual({ pending: 5 })
    expect(await readAdmission(answer(403, { error: 'account_deletion_pending' }))).toBe('ok')
    expect(await readAdmission(answer(403, { error: 'account_deletion_pending', purgeAt: '5' }))).toBe('ok')
    expect(await readAdmission(answer(403, { error: 'forbidden' }))).toBe('ok')
  })

  test('取り消しは DELETE /api/account/deletion（同じオリジン）。200 のときだけ true', async () => {
    const seen: [string, RequestInit | undefined][] = []
    const fetcher = (status: number) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push([String(input), init])
        return Response.json({}, { status })
      }) as unknown as typeof fetch
    expect(await cancelDeletion(fetcher(200))).toBe(true)
    expect(await cancelDeletion(fetcher(409))).toBe(false)
    expect(seen[0]?.[0]).toBe('/api/account/deletion')
    expect(seen[0]?.[1]).toMatchObject({ method: 'DELETE', credentials: 'same-origin' })
  })
})

// TK-6: 規約などへの同意。ログイン済みで、まだ同意していない文があれば、殻を描かずに同意の画面（TermsRequiredError）。
describe('規約などへの同意（TK-6）', () => {
  const DOC: TermsDocument = {
    kind: 'terms',
    title: '利用規約',
    version: '2026-11-30',
    url: '/legal/terms',
    changes: null,
    reference: null,
    state: 'first',
  }

  test('まだ同意していない文があれば TermsRequiredError（文を持つ）。招待制の門の後に聞く', async () => {
    const order: string[] = []
    const { login } = setup(SLOT_CONFIG, {
      path: '/invite#t=abc',
      admission: async () => {
        order.push('admission')
        return 'ok'
      },
      terms: async () => {
        order.push('terms')
        return [DOC]
      },
    })
    const error = await login.ensureSignedIn().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TermsRequiredError)
    expect((error as TermsRequiredError).pending).toEqual([DOC])
    expect(order).toEqual(['admission', 'terms'])
  })

  test('招待制で断られた人には、同意を聞かない（招待制の画面が先）', async () => {
    let asked = 0
    const { login } = setup(SLOT_CONFIG, {
      admission: async () => 'closed',
      terms: async () => {
        asked++
        return [DOC]
      },
    })
    await expect(login.ensureSignedIn()).rejects.toBeInstanceOf(SignupClosedError)
    expect(asked).toBe(0)
  })

  test('同意済み・分からない（投げる）ときは描く。未ログイン・Access・公開リンクでは聞かない', async () => {
    expect(await setup(SLOT_CONFIG, { terms: async () => [] }).login.ensureSignedIn()).toBe(true)
    expect(
      await setup(SLOT_CONFIG, {
        terms: async () => {
          throw new Error('offline')
        },
      }).login.ensureSignedIn(),
    ).toBe(true)
    let asked = 0
    const terms = async () => {
      asked++
      return [DOC]
    }
    expect(await setup(SLOT_CONFIG, { signedIn: false, terms }).login.ensureSignedIn()).toBe(false)
    expect(await setup({ loginProvider: 'access' }, { terms }).login.ensureSignedIn()).toBe(true)
    expect(await setup(SLOT_CONFIG, { path: '/s/abc', terms }).login.ensureSignedIn()).toBe(true)
    expect(asked).toBe(0)
  })
})

// TU-2: 運営が無効にした人には、殻を描かない（「運営が止めています」の画面へ）。
describe('運営の無効（TU-2）', () => {
  test('門が「無効」と答えたら、理由と宛先つきの AccountSuspendedError（猶予より先）', async () => {
    const { login } = setup(SLOT_CONFIG, {
      admission: async () => ({ suspended: { reason: 'spam', appeal: 'mailto:a@example.com' } }),
    })
    const error = await login.ensureSignedIn().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AccountSuspendedError)
    expect([(error as AccountSuspendedError).reason, (error as AccountSuspendedError).appeal]).toEqual([
      'spam',
      'mailto:a@example.com',
    ])
  })

  test('/api/me の 403 account_suspended を読む。形の悪い値は「そのほか」と宛先なし', async () => {
    const answer = (status: number, body: unknown) =>
      (async () => Response.json(body, { status })) as unknown as typeof fetch
    expect(
      await readAdmission(
        answer(403, { error: 'account_suspended', hold: { reason: 'phishing', appeal: 'https://x.example/a' } }),
      ),
    ).toEqual({ suspended: { reason: 'phishing', appeal: 'https://x.example/a' } })
    expect(await readAdmission(answer(403, { error: 'account_suspended', hold: { reason: 5, appeal: 7 } }))).toEqual({
      suspended: { reason: 'other', appeal: null },
    })
    expect(await readAdmission(answer(403, { error: 'account_suspended' }))).toEqual({
      suspended: { reason: 'other', appeal: null },
    })
  })
})
