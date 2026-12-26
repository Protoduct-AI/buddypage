// TJ-1: `style` の値の小さな文法と、微調整が書いてよい宣言（SPEC_slides_ext_v03 5.2・8.2 の 4）。
import { describe, expect, test } from 'bun:test'
import { ADJUST_LIMITS, adjustPx, declText, isAdjustDecl, parseStyleDecls } from './html-style'

const pairs = (v: string) => parseStyleDecls(v)?.map((d) => [d.name, d.value]) ?? null

describe('parseStyleDecls', () => {
  test('reads name: value; pairs with positions', () => {
    const v = ' color: #111111;  Translate : 1px 2px ;left:3px'
    const d = parseStyleDecls(v)
    expect(d?.map((x) => [x.name, x.value, x.closed])).toEqual([
      ['color', '#111111', true],
      ['translate', '1px 2px', true],
      ['left', '3px', false],
    ])
    for (const x of d ?? [])
      expect(
        v
          .slice(x.start, x.end)
          .trim()
          .startsWith(v.slice(x.start, x.start + 1)),
      ).toBe(true)
    expect(v.slice(d?.[1]?.start, d?.[1]?.end)).toBe('Translate : 1px 2px ;')
    expect(v.slice(d?.[2]?.start, d?.[2]?.end)).toBe('left:3px')
  })

  test('empty, whitespace and empty declarations (;;) are fine', () => {
    expect(pairs('')).toEqual([])
    expect(pairs('   ')).toEqual([])
    expect(pairs('color: #000000;; left: 1px;')).toEqual([
      ['color', '#000000'],
      ['left', '1px'],
    ])
  })

  test('colons and parentheses inside values, custom properties keep case', () => {
    expect(pairs('background: var(--bp-accent); --My-X: a:b; transform: rotate(3deg) scale(1.1)')).toEqual([
      ['background', 'var(--bp-accent)'],
      ['--My-X', 'a:b'],
      ['transform', 'rotate(3deg) scale(1.1)'],
    ])
    expect(pairs('font-family: "A B", serif')).toEqual([['font-family', '"A B", serif']])
  })

  test.each([
    ['& (character reference)', 'color: &quot;red&quot;'],
    ['& alone', 'content: a&b'],
    ['comment /*', 'color: red /* x */'],
    ['; inside parentheses', 'background: url(a;b)'],
    ['; inside quotes', 'content: "a;b"'],
    ['{', 'color: red} p {color: blue'],
    ['}', 'color: red}'],
    ['backslash', 'content: "\\41"'],
    ['<', 'content: a<b'],
    ['unclosed quote', 'font-family: "A'],
    ['unclosed parenthesis', 'background: var(--x'],
    ['stray )', 'width: 1px)'],
    ['no colon', 'color red'],
    ['empty value', 'color: ;'],
    ['bad name', '1color: red'],
    ['bad name 2', 'co lor: red'],
  ])('refuses %s', (_, v) => {
    expect(parseStyleDecls(v)).toBeNull()
  })
})

describe('isAdjustDecl (5.2: only these declarations)', () => {
  test.each([
    ['translate', '12.5px -3px'],
    ['translate', '0px 0px'],
    ['left', '-1280px'],
    ['top', '2560px'],
    ['width', '4px'],
    ['height', '2560px'],
    ['box-sizing', 'border-box'],
    ['flex', 'none'],
    ['position', 'relative'],
    ['position', 'absolute'],
    ['color', '#a0b1c2'],
    ['background-color', 'var(--bp-accent)'],
    ['border-color', 'var(--bp-muted-2)'],
    ['font-size', '8px'],
    ['z-index', '-999'],
    ['z-index', '0'],
  ])('allows %s: %s', (n, v) => {
    expect(isAdjustDecl(n, v)).toBe(true)
  })

  test.each([
    ['translate', '1px'],
    ['translate', '1px  2px'],
    ['translate', '4001px 0px'],
    ['translate', '1.25px 0px'],
    ['translate', '-0px 0px'],
    ['left', '1em'],
    ['left', '2561px'],
    ['width', '3px'],
    ['width', '1e3px'],
    ['height', 'calc(1px + 2px)'],
    ['color', 'red'],
    ['color', '#ABCDEF'],
    ['color', 'url(https://x.test/a.png)'],
    ['background-color', 'var(--x)'],
    ['background-color', 'var(--bp-a) url(x)'],
    ['font-size', '7px'],
    ['z-index', '1000'],
    ['z-index', '1.5'],
    ['position', 'fixed'],
    ['background', '#000000'],
    ['__proto__', 'x'],
    ['constructor', 'x'],
  ])('refuses %s: %s', (n, v) => {
    expect(isAdjustDecl(n, v)).toBe(false)
  })

  test('adjustPx rounds to one decimal and never writes -0', () => {
    expect(adjustPx(12.345)).toBe('12.3px')
    expect(adjustPx(-0.01)).toBe('0px')
    expect(adjustPx(80)).toBe('80px')
    expect(isAdjustDecl('translate', `${adjustPx(-0.04)} ${adjustPx(ADJUST_LIMITS.translate)}`)).toBe(true)
    expect(declText('left', '3px')).toBe('left: 3px;')
  })
})
