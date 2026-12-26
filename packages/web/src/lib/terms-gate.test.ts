import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { setLocale } from '@/i18n'
import { startApp } from './startup'
import {
  type AcceptAnswer,
  TERMS_GATE_ID,
  type TermsDocument,
  TermsRequiredError,
  acceptTerms,
  parsePending,
  readPendingTerms,
  showTermsGate,
} from './terms-gate'

// TK-6: 規約などへの同意の画面（規約などの下書き v01 の K5・K7・K8・K10）。

const TERMS: TermsDocument = {
  kind: 'terms',
  title: '利用規約',
  version: '2026-11-30',
  url: '/legal/terms',
  changes: null,
  reference: null,
  state: 'first',
}
const PRIVACY: TermsDocument = { ...TERMS, kind: 'privacy', title: 'プライバシーポリシー', url: '/legal/privacy' }
/** 英語の参考訳つき（i18n の仕様 4.2 A10）。 */
const TERMS_EN: TermsDocument = {
  ...TERMS,
  changes: '第17条を足しました。',
  reference: { title: 'Terms of Service', url: '/legal/en/terms', changes: 'We added Article 17.' },
}
const PRIVACY_EN: TermsDocument = {
  ...PRIVACY,
  changes: '2章を直しました。',
  reference: { title: 'Privacy Policy', url: '/legal/en/privacy', changes: 'We changed section 2.' },
}

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  document.body.innerHTML = ''
})

const gate = () => document.getElementById(TERMS_GATE_ID) as HTMLElement
const box = () => gate().querySelector('input[type="checkbox"]') as HTMLInputElement
const buttons = () => [...gate().querySelectorAll('button')] as HTMLButtonElement[]
const flush = () => new Promise((r) => setTimeout(r, 0))

function deps(answers: AcceptAnswer[] = [{ ok: true, pending: [] }], reload: TermsDocument[] = []) {
  const log: string[] = []
  return {
    log,
    accept: async (docs: TermsDocument[]) => {
      log.push(`accept ${docs.map((d) => `${d.kind}@${d.version}`).join(',')}`)
      return answers.shift() ?? { ok: true as const, pending: [] }
    },
    reload: async () => {
      log.push('reload')
      return reload
    },
    signOut: () => log.push('signOut'),
    done: () => log.push('done'),
  }
}

describe('同意の画面', () => {
  test('2つの文へのリンク、同意の文、初めは空のチェック。チェックを入れるまで進めない。焦点は見出し', () => {
    showTermsGate([TERMS, PRIVACY], deps())
    expect(document.getElementById('root')?.hidden).toBe(true)
    const links = [...gate().querySelectorAll('a')]
    expect(links.map((a) => [a.getAttribute('href'), a.target, a.rel])).toEqual([
      ['/legal/terms', '_blank', 'noopener'],
      ['/legal/privacy', '_blank', 'noopener'],
    ])
    expect(gate().textContent).toContain('利用規約とプライバシーポリシーを読み、同意します')
    expect(box().checked).toBe(false)
    const [accept, signOut] = buttons()
    expect(accept.textContent).toBe('同意して進む')
    expect(accept.disabled).toBe(true)
    expect(signOut.textContent).toBe('ログアウト')
    expect(signOut.disabled).toBe(false)
    expect(document.activeElement?.tagName).toBe('H1')
    // チェックはラベルの中（ラベルを押しても入る）。
    expect(box().closest('label')).not.toBeNull()
  })

  test('チェックして進むと、送った版のまま記録を頼み、画面を外して殻を描く（道は変えない）', async () => {
    const d = deps()
    showTermsGate([TERMS, PRIVACY], d)
    box().click()
    expect(buttons()[0].disabled).toBe(false)
    buttons()[0].click()
    await flush()
    expect(d.log).toEqual(['accept terms@2026-11-30,privacy@2026-11-30', 'done'])
    expect(gate()).toBeNull()
    expect(document.getElementById('root')?.hidden).toBe(false)
  })

  test('同意しない人は、ログアウトだけできる', () => {
    const d = deps()
    showTermsGate([TERMS, PRIVACY], d)
    buttons()[1].click()
    expect(d.log).toEqual(['signOut'])
  })

  test('記録できないときは知らせを出し、画面に留まる（もう一度押せる）', async () => {
    const d = deps([{ ok: false, reason: 'failed' }])
    showTermsGate([TERMS], d)
    box().click()
    buttons()[0].click()
    await flush()
    expect(gate().querySelector('[role="alert"]')?.textContent).toContain('記録できませんでした')
    expect(buttons()[0].disabled).toBe(false)
    expect(d.log).toEqual(['accept terms@2026-11-30'])
  })

  test('開いている間に版が上がったら、今の版で描き直し、チェックは外れる', async () => {
    const next = {
      ...PRIVACY,
      version: '2027-01-15',
      state: 'updated' as const,
      changes: '保存の期間を書き足しました。',
    }
    const d = deps([{ ok: false, reason: 'outdated' }], [next])
    showTermsGate([PRIVACY], d)
    box().click()
    buttons()[0].click()
    await flush()
    await flush()
    expect(d.log).toEqual(['accept privacy@2026-11-30', 'reload'])
    expect(gate().textContent).toContain('版 2027-01-15')
    expect(gate().textContent).toContain('変わった所: 保存の期間を書き足しました。')
    expect(box().checked).toBe(false)
    expect(gate().querySelector('[role="alert"]')?.textContent).toContain('新しくなりました')
  })

  test('版が上がっただけの人には、見出しと変わった所のまとめ（K7）', () => {
    showTermsGate([{ ...PRIVACY, state: 'updated', changes: '第3章を直しました。' }], deps())
    expect(gate().querySelector('h1')?.textContent).toBe('利用規約などが新しくなりました')
    expect(gate().textContent).toContain('変わった所: 第3章を直しました。')
  })

  test('英語の画面では「日本語だけです」の1行（文は日本語だけ。K10）', () => {
    setLocale('en')
    showTermsGate([TERMS, PRIVACY], deps())
    expect(gate().textContent).toContain('These documents are in Japanese only.')
    expect(gate().textContent).toContain('I have read and agree to the 利用規約 and the プライバシーポリシー.')
    setLocale('ja')
    showTermsGate([TERMS, PRIVACY], deps())
    expect(gate().textContent).not.toContain('Japanese only')
  })

  test('英語の画面: 題と「変わった所」は英語の参考訳から、両方へのリンク、参考訳の注記。記録するのは正本の版（A10）', async () => {
    setLocale('en')
    const d = deps()
    showTermsGate(
      [
        { ...TERMS_EN, state: 'updated' },
        { ...PRIVACY_EN, state: 'updated' },
      ],
      d,
    )
    const links = [...gate().querySelectorAll('a')]
    expect(links.map((a) => [a.getAttribute('href'), a.target, a.hreflang])).toEqual([
      ['/legal/en/terms', '_blank', 'en'],
      ['/legal/terms', '_blank', 'ja'],
      ['/legal/en/privacy', '_blank', 'en'],
      ['/legal/privacy', '_blank', 'ja'],
    ])
    expect(links[0]?.textContent).toContain('Terms of Service')
    expect(links[1]?.textContent).toContain('Japanese original')
    const text = gate().textContent ?? ''
    expect(text).toContain('What changed: We added Article 17.')
    expect(text).not.toContain('第17条を足しました')
    expect(text).not.toContain('利用規約')
    expect(text).toContain('English is a reference translation; the Japanese text is authoritative.')
    expect(text).not.toContain('Japanese only')
    expect(text).toContain('I have read and agree to the Terms of Service and the Privacy Policy.')
    // 版は正本の版。送るのも正本の版。
    expect(text).toContain(`Version ${TERMS.version}`)
    box().checked = true
    box().dispatchEvent(new Event('change'))
    buttons()[0]?.click()
    await flush()
    expect(d.log).toEqual([`accept terms@${TERMS.version},privacy@${PRIVACY.version}`, 'done'])
  })

  test('日本語の画面は今のまま: 参考訳があっても正本の題と「変わった所」、リンクは正本だけ、注記なし（A10）', () => {
    showTermsGate([{ ...TERMS_EN, state: 'updated' }], deps())
    const links = [...gate().querySelectorAll('a')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/legal/terms'])
    const text = gate().textContent ?? ''
    expect(text).toContain('変わった所: 第17条を足しました。')
    expect(text).toContain('利用規約を読み、同意します')
    expect(text).not.toContain('Terms of Service')
    expect(text).not.toContain('参考訳')
  })

  test('英語の画面で参考訳の無い文は、正本の題と「日本語だけです」', () => {
    setLocale('en')
    showTermsGate([TERMS_EN, PRIVACY], deps())
    const text = gate().textContent ?? ''
    expect(text).toContain('English is a reference translation')
    expect(text).toContain('These documents are in Japanese only.')
    expect(text).toContain('I have read and agree to the Terms of Service and the プライバシーポリシー.')
  })

  test('サーバーの文字は文字として出す（HTML として読まない）', () => {
    showTermsGate([{ ...TERMS, title: '<img src=x onerror=alert(1)>' }], deps())
    expect(gate().querySelector('img')).toBeNull()
    expect(gate().textContent).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('答えの読み方と送り方', () => {
  test('形の違う答え・ほかのオリジンへのリンクは使わない', () => {
    expect(parsePending({ pending: [TERMS] })).toEqual([TERMS])
    expect(parsePending({ pending: [TERMS_EN] })).toEqual([TERMS_EN])
    // 参考訳の項目が無い答え（参考訳の無い配置）は、参考訳なし。
    const { reference: _omit, ...withoutReference } = TERMS
    expect(parsePending({ pending: [withoutReference] })).toEqual([TERMS])
    for (const bad of [
      null,
      { pending: 'x' },
      { pending: [{ ...TERMS, url: 'https://evil.test/' }] },
      { pending: [{ ...TERMS, url: '//evil.test/' }] },
      { pending: [{ ...TERMS, url: 'javascript:alert(1)' }] },
      { pending: [{ ...TERMS, url: '/api/me' }] },
      { pending: [{ ...TERMS, state: 'x' }] },
      // 参考訳の道は `/legal/en/<名前>` だけ。
      { pending: [{ ...TERMS_EN, reference: { ...TERMS_EN.reference, url: '/legal/terms' } }] },
      { pending: [{ ...TERMS_EN, reference: { ...TERMS_EN.reference, url: 'https://evil.test/' } }] },
      { pending: [{ ...TERMS_EN, reference: { ...TERMS_EN.reference, title: '' } }] },
      { pending: [{ ...TERMS_EN, reference: 'Terms' }] },
    ])
      expect(parsePending(bad)).toBeNull()
  })

  test('読む: 404（差し込みの無い配置）・読めない答えは空。送る: 409 は outdated', async () => {
    const answer = (status: number, body: unknown) =>
      (async () => Response.json(body, { status })) as unknown as typeof fetch
    expect(await readPendingTerms(answer(200, { pending: [TERMS] }))).toEqual([TERMS])
    expect(await readPendingTerms(answer(404, {}))).toEqual([])
    expect(await readPendingTerms(answer(200, { pending: [{ ...TERMS, url: '//x' }] }))).toEqual([])
    expect(await acceptTerms([TERMS], answer(409, {}))).toEqual({ ok: false, reason: 'outdated' })
    expect(await acceptTerms([TERMS], answer(503, {}))).toEqual({ ok: false, reason: 'failed' })
    let sent: unknown = null
    const capture = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body))
      return Response.json({ pending: [] })
    }) as unknown as typeof fetch
    expect(await acceptTerms([TERMS, PRIVACY], capture)).toEqual({ ok: true, pending: [] })
    expect(sent).toEqual({
      accepted: [
        { kind: 'terms', version: '2026-11-30' },
        { kind: 'privacy', version: '2026-11-30' },
      ],
    })
  })
})

describe('起動（startApp）', () => {
  test('TermsRequiredError なら、殻を描かずに同意の画面を出す（失敗の画面ではない）', async () => {
    let drew = 0
    await startApp({
      ensureSignedIn: async () => {
        throw new TermsRequiredError([TERMS, PRIVACY])
      },
      draw: () => {
        drew++
      },
    })
    expect(drew).toBe(0)
    expect(gate()).not.toBeNull()
    expect(document.getElementById('startup-failure')).toBeNull()
  })
})
