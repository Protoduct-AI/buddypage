import { describe, expect, test } from 'bun:test'
import { check, countRules, isChecked, stripComments } from './check-i18n-source'

describe('check-i18n-source (SPEC_i18n_v01 8.2 rule 3)', () => {
  test('comments are ignored; strings, JSX text and regexes are seen', () => {
    expect(countRules('// 日本語のコメント\n/* これも */ const a = 1')).toEqual({})
    expect(countRules("const a = '日本語'")).toEqual({ ja: 1 })
    expect(countRules('const a = <p>日本語</p>')).toEqual({ ja: 1 })
    expect(countRules('const u = "https://x.example/" // 説明')).toEqual({})
    expect(countRules('const r = /[ぁ-ん]/')).toEqual({ ja: 1 })
    expect(countRules('const t = `a ${b ? `日本` : c}` // 説明')).toEqual({ ja: 1 })
  })

  test('direct locale comparisons and Intl calls are counted', () => {
    expect(countRules("if (locale === 'ja') x()\nconst y = 'en' !== l")).toEqual({ cmp: 2 })
    expect(countRules('d.toLocaleDateString(); new Intl.NumberFormat()')).toEqual({ intl: 2 })
  })

  test('tests, i18n/, test helpers and fixtures are not checked', () => {
    expect(isChecked('i18n/locales/ja/account.ts')).toBe(false)
    expect(isChecked('shell/list/list.test.tsx')).toBe(false)
    expect(isChecked('shell/list/testing.tsx')).toBe(false)
    expect(isChecked('comments/browser-fixture.tsx')).toBe(false)
    expect(isChecked('shell/list/parts.tsx')).toBe(true)
  })

  test('a new Japanese string fails; an allowed file passes', () => {
    expect(check([['shell/new.tsx', "const a = '新しい'"]])[0]).toMatch(/1 ja \(allowed 0\)/)
    expect(check([['lib/startup.ts', "const a = '画面'"]]).filter((p) => /lib\/startup.ts: \d+ ja/.test(p))).toEqual([])
  })

  test('stripComments keeps line numbers', () => {
    const src = 'a\n/* x\ny */\nb // c\n'
    expect(stripComments(src).split('\n').length).toBe(src.split('\n').length)
  })
})

describe('check-i18n-source: more forms (review 1)', () => {
  test('Intl without new, case labels, startsWith, other codes and localeCompare with a code are counted', () => {
    expect(countRules('Intl.DateTimeFormat("x").format(d)')).toEqual({ intl: 1 })
    expect(countRules('let r: Intl.LDMLPluralRule')).toEqual({})
    expect(countRules("switch (l) { case 'ja': break }")).toEqual({ cmp: 1 })
    expect(countRules("l.startsWith('ja')")).toEqual({ cmp: 1 })
    expect(countRules("if (l === 'zh-Hans') x()")).toEqual({ cmp: 1 })
    expect(countRules("a.localeCompare(b, 'ja')")).toEqual({ cmp: 1 })
    expect(countRules('a.localeCompare(b)')).toEqual({})
  })
})
