import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { DARK_VARIANTS, DEFAULT_THEME, THEMES, themeAttribute } from './theme'
import { TYPE_ROLES } from './type-roles'

const css = readFileSync(join(import.meta.dir, 'tokens.css'), 'utf8')
const tailwind = readFileSync(join(import.meta.dir, '..', 'tailwind.css'), 'utf8')
const json = JSON.parse(readFileSync(join(import.meta.dir, 'tokens.json'), 'utf8')) as {
  themes: Record<string, unknown>
  text: Record<string, unknown>
}

describe('design tokens', () => {
  test('every selectable theme exists in tokens.css', () => {
    for (const theme of THEMES) {
      if (theme === 'base') expect(css).toContain(':root{')
      else expect(css).toContain(`[data-theme="${theme}"]`)
    }
    for (const dark of Object.values(DARK_VARIANTS)) expect(css).toContain(`[data-theme="${dark}"]`)
  })

  test('tokens.css and tokens.json describe the same themes', () => {
    for (const theme of THEMES) if (theme !== 'base') expect(Object.keys(json.themes)).toContain(theme)
  })

  test('the default theme is one of the themes', () => {
    expect(THEMES).toContain(DEFAULT_THEME)
  })

  test('themeAttribute picks the dark variant only where one exists', () => {
    expect(themeAttribute('u-c', 'light')).toBe('u-c')
    expect(themeAttribute('u-c', 'dark')).toBe('u-c-dark')
    expect(themeAttribute('u-b', 'dark')).toBe('u-b')
  })

  test('type roles match tokens.css, tokens.json and the Tailwind mapping', () => {
    expect(Object.keys(json.text).sort()).toEqual([...TYPE_ROLES].sort())
    for (const role of TYPE_ROLES) {
      expect(css).toContain(`--text-${role}-size:`)
      expect(tailwind).toContain(`--text-${role}: var(--text-${role}-size);`)
      expect(tailwind).toContain(`--text-${role}--line-height: var(--text-${role}-line);`)
    }
  })

  test('the Tailwind mapping holds no values of its own: every theme entry is a var(--…)', () => {
    const theme = /@theme inline \{([\s\S]*?)\n\}/.exec(tailwind)?.[1] ?? ''
    const entries = theme.split('\n').filter((line) => line.trim().startsWith('--'))
    expect(entries.length).toBeGreaterThan(40)
    for (const line of entries) expect(line.trim()).toMatch(/^--[\w-]+: var\(--[\w-]+\);$/)
  })

  test('every token the mapping points at is defined in tokens.css', () => {
    const used = new Set([...tailwind.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]))
    for (const name of used) expect(css.includes(`${name}:`)).toBe(true)
  })

  test('sheet colours (TS-5): light values for the light themes, dark values only in the dark block', () => {
    const block = (sel: string) => {
      const i = css.indexOf(sel)
      return css.slice(i, css.indexOf('\n}', i))
    }
    const shared = block('[data-theme="u-c"],[data-theme="u-c-dark"]{')
    const dark = block('\n[data-theme="u-c-dark"]{')
    const root = block(':root{')
    expect(shared).not.toContain('--color-sheet-')
    for (const c of ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray']) {
      expect(root).toContain(`--color-sheet-${c}:`)
      expect(root).toContain(`--color-sheet-${c}-fill:`)
      expect(dark).toContain(`--color-sheet-${c}:`)
      expect(dark).toContain(`--color-sheet-${c}-fill:`)
    }
  })
})
