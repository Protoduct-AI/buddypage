// T2b-7: 画面のエディターのチップ（chips.ts）。名前は描くときに引く（文書は ID だけ）、見られない人は名前を出さない、
// `@` の候補の見張りと、チップへの置き換え、候補を出している間のキー。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { createDocEditor, type DocEditorOptions } from '../src/browser'
import { type ChipOptions, chipKey } from '../src/chips'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds, mentionedPeople } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const names = new Map([['u_1', '梅野']])
const chips = (over: Partial<ChipOptions> = {}): ChipOptions => ({
  personName: (id) => names.get(id) ?? null,
  hiddenLabel: '見られない人',
  dateLabel: (d) => `日付${d}`,
  mentionAria: (l) => `メンション: ${l}`,
  ...over,
})

function open(markdown: string, opts: Partial<DocEditorOptions> = {}) {
  const doc = new Y.Doc()
  const tabId = addTab(doc, 'one')
  docModel.insert(tabBody(doc, tabId), 0, assignIds(parseMarkdown(markdown)))
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId, label: '本文', ...opts })
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  return { ed, doc, tabId, element, pm: editorOf.get(ed)! }
}

const endOf = (pm: ReturnType<typeof open>['pm']) => pm.state.doc.content.size - 1

describe('描き方', () => {
  test('見られる人は名前、見られない人・知らない ID は「見られない人」（名前を出さない）', () => {
    const t = open('a @[偽の名前](person:u_1) b @[偽の名前2](person:u_gone) c @[x](date:2026-11-27)', {
      chips: chips(),
    })
    const spans = [...t.element.querySelectorAll('.chip')].map((e) => e.textContent)
    expect(spans).toEqual(['@梅野', '@見られない人', '日付2026-11-27'])
    expect(t.element.innerHTML).not.toContain('偽の名前')
    expect(t.element.querySelector('.chip-hidden')?.getAttribute('aria-label')).toBe('メンション: 見られない人')
  })

  test('refreshChips: 名前を読み直したら描き直す（共有を外された人は「見られない人」になる）', () => {
    const local = new Map([['u_1', '梅野']])
    const t = open('@[a](person:u_1)', { chips: chips({ personName: (id) => local.get(id) ?? null }) })
    expect(t.element.querySelector('.chip')?.textContent).toBe('@梅野')
    local.delete('u_1')
    t.ed.refreshChips()
    expect(t.element.querySelector('.chip')?.textContent).toBe('@見られない人')
  })

  test('読むだけでも、名前で描く', () => {
    const t = open('@[a](person:u_1)', { chips: chips(), editable: false })
    expect(t.element.querySelector('.chip')?.textContent).toBe('@梅野')
  })

  test('chips を渡さない欄（スライド）では、素の @ で描く', () => {
    const t = open('@[a](person:u_1)')
    expect(t.element.querySelector('.chip')?.textContent).toBe('@')
    expect(t.element.innerHTML).not.toContain('梅野')
  })
})

describe('@ の候補', () => {
  test('カーソルの前の @… を答える。メールの形では出さない。空白で終わる', () => {
    const t = open('こんにちは', { chips: chips() })
    let events = 0
    t.ed.on('mention', () => events++)
    t.pm.commands.setTextSelection(endOf(t.pm))
    t.ed.run({ type: 'insertText', text: '@う' })
    expect(t.ed.mentionQuery()).toMatchObject({ query: 'う' })
    t.ed.run({ type: 'insertText', text: ' ' })
    expect(t.ed.mentionQuery()).toBeNull()
    t.ed.run({ type: 'insertText', text: 'mail@ex' })
    expect(t.ed.mentionQuery()).toBeNull()
    return Promise.resolve().then(() => expect(events).toBeGreaterThan(0))
  })

  test('chips が無い・読むだけ・コードの中では出さない', () => {
    const a = open('x @a')
    a.pm.commands.setTextSelection(endOf(a.pm))
    expect(a.ed.mentionQuery()).toBeNull()
    const b = open('x @a', { chips: chips(), editable: false })
    b.pm.commands.setTextSelection(endOf(b.pm))
    expect(b.ed.mentionQuery()).toBeNull()
    const c = open('```\n@a\n```', { chips: chips() })
    c.pm.commands.setTextSelection(endOf(c.pm))
    expect(c.ed.mentionQuery()).toBeNull()
  })

  test('insertMention: @… をチップに置き換え、後ろに空白。文書には ID だけ', () => {
    const t = open('こんにちは ', { chips: chips() })
    t.pm.commands.setTextSelection(endOf(t.pm))
    t.ed.run({ type: 'insertText', text: '@う' })
    const q = t.ed.mentionQuery()!
    expect(t.ed.run({ type: 'insertMention', person: 'u_1', from: q.from, to: q.to })).toBe(true)
    const nodes = t.ed.content()
    expect(mentionedPeople(nodes)).toEqual(['u_1'])
    expect(JSON.stringify(nodes)).not.toContain('梅野')
    expect(JSON.stringify(nodes)).not.toContain('@う')
    expect(t.ed.mentionQuery()).toBeNull()
    // Yjs にも ID だけ（名前の属性は無い）。
    const para = docModel.blocks(tabBody(t.doc, t.tabId))[0]!
    const chip = para.toArray().find((x) => (x as Y.XmlElement).nodeName === 'mention') as Y.XmlElement
    expect(chip.getAttributes()).toEqual({ person: 'u_1' })
  })

  test('insertMention・insertDate は、形の合わない ID・暦に無い日を入れない', () => {
    const t = open('a', { chips: chips() })
    expect(t.ed.run({ type: 'insertMention', person: 'a b' })).toBe(false)
    expect(t.ed.run({ type: 'insertMention', person: '' })).toBe(false)
    expect(t.ed.run({ type: 'insertDate', date: '2026-02-30' })).toBe(false)
    expect(t.ed.run({ type: 'insertDate', date: '2026-02-28' })).toBe(true)
    expect(t.ed.content()[0]!.content?.some((n) => n.type === 'date')).toBe(true)
  })

  test('読むだけでは入れられない', () => {
    const t = open('a', { chips: chips(), editable: false })
    expect(t.ed.run({ type: 'insertMention', person: 'u_1' })).toBe(false)
  })

  test('候補を出している間の上下・Enter・Esc は onKey へ（受け取ったら、エディターに渡さない）', () => {
    const keys: string[] = []
    const t = open('a', {
      chips: chips({
        onKey: (k) => {
          keys.push(k)
          return true
        },
      }),
    })
    t.pm.commands.setTextSelection(endOf(t.pm))
    // chips の見張りの handleKeyDown だけを呼ぶ（ほかの拡張のキーは、ここでは見ない）。
    const own = chipKey.get(t.pm.state)!.props.handleKeyDown!
    const press = (key: string) => own.call(chipKey.get(t.pm.state)!, t.pm.view, new KeyboardEvent('keydown', { key }))
    expect(press('Enter')).toBeFalsy() // 候補が無い間は、渡さない
    t.ed.run({ type: 'insertText', text: ' @' })
    expect(press('ArrowDown')).toBe(true)
    expect(press('Enter')).toBe(true)
    expect(press('x')).toBeFalsy()
    expect(keys).toEqual(['ArrowDown', 'Enter'])
  })
})

describe('貼り付け', () => {
  test('形の合わないメンションの HTML は入れない（部屋に断られないように）', () => {
    const t = open('a', { chips: chips() })
    t.pm.commands.setTextSelection(endOf(t.pm))
    t.pm.commands.insertContent('<p>x <span data-mention="a b">@x</span> <span data-mention="u_1">@梅野</span></p>')
    expect(mentionedPeople(t.ed.content())).toEqual(['u_1'])
  })
})
