import { describe, expect, test } from 'bun:test'
import { checkText, run } from './check-names'
import { stripComments } from './lib/files'

const VENDOR = ['Pl', 'ivo'].join('')

describe('check-names', () => {
  test('the product name written in code is flagged; reading it from the config is not', () => {
    expect(checkText('packages/web/src/x.tsx', "const title = 'my-product'", 'my-product').map((f) => f.rule)).toEqual([
      'product-name',
    ])
    expect(checkText('packages/web/src/x.tsx', 'const title = PRODUCT.name', 'my-product')).toEqual([])
  })

  test('the one config file may hold the product name', () => {
    expect(checkText('packages/shared/src/product.ts', "name: 'my-product'", 'my-product')).toEqual([])
  })

  test('the upstream name is allowed in a comment (provenance) but not in code', () => {
    expect(checkText('a.ts', '// carried over from Glance\nconst x = 1', 'p')).toEqual([])
    expect(checkText('a.ts', "const cookie = 'glance_session'", 'p').map((f) => f.rule)).toEqual(['upstream-name'])
    expect(checkText('a.ts', 'const GLANCE_DB = 1', 'p').map((f) => f.rule)).toEqual(['upstream-name'])
  })

  test('the upstream vendor name is flagged even inside a comment', () => {
    expect(checkText('a.ts', `// the ${VENDOR} look`, 'p').map((f) => f.rule)).toEqual(['vendor-name'])
  })

  test('stripComments keeps line numbers and does not treat // inside a string as a comment', () => {
    const text = "const u = 'https://example.com' // note\n/* block\n more */ const v = 2\n<!-- html --> ok"
    const stripped = stripComments(text)
    expect(stripped.split('\n').length).toBe(text.split('\n').length)
    expect(stripped).toContain("'https://example.com'")
    expect(stripped).not.toContain('note')
    expect(stripped).not.toContain('block')
    expect(stripped).toContain('const v = 2')
    expect(stripped).not.toContain('html')
  })

  test('the repository is clean', () => {
    expect(run()).toEqual([])
  })
})
