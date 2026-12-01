// コメントの欄のメンションの小さな道具（T2b-7）。
// 止め置きの元のソース packages/web/src/lib/mentions.test.ts（Glance。MIT）の C17（mentionQuery 7本）・C18（insertMention
// 4本）と、止め置きの元のソース packages/web/src/lib/comments.test.ts の C19（withMentions 3本）を、今の形で書き直して戻した。
// 変えたこと: 名前の無い人に、メールを代わりに出さない（SPEC v03 6.1）。メンションは、別の項目（`mentions`）ではなく、
// 本文の中の `@[名前](person:ID)` で運ぶ（サーバーは知らない項目を断る。TC-5）。
import { describe, expect, test } from 'bun:test'
import { fromTokens, insertMention, type MentionUser, mentionQuery, splitMentions, toTokens } from './mentions'

const ada: MentionUser = { id: 'u-ada', name: 'Ada Lovelace' }
const noName: MentionUser = { id: 'u-x', name: null }
const UNNAMED = '利用者'

describe('C17 — mentionQuery: active @token or null', () => {
  test('@ at start of text → query from the caret', () => {
    expect(mentionQuery('@ad', 3)).toEqual({ query: 'ad', start: 0 })
  })

  test('@ after a space triggers; query is the typed fragment up to the caret', () => {
    expect(mentionQuery('hey @ad', 7)).toEqual({ query: 'ad', start: 4 })
  })

  test('bare @ (nothing typed yet) → empty query', () => {
    expect(mentionQuery('hey @', 5)).toEqual({ query: '', start: 4 })
  })

  test('@ glued to a word (email-like) does NOT trigger', () => {
    expect(mentionQuery('mail me at ada@example.com', 26)).toBeNull()
  })

  test('whitespace between the caret and the nearest @ → no active token', () => {
    expect(mentionQuery('@ada done', 9)).toBeNull()
  })

  test('caret mid-string picks the token it is inside, not text after it', () => {
    expect(mentionQuery('hey @ada more', 7)).toEqual({ query: 'ad', start: 4 })
  })

  test('no @ at all → null', () => {
    expect(mentionQuery('plain text', 10)).toBeNull()
  })
})

describe('C18 — insertMention: replace token with @Label, caret after', () => {
  test('replaces the active token with @Name and a trailing space', () => {
    const r = insertMention('hey @ad', 7, ada, UNNAMED)
    expect(r.text).toBe('hey @Ada Lovelace ')
    expect(r.caret).toBe(r.text.length)
  })

  test('preserves text after the caret', () => {
    const r = insertMention('hey @ad more', 7, ada, UNNAMED)
    expect(r.text).toBe('hey @Ada Lovelace  more')
    expect(r.text.slice(0, r.caret)).toBe('hey @Ada Lovelace ')
  })

  test('no name → the screen word for a user, never an email (SPEC v03 6.1)', () => {
    expect(insertMention('@', 1, noName, UNNAMED).text).toBe('@利用者 ')
    expect(insertMention('@', 1, noName, UNNAMED).text).not.toContain('@example')
  })

  test('no active token → unchanged', () => {
    expect(insertMention('plain', 5, ada, UNNAMED)).toEqual({ text: 'plain', caret: 5 })
  })
})

describe('C19 — 送る形: メンションは本文の中で運ぶ（別の項目にしない）', () => {
  test('選んだ人の @名前 → @[名前](person:ID)。本文のほかの所は、そのまま', () => {
    const r = toTokens('hi @Ada Lovelace, see @Ada Lovelace!', [{ id: 'u-ada', label: 'Ada Lovelace' }])
    expect(r.body).toBe('hi @[Ada Lovelace](person:u-ada), see @[Ada Lovelace](person:u-ada)!')
    expect(r.people).toEqual(['u-ada'])
  })

  test('選んだ人がいない・消された → メンションなし（本文そのまま）', () => {
    expect(toTokens('hi', [])).toEqual({ body: 'hi', people: [] })
    expect(toTokens('hi there', [{ id: 'u-ada', label: 'Ada Lovelace' }])).toEqual({ body: 'hi there', people: [] })
  })

  test('語にくっついた @ や、名前の続きの字がある所は、直さない。長い名前を先に当てる', () => {
    const picked = [
      { id: 'a', label: '梅野' },
      { id: 'b', label: '梅野真' },
    ]
    expect(toTokens('x@梅野 と @梅野真 と @梅野さん', picked).body).toBe('x@梅野 と @[梅野真](person:b) と @梅野さん')
    expect(toTokens('@梅野 さん', picked).body).toBe('@[梅野](person:a) さん')
  })

  test('名前の ] と \\ は逃がす', () => {
    expect(toTokens('@a]b\\c', [{ id: 'x', label: 'a]b\\c' }]).body).toBe('@[a\\]b\\\\c](person:x)')
  })
})

describe('読む形・直す形', () => {
  test('splitMentions: 文字とメンションに分ける（名前の部分は使わない）', () => {
    expect(splitMentions('a @[偽の名前](person:u1) b @[](person:u2)')).toEqual([
      { text: 'a ' },
      { mention: 'u1' },
      { text: ' b ' },
      { mention: 'u2' },
    ])
    expect(splitMentions('@[x](person:bad id)')).toEqual([{ text: '@[x](person:bad id)' }])
  })

  test('fromTokens: 今の名前で @名前 に戻す。見られない人は「見られない人」。戻すと同じ ID に送れる', () => {
    const names = new Map([['u1', '梅野']])
    const r = fromTokens('a @[](person:u1) b @[](person:u2)', names, '見られない人', UNNAMED)
    expect(r.text).toBe('a @梅野 b @見られない人')
    expect(r.picked).toEqual([
      { id: 'u1', label: '梅野' },
      { id: 'u2', label: '見られない人' },
    ])
    expect(toTokens(r.text, r.picked).people).toEqual(['u1', 'u2'])
  })
})
