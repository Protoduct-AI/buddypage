import { expect, test } from 'bun:test'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { ConsentScreen } from './ConsentScreen'
import { type ConsentView, parseConsentView, readConsentView } from './view'

setLocale('ja')

const consent = (fields: Partial<Extract<ConsentView, { kind: 'consent' }>> = {}): ConsentView => ({
  kind: 'consent',
  handle: 'handle-1',
  client: { name: 'Test Agent', domain: null },
  redirectHost: '127.0.0.1',
  redirectIsLoopback: true,
  scopes: ['artifacts:read', 'artifacts:write', 'offline_access'],
  person: { name: 'はるか', email: 'haruka@example.com' },
  expiresAt: 1_799_000_000_000,
  ...fields,
})

test('shows the client, the person, where access goes, and each permission; posts to /oauth/authorize', () => {
  const { container } = render(<ConsentScreen view={consent()} />)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Test Agent とつなぎますか')
  expect(container.querySelector('[data-slot="client-origin"]')?.textContent).toContain('確かめていません')
  // 届く広さ（SPEC v03 7.3）: 「すべて」と「共有されたものを含む」を落とさない。
  const reach = container.querySelector('[data-slot="reach"]')?.textContent ?? ''
  expect(reach).toContain('すべてのもの')
  expect(reach).toContain('共有されたものを含む')
  expect(container.querySelector('[data-slot="person"]')?.textContent).toContain('はるか')
  expect(container.querySelector('[data-slot="person"]')?.textContent).toContain('haruka@example.com')
  expect(container.querySelector('[data-slot="redirect"]')?.textContent).toContain('127.0.0.1')
  expect(container.querySelector('[role="note"]:not([data-slot])')?.textContent).toContain('このパソコンの中のアプリ')
  const form = container.querySelector('form') as HTMLFormElement
  expect(form.getAttribute('method')).toBe('post')
  expect(form.getAttribute('action')).toBe('/oauth/authorize')
  expect((form.querySelector('input[name="handle"]') as HTMLInputElement).value).toBe('handle-1')
  const boxes = [...form.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
  expect(boxes.map((b) => [b.value, b.checked, b.disabled])).toEqual([
    ['artifacts:read', true, true],
    ['artifacts:write', true, false],
    ['offline_access', true, false],
  ])
  // 外せない「読む」は、隠した欄で送る（印を消せない欄は、フォームに入らないため）。
  const sent = [...new FormData(form).getAll('scope')]
  expect(sent).toEqual(['artifacts:read', 'artifacts:write', 'offline_access'])
  const buttons = [...form.querySelectorAll('button[type="submit"]')] as HTMLButtonElement[]
  expect(buttons.map((b) => [b.name, b.value, b.textContent])).toEqual([
    ['decision', 'deny', '断る'],
    ['decision', 'approve', '許可する'],
  ])
})

test('sharing:write (sharing with people outside) starts unticked and is sent only when the person ticks it', () => {
  const { container } = render(
    <ConsentScreen
      view={consent({ scopes: ['artifacts:read', 'artifacts:write', 'comments:reply', 'sharing:write'] })}
    />,
  )
  const form = container.querySelector('form') as HTMLFormElement
  const boxes = [...form.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
  expect(boxes.map((b) => [b.value, b.checked, b.disabled])).toEqual([
    ['artifacts:read', true, true],
    ['artifacts:write', true, false],
    ['comments:reply', true, false],
    ['sharing:write', false, false],
  ])
  expect([...new FormData(form).getAll('scope')]).toEqual(['artifacts:read', 'artifacts:write', 'comments:reply'])
  fireEvent.click(boxes[3] as HTMLInputElement)
  expect([...new FormData(form).getAll('scope')]).toEqual([
    'artifacts:read',
    'artifacts:write',
    'comments:reply',
    'sharing:write',
  ])
})

test('a name with markup is shown as text, never as HTML; a verified domain is named', () => {
  const { container } = render(
    <ConsentScreen
      view={consent({
        client: { name: '<img src=x onerror=alert(1)>', domain: 'agent.example' },
        redirectIsLoopback: false,
      })}
    />,
  )
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('<img src=x onerror=alert(1)>')
  expect(container.querySelector('[data-slot="client-origin"]')?.textContent).toContain('agent.example')
  // この機械の中への送り先の注意は出ない（書くの注意は、書くの行にだけ出る。T2b-2）。
  expect(container.querySelector('[role="note"]:not([data-slot])') === null).toBe(true)
})

test('a person without an email is shown by name only', () => {
  const { container } = render(<ConsentScreen view={consent({ person: { name: 'Mio', email: null } })} />)
  expect(container.querySelector('[data-slot="person"]')?.textContent).toBe('Mログイン中Mio')
})

test('sign-in, each error, and a page opened without data have their own message', () => {
  const { rerender } = render(<ConsentScreen view={{ kind: 'signin' }} />)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ログインしてください')
  for (const code of [
    'invalid_request',
    'expired',
    'scope_not_shown',
    'unavailable',
    'maintenance',
    'rate_limited',
  ] as const) {
    rerender(<ConsentScreen view={{ kind: 'error', code }} />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('つなげませんでした')
    expect(screen.queryByRole('button', { name: '許可する' })).toBeNull()
  }
  // 登録の上限（TU-6）は、起動の画面と同じ文。
  rerender(<ConsentScreen view={{ kind: 'error', code: 'signup_limited' }} />)
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('新しい登録を、いまは受け付けられません')
  expect(screen.queryByRole('button', { name: '許可する' })).toBeNull()
  expect(parseConsentView({ kind: 'error', code: 'signup_limited' })).toEqual({ kind: 'error', code: 'signup_limited' })
  rerender(<ConsentScreen view={null} />)
  expect(screen.getByText('このページは、エージェントの画面から開いてください。')).toBeTruthy()
})

test('the embedded data is read only when it has the right shape', () => {
  expect(parseConsentView(consent())).toEqual(consent())
  expect(parseConsentView({ ...consent(), scopes: ['artifacts:read', 'artifacts:delete'] })).toBeNull()
  expect(parseConsentView({ ...consent(), scopes: [] })).toBeNull()
  expect(parseConsentView({ ...consent(), handle: '' })).toBeNull()
  expect(parseConsentView({ kind: 'error', code: 'nope' })).toBeNull()
  expect(parseConsentView({ kind: 'other' })).toBeNull()
  // 並びは、言葉の決まった順に直す。
  const shuffled = parseConsentView({ ...consent(), scopes: ['offline_access', 'artifacts:read'] })
  expect(shuffled?.kind === 'consent' && shuffled.scopes).toEqual(['artifacts:read', 'offline_access'])

  document.body.innerHTML = `<script type="application/json" id="oauth-consent-data">${JSON.stringify(consent()).replace(/</g, '\\u003c')}</script>`
  expect(readConsentView()).toEqual(consent())
  document.body.innerHTML = '<script type="application/json" id="oauth-consent-data">{not json</script>'
  expect(readConsentView()).toBeNull()
  document.body.innerHTML = ''
  expect(readConsentView()).toBeNull()
})

test('sign-in: the button sends the person to the deployment’s sign-in (not to the list), once per press', () => {
  let calls = 0
  render(<ConsentScreen view={{ kind: 'signin' }} onSignIn={() => calls++} />)
  const button = screen.getByRole('button', { name: 'ログインする' })
  // 一覧（`/`）へのリンクではない（直し H。T1-11 の C2）。
  expect(screen.queryByRole('link', { name: 'ログインする' })).toBeNull()
  act(() => {
    fireEvent.click(button)
  })
  expect(calls).toBe(1)
})

test('T2b-2: writing comes with the warning about comment text; reply only is offered with what it does', () => {
  const { container, rerender } = render(
    <ConsentScreen view={consent({ scopes: ['artifacts:read', 'artifacts:write', 'comments:reply'] })} />,
  )
  const warning = container.querySelector('[data-slot="write-warning"]')
  expect(warning?.getAttribute('role')).toBe('note')
  expect(warning?.textContent).toContain('コメントに書かれた文に従って本文を変えることがあります')
  // 注意は「書く」の行の中にある（その行を外せば、何を外すかが分かる）。
  const writeRow = (container.querySelector('input[value="artifacts:write"]') as HTMLInputElement).closest('label')
  expect(writeRow?.contains(warning as Node)).toBe(true)
  const replyRow = (container.querySelector('input[value="comments:reply"]') as HTMLInputElement).closest('label')
  expect(replyRow?.textContent).toContain('返信だけ')
  expect(replyRow?.textContent).toContain('本文は書けません')
  const form = container.querySelector('form') as HTMLFormElement
  expect([...new FormData(form).getAll('scope')]).toEqual(['artifacts:read', 'artifacts:write', 'comments:reply'])
  // 書くを頼まれていなければ、注意は出ない。
  rerender(<ConsentScreen view={consent({ scopes: ['artifacts:read', 'comments:reply'] })} />)
  expect(container.querySelector('[data-slot="write-warning"]') === null).toBe(true)
  // 英語でも出る。
  setLocale('en')
  rerender(<ConsentScreen view={consent({ scopes: ['artifacts:read', 'artifacts:write'] })} />)
  expect(container.querySelector('[data-slot="write-warning"]')?.textContent).toContain(
    'because of what a comment says',
  )
  setLocale('ja')
})

test('T2b-2: the shape check accepts comments:reply and orders it after write', () => {
  const view = parseConsentView({ ...consent(), scopes: ['comments:reply', 'artifacts:read'] })
  expect(view?.kind === 'consent' && view.scopes).toEqual(['artifacts:read', 'comments:reply'])
})

test('TA-4: “use while away” says it ends after 30 days without use (Japanese and English); the form is unchanged', () => {
  const offlineRow = (c: HTMLElement) =>
    (c.querySelector('input[value="offline_access"]') as HTMLInputElement).closest('label')?.textContent ?? ''
  const { container, rerender } = render(<ConsentScreen view={consent()} />)
  expect(offlineRow(container)).toContain('30 日使わないと切れます')
  setLocale('en')
  try {
    rerender(<ConsentScreen view={consent({ handle: 'handle-2' })} />)
    expect(offlineRow(container)).toContain('Ends after 30 days without use')
  } finally {
    setLocale('ja')
  }
  const form = container.querySelector('form') as HTMLFormElement
  expect([...new FormData(form).getAll('scope')]).toEqual(['artifacts:read', 'artifacts:write', 'offline_access'])
})
