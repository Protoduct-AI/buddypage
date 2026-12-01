// T2b-12: 中身のオリジン（CONTENT_ORIGIN）を設定した配置だけ、殻の CSP の frame-src を、それ1つにする（'self' を外す。
// v07 4.8 の P5、4.4 の9）。ほかの指示は一字も変わらない。設定が無い・だめな値なら、今までと同じ。画面の静的ファイルの
// _headers も、ビルドのときの同じ値で、同じ CSP になる。
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BASE_CSP, buildCsp, parseContentOrigin, serializeCsp } from '@app/shared'
import { APP_ORIGIN } from '../../test/workerd/auth-keys'
import { app } from '../app'
import type { AppEnv } from '../types'
import { contentOriginOf } from './security-headers'

const WEB = join(import.meta.dir, '../../../web')
const CONTENT = 'https://content.example.net'
const base = { LOGIN_PROVIDER: 'access', PUBLIC_ORIGIN: APP_ORIGIN }
const OSS_SHELL_CSP = serializeCsp(buildCsp())
const WITH_CONTENT = OSS_SHELL_CSP.replace("frame-src 'self';", `frame-src ${CONTENT};`)

const req = (path: string, env: Record<string, unknown>) =>
  app.request(`${APP_ORIGIN}${path}`, {}, {
    ...env,
    ASSETS: { fetch: async () => new Response('<!doctype html><div id="root"></div>') },
  } as unknown as AppEnv['Bindings'])

describe('parseContentOrigin', () => {
  test.each([
    ['https://content.example.net', 'https://content.example.net'],
    ['https://content.example.net:8443', 'https://content.example.net:8443'],
    ['http://127.0.0.1:8796', 'http://127.0.0.1:8796'],
    ['http://localhost:8796', 'http://localhost:8796'],
  ])('%s → %s', (raw, out) => expect(parseContentOrigin(raw)).toBe(out))
  test.each([
    'http://content.example.net',
    'https://content.example.net/',
    'https://content.example.net/lib',
    'https://*.example.net',
    'https://content.example.net:*',
    'https://localhost',
    'https://user@content.example.net',
    "https://content.example.net 'unsafe-inline'",
    'https://content.example.net;script-src *',
    'javascript:alert(1)',
    'data:',
    "'self'",
    '*',
    '',
    'REPLACE_WITH_CONTENT_ORIGIN',
    // 直さずに断る（中身の Worker と同じ）。
    'https://Content.Example.net',
    ' https://content.example.net ',
    'https://content.example.net:443',
  ])('だめ: %s', (raw) => expect(parseContentOrigin(raw)).toBeNull())
  test('本体と同じオリジンは、だめ（v07 4.2）', () => {
    expect(parseContentOrigin('https://app.example.com', 'https://app.example.com')).toBeNull()
    expect(parseContentOrigin('https://app.example.com', 'https://APP.example.com/')).toBeNull()
    expect(parseContentOrigin('https://content.example.net', 'https://app.example.com')).toBe(CONTENT)
    expect(parseContentOrigin(undefined)).toBeNull()
    expect(parseContentOrigin(42)).toBeNull()
  })
  test('buildCsp: 確かめていない値は受けない', () => {
    expect(() => buildCsp({}, 'https://*.example.net')).toThrow()
    expect(() => buildCsp({}, "https://a.example.net 'unsafe-eval'")).toThrow()
    expect(buildCsp({}, CONTENT).frameSrc).toEqual([CONTENT])
    // 配置が足した先（クラウド版のログイン）は、後ろに並ぶ。
    expect(buildCsp({ frameSrc: ['https://challenges.example.com'] }, CONTENT).frameSrc).toEqual([
      CONTENT,
      'https://challenges.example.com',
    ])
    expect(BASE_CSP.frameSrc).toEqual(["'self'"])
  })
})

describe('殻の CSP', () => {
  test('CONTENT_ORIGIN があれば、frame-src だけが中身のオリジン1つになる（API・殻・公開リンクの道）', async () => {
    for (const path of ['/api/health', '/docs/x', '/s/abc']) {
      const res = await req(path, { ...base, CONTENT_ORIGIN: CONTENT })
      expect(res.headers.get('content-security-policy')).toBe(WITH_CONTENT)
    }
    // 変わるのは frame-src の1項目だけ。
    const a = OSS_SHELL_CSP.split('; ')
    const b = WITH_CONTENT.split('; ')
    expect(a.filter((x, i) => x !== b[i])).toEqual(["frame-src 'self'"])
  })
  test('設定が無い・だめ・本体と同じなら、今までと一字も変わらない', async () => {
    for (const value of [undefined, '', 'https://*.example.net', 'http://evil.test', APP_ORIGIN]) {
      const res = await req('/docs/x', { ...base, CONTENT_ORIGIN: value })
      expect(res.headers.get('content-security-policy')).toBe(OSS_SHELL_CSP)
      expect(contentOriginOf({ ...base, CONTENT_ORIGIN: value })).toBeNull()
    }
  })
  test('添付の厳しい CSP は、そのまま（中身のオリジンを足さない）', async () => {
    const res = await req('/s/abc/attachments/x', { ...base, CONTENT_ORIGIN: CONTENT })
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox; frame-ancestors 'none'")
  })
  test('/api/config: 設定があるときだけ contentOrigin を出す', async () => {
    expect(await (await req('/api/config', { ...base, CONTENT_ORIGIN: CONTENT })).json()).toMatchObject({
      contentOrigin: CONTENT,
    })
    expect(await (await req('/api/config', base)).json()).not.toHaveProperty('contentOrigin')
    expect(await (await req('/api/config', { ...base, CONTENT_ORIGIN: APP_ORIGIN })).json()).not.toHaveProperty(
      'contentOrigin',
    )
  })
  test('静的ファイルの _headers も、ビルドのときの CONTENT_ORIGIN で、同じ CSP になる', async () => {
    const dist = mkdtempSync(join(tmpdir(), 't2b12-csp-'))
    try {
      const build = Bun.spawnSync([process.execPath, 'run', '--silent', 'build', '--outDir', dist], {
        cwd: WEB,
        env: { ...process.env, CSP_EXTRAS: '{}', CONTENT_ORIGIN: CONTENT, PUBLIC_ORIGIN: APP_ORIGIN },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      if (build.exitCode !== 0) throw new Error(build.stderr.toString())
      const file = readFileSync(join(dist, '_headers'), 'utf8')
      expect(file.match(/^ {2}Content-Security-Policy: (.+)$/m)?.[1]).toBe(WITH_CONTENT)
      // 止まる: 形の違う値、本体と同じオリジン（frame-src が 'self' と同じになる。レビュー1回目の1）、本体のオリジンが無い。
      for (const extra of [
        { CONTENT_ORIGIN: 'https://*.example.net', PUBLIC_ORIGIN: APP_ORIGIN },
        { CONTENT_ORIGIN: APP_ORIGIN, PUBLIC_ORIGIN: APP_ORIGIN },
        { CONTENT_ORIGIN: CONTENT, PUBLIC_ORIGIN: '' },
      ]) {
        const bad = Bun.spawnSync([process.execPath, 'run', '--silent', 'build', '--outDir', dist], {
          cwd: WEB,
          env: { ...process.env, CSP_EXTRAS: '{}', ...extra },
          stdout: 'pipe',
          stderr: 'pipe',
        })
        expect(bad.exitCode, JSON.stringify(extra)).not.toBe(0)
      }
    } finally {
      rmSync(dist, { recursive: true, force: true })
    }
  }, 120_000)
})
