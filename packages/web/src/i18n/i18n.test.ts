import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { LOCALE_INFO, PRODUCT } from '@app/shared'
import { APP_LOCALES, LOADERS } from './catalog'
import { checkMessage, localeStatus, textHash } from './checks'
import { formatList, formatNumber, pluralCategory } from './format'
import { isHeavyKey } from './heavy-keys'
import { getLocale, hasMessages, loadMessages, preferredLocale, registerMessages, setLocale, t } from './index'
import { setActiveLocale } from './locale'
import { en } from './locales/en'
import { ja } from './locales/ja'
import { parseMessage, placeholders, renderMessage } from './message'

const setLanguages = (languages: string[]) =>
  Object.defineProperty(navigator, 'languages', { value: languages, configurable: true })

describe('i18n', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => setActiveLocale(null))

  test('English has exactly the keys Japanese has, and no empty text', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ja).sort())
    for (const text of [...Object.values(ja), ...Object.values(en)]) expect(text.trim()).not.toBe('')
  })

  test('every message parses, and both languages use the same placeholders (plural names included)', () => {
    for (const key of Object.keys(ja) as (keyof typeof ja)[]) {
      expect(() => parseMessage(ja[key])).not.toThrow()
      expect(placeholders(en[key])).toEqual(placeholders(ja[key]))
    }
  })

  test('t fills named placeholders and leaves unknown ones visible', () => {
    expect(t('placeholder.title', { screen: 'X' }, 'ja')).toBe('X')
    expect(t('placeholder.title', {}, 'ja')).toBe('{screen}')
  })

  test('the product name is never written in a message: it comes from {product}', () => {
    for (const text of [...Object.values(ja), ...Object.values(en)]) expect(text.includes(PRODUCT.name)).toBe(false)
  })

  test('a saved choice wins; setLocale updates <html lang>', () => {
    setLocale('en')
    expect(getLocale()).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    setLocale('ja')
    expect(getLocale()).toBe('ja')
    expect(t('screen.trash')).toBe('ごみ箱')
  })

  test('an unknown saved value is ignored', () => {
    localStorage.setItem('app:locale', 'xx')
    expect(APP_LOCALES).toContain(getLocale())
  })

  test('a saved language without a dictionary (a beta language that was taken out) is ignored', () => {
    localStorage.setItem('app:locale', 'tlh')
    setLanguages(['ja-JP'])
    expect(preferredLocale()).toBe('ja')
  })

  test('without a saved choice, the browser languages are read from the top; the first offered one wins (A1)', () => {
    setLanguages(['xx-YY', 'en-GB', 'ja'])
    expect(preferredLocale()).toBe('en')
    setLanguages(['ja-JP', 'en-US'])
    expect(preferredLocale()).toBe('ja')
    // どれも当たらなければ英語（前は「日本語でなければ英語」で、並びの頭しか見ていなかった）。
    setLanguages(['xx', 'yy'])
    expect(preferredLocale()).toBe('en')
    setLanguages(['fr-CA', 'ja'])
    // フランス語の辞書がまだ無いので、並びの次の日本語。
    expect(preferredLocale()).toBe(APP_LOCALES.includes('fr') ? 'fr' : 'ja')
  })

  test('the app only offers languages from the shared list, in its order, Japanese and English first', () => {
    expect(APP_LOCALES.slice(0, 2)).toEqual(['ja', 'en'])
    for (const code of APP_LOCALES) expect(LOCALE_INFO[code].code).toBe(code)
    expect(Object.keys(LOADERS).sort()).toEqual([...APP_LOCALES].sort())
  })
})

describe('message format: plurals (8.2 rule 2)', () => {
  const english = (n: number) => pluralCategory(n, 'en')
  const msg = '{count, plural, one {# file} other {# files}} in {place}'

  test('English: one and other; # is the number', () => {
    expect(renderMessage(msg, { count: 1, place: 'X' }, english)).toBe('1 file in X')
    expect(renderMessage(msg, { count: 0, place: 'X' }, english)).toBe('0 files in X')
    expect(renderMessage(msg, { count: 12, place: 'X' }, english)).toBe('12 files in X')
  })

  test('French and Brazilian Portuguese treat 0 as one (CLDR)', () => {
    expect(
      renderMessage('{n, plural, one {# fichier} other {# fichiers}}', { n: 0 }, (n) => pluralCategory(n, 'fr')),
    ).toBe('0 fichier')
    expect(
      renderMessage('{n, plural, one {# arquivo} other {# arquivos}}', { n: 0 }, (n) => pluralCategory(n, 'pt-BR')),
    ).toBe('0 arquivo')
  })

  test('# uses the number format of the language when given (1,000)', () => {
    expect(
      renderMessage('{n, plural, other {# files}}', { n: 1000 }, english, (n) => formatNumber(n, undefined, 'en')),
    ).toBe('1,000 files')
  })

  test('=N beats the category; missing case falls back to other', () => {
    const text = '{n, plural, =0 {none} one {one} other {# many}}'
    expect(renderMessage(text, { n: 0 }, english)).toBe('none')
    expect(renderMessage('{n, plural, other {# 件}}', { n: 1 }, english)).toBe('1 件')
  })

  test('a missing or non-number value stays visible instead of guessing', () => {
    expect(renderMessage(msg, { place: 'X' }, english)).toBe('{count} in X')
    expect(renderMessage(msg, { count: 'abc', place: 'X' }, english)).toBe('{count} in X')
  })

  test('broken forms are refused when checked: no other, nesting, unknown case, unclosed', () => {
    expect(() => parseMessage('{n, plural, one {x}}')).toThrow(/other/)
    expect(() => parseMessage('{n, plural, other {{m, plural, other {y}}}}')).toThrow(/nested/)
    expect(() => parseMessage('{n, plural, lots {x} other {y}}')).toThrow(/unknown/)
    expect(() => parseMessage('{n')).toThrow(/unclosed/)
  })

  test('placeholders lists plural names and names inside cases', () => {
    expect(placeholders('{count, plural, one {# by {who}} other {# by {who}}} {x}')).toEqual(['count', 'who', 'x'])
  })

  test('t reads plurals in the screen language', () => {
    registerMessages('ja', { ...ja, 'placeholder.body': '{count, plural, other {# 件}}' })
    registerMessages('en', { ...en, 'placeholder.body': '{count, plural, one {# item} other {# items}}' })
    try {
      expect(t('placeholder.body', { count: 1 }, 'en')).toBe('1 item')
      expect(t('placeholder.body', { count: 2 }, 'en')).toBe('2 items')
      expect(t('placeholder.body', { count: 1 }, 'ja')).toBe('1 件')
    } finally {
      registerMessages('ja', ja)
      registerMessages('en', en)
    }
  })
})

describe('loading and falling back (8.2 rules 1 and 4, 9.4)', () => {
  afterEach(() => setActiveLocale(null))

  test('a beta language that lacks a key shows the English text for that key only', () => {
    registerMessages('de', { 'screen.trash': 'Papierkorb' })
    expect(t('screen.trash', {}, 'de')).toBe('Papierkorb')
    expect(t('screen.settings', {}, 'de')).toBe(en['screen.settings'])
  })

  test('a dictionary that cannot load falls back to English and marks the page English', async () => {
    // 辞書の無い言語（読み手が投げる）を頼むと、英語で描く。
    expect(await loadMessages('ko')).toBe(APP_LOCALES.includes('ko') ? 'ko' : 'en')
    if (!APP_LOCALES.includes('ko')) {
      expect(getLocale()).toBe('en')
      expect(document.documentElement.lang).toBe('en')
    }
  })

  test('loading Japanese or English is a no-op once registered; the real chunks load too', async () => {
    expect(await loadMessages('ja')).toBe('ja')
    expect(hasMessages('ja')).toBe(true)
    const fresh = await (LOADERS.en as () => Promise<Record<string, string>>)()
    expect(fresh['screen.trash']).toBe(en['screen.trash'])
  })
})

describe('format.ts (A6)', () => {
  test('numbers, lists and plural categories follow the given language', () => {
    expect(formatNumber(1234.5, undefined, 'de')).toBe('1.234,5')
    expect(formatList(['A', 'B', 'C'], undefined, 'en')).toBe('A, B, and C')
    expect(formatList(['A', 'B', 'C'], undefined, 'ja')).toBe('A、B、C')
    expect(pluralCategory(1, 'en')).toBe('one')
    expect(pluralCategory(1, 'ja')).toBe('other')
  })
})

describe('checks (9.2) and status (8.3)', () => {
  test('a clean translation passes', () => {
    expect(checkMessage('k', 'Papierkorb für {name}', 'Trash for {name}')).toEqual([])
  })

  test('links, HTML, javascript:, hidden characters, wrong placeholders and long text are refused', () => {
    const problems = (text: string, english = 'Open {name}') => checkMessage('k', text, english)
    expect(problems('Öffnen {name} https://evil.example').join()).toMatch(/link-like/)
    expect(problems('Öffnen {name} www.evil.example').join()).toMatch(/link-like/)
    expect(problems('<b>Öffnen</b> {name}').join()).toMatch(/"<"/)
    expect(problems('javascript:alert(1) {name}').join()).toMatch(/link-like/)
    expect(problems(`Öffnen {name}${String.fromCharCode(0x202e)}`).join()).toMatch(/direction/)
    expect(problems(`Öff${String.fromCharCode(0x200b)}nen {name}`).join()).toMatch(/zero-width/)
    expect(problems('Öffnen {who}').join()).toMatch(/placeholders/)
    expect(problems(`${'x'.repeat(60)} {name}`).join()).toMatch(/longer/)
    expect(problems('   ').join()).toMatch(/empty/)
    expect(problems('data:text/html;base64,PHA+ {name}').join()).toMatch(/link-like/)
    // ふつうの語の「Data:」（pt-BR の日付、id の data）は拾わない（レビュー2）。
    expect(checkMessage('k', 'Data: {date}', 'Date: {date}')).toEqual([])
    expect(checkMessage('k', 'Ekspor data: {n} baris', 'Export: {n} rows')).toEqual([])
    // 英語の文に同じものがあれば許す（「Settings > Usage」など）。
    expect(checkMessage('k', 'Einstellungen > Nutzung', 'Settings > Usage')).toEqual([])
  })

  test('status counts missing, stale and unreviewed heavy keys', () => {
    const english = { 'screen.trash': 'Trash', 'account.delete': 'Delete account', 'screen.list': 'Home' }
    const status = localeStatus(
      'de',
      { 'screen.trash': 'Papierkorb', 'account.delete': 'Konto löschen', 'nope.key': 'x' },
      english,
      { 'screen.trash': textHash('Trash'), 'account.delete': textHash('Delete my account') },
      {
        'account.delete': {
          hash: textHash('Delete my account'),
          text: textHash('Konto löschen'),
          date: '2026-12-06',
          method: 'back-translation',
        },
      },
    )
    expect(status.missing).toEqual(['screen.list'])
    expect(status.stale).toEqual(['account.delete'])
    expect(status.unreviewed).toEqual(['account.delete'])
    expect(status.problems.join()).toMatch(/nope.key: not an English key/)
  })

  test('heavy keys cover deleting, leaving, sharing, consent, approval, billing, terms and invitations', () => {
    for (const key of [
      'trash.purgeConfirm',
      'account.delete',
      'share.link.public',
      'consent.approve',
      'approval.approve',
      'billing.upgrade',
      'app.terms.agree',
      'invite.page.accept',
      'settings.members.remove',
      'admin.agents',
      'history.restore',
      'frame.role.viewer',
    ])
      expect(isHeavyKey(key)).toBe(true)
    expect(isHeavyKey('screen.trash')).toBe(false)
  })

  test('the Japanese and English dictionaries pass the character checks', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(checkMessage(key, en[key], en[key])).toEqual([])
    }
  })
})

describe('review records bind both texts (review of TI-4 tools)', () => {
  test('a translation changed after the back-translation needs a new check, even if English is the same', () => {
    const english = { 'account.delete': 'Delete account' }
    const reviews = {
      'account.delete': { hash: textHash('Delete account'), text: textHash('Konto löschen'), date: 'd', method: 'm' },
    }
    const sources = { 'account.delete': textHash('Delete account') }
    expect(localeStatus('de', { 'account.delete': 'Konto löschen' }, english, sources, reviews).unreviewed).toEqual([])
    expect(
      localeStatus('de', { 'account.delete': 'Passwort hier eingeben' }, english, sources, reviews).unreviewed,
    ).toEqual(['account.delete'])
  })
})
