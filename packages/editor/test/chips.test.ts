// T2b-7（SPEC v08 3章）: メンションと日付のチップの、文書の決まりと Markdown の書き方 `@[名前](person:ID)`。
// 判定のうち、ここで見るもの: 文書は名前を持たない（ID だけ）。Markdown の名前は使わない（ID だけが正）。往復で崩れない
// （T2b-6 の往復の決まり）。部屋の検査（check.ts）は、形の合わない ID・暦に無い日を断る。
// FUZZ_N=10000 bun test test/chips.test.ts — でたらめな文書を増やす（既定 3,000）
import { describe, expect, test } from 'bun:test'
import { checkAttribute } from '../src/check'
import {
  markdownLosses,
  normalizeForMarkdown,
  parseMarkdown,
  type ReadNote,
  type ReadNoteCounts,
  serializeMarkdown,
} from '../src/markdown'
import { canonical, mentionedPeople, stripIds, textOf } from '../src/model'
import { isChipDate, isPersonId, NODE_TYPES, SCHEMA_VERSION } from '../src/rules'
import { validateNodes } from '../src/validate'
import type { DocNode } from '../src/types'
import { randomBlock, rng, dropKnownLosses } from './helpers/random-doc'

const t = (text: string, marks?: DocNode['marks']): DocNode =>
  marks ? { type: 'text', text, marks } : { type: 'text', text }
const para = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content })
const mention = (person: string): DocNode => ({ type: 'mention', attrs: { person } })
const date = (d: string): DocNode => ({ type: 'date', attrs: { date: d } })

function read(md: string) {
  const notes: ReadNote[] = []
  const counts: ReadNoteCounts = {}
  const nodes = parseMarkdown(md, notes, counts)
  return { nodes, notes, counts }
}

describe('決まり', () => {
  test('版は 4（TE-1 の 3 の後、TD-2 のファイル）。節の種類に mention と date がある', () => {
    expect(SCHEMA_VERSION).toBe(4)
    expect(NODE_TYPES).toContain('mention')
    expect(NODE_TYPES).toContain('date')
  })

  test('チップは ID・日付だけを持つ（名前の属性は無い）', () => {
    expect(validateNodes([para(t('a '), mention('u_1'), t(' '), date('2026-11-27'))])).toEqual([])
    expect(checkAttribute('mention', 'label', '梅野')?.reason).toBe('bad_attribute')
    expect(checkAttribute('mention', 'name', 'x')?.reason).toBe('bad_attribute')
    expect(checkAttribute('mention', 'email', 'a@b.co')?.reason).toBe('bad_attribute')
  })

  test('部屋の検査: 形の合わない ID・暦に無い日を断る', () => {
    for (const bad of ['', 'a b', 'x'.repeat(65), 'a/b', '<script>', null, 1])
      expect(checkAttribute('mention', 'person', bad)?.reason).toBe('bad_attribute')
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-1', '0000-01-01', '2026-11-27T00:00', null, ''])
      expect(checkAttribute('date', 'date', bad)?.reason).toBe('bad_attribute')
    expect(checkAttribute('mention', 'person', 'u_1')).toBeNull()
    expect(checkAttribute('date', 'date', '2024-02-29')).toBeNull()
    expect(validateNodes([para({ type: 'mention' })]).map((p) => p.reason)).toContain('bad_attribute')
  })

  test('Markdown から読んだチップに書式は付かない（太字の中でも。Yjs も、部品の書式を持たない）', () => {
    const nodes = read('**太字 @[a](person:abc) と @[b](date:2026-01-01)**').nodes
    const chips = (nodes[0]!.content ?? []).filter((n) => n.type === 'mention' || n.type === 'date')
    expect(chips.length).toBe(2)
    for (const c of chips) expect(c.marks).toBeUndefined()
  })

  test('isPersonId と isChipDate', () => {
    expect(isPersonId('0f8c2a6e-2b1e-4f4a-9d0e-3c2b1a0f9e8d')).toBe(true)
    expect(isPersonId('a@b.co')).toBe(false)
    expect(isChipDate('2000-02-29')).toBe(true)
    expect(isChipDate('1900-02-29')).toBe(false)
  })

  test('textOf と mentionedPeople（名前を持たないので、文字は @ だけ）', () => {
    const p = para(t('a '), mention('u_1'), t(' '), mention('u_2'), mention('u_1'), date('2026-11-27'))
    expect(textOf(p)).toBe('a @ @@2026-11-27')
    expect(mentionedPeople([p])).toEqual(['u_1', 'u_2'])
  })
})

describe('Markdown の書き方 @[名前](person:ID)', () => {
  test('読む: 名前は使わず、ID だけを持つ。頭の @ は外す', () => {
    const { nodes, notes } = read('こんにちは @[だれでも](person:u_1) さん、締切は @[x](date:2026-12-01)。')
    expect(nodes[0]!.content).toEqual([
      t('こんにちは '),
      mention('u_1'),
      t(' さん、締切は '),
      date('2026-12-01'),
      t('。'),
    ])
    expect(notes).toEqual([])
    expect(JSON.stringify(nodes)).not.toContain('だれでも')
  })

  test('書く: 名前は呼ぶ側が渡す（無ければ person）。日付は日付', () => {
    const doc = [para(t('a '), mention('u_1'), t(' '), date('2026-12-01'))]
    expect(serializeMarkdown(doc, { personLabel: (id) => (id === 'u_1' ? '梅野' : '見られない人') })).toBe(
      'a @[梅野](person:u_1) @[2026-12-01](date:2026-12-01)',
    )
    expect(serializeMarkdown(doc)).toBe('a @[person](person:u_1) @[2026-12-01](date:2026-12-01)')
  })

  test('名前に記号が入っても、往復は崩れない（名前は逃がす）', () => {
    const doc = [para(t('a '), mention('u_1'), t(' b'))]
    for (const label of ['a|b]c\\', '**x**\n<img src=x>', '](javascript:alert(1))', '`code`', '![x](y)']) {
      const md = serializeMarkdown(doc, { personLabel: () => label })
      expect(read(md).nodes).toEqual(canonical(doc))
    }
  })

  test('表のセル・見出し・リスト・引用の中でも往復する', () => {
    const md =
      '# 見出し @[a](person:p1)\n\n- 項目 @[b](person:p2)\n\n> 引用 @[c](date:2000-02-29)\n\n| h |\n| --- |\n| a @[b](person:x) |'
    const nodes = read(md).nodes
    const out = serializeMarkdown(nodes, { personLabel: () => 'a|b' })
    expect(read(out).nodes).toEqual(nodes)
    expect(mentionedPeople(nodes)).toEqual(['p1', 'p2', 'x'])
  })

  test('前の文字の @ と、チップの @ が並んでも崩れない', () => {
    const doc = [para(t('me@'), mention('u_1'), t('@'), date('2026-01-01'), t('@'))]
    const md = serializeMarkdown(doc)
    expect(md).toBe('me@@[person](person:u_1)@@[2026-01-01](date:2026-01-01)@')
    expect(read(md).nodes).toEqual(canonical(doc))
  })

  test('チップの形の文字（逃がした・コードの中）は、チップにならない', () => {
    expect(mentionedPeople(read('\\@\\[x\\](person:abc)').nodes)).toEqual([])
    expect(mentionedPeople(read('`@[a](person:b)`').nodes)).toEqual([])
    // 人が文字で書いた「@[x](person:abc)」は、逃がして書かれ、チップにならない。
    const doc = [para(t('@[x](person:abc)'))]
    expect(mentionedPeople(read(serializeMarkdown(doc)).nodes)).toEqual([])
  })

  test('形の合わない ID・暦に無い日は、文字のまま残して chip_as_text', () => {
    const { nodes, notes, counts } = read('@[a](person:a%20b) と @[2026-02-30](date:2026-02-30)')
    expect(mentionedPeople(nodes)).toEqual([])
    expect(JSON.stringify(nodes)).not.toContain('"date"')
    expect(notes).toEqual(['chip_as_text'])
    expect(counts.chip_as_text).toBe(2)
  })

  test('頭の @ が無い [名前](person:ID) も、メンションとして読む', () => {
    expect(mentionedPeople(read('[a](person:abc)').nodes)).toEqual(['abc'])
  })

  test('チップの入ったブロックは markdown_losses が空', () => {
    const block = para(t('太字の前 '), mention('u_1'), t(' と '), date('2026-11-27'))
    expect(markdownLosses(block)).toEqual([])
  })
})

describe(`チップを混ぜたでたらめな文書 ${Number(process.env.FUZZ_N ?? 3000)} 通り`, () => {
  test('書いて読むと同じに戻る。2回めからは一字も変わらない。チップの数が変わらない', () => {
    const n = Number(process.env.FUZZ_N ?? 3000)
    const failed: { seed: number; why: string; md: string }[] = []
    let chips = 0
    const count = (nodes: DocNode[]) => {
      let k = 0
      const walk = (x: DocNode) => {
        if (x.type === 'mention' || x.type === 'date') k++
        for (const c of x.content ?? []) walk(c)
      }
      for (const x of nodes) walk(x)
      return k
    }
    for (let seed = 1; seed <= n; seed++) {
      const r = rng(seed * 2654435761)
      const doc = canonical(
        Array.from({ length: 1 + Math.floor(r() * 6) }, () =>
          dropKnownLosses(randomBlock(r, 0, { edgeBreaks: true, chips: true })),
        ),
      )
      chips += count(doc)
      const label = (id: string) => (seed % 3 === 0 ? '見られない人' : seed % 3 === 1 ? `名[${id}]|*` : id)
      const md = serializeMarkdown(canonical(stripIds(doc)), { personLabel: label })
      const back = read(md)
      const fail = (why: string) => failed.push({ seed, why, md: md.slice(0, 240) })
      if (JSON.stringify(back.nodes) !== JSON.stringify(normalizeForMarkdown(doc))) fail('not the same')
      if (count(back.nodes) !== count(doc)) fail('chip count')
      if (back.notes.length) fail(`notes ${back.notes}`)
      for (const b of doc) if (markdownLosses(b).length) fail(`losses ${markdownLosses(b)}`)
      const md2 = serializeMarkdown(back.nodes, { personLabel: label })
      const md3 = serializeMarkdown(parseMarkdown(md2), { personLabel: label })
      if (md3 !== md2) fail('third write differs')
    }
    expect(failed.slice(0, 5)).toEqual([])
    expect(chips).toBeGreaterThan(n)
  }, 120_000)
})
