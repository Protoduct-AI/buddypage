// セットアップと更新の CLI の文の表（scripts/lib/messages。SPEC i18n 4.6）。
// 日本語と英語の表で、キーと {印} がそろい、空の文が無く、手引きへの案内がその言語の手引きを指す。
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/files'
import { envLang, getLang, LANGS, list, placeholders, resolveLang, setLang, t, TABLES } from './lib/messages'

const keys = (lang: 'ja' | 'en') => Object.keys(TABLES[lang]).sort()

describe('the message tables', () => {
  test('ja and en have the same keys', () => {
    expect(keys('en')).toEqual(keys('ja'))
  })
  test('each key has the same placeholders in both languages', () => {
    const diff = keys('ja').filter(
      (k) =>
        JSON.stringify(placeholders(TABLES.ja[k as keyof typeof TABLES.ja])) !==
        JSON.stringify(placeholders(TABLES.en[k as keyof typeof TABLES.en])),
    )
    expect(diff).toEqual([])
  })
  test('no empty messages', () => {
    for (const lang of LANGS)
      for (const [k, v] of Object.entries(TABLES[lang]))
        expect({ lang, k, empty: v.trim() === '' }).toEqual({ lang, k, empty: false })
  })
  test('the English table has no Japanese text', () => {
    const ja = Object.entries(TABLES.en).filter(([, v]) => /[぀-ヿ一-鿿]/.test(v))
    expect(ja).toEqual([])
  })
  test('links to guides point to the guide in that language, and the guide exists', () => {
    for (const lang of LANGS)
      for (const [k, v] of Object.entries(TABLES[lang]))
        for (const [path] of v.matchAll(/docs\/[\w/.-]+\.md/g)) {
          expect({
            lang,
            k,
            path,
            ok: lang === 'en' ? path.startsWith('docs/en/') : !path.startsWith('docs/en/'),
          }).toEqual({ lang, k, path, ok: true })
          expect(existsSync(join(ROOT, path))).toBe(true)
        }
  })
})

describe('t', () => {
  afterEach(() => setLang('en'))
  test('replaces placeholders, keeps unknown ones, and follows the current language', () => {
    setLang('en')
    expect(t('setup.plan.name', { name: 'pages' })).toBe('Deployment name: pages')
    expect(t('setup.plan.name')).toBe('Deployment name: {name}')
    setLang('ja')
    expect(getLang()).toBe('ja')
    expect(t('setup.plan.name', { name: 'pages' })).toBe('配置の名前: pages')
    expect(list(['a', 'b'])).toBe('a、b')
    expect(t('setup.plan.name', { name: 'x' }, 'en')).toBe('Deployment name: x')
  })
})

describe('choosing the language', () => {
  test.each([
    [[], {}, 'en', true],
    [[], { LANG: 'ja_JP.UTF-8' }, 'ja', true],
    [[], { LANG: 'ja' }, 'ja', true],
    [[], { LANG: 'en_US.UTF-8' }, 'en', true],
    [[], { LC_ALL: 'ja_JP.UTF-8', LANG: 'en_US.UTF-8' }, 'ja', true],
    [[], { LC_ALL: 'C', LANG: 'ja_JP.UTF-8' }, 'en', true],
    [[], { LC_ALL: '', LANG: 'ja_JP.UTF-8' }, 'ja', true],
    [['--lang=ja'], {}, 'ja', true],
    [['--lang=en'], { LANG: 'ja_JP.UTF-8' }, 'en', true],
    [['--lang', 'ja'], { LC_ALL: 'en_US' }, 'ja', true],
    [['--lang=EN'], {}, 'en', true],
    [['--lang=fr'], { LANG: 'ja_JP' }, 'ja', false],
    [['--lang'], {}, 'en', false],
  ] as const)('%p %p → %s', (argv, env, lang, ok) => {
    expect(resolveLang(argv, env)).toEqual({ lang, ok })
  })
  test('envLang reads LC_ALL before LANG', () => {
    expect(envLang({ LC_ALL: 'ja_JP', LANG: 'C' })).toBe('ja')
  })
})
