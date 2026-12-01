import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCsp, serializeCsp } from '@app/shared'
import { APP_ORIGIN } from '../../test/workerd/auth-keys'
import { app } from '../app'
import { LOGIN_PROVIDERS } from '../db/schema'
import type { AppEnv } from '../types'
import { loginCspExtras } from './csp'

// TO-1a: クラウド版のログインの CSP は packages/cloud へ移した（packages/cloud/src/auth/csp.test.ts が、元の全部を回す）。
// ここは、本体だけ（OSS 版の入口）の CSP。

const WEB = join(import.meta.dir, '../../../web')
const access = { LOGIN_PROVIDER: 'access', PUBLIC_ORIGIN: APP_ORIGIN }
/** 本体の外のログイン（クラウド版）の値。差し込み口が無いと、本体は何も足さない。 */
const cloudSetting = { ...access, LOGIN_PROVIDER: LOGIN_PROVIDERS.find((v) => v !== 'access') as string }

/** OSS 版の殻の CSP の全部（一字ずつ。SPEC v07 の P5、v08 の G1）。足す先が増えたら落ちる。 */
const OSS_SHELL_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; worker-src 'self'"

test('the OSS entry adds no login hosts, whatever LOGIN_PROVIDER says', () => {
  expect(loginCspExtras(undefined)).toEqual({})
  expect(loginCspExtras(access)).toEqual({})
  expect(loginCspExtras(cloudSetting)).toEqual({})
  expect(serializeCsp(buildCsp())).toBe(OSS_SHELL_CSP)
})

test.each([access, cloudSetting])(
  'the OSS shell CSP is exactly the base list for LOGIN_PROVIDER=$LOGIN_PROVIDER (connect-src and frame-src included)',
  async (env) => {
    const response = await app.request(`${APP_ORIGIN}/api/health`, {}, env as unknown as AppEnv['Bindings'])
    expect(response.headers.get('content-security-policy')).toBe(OSS_SHELL_CSP)
    const shell = await app.request(`${APP_ORIGIN}/docs/x`, {}, {
      ...env,
      ASSETS: { fetch: async () => new Response('<!doctype html><div id="root"></div>') },
    } as unknown as AppEnv['Bindings'])
    expect(shell.headers.get('content-security-policy')).toBe(OSS_SHELL_CSP)
  },
)

test('Worker and built static files use the same CSP for the Access deployment', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'to-1a-oss-csp-'))
  try {
    const build = Bun.spawnSync([process.execPath, 'run', '--silent', 'build', '--outDir', dist], {
      cwd: WEB,
      env: { ...process.env, CSP_EXTRAS: JSON.stringify(loginCspExtras(access)) },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    if (build.exitCode !== 0) throw new Error(build.stderr.toString())
    const file = readFileSync(join(dist, '_headers'), 'utf8')
    const staticCsp = file.match(/^ {2}Content-Security-Policy: (.+)$/m)?.[1]
    const response = await app.request(`${APP_ORIGIN}/api/health`, {}, access as unknown as AppEnv['Bindings'])
    const runtimeCsp = response.headers.get('content-security-policy')
    expect(staticCsp).toBe(runtimeCsp)
    expect(staticCsp).toBe(OSS_SHELL_CSP)
    // S13（TS-4）: worker-src は 'self' だけ（blob: は、クラウド版のログインの配置だけ）。
    expect(staticCsp).not.toContain("blob:'")
    expect(staticCsp?.endsWith("worker-src 'self'")).toBe(true)
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
}, 20_000)
