import { beforeEach, describe, expect, test } from 'bun:test'
import { applyTheme, getColorScheme, setColorScheme } from './color-scheme'
import { DEFAULT_THEME } from './theme'

describe('colour scheme', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
  })

  test('defaults to the light variant of the default theme', () => {
    expect(getColorScheme()).toBe('light')
    applyTheme()
    expect(document.documentElement.getAttribute('data-theme')).toBe(DEFAULT_THEME)
  })

  test('choosing dark is remembered and switches <html data-theme>', () => {
    setColorScheme('dark')
    expect(getColorScheme()).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('u-c-dark')
    setColorScheme('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe(DEFAULT_THEME)
  })

  test('a broken saved value falls back to light', () => {
    localStorage.setItem('app:color-scheme', 'purple')
    expect(getColorScheme()).toBe('light')
  })
})
