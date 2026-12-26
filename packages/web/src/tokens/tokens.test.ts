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
  'font-lang': Record<string, { value: string }>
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

  test('callout colours (TE-3, SPEC_doc_rich_v01 S5): text 4.5:1 and the line and icon 3:1 on every wash, light and dark', () => {
    const block = (sel: string) => {
      const i = css.indexOf(sel)
      return css.slice(i, css.indexOf('\n}', i))
    }
    const vars = (text: string) =>
      Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1]!, m[2]!]))
    const root = vars(block(':root{'))
    const light = { ...root, ...vars(block('[data-theme="u-c"],[data-theme="u-c-dark"]{')) }
    const dark = { ...light, ...vars(block('\n[data-theme="u-c-dark"]{')) }
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const ratio = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
      return (x! + 0.05) / (y! + 0.05)
    }
    for (const theme of [root, light, dark]) {
      for (const c of ['blue', 'green', 'purple', 'yellow', 'red']) {
        const wash = theme[`--color-sheet-${c}-fill`]!
        expect(ratio(theme['--color-text']!, wash)).toBeGreaterThanOrEqual(4.5)
        expect(ratio(theme[`--color-sheet-${c}`]!, wash)).toBeGreaterThanOrEqual(3)
        // 画面の地との比（線と地の境目が見える）。
        expect(
          ratio(theme[`--color-sheet-${c}`]!, theme['--color-bg-paper'] ?? theme['--color-bg']!),
        ).toBeGreaterThanOrEqual(3)
      }
    }
  })

  test('kind colours (2026-12-06): one per kind, light in :root, dark only in the dark block, same in tokens.json', () => {
    const block = (sel: string) => {
      const i = css.indexOf(sel)
      return css.slice(i, css.indexOf('\n}', i))
    }
    const shared = block('[data-theme="u-c"],[data-theme="u-c-dark"]{')
    const dark = block('\n[data-theme="u-c-dark"]{')
    const root = block(':root{')
    const colors = json as unknown as {
      color: Record<string, { value: string }>
      themes: Record<string, { color: Record<string, { value: string }> }>
    }
    expect(shared).not.toContain('--color-kind-')
    for (const k of ['doc', 'board', 'slides', 'sheet', 'page']) {
      for (const name of [`kind-${k}`, `kind-${k}-wash`, `kind-${k}-wash-hover`]) {
        expect(root).toContain(`--color-${name}: ${colors.color[name]?.value};`)
        expect(dark).toContain(`--color-${name}: ${colors.themes['u-c-dark']?.color[name]?.value};`)
      }
    }
  })

  test('per-language font stacks (SPEC_i18n_v01 V1): Chinese and Korean get their own Han glyphs after Inter, no Japanese font', () => {
    const langs = Object.keys(json['font-lang']).sort()
    expect(langs).toEqual(['ko', 'zh-Hans', 'zh-Hant'])
    for (const lang of langs) {
      const stack = json['font-lang'][lang]?.value ?? ''
      expect(stack.startsWith('"Inter", ')).toBe(true)
      expect(stack).not.toMatch(/JP|Hiragino|Yu Gothic/)
      const i = css.indexOf(`[lang]:lang(${lang}){`)
      expect(i).toBeGreaterThan(-1)
      const block = css.slice(i, css.indexOf('}', i))
      expect(block).toContain(`--font-body: ${stack};`)
      expect(block).toContain(`--font-heading: ${stack};`)
    }
  })
})
