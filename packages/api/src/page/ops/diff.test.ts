// TP-3: 承認の下見の「違う所だけ」（SPEC v07 3b 章の V7）。
import { describe, expect, test } from 'bun:test'
import { CONTEXT_CHARS, PAGE_PREVIEW_MAX_CHARS, commonPrefix, commonSuffix, pageDiff } from './diff'
import { APPROVAL_PREVIEW_MAX_CHARS } from '../../routes/approvals'

const lines = (n: number, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}\n`).join('')

describe('pageDiff', () => {
  test('the same source has no changes', () => {
    expect(pageDiff('a\nb\n', 'a\nb\n')).toEqual({ hunks: [], chars: 0 })
  })

  test('one changed line in a long source shows only that place with up to 3 lines around it', () => {
    const before = lines(100)
    const after = before.replace('line 50\n', 'LINE fifty\n')
    const d = pageDiff(before, after)
    expect(d.hunks).toHaveLength(1)
    const h = d.hunks[0] as (typeof d.hunks)[number]
    expect(h.line).toBe(50)
    expect(h.removed).toBe('line 50')
    expect(h.added).toBe('LINE fifty')
    expect(h.context_before).toBe('line 47\nline 48\nline 49\n')
    expect(h.context_after).toBe('\nline 51\nline 52\nline 53\n')
    expect(d.chars).toBeLessThan(before.length / 5)
  })

  test('two places are two hunks even when close; unchanged text between them is not shown as removed and added (review 1-2)', () => {
    const before = lines(200)
    const far = before.replace('line 10\n', 'ten\n').replace('line 150\n', 'one fifty\n')
    expect(pageDiff(before, far).hunks.map((h) => h.line)).toEqual([10, 150])
    const near = before.replace('line 10\n', 'ten\n').replace('line 12\n', 'twelve\n')
    const d = pageDiff(before, near)
    expect(d.hunks).toHaveLength(2)
    for (const h of d.hunks) expect(h.removed).not.toContain('line 11')
    // 1行の中の、離れた2か所（数百字の同じ文をはさむ）。
    const text = `<p>${'same words '.repeat(40)}</p>\n`
    const two = pageDiff(`A${text}`, `B${text.replace('</p>', '!</p>')}`)
    expect(two.hunks.map((h) => [h.removed, h.added])).toEqual([
      ['A', 'B'],
      ['', '!'],
    ])
    // 2万字を越えるまとまりは分けず、絞れていない印を付ける（レビュー2往復めの2）。
    const long = `<svg>${'x'.repeat(11_000)}</svg>`
    const coarse = pageDiff(long, `<SVG>${'x'.repeat(11_000)}</SVG>`)
    expect(coarse.hunks).toHaveLength(1)
    expect(coarse.hunks[0]?.coarse).toBe(true)
    expect(two.hunks.every((h) => h.coarse === undefined)).toBe(true)
    // とても近い変化（16 字より短い間）は、細切れにしない。
    const close = pageDiff('abcdefgh', 'aBcdeFgh')
    expect(close.hunks.map((h) => [h.removed, h.added])).toEqual([['bcdef', 'BcdeF']])
  })

  test('a one-line minified page: only the changed characters, with clipped context', () => {
    const before = `<div>${'x'.repeat(50_000)}<b>old</b>${'y'.repeat(50_000)}</div>`
    const after = before.replace('<b>old</b>', '<b>new</b>')
    const d = pageDiff(before, after)
    expect(d.hunks).toHaveLength(1)
    const h = d.hunks[0] as (typeof d.hunks)[number]
    expect(h.removed).toBe('old')
    expect(h.added).toBe('new')
    expect(h.context_before.length).toBeLessThanOrEqual(CONTEXT_CHARS)
    expect(h.clipped_before).toBe(true)
    expect(h.clipped_after).toBe(true)
    expect(d.chars).toBeLessThan(1000)
  })

  test('inserted and deleted lines, from empty and to empty', () => {
    expect(pageDiff('', 'hello\n').hunks).toEqual([
      { line: 1, lineAfter: 1, context_before: '', removed: '', added: 'hello\n', context_after: '' },
    ])
    expect(pageDiff('bye', '').hunks[0]).toMatchObject({ removed: 'bye', added: '' })
    const ins = pageDiff('a\nb\nc\n', 'a\nb\nNEW\nc\n')
    expect(ins.hunks).toHaveLength(1)
    expect(ins.hunks[0]).toMatchObject({ removed: '', added: 'NEW\n', line: 3, lineAfter: 3 })
  })

  test('surrogate pairs are never split', () => {
    const d = pageDiff('a😀b', 'a😃b')
    expect(d.hunks[0]).toMatchObject({ removed: '😀', added: '😃' })
    expect(commonPrefix('😀', '😃')).toBe(0)
    expect(commonSuffix('x😀', 'y😀')).toBe(2)
  })

  test('a full rewrite counts every character (the tool refuses over the preview limit)', () => {
    const before = lines(10_000, 'old')
    const after = lines(10_000, 'new')
    const d = pageDiff(before, after)
    expect(d.chars).toBeGreaterThan(PAGE_PREVIEW_MAX_CHARS)
  })

  test('the preview limit is the same number as the approval limit', () => {
    expect(PAGE_PREVIEW_MAX_CHARS).toBe(APPROVAL_PREVIEW_MAX_CHARS)
  })

  test('many scattered changes stay correct when the line diff gives up (one block)', () => {
    const before = lines(6000)
    let after = before
    for (let i = 1; i <= 6000; i += 2) after = after.replace(`line ${i}\n`, `L${i}\n`)
    const d = pageDiff(before, after)
    // 組み立て直すと、後のソースになる（違う所の外は前と同じ）。
    let rebuilt = ''
    let at = 0
    const startsA = [0]
    for (let i = before.indexOf('\n'); i >= 0; i = before.indexOf('\n', i + 1)) startsA.push(i + 1)
    for (const h of d.hunks) {
      const from = before.indexOf(h.context_before + h.removed + h.context_after, at) + h.context_before.length
      expect(from).toBeGreaterThanOrEqual(at)
      rebuilt += before.slice(at, from) + h.added
      at = from + h.removed.length
    }
    rebuilt += before.slice(at)
    expect(rebuilt).toBe(after)
  })

  test('random edits: putting the hunks back into the old source gives the new source', () => {
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const words = ['<div>', '</div>', 'a', 'bb', '\n', '\n\n', '😀', 'é', '  ', 'x\ny']
    const text = (n: number) => Array.from({ length: n }, () => words[rnd(words.length)]).join('')
    for (let round = 0; round < 200; round++) {
      const before = text(rnd(80))
      let after = before
      for (let k = rnd(4); k >= 0; k--) {
        let at = rnd(after.length + 1)
        // 対のサロゲートの途中に入れない。
        const c = after.charCodeAt(at)
        if (c >= 0xdc00 && c <= 0xdfff) at--
        const cut = Math.min(rnd(6), after.length - at)
        const end = at + cut
        const ce = after.charCodeAt(end)
        after = after.slice(0, at) + text(rnd(3)) + after.slice(ce >= 0xdc00 && ce <= 0xdfff ? end + 1 : end)
      }
      const d = pageDiff(before, after)
      let rebuilt = ''
      let at = 0
      for (const h of d.hunks) {
        const from = before.indexOf(
          h.context_before + h.removed + h.context_after,
          at === 0 ? 0 : at - h.context_before.length,
        )
        expect(from).toBeGreaterThanOrEqual(0)
        const start = from + h.context_before.length
        rebuilt += before.slice(at, start) + h.added
        at = start + h.removed.length
      }
      rebuilt += before.slice(at)
      expect(rebuilt).toBe(after)
    }
  })
})
