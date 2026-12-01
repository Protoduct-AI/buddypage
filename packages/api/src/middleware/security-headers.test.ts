import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { PUBLIC_ATTACHMENT_CSP, STRICTER_PATHS, formActionSourceFor, securityHeaders } from './security-headers'

// 道ごとの厳しい上書き（SPEC v03 9.1「公開リンクの決まり」）。経路が付けた値ではなく、道で決まることを見張る。
const env = { PUBLIC_ORIGIN: 'https://app.example.com', LOGIN_PROVIDER: 'access' } as never

function appWith(handler: (c: { header: (k: string, v: string) => void }) => void) {
  const app = new Hono<AppEnv>()
  app.use('*', securityHeaders)
  app.all('*', (c) => {
    handler(c)
    return c.text('body')
  })
  return app
}
const get = (app: Hono<AppEnv>, path: string) => app.request(`https://app.example.com${path}`, {}, env)

describe('stricter headers by path (public links)', () => {
  test('the list of overridden paths is exactly these four (adding one is a deliberate change)', () => {
    expect(STRICTER_PATHS.map((rule) => [String(rule.pattern), rule.header, rule.value])).toEqual([
      ['/^\\/s\\/[^/]+\\/attachments\\/[^/]+$/', 'Content-Security-Policy', PUBLIC_ATTACHMENT_CSP],
      ['/^\\/api\\/artifacts\\/[^/]+\\/attachments\\/[^/]+$/', 'Content-Security-Policy', PUBLIC_ATTACHMENT_CSP],
      ['/^\\/s\\//', 'Referrer-Policy', 'no-referrer'],
      // メールの止めるページ（TM-1）。URL に印がある。
      ['/^\\/mail\\//', 'Referrer-Policy', 'no-referrer'],
    ])
  })

  test('a public attachment gets the sandboxed CSP and no-referrer, even if the route tried to set a looser CSP', async () => {
    const app = appWith((c) => c.header('Content-Security-Policy', "default-src *; script-src * 'unsafe-inline'"))
    const res = await get(app, '/s/tok/attachments/abc')
    expect(res.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })

  test('a document attachment (T2a-7) gets the sandboxed CSP even if the route tried to set a looser one', async () => {
    const app = appWith((c) => c.header('Content-Security-Policy', "default-src *; script-src * 'unsafe-inline'"))
    const res = await get(app, '/api/artifacts/doc-1/attachments/0123456789abcdef0123456789abcdef')
    expect(res.headers.get('Content-Security-Policy')).toBe(PUBLIC_ATTACHMENT_CSP)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    // 上げる道（POST の先）と一覧には付けない（JSON の答えは、ふつうの CSP のまま）。
    expect((await get(app, '/api/artifacts/doc-1/attachments')).headers.get('Content-Security-Policy')).not.toBe(
      PUBLIC_ATTACHMENT_CSP,
    )
  })

  test('the public link page gets no-referrer and keeps the app CSP', async () => {
    const res = await get(
      appWith(() => {}),
      '/s/tok',
    )
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('Content-Security-Policy')).not.toBe(PUBLIC_ATTACHMENT_CSP)
  })

  test('no other path can loosen the CSP or the referrer policy by setting its own', async () => {
    const loose = appWith((c) => {
      c.header('Content-Security-Policy', "default-src *; script-src * 'unsafe-inline'")
      c.header('Referrer-Policy', 'unsafe-url')
    })
    for (const path of [
      '/api/artifacts',
      '/s',
      '/sx/tok/attachments/abc',
      '/s/tok/attachments/abc/extra',
      '/oauth/authorize',
    ]) {
      const res = await get(loose, path)
      expect([path, res.headers.get('Content-Security-Policy')]).not.toEqual([
        path,
        "default-src *; script-src * 'unsafe-inline'",
      ])
      expect([path, res.headers.get('Content-Security-Policy')?.includes("frame-ancestors 'none'")]).toEqual([
        path,
        true,
      ])
      expect([path, res.headers.get('Referrer-Policy')]).not.toEqual([path, 'unsafe-url'])
    }
  })
})

describe('fix J: the consent page form-action source', () => {
  test('http and https redirect URIs give their origin only (no path, no query)', () => {
    expect(formActionSourceFor('http://127.0.0.1:9999/cb?x=1')).toBe('http://127.0.0.1:9999')
    expect(formActionSourceFor('https://Agent.Example.com/oauth/callback')).toBe('https://agent.example.com')
    expect(formActionSourceFor('http://[::1]:8080/cb')).toBe('http://[::1]:8080')
  })
  test('an app scheme gives the scheme only', () => {
    expect(formActionSourceFor('cursor://anysphere.cursor-retrieval/oauth/callback')).toBe('cursor:')
    expect(formActionSourceFor('com.example.app:/oauth')).toBe('com.example.app:')
  })
  test('OS handler schemes and other unknown single-word schemes add nothing (RFC 8252 7.1: reverse-domain or a known agent app)', () => {
    for (const bad of [
      'ms-msdt:/id',
      'search-ms:query=x',
      'ms-settings:',
      'mailto:a@b',
      'tel:1',
      'myapp:/cb',
      'ftp://x/y',
    ]) {
      expect(formActionSourceFor(bad)).toBeNull()
    }
    expect(formActionSourceFor('vscode://anthropic.claude/cb')).toBe('vscode:')
  })
  test('dangerous or broken values add nothing', () => {
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,x',
      'blob:https://a/b',
      'file:///etc/passwd',
      'not a url',
      '',
    ]) {
      expect(formActionSourceFor(bad)).toBeNull()
    }
  })
  test('only the consent path may widen form-action; any other route setting the variable changes nothing', async () => {
    const app = new Hono<AppEnv>()
    app.use('*', securityHeaders)
    app.all('*', (c) => {
      c.set('oauth.formAction', 'https://evil.example')
      return c.text('body')
    })
    const other = await get(app, '/api/me')
    expect(other.headers.get('Content-Security-Policy')).not.toContain('evil.example')
    const consent = await get(app, '/oauth/authorize')
    expect(consent.headers.get('Content-Security-Policy')).toContain("form-action 'self' https://evil.example")
  })
})
