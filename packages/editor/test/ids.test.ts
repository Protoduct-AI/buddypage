// 試作B test/core.test.ts の「ブロックの ID と印」と、T2a-1 で足した印での分け方。
import { describe, expect, test } from 'bun:test'
import { BLOCK_ID_RE, hash53, isBlockId, marker, newBlockId, splitMarked, stripMarkers } from '../src/ids'

describe('block IDs and markers', () => {
  test('IDs are 10 characters without look-alikes (l, o, 0, 1), and do not repeat', () => {
    const ids = new Set<string>()
    for (let i = 0; i < 5000; i++) {
      const id = newBlockId()
      expect(id).toMatch(/^[a-km-np-z2-9]{10}$/)
      ids.add(id)
    }
    expect(ids.size).toBe(5000)
    expect(isBlockId('abc')).toBe(true)
    expect(isBlockId('a b')).toBe(false)
    expect(isBlockId('')).toBe(false)
    expect(isBlockId('<script>')).toBe(false)
    expect(BLOCK_ID_RE.test('x'.repeat(65))).toBe(false)
  })

  test('stripMarkers removes marker lines only; similar text in a line, other comments and code stay', () => {
    const md = `${marker('abcdefghjk')}\n# 題\n\n  <!-- b:zzzz -->  \n段落 <!-- b:本文の中 --> です\n\n<!-- ふつうのコメント -->\n\n\`\`\`\n<!-- b:incode -->\n\`\`\`\n`
    expect(stripMarkers(md)).toBe(
      '# 題\n\n段落 <!-- b:本文の中 --> です\n\n<!-- ふつうのコメント -->\n\n```\n<!-- b:incode -->\n```\n',
    )
  })

  test('splitMarked gives back the parts by marker, and ignores marker-like lines inside fenced code', () => {
    const md = `${marker('aaaaaaaaaa')}\n# 題\n\n${marker('bbbbbbbbbb')}\n\`\`\`\n${marker('cccccccccc')}\n\`\`\`\n\n${marker('dddddddddd')}\n段落\n`
    expect(splitMarked(md)).toEqual([
      { id: 'aaaaaaaaaa', markdown: '# 題' },
      { id: 'bbbbbbbbbb', markdown: '```\n<!-- b:cccccccccc -->\n```' },
      { id: 'dddddddddd', markdown: '段落' },
    ])
    expect(splitMarked('前書き\n\n<!-- b:x1 -->\n本文')).toEqual([
      { id: null, markdown: '前書き' },
      { id: 'x1', markdown: '本文' },
    ])
  })

  test('the hash is the same for the same text and differs for one changed character', () => {
    expect(hash53('あいう')).toBe(hash53('あいう'))
    expect(hash53('あいう')).not.toBe(hash53('あいえ'))
  })
})
