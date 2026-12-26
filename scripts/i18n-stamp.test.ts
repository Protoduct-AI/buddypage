import { describe, expect, test } from 'bun:test'
import { textHash } from '../packages/web/src/i18n/checks'
import { en } from '../packages/web/src/i18n/locales/en'
import { parseTable, stampReview, stampSource } from './i18n-stamp'

describe('i18n-stamp (SPEC_i18n_v01 8.3, 8.5)', () => {
  const messages = { 'screen.trash': 'Papierkorb', 'account.delete': 'Konto löschen' }

  test('source writes the hash of the current English text, sorted; unknown or untranslated keys are refused', () => {
    expect(stampSource({}, messages, ['screen.trash'])).toEqual({ 'screen.trash': textHash(en['screen.trash']) })
    expect(() => stampSource({}, messages, ['nope'])).toThrow(/not an English key/)
    expect(() => stampSource({}, messages, ['screen.list'])).toThrow(/not translated/)
  })

  test('review only takes heavy keys and records how and by whom', () => {
    const entry = { method: 'back-translation', reviewer: 'reviewer', date: '2026-12-06' }
    const row = { key: 'account.delete', english: en['account.delete'].replace(/\s+/g, ' '), text: 'Konto löschen' }
    expect(stampReview({}, messages, [row], entry)).toEqual({
      'account.delete': { hash: textHash(en['account.delete']), text: textHash('Konto löschen'), ...entry },
    })
    expect(() =>
      stampReview({}, messages, [{ key: 'screen.trash', english: en['screen.trash'], text: 'Papierkorb' }], entry),
    ).toThrow(/not a heavy key/)
  })

  test('review refuses keys whose text changed after the reviewed table was made', () => {
    const entry = { method: 'back-translation', reviewer: 'reviewer', date: '2026-12-06' }
    const english = en['account.delete'].replace(/\s+/g, ' ')
    expect(() =>
      stampReview({}, messages, [{ key: 'account.delete', english, text: 'Konto entfernen' }], entry),
    ).toThrow(/translation changed since the review/)
    expect(() =>
      stampReview({}, messages, [{ key: 'account.delete', english: 'Old English', text: 'Konto löschen' }], entry),
    ).toThrow(/English text changed since the review/)
    expect(parseTable(`account.delete\t${english}\tKonto löschen\n`).get('account.delete')?.text).toBe('Konto löschen')
    expect(() => parseTable('only-a-key\n')).toThrow(/not "key/)
  })
})
