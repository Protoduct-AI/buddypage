// TP-4（SPEC v07 4.2、3b 章の V4、4.8 の P5）: ページの枠のための本体の CSP。
// - 中身のオリジンは、殻の**全体**の frame-src に1つだけ（ページの道だけではない: 画面の中の移動では CSP を読み直さないため）。
// - 変わるのは frame-src の1項目だけ。'unsafe-inline'（script-src）・'unsafe-eval' は、どの道にも足さない。
// - 同意の画面と、厳しい上書きの道（添付）には足さない。
import { describe, expect, test } from 'bun:test'
import { buildCsp, serializeCsp } from '@app/shared'
import { APP_ORIGIN } from '../../test/workerd/auth-keys'
import { app } from '../app'
import type { AppEnv } from '../types'
import { CONSENT_PATH } from './security-headers'

const CONTENT = 'https://content.example.net'
const base = { LOGIN_PROVIDER: 'access', PUBLIC_ORIGIN: APP_ORIGIN }
const OSS = serializeCsp(buildCsp())

const req = (path: string, env: Record<string, unknown>) =>
  app.request(`${APP_ORIGIN}${path}`, {}, {
    ...env,
    ASSETS: { fetch: async () => new Response('<!doctype html><div id="root"></div>') },
  } as unknown as AppEnv['Bindings'])

const directives = (csp: string | null) => (csp ?? '').split('; ')

describe('ページの枠と本体の CSP', () => {
  test('ページ・文書・ボード・スライド・一覧・公開リンクの道で、同じ CSP。frame-src は中身のオリジン1つだけ', async () => {
    const seen = new Set<string>()
    for (const path of ['/p/abc', '/d/abc', '/b/abc', '/l/abc', '/', '/s', '/api/health']) {
      const csp = (await req(path, { ...base, CONTENT_ORIGIN: CONTENT })).headers.get('content-security-policy')
      seen.add(csp ?? '')
      // 一字ずつ: frame-src の値は中身のオリジン1つ（'self' も、ほかの先も無い）。
      expect(directives(csp).filter((d) => d.startsWith('frame-src'))).toEqual([`frame-src ${CONTENT}`])
    }
    expect(seen.size).toBe(1)
  })

  test('変わるのは frame-src の1項目だけ。script-src に unsafe-inline・unsafe-eval は無い', async () => {
    const csp = (await req('/p/abc', { ...base, CONTENT_ORIGIN: CONTENT })).headers.get('content-security-policy')
    const before = directives(OSS)
    const after = directives(csp)
    expect(after.length).toBe(before.length)
    expect(after.filter((d, i) => d !== before[i])).toEqual([`frame-src ${CONTENT}`])
    const script = after.find((d) => d.startsWith('script-src ')) ?? ''
    expect(script).not.toContain("'unsafe-inline'")
    expect(csp).not.toContain("'unsafe-eval'")
    expect(csp).not.toContain('*')
  })

  test('同意の画面には、中身のオリジンを足さない（今までと一字も同じ）', async () => {
    const csp = (await req(CONSENT_PATH, { ...base, CONTENT_ORIGIN: CONTENT })).headers.get('content-security-policy')
    expect(csp).not.toContain(CONTENT)
    expect(directives(csp).find((d) => d.startsWith('frame-src'))).toBe("frame-src 'self'")
    // 末尾の `/` があっても同じ。
    const slash = (await req(`${CONSENT_PATH}/`, { ...base, CONTENT_ORIGIN: CONTENT })).headers.get(
      'content-security-policy',
    )
    expect(slash).not.toContain(CONTENT)
  })

  test('添付の厳しい CSP には足さない', async () => {
    for (const path of ['/s/abc/attachments/x', '/api/artifacts/a/attachments/b']) {
      const csp = (await req(path, { ...base, CONTENT_ORIGIN: CONTENT })).headers.get('content-security-policy')
      expect(csp).toBe("default-src 'none'; sandbox; frame-ancestors 'none'")
    }
  })
})
