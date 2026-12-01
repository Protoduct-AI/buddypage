import { describe, expect, test } from 'bun:test'
import { BASE_CSP, STATIC_SECURITY_HEADERS, buildCsp, buildHeadersFile, serializeCsp } from './security-headers'

// 安全のヘッダーは、Glance の値を外さずに引き継ぐ（SPEC T1-1）。ここで値を1つずつ止める。
describe('security headers carried over from the upstream source', () => {
  test('the non-CSP headers keep the upstream values', () => {
    expect(STATIC_SECURITY_HEADERS).toEqual({
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    })
  })

  test('every upstream directive is still present', () => {
    for (const key of [
      'defaultSrc',
      'scriptSrc',
      'styleSrc',
      'imgSrc',
      'mediaSrc',
      'fontSrc',
      'connectSrc',
      'frameSrc',
      'objectSrc',
      'baseUri',
      'formAction',
    ] as const) {
      expect(BASE_CSP[key].length).toBeGreaterThan(0)
    }
  })

  test('scripts stay same-origin only: no inline, no eval, no remote host', () => {
    // S13（TS-4）: wasm を組み立てる 'wasm-unsafe-eval' だけを足す。JS の eval（'unsafe-eval'）は許さない。
    expect(BASE_CSP.scriptSrc).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(serializeCsp(buildCsp())).not.toMatch(/'unsafe-eval'/)
    expect(BASE_CSP.defaultSrc).toEqual(["'self'"])
    const csp = serializeCsp(buildCsp())
    expect(csp).not.toContain("'unsafe-eval'")
    expect(/script-src[^;]*unsafe-inline/.test(csp)).toBe(false)
    expect(/script-src[^;]*https?:/.test(csp)).toBe(false)
  })

  test('plugins, base and form targets are locked down, and the page cannot be framed', () => {
    expect(BASE_CSP.objectSrc).toEqual(["'none'"])
    expect(BASE_CSP.baseUri).toEqual(["'self'"])
    expect(BASE_CSP.formAction).toEqual(["'self'"])
    expect(BASE_CSP.frameAncestors).toEqual(["'none'"])
  })

  test('no directive allows a wildcard or a non-self remote origin by default', () => {
    for (const sources of Object.values(BASE_CSP)) {
      for (const source of sources) {
        expect(source).not.toBe('*')
        expect(source.startsWith('http')).toBe(false)
      }
    }
  })

  test('serialises in directive order with kebab-case names', () => {
    expect(serializeCsp(buildCsp())).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
        "media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; " +
        "object-src 'none'; base-uri 'self'; form-action 'self'; worker-src 'self'",
    )
  })
})

describe('S13 (TS-4): the sheet adds exactly two things to the shell CSP', () => {
  test("only 'wasm-unsafe-eval' in script-src and worker-src 'self' differ from the earlier policy", () => {
    const before =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      "media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; " +
      "object-src 'none'; base-uri 'self'; form-action 'self'"
    const parse = (csp: string) =>
      new Map(csp.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)] as const))
    const was = parse(before)
    const now = parse(serializeCsp(buildCsp()))
    const added: string[] = []
    for (const [name, sources] of now)
      for (const src of sources) if (!(was.get(name) ?? []).includes(src)) added.push(`${name} ${src}`)
    const removed: string[] = []
    for (const [name, sources] of was)
      for (const src of sources) if (!(now.get(name) ?? []).includes(src)) removed.push(`${name} ${src}`)
    expect(added.sort()).toEqual(["script-src 'wasm-unsafe-eval'", "worker-src 'self'"])
    expect(removed).toEqual([])
  })
})

describe('buildCsp extras (per-deployment additions)', () => {
  test('adds an https origin to the named directive only, without duplicates', () => {
    const csp = buildCsp({ connectSrc: ['https://login.example.com', 'https://login.example.com'] })
    expect(csp.connectSrc).toEqual(["'self'", 'https://login.example.com'])
    expect(csp.scriptSrc).toEqual(["'self'", "'wasm-unsafe-eval'"])
  })

  test('does not mutate the base', () => {
    buildCsp({ imgSrc: ['https://img.example.com'] })
    expect(BASE_CSP.imgSrc).toEqual(["'self'", 'data:'])
  })

  test('refuses values that would switch a protection off', () => {
    for (const bad of [
      "'unsafe-eval'",
      "'unsafe-inline'",
      '*',
      'https://*',
      'http://insecure.example.com',
      'data:',
      'javascript:',
    ]) {
      expect(() => buildCsp({ scriptSrc: [bad] })).toThrow()
    }
    expect(() => buildCsp({ notADirective: ['https://x.example.com'] } as never)).toThrow()
  })

  // S13（TS-4）: worker-src は土台で 'self' だけ（最後に付く）。直し K: 配置が足せる値は https の出どころと 'self'・blob: だけ。
  test("worker-src is 'self' by default, and a deployment may add blob: to it", () => {
    expect(serializeCsp(buildCsp()).endsWith("; form-action 'self'; worker-src 'self'")).toBe(true)
    expect(buildCsp().workerSrc).toEqual(["'self'"])
    expect(buildCsp({ workerSrc: [] }).workerSrc).toEqual(["'self'"])
    const csp = buildCsp({ workerSrc: ["'self'", 'blob:', 'blob:'] })
    expect(csp.workerSrc).toEqual(["'self'", 'blob:'])
    expect(serializeCsp(csp).endsWith("; form-action 'self'; worker-src 'self' blob:")).toBe(true)
  })

  test('blob: and self are accepted for worker-src only', () => {
    for (const key of ['scriptSrc', 'connectSrc', 'frameSrc', 'imgSrc'] as const) {
      expect(() => buildCsp({ [key]: ['blob:'] })).toThrow()
      expect(() => buildCsp({ [key]: ["'self'"] })).toThrow()
    }
    for (const bad of ["'unsafe-eval'", "'unsafe-inline'", '*', 'data:', 'http://x.example.com', 'filesystem:']) {
      expect(() => buildCsp({ workerSrc: [bad] })).toThrow()
    }
  })
})

// G1（SPEC v08 の 2c 章）: ポートの `*` は connect-src だけ。ホストの `*` は頭の `*.` と、その後ろに2つ以上の名前だけ。
describe('wildcards in deployment sources', () => {
  test('a port wildcard is accepted in connect-src only', () => {
    expect(buildCsp({ connectSrc: ['https://*.login.example.com:*'] }).connectSrc).toEqual([
      "'self'",
      'https://*.login.example.com:*',
    ])
    for (const key of ['scriptSrc', 'frameSrc', 'imgSrc', 'workerSrc', 'styleSrc', 'fontSrc', 'formAction'] as const) {
      expect(() => buildCsp({ [key]: ['https://*.login.example.com:*'] })).toThrow()
    }
  })

  test('host wildcards must leave at least three fixed labels, and nothing else is wild', () => {
    for (const bad of [
      'https://*',
      'https://*:*',
      'https://*.com',
      'https://*.com:*',
      'https://*.workers.dev',
      'https://*.pages.dev:*',
      'https://*.co.uk',
      'https://*.example.com',
      'https://login.*.example.com',
      'https://*example.com',
      'https://**.example.com',
      'https://*.*.example.com',
      'https://example',
      'https://*.example.com/path',
      'https://*.example.com:',
      'https://*.example.com:123456',
    ]) {
      expect(() => buildCsp({ connectSrc: [bad] })).toThrow(bad.endsWith(':*') ? /./ : /https origin/)
    }
    expect(buildCsp({ connectSrc: ['https://*.login.example.com', 'https://a.example.com:8443'] }).connectSrc).toEqual([
      "'self'",
      'https://*.login.example.com',
      'https://a.example.com:8443',
    ])
  })
})

describe('_headers file for the static assets', () => {
  const file = buildHeadersFile()

  test('applies every security header to every path', () => {
    expect(file.startsWith('/*\n')).toBe(true)
    for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) expect(file).toContain(`  ${name}: ${value}\n`)
    expect(file).toContain(`  Content-Security-Policy: ${serializeCsp(buildCsp())}\n`)
  })

  test('hashed assets are cached forever', () => {
    expect(file).toContain('/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n')
  })

  // 直しの一覧の 49: 書体は版のフォルダの下に置く決まり（packages/web/FONTS.md）なので、ずっと覚えてよい。
  test('fonts under their version folder are cached forever', () => {
    expect(file).toContain('/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n')
  })
})
