// 取り込みで画像を落とした後の入れ物の直し（TE-4）: 空のセルは空の段落、並びは空なら消し、1枚ならふつうの画像。
import { expect, test } from 'bun:test'
import { type DocNode, validateNodes } from '@app/editor'
import { refill } from './clean'
import { swapImages } from './run'

const img = (attachment: string): DocNode => ({ type: 'image', attrs: { attachment, alt: null } })
const A = 'a'.repeat(32)

test('images that could not be uploaded leave valid cells and rows', () => {
  const nodes: DocNode[] = [
    { type: 'gallery', attrs: { columns: 2 }, content: [img('tmp1'), img('tmp2')] },
    { type: 'gallery', attrs: { columns: 2 }, content: [img('tmp3'), img('tmp4')] },
    {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [img('tmp5')] }] }],
    },
  ]
  const out = swapImages(nodes, new Map([['tmp1', A]]))
  expect(out.map((n) => n.type)).toEqual(['image', 'table'])
  expect(out[0]!.attrs?.attachment).toBe(A)
  expect(out[1]!.content![0]!.content![0]!.content).toEqual([{ type: 'paragraph' }])
  expect(validateNodes(out)).toEqual([])
  expect(refill({ type: 'paragraph' }, [])).toEqual({ type: 'paragraph', content: [] })
})
