// テストの道具: 節を組む関数と、種つきのでたらめな欄の中身（同じ種なら同じ中身）。
import { canonical, type DocMark, type DocNode } from '@app/editor'
import type { SlotKind } from '../../src/layouts'

export const t = (text: string, ...marks: DocMark[]): DocNode =>
  marks.length ? { type: 'text', text, marks } : { type: 'text', text }
export const br: DocNode = { type: 'hardBreak' }
export const para = (...content: DocNode[]): DocNode =>
  content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
export const item = (...content: DocNode[]): DocNode => ({ type: 'listItem', content })
export const bullets = (...items: DocNode[]): DocNode => ({ type: 'bulletList', content: items })
export const numbered = (...items: DocNode[]): DocNode => ({ type: 'orderedList', attrs: { start: 1 }, content: items })
export const image = (attachment: string, alt: string | null = null): DocNode => ({
  type: 'image',
  attrs: { attachment, alt },
})
export const B: DocMark = { type: 'bold' }
export const I: DocMark = { type: 'italic' }
export const C: DocMark = { type: 'code' }
export const L = (href: string): DocMark => ({ type: 'link', attrs: { href } })

export const ATTACH = '0123456789abcdef0123456789abcdef'

/** xorshift の種つき乱数（0 以上 1 未満）。 */
export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

// Markdown に見える字、日本語、約物、空白を混ぜる（逃がしの往復を確かめる）。
const PIECES = [
  'あ',
  '日本語の文',
  '「重要」',
  '（括弧）',
  '。',
  '、',
  'word',
  'Q3 revenue',
  ' ',
  '1.',
  '2)',
  '#',
  '- ',
  '* ',
  '_',
  '*',
  '`',
  '[x]',
  '<b>',
  '&amp;',
  '\\',
  '|',
  '>',
  '~',
  '!',
  '👍',
]

function text(r: () => number, max = 4): string {
  let s = ''
  const n = 1 + Math.floor(r() * max)
  for (let i = 0; i < n; i++) s += PIECES[Math.floor(r() * PIECES.length)]
  return s
}

function inline(r: () => number, kind: SlotKind): DocNode[] {
  if (kind === 'line') return r() < 0.1 ? [] : [t(text(r, 6))]
  const out: DocNode[] = []
  const n = Math.floor(r() * 4)
  for (let i = 0; i < n; i++) {
    const x = r()
    if (x < 0.1 && out.length > 0 && kind !== 'notes') out.push(br)
    else {
      const marks: DocMark[] = []
      if (r() < 0.25) marks.push(B)
      if (r() < 0.2) marks.push(I)
      if (r() < 0.1) marks.push(L(r() < 0.5 ? 'https://example.com/a?b=1' : 'mailto:a@example.com'))
      // コードは、ほかの書式と重ねない（文書の Markdown でも、コードの中の書式は書けない）。
      if (marks.length === 0 && kind !== 'notes' && r() < 0.1) marks.push(C)
      out.push(t(text(r), ...marks))
    }
  }
  return out
}

function list(r: () => number, level: number, kind: SlotKind = 'text'): DocNode {
  const items: DocNode[] = []
  const n = 1 + Math.floor(r() * 3)
  for (let i = 0; i < n; i++) {
    const content = [para(...inline(r, kind))]
    if (level < 2 && r() < 0.3) content.push(list(r, level + 1, kind))
    items.push(item(...content))
  }
  return r() < 0.5 ? bullets(...items) : numbered(...items)
}

/** 欄の決まりに合う、でたらめな中身（正しい形: 隣り合う同じ書式の文字はつなぐ。エディターと部屋が持つ形）。 */
export function randomSlot(r: () => number, kind: SlotKind): DocNode[] {
  return canonical(rawSlot(r, kind))
}

function rawSlot(r: () => number, kind: SlotKind): DocNode[] {
  if (kind === 'line') return r() < 0.1 ? [] : [para(...inline(r, 'line'))]
  if (kind === 'image') return r() < 0.2 ? [] : [image(ATTACH, r() < 0.5 ? null : text(r))]
  const out: DocNode[] = []
  const n = Math.floor(r() * 5)
  for (let i = 0; i < n; i++) out.push(r() < 0.6 ? para(...inline(r, kind)) : list(r, 1, kind))
  return out
}
