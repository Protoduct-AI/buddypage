import { describe, expect, test } from 'bun:test'
import { cn } from './utils'

// The type roles share the text-* prefix with colours. Stock tailwind-merge files an unknown
// text-* class under colour, so `text-ui` beside `text-primary-foreground` was merged away and
// every button lost its size. cn must treat the roles as sizes.
// （Glance のテストを引き継いだもの。文字の役割の名前だけ、自社のトークンの名前に替えた。）
describe('cn', () => {
  test('keeps a role size beside a text colour', () => {
    expect(cn('font-mono text-ui uppercase', 'text-primary-foreground')).toBe(
      'font-mono text-ui uppercase text-primary-foreground',
    )
    expect(cn('text-body text-muted-foreground')).toBe('text-body text-muted-foreground')
  })

  test('still lets a later role size replace an earlier one', () => {
    expect(cn('text-ui', 'text-caption')).toBe('text-caption')
  })

  test('still lets a later colour replace an earlier one', () => {
    expect(cn('text-body text-muted-foreground', 'text-foreground')).toBe('text-body text-foreground')
  })
})
