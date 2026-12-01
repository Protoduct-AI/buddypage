import { beforeEach, describe, expect, test } from 'bun:test'
import { PRODUCT } from '@app/shared'
import { en } from './en'
import { getLocale, setLocale, t } from './index'
import { ja } from './ja'

describe('i18n', () => {
  beforeEach(() => localStorage.clear())

  test('English has exactly the keys Japanese has, and no empty text', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ja).sort())
    for (const text of [...Object.values(ja), ...Object.values(en)]) expect(text.trim()).not.toBe('')
  })

  test('both languages use the same placeholders in every message', () => {
    const vars = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
    for (const key of Object.keys(ja) as (keyof typeof ja)[]) expect(vars(en[key])).toEqual(vars(ja[key]))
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
    expect(['ja', 'en']).toContain(getLocale())
  })
})
