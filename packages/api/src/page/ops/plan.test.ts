// TP-3: ページへのエージェントの書き込みの計算（SPEC v07 4.6、3b 章の V7）。部屋を使わず、Yjs の文書だけで。
import { describe, expect, test } from 'bun:test'
import { PAGE_LIMITS } from '@app/shared'
import * as Y from 'yjs'
import { readPage } from '../content'
import { planPageEdit } from './plan'
import { readPageOps, utf8Bytes } from './request'

function page(source: string, format?: string): Y.Doc {
  const doc = new Y.Doc({ gc: false })
  doc.transact(() => {
    if (source) doc.getText('source').insert(0, source)
    if (format) doc.getMap('page').set('format', format)
  })
  return doc
}
const ctx = (o: Partial<{ version: number; pageRev: number; maxBytes: number; preview: boolean }> = {}) => ({
  version: 10,
  pageRev: 5,
  maxBytes: PAGE_LIMITS.sourceBytes,
  ...o,
})
const apply = (doc: Y.Doc, update: Uint8Array | null) => {
  if (update) Y.applyUpdate(doc, update)
  return readPage(doc)
}

describe('planPageEdit', () => {
  test('replace works only when "find" is in exactly one place; it ignores base_version', () => {
    const doc = page('<p>Hello</p><p>World</p>')
    const ok = planPageEdit(doc, { base_version: 0, ops: [{ op: 'replace', find: 'Hello', replace: 'Hi' }] }, ctx())
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.bindRev).toBe(false)
    expect(ok.summary).toEqual({ replaced: 1, rewritten: 0, format_set: 0 })
    expect(apply(doc, ok.update).source).toBe('<p>Hi</p><p>World</p>')
    const none = planPageEdit(doc, { base_version: 10, ops: [{ op: 'replace', find: 'Hello', replace: 'x' }] }, ctx())
    expect(none).toMatchObject({
      ok: false,
      status: 409,
      error: 'conflict',
      problems: [{ op: 0, reason: 'find_not_found' }],
    })
    const two = planPageEdit(doc, { base_version: 10, ops: [{ op: 'replace', find: '<p>', replace: '<div>' }] }, ctx())
    expect(two).toMatchObject({ ok: false, problems: [{ op: 0, reason: 'find_ambiguous', count: 2 }] })
  })

  test('operations apply in order: a later replace sees the earlier ones; all or nothing', () => {
    const doc = page('a-b-c')
    const plan = planPageEdit(
      doc,
      {
        base_version: 5,
        ops: [
          { op: 'replace', find: 'a-', replace: 'A=' },
          { op: 'replace', find: 'A=b', replace: 'AB' },
        ],
      },
      ctx(),
    )
    expect(plan.ok && apply(doc, plan.update).source).toBe('AB-c')
    const bad = planPageEdit(
      doc,
      {
        base_version: 5,
        ops: [
          { op: 'replace', find: 'AB', replace: 'z' },
          { op: 'replace', find: 'missing', replace: 'q' },
        ],
      },
      ctx(),
    )
    expect(bad.ok).toBe(false)
    expect(readPage(doc).source).toBe('AB-c')
  })

  test('rewrite and set_format are refused when the page changed after base_version', () => {
    const doc = page('old')
    for (const op of [
      { op: 'rewrite', source: 'new' },
      { op: 'set_format', format: 'svg' },
    ]) {
      const stale = planPageEdit(doc, { base_version: 4, ops: [op] }, ctx({ pageRev: 5 }))
      expect(stale).toMatchObject({ ok: false, problems: [{ op: 0, reason: 'page_changed', changed_at_version: 5 }] })
      const fresh = planPageEdit(doc, { base_version: 5, ops: [op] }, ctx({ pageRev: 5 }))
      expect(fresh.ok && fresh.bindRev).toBe(true)
    }
    expect(planPageEdit(doc, { base_version: 11, ops: [{ op: 'rewrite', source: '' }] }, ctx())).toMatchObject({
      ok: false,
      problems: [{ reason: 'base_version_in_future' }],
    })
  })

  test('rewrite writes only the changed middle, so a concurrent edit elsewhere survives', () => {
    const doc = page('HEAD\nmiddle\nTAIL\n')
    const other = new Y.Doc({ gc: false })
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    // 人が、同時に頭に文字を足す（まだ部屋に届いていない）。
    other.getText('source').insert(0, '!!')
    const plan = planPageEdit(doc, { base_version: 5, ops: [{ op: 'rewrite', source: 'HEAD\nMIDDLE\nTAIL\n' }] }, ctx())
    if (!plan.ok || !plan.update) throw new Error('expected an update')
    Y.applyUpdate(doc, plan.update)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    expect(readPage(doc).source).toBe('!!HEAD\nMIDDLE\nTAIL\n')
    expect(readPage(other).source).toBe(readPage(doc).source)
  })

  test('set_format writes the format; the same format is unchanged and writes nothing', () => {
    const doc = page('graph TD; A-->B', 'html')
    const plan = planPageEdit(doc, { base_version: 5, ops: [{ op: 'set_format', format: 'mermaid' }] }, ctx())
    expect(plan.ok && plan.formatWritten).toBe('mermaid')
    expect(plan.ok && apply(doc, plan.update).format).toBe('mermaid')
    const same = planPageEdit(doc, { base_version: 5, ops: [{ op: 'set_format', format: 'mermaid' }] }, ctx())
    expect(same).toMatchObject({ ok: true, update: null, results: [{ op: 0, unchanged: true }] })
    // 形の値が無いページの html も、同じ（読み方は html）。
    const bare = planPageEdit(page('x'), { base_version: 5, ops: [{ op: 'set_format', format: 'html' }] }, ctx())
    expect(bare).toMatchObject({ ok: true, update: null })
    // 替えて、戻す: 書かない。
    const back = planPageEdit(
      doc,
      {
        base_version: 5,
        ops: [
          { op: 'set_format', format: 'svg' },
          { op: 'set_format', format: 'mermaid' },
        ],
      },
      ctx(),
    )
    expect(back).toMatchObject({ ok: true, update: null, formatWritten: null })
  })

  test('the source limit is in UTF-8 bytes; over it is refused (413)', () => {
    const doc = page('')
    const big = 'あ'.repeat(Math.floor(PAGE_LIMITS.sourceBytes / 3) + 1)
    expect(utf8Bytes(big)).toBeGreaterThan(PAGE_LIMITS.sourceBytes)
    const plan = planPageEdit(doc, { base_version: 5, ops: [{ op: 'rewrite', source: big }] }, ctx())
    expect(plan).toMatchObject({ ok: false, status: 413, error: 'too_large' })
    const fits = planPageEdit(doc, { base_version: 5, ops: [{ op: 'rewrite', source: big.slice(1) }] }, ctx())
    expect(fits.ok).toBe(true)
  })

  test('bad shapes are refused: unknown op or field, empty find, lone surrogates, bad format', () => {
    for (const ops of [
      [],
      [{ op: 'append', text: 'x' }],
      [{ op: 'replace', find: '', replace: 'x' }],
      [{ op: 'replace', find: 'a', replace: 'x', preview: true }],
      [{ op: 'rewrite', source: 'a\ud800b' }],
      [{ op: 'set_format', format: 'markdown' }],
      [{ op: 'set_format', format: 'HTML' }],
    ]) {
      expect('problems' in readPageOps(ops)).toBe(true)
      expect(planPageEdit(page('a'), { base_version: 0, ops }, ctx())).toMatchObject({ ok: false, error: 'invalid' })
    }
  })

  test('create: only into an empty page; it binds to the page number', () => {
    const doc = page('')
    const plan = planPageEdit(
      doc,
      { create: { format: 'react', source: 'export default () => <p/>' } },
      ctx({ pageRev: 0 }),
    )
    expect(plan.ok && plan.bindRev).toBe(true)
    expect(plan.ok && apply(doc, plan.update)).toEqual({ format: 'react', source: 'export default () => <p/>' })
    const again = planPageEdit(doc, { create: { format: 'html', source: '' } }, ctx({ pageRev: 0 }))
    expect(again).toMatchObject({ ok: false, error: 'not_empty' })
  })

  test('preview: the format change and only the changed places', () => {
    const doc = page(`${'<p>keep</p>\n'.repeat(50)}<p>old</p>\n${'<p>keep</p>\n'.repeat(50)}`)
    const plan = planPageEdit(
      doc,
      {
        base_version: 5,
        ops: [
          { op: 'replace', find: '<p>old</p>', replace: '<p>new</p>' },
          { op: 'set_format', format: 'svg' },
        ],
      },
      ctx({ preview: true }),
    )
    if (!plan.ok || !plan.preview) throw new Error('expected a preview')
    expect(plan.preview.format).toEqual({ before: 'html', after: 'svg' })
    expect(plan.preview.diff.hunks).toHaveLength(1)
    expect(plan.preview.diff.hunks[0]).toMatchObject({ line: 51, removed: 'old', added: 'new' })
  })
})
