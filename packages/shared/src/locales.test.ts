import { describe, expect, test } from 'bun:test'
import { LOCALE_INFO, LOCALES, matchLocale, parseAcceptLanguage, pickLocale } from './locales'

describe('locales (SPEC_i18n_v01 4.1, 4.2 A2)', () => {
  test('the table has the ten languages, Japanese and English as primary, each with all fields', () => {
    expect(LOCALES).toEqual(['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'es', 'fr', 'de', 'pt-BR', 'id'])
    for (const code of LOCALES) {
      const info = LOCALE_INFO[code]
      expect(info.code).toBe(code)
      expect(info.tier).toBe(code === 'ja' || code === 'en' ? 'primary' : 'beta')
      expect(info.ogLocale).toMatch(/^[a-z]{2}_[A-Z]{2}$/)
      expect(info.landingPath).toBe(code === 'ja' ? '/' : `/${code.toLowerCase()}/`)
    }
  })

  test('browser tags map to the table (A2)', () => {
    const cases: [string, string | null][] = [
      ['ja-JP', 'ja'],
      ['en-GB', 'en'],
      ['zh-TW', 'zh-Hant'],
      ['zh-HK', 'zh-Hant'],
      ['zh-MO', 'zh-Hant'],
      ['zh-Hant-CN', 'zh-Hant'],
      ['zh-CN', 'zh-Hans'],
      ['zh', 'zh-Hans'],
      ['zh-Hans-TW', 'zh-Hans'],
      ['zh-Hans-HK', 'zh-Hans'],
      ['ko-KR', 'ko'],
      ['es-419', 'es'],
      ['fr-CA', 'fr'],
      ['de-AT', 'de'],
      ['pt-PT', 'pt-BR'],
      ['pt', 'pt-BR'],
      ['id-ID', 'id'],
      ['in', 'id'],
      ['ar', null],
      ['', null],
      ['EN_us', 'en'],
    ]
    for (const [tag, want] of cases) expect([tag, matchLocale(tag)]).toEqual([tag, want as never])
  })

  test('pickLocale takes the first tag that maps to an offered language', () => {
    expect(pickLocale(['ar', 'fr-FR', 'en'], ['ja', 'en'])).toBe('en')
    expect(pickLocale(['ar', 'fr-FR', 'en'])).toBe('fr')
    expect(pickLocale(['ar'], ['ja', 'en'])).toBeNull()
  })

  test('Accept-Language is ordered by weight; *, q=0 and broken items are dropped', () => {
    expect(parseAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8, de;q=0.7, *;q=0.5')).toEqual(['fr-CH', 'fr', 'en', 'de'])
    expect(parseAcceptLanguage('en;q=0.5, ja')).toEqual(['ja', 'en'])
    expect(parseAcceptLanguage('ja;q=0, <script>, ko')).toEqual(['ko'])
    expect(parseAcceptLanguage(null)).toEqual([])
  })
})
