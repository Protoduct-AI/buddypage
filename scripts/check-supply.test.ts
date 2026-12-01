import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  devOnlyPackages,
  devValueProblems,
  devVarValues,
  inputProblems,
  packageName,
  parseAudit,
  readLeaks,
  sourceMapProblems,
} from './check-supply'
import { ROOT } from './lib/files'

describe('check:supply 依存の弱い所（bun audit の読み）', () => {
  test('空の {} は 0 件', () => {
    expect(parseAudit('{}\n')).toEqual([])
  })
  test('弱い所を、名前・重さ・題・版ごとに読む', () => {
    const out = JSON.stringify({
      pkg: [
        { severity: 'high', title: 'loop', url: 'https://example.test/a', vulnerable_versions: '<1.2.3' },
        { severity: 'moderate', title: 'x', url: 'https://example.test/b', vulnerable_versions: '<1.0.0' },
      ],
    })
    expect(parseAudit(out)).toEqual([
      { name: 'pkg', severity: 'high', title: 'loop', url: 'https://example.test/a', vulnerable: '<1.2.3' },
      { name: 'pkg', severity: 'moderate', title: 'x', url: 'https://example.test/b', vulnerable: '<1.0.0' },
    ])
  })
  test('通信できない（出力が空）・JSON でない・形が違う、は null（照らしていない。0 件と言わない）', () => {
    expect(parseAudit('')).toBeNull()
    expect(parseAudit('error: ConnectionRefused')).toBeNull()
    expect(parseAudit('[]')).toBeNull()
    expect(parseAudit('{"pkg": "x"}')).toBeNull()
  })
})

describe('check:supply 束に開発用のものが無い', () => {
  const root = '/repo'
  test('node_modules の道からパッケージの名前を取る（スコープつきも、入れ子も）', () => {
    expect(packageName('/repo/node_modules/.bun/happy-dom@21.0.4/node_modules/happy-dom/lib/index.js')).toBe(
      'happy-dom',
    )
    expect(packageName('/repo/node_modules/.bun/x/node_modules/@playwright/test/index.js')).toBe('@playwright/test')
    expect(packageName('/repo/packages/api/src/index.ts')).toBeNull()
  })
  test('ふつうのソースと、ふつうの部品は通る', () => {
    expect(
      inputProblems(
        'w',
        [
          '/repo/packages/api/src/index.ts',
          '/repo/packages/web/src/shell/App.tsx',
          // 部品の中の、名前が test に見えるもの（部品の中は、テストの道具の名前だけで見る）
          '/repo/node_modules/.bun/@iconify+utils/node_modules/@iconify/utils/lib/emoji/test/parse.js',
          '/repo/node_modules/.bun/lodash-es/node_modules/lodash-es/stubTrue.js',
        ],
        root,
      ),
    ).toEqual([])
  })
  test('テスト・テストのフォルダ・作り物・手元の秘密・手元の道具は止まる', () => {
    const found = inputProblems(
      'w',
      [
        '/repo/packages/api/src/app.test.ts',
        '/repo/packages/api/test/workerd/helpers.ts',
        '/repo/e2e/fixtures/cross-site.ts',
        '/repo/packages/api/src/room/fake-runtime.ts',
        '/repo/packages/api/src/db/seed.ts',
        '/repo/packages/web/src/comments/browser-fixture.tsx',
        '/repo/packages/api/.dev.vars',
        '/repo/scripts/lib/fake-cloud.ts',
      ],
      root,
    )
    expect(found).toHaveLength(8)
    expect(found[0]).toContain('packages/api/src/app.test.ts')
  })
  test('テストの道具の部品は止まる', () => {
    expect(inputProblems('w', ['/repo/node_modules/.bun/h/node_modules/happy-dom/lib/index.js'], root)).toEqual([
      '束（w）に、テストの道具の部品が入っている: happy-dom',
    ])
  })
  test('配る出力のソースマップ（.map、印、sourcesContent）は止まる', () => {
    expect(
      sourceMapProblems('画面', [
        { path: 'assets/a.js', text: 'x()\n' },
        { path: 'assets/a.js.map', text: '{}' },
        { path: 'assets/b.js', text: 'x()\n//# sourceMappingURL=b.js.map\n' },
        { path: 'assets/c.css', text: 'a{}\n/*# sourceMappingURL=c.css.map */' },
        { path: 'assets/d.js', text: 'var m={"version":3,"sourcesContent":["secret"]}' },
        { path: 'font.woff2', text: null },
      ]),
    ).toHaveLength(4)
  })
  test('手元の .dev.vars の値を読み、出力に入っていれば名前と場所だけを出す（値は出さない）', () => {
    const values = devVarValues(
      '# c\nSESSION_SECRET=aaaaaaaaaaaaaaaaaaaaaaaa\nSHORT=abc\nEMPTY=\nexport LINK_TOKEN_KEY="bbbbbbbbbbbbbbbb"\n',
    )
    expect(values.map((v) => v.name)).toEqual(['SESSION_SECRET', 'LINK_TOKEN_KEY'])
    const found = devValueProblems(
      '本体',
      [{ path: 'index.js', text: 'const k = "bbbbbbbbbbbbbbbb"' }],
      values.map((v) => ({ source: 'packages/api/.dev.vars', ...v })),
    )
    expect(found).toEqual([
      '束（本体）に、手元の秘密の値が入っている: index.js（packages/api/.dev.vars の LINK_TOKEN_KEY）',
    ])
    expect(found.join('')).not.toContain('bbbbbbbb')
  })
})

describe('check:supply 秘密（gitleaks）', () => {
  test('報告からは、場所と種類だけを持つ（Secret・Match を持たない）', () => {
    const leaks = readLeaks(
      JSON.stringify([
        { RuleID: 'aws-access-token', File: 'a.ts', StartLine: 3, Commit: '0123456789abcdef', Secret: 'S', Match: 'M' },
      ]),
    )
    expect(leaks).toEqual([{ rule: 'aws-access-token', file: 'a.ts', line: 3, commit: '01234567' }])
  })
  test('設定は既定の決まりを使い、例外は場所を絞った generic-api-key（と Excalidraw の1行の gcp-api-key）だけ', () => {
    const toml = readFileSync(join(ROOT, '.gitleaks.toml'), 'utf8')
    expect(toml).toMatch(/\[extend\]\s*\nuseDefault = true/)
    const blocks = toml.split('[[allowlists]]').slice(1)
    const rules = blocks.map((b) => /targetRules = \[([^\]]*)\]/.exec(b)?.[1] ?? '（全部）')
    // 最初の1つ（依存・出力・手元の状態）だけが、決まりを絞らない。ほかは決まりを絞る。
    expect(rules[0]).toBe('（全部）')
    for (const r of rules.slice(1)) expect(r).toMatch(/^"(generic-api-key|gcp-api-key)"$/)
    expect(blocks[0]).not.toMatch(/packages\/\[\^\/\]\+\/src|\(\^\|\/\)packages\/'/)
  })
})

describe('check:supply 開発の依存にだけある部品', () => {
  test('package.json の devDependencies にだけある名前を、束に入れてはいけない部品とする', () => {
    const dev = devOnlyPackages([
      { devDependencies: { wrangler: '1', vite: '1', react: '1' } },
      { dependencies: { react: '1' }, devDependencies: { fontkit: '1' } },
      { peerDependencies: { vite: '1' } },
    ])
    expect([...dev].sort()).toEqual(['fontkit', 'wrangler'])
  })
  test('束に入ると止まる。本番の依存の部品は通る', () => {
    const dev = new Set(['wrangler'])
    expect(inputProblems('w', ['/repo/node_modules/.bun/w/node_modules/wrangler/index.js'], '/repo', dev)).toHaveLength(
      1,
    )
    expect(inputProblems('w', ['/repo/node_modules/.bun/r/node_modules/react/index.js'], '/repo', dev)).toEqual([])
  })
  test('__fixtures__ の中のファイルも止まる', () => {
    expect(inputProblems('w', ['/repo/packages/api/src/__fixtures__/a.json'], '/repo')).toHaveLength(1)
  })
})
