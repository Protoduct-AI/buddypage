// 直しの一覧の 20: client-id.ts のライブラリの写しは、入っているライブラリの版と、見比べた版が同じであること。
// 版を上げたら、ここが落ちる。client-id.ts の注のとおりに3つの写しを元と見比べてから、`CHECKED_AGAINST` を直す。

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CHECKED_AGAINST } from './client-id'

function installedVersion(): string {
  let dir = dirname(Bun.resolveSync('@cloudflare/workers-oauth-provider', import.meta.dir))
  for (let i = 0; i < 6; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string }
      if (pkg.name === '@cloudflare/workers-oauth-provider' && pkg.version) return pkg.version
    } catch {
      // 上の階へ。
    }
    dir = dirname(dir)
  }
  throw new Error('the installed @cloudflare/workers-oauth-provider was not found')
}

describe('the copies in client-id.ts', () => {
  test('were compared with the installed library version', () => {
    expect(installedVersion()).toBe(CHECKED_AGAINST)
    const pinned = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(pinned.dependencies['@cloudflare/workers-oauth-provider']).toBe(CHECKED_AGAINST)
  })
})
