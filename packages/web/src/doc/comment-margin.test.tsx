// 本文の横のコメント（T2b-13。D10）。出すスレッドの選び方、重ならない置き方、押すと欄で開くこと、読み上げの名前。
// 本物の配置（幅 360〜1920 px の写真）は e2e/doc-layout.spec.ts。
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { DocEditor } from '@app/editor/browser'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { commentStore } from '@/comments/store'
import type { CommentItem, CommentThreadItem } from '@/comments/use-comments'
import { setLocale } from '@/i18n'
import { CommentMargin, marginThreads, stackTops } from './comment-margin'

const realFetch = globalThis.fetch
beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

const ANCHOR = {
  v: 1,
  start: { item: { client: 1, clock: 0 }, assoc: 0 },
  end: { item: { client: 1, clock: 3 }, assoc: -1 },
}
const item = (fields: Partial<CommentItem> = {}): CommentItem => ({
  id: 'c1',
  authorId: 'writer',
  author: 'はるか',
  authorKind: 'person',
  body: '本文',
  createdAt: 1_799_000_000_000,
  editedAt: null,
  deleted: false,
  ...fields,
})
const thread = (id: string, fields: Partial<CommentThreadItem> = {}): CommentThreadItem => ({
  id,
  anchor: ANCHOR,
  tabId: 'tab1',
  blockId: 'b1',
  quote: '字',
  status: 'open',
  comments: [item({ id: `${id}-c` })],
  ...fields,
})

test('only open threads with a live mark in the current tab go to the margin', () => {
  const threads = [
    thread('a'),
    thread('resolved', { status: 'resolved' }),
    thread('whole', { anchor: null }),
    thread('other-tab', { tabId: 'tab2' }),
    thread('gone'),
    thread('legacy', { tabId: null }),
  ]
  const live = new Set(['a', 'resolved', 'whole', 'other-tab', 'legacy'])
  expect(marginThreads(threads, live, 'tab1').map((t) => t.id)).toEqual(['a', 'legacy'])
  expect(marginThreads(threads, null, 'tab1')).toEqual([])
})

test('cards never overlap; the selected card stays at its mark and the others move around it', () => {
  const items = [
    { want: 100, height: 80 },
    { want: 110, height: 80 },
    { want: 120, height: 80 },
  ]
  expect(stackTops(items, -1)).toEqual([100, 188, 276])
  // 2つめを選ぶ: 2つめは 110 のまま、1つめは上へ、3つめは下へ。
  expect(stackTops(items, 1)).toEqual([22, 110, 198])
  // 上の端より上には出さない（出るなら全部を下へ詰め直す）。
  expect(
    stackTops(
      [
        { want: 10, height: 80 },
        { want: 20, height: 80 },
      ],
      1,
    ),
  ).toEqual([0, 88])
})

/** エディターの代わり: 印の上端（ビューポートの座標）を決めて返す。 */
const fakeEditor = (tops: Record<string, number>) =>
  ({ on: () => () => {}, commentTops: () => new Map(Object.entries(tops)) }) as unknown as DocEditor

let n = 0
async function setup(threads: CommentThreadItem[], tops: Record<string, number>, placement: 'cards' | 'icons') {
  const artifactId = `margin-doc-${++n}`
  // 部品は既定の fetch で置き場を引く（置き場は fetch ごと）。テストの間は、その fetch を差し替えておく。
  globalThis.fetch = (async () =>
    Response.json({ threads, people: [{ id: 'u-ok', name: 'さくら' }] })) as unknown as typeof fetch
  const store = commentStore(artifactId, 'writer')
  await act(async () => {
    await store.refresh()
  })
  act(() => store.setLive(new Set(threads.map((t) => t.id))))
  const host = document.createElement('div')
  render(
    <CommentMargin
      editor={fakeEditor(tops)}
      host={host}
      artifactId={artifactId}
      viewerId="writer"
      tabId="tab1"
      placement={placement}
    />,
  )
  return { store }
}

test('wide screens: one card per thread at its mark, with the author, the text and the reply count', async () => {
  const replied = thread('b', { comments: [item({ id: 'b1', author: 'みのる', body: '二つめ' }), item({ id: 'b2' })] })
  await setup([thread('a'), replied], { a: 40, b: 300 }, 'cards')
  const region = screen.getByRole('region', { name: '本文のコメント' })
  expect(region.getAttribute('data-placement')).toBe('cards')
  const first = screen.getByRole('button', { name: 'はるかさんのコメントを開く: 本文' })
  const second = screen.getByRole('button', { name: 'みのるさんのコメントを開く: 二つめ' })
  expect(first.style.top).toBe('40px')
  expect(second.style.top).toBe('300px')
  expect(second.textContent).toContain('返信 1 件')
})

test('choosing a card opens that thread in the side panel', async () => {
  const { store } = await setup([thread('a')], { a: 40 }, 'cards')
  let asked = 0
  const off = store.onPanelRequest(() => asked++)
  fireEvent.click(screen.getByRole('button', { name: /はるかさんのコメントを開く/ }))
  expect(store.getSnapshot().active).toBe('a')
  expect(asked).toBe(1)
  off()
})

test('narrow screens: one icon per line; two threads on the same line share an icon with the count', async () => {
  await setup([thread('a'), thread('b'), thread('c')], { a: 40, b: 44, c: 200 }, 'icons')
  const region = screen.getByRole('region', { name: '本文のコメント' })
  expect(region.getAttribute('data-placement')).toBe('icons')
  const both = screen.getByRole('button', { name: 'この行のコメントを開く（2 件。最初のもの）' })
  const one = screen.getByRole('button', { name: 'この行のコメントを開く' })
  expect(both.textContent).toBe('2')
  expect(both.style.top).toBe('40px')
  expect(one.style.top).toBe('200px')
})

test('a mention in the card text shows the current name, and a person without access stays unnamed', async () => {
  const body = 'よろしく @[古い名前](person:u-ok) と @[秘密の名前](person:u-no)'
  await setup([thread('a', { comments: [item({ body })] })], { a: 10 }, 'cards')
  const card = screen.getByRole('button', { name: /はるかさんのコメントを開く/ })
  expect(card.textContent).toBe('はるかよろしく @さくら と @見られない人')
  expect(card.textContent).not.toContain('秘密の名前')
})

test('two threads on the same words get two cards, one under the other', async () => {
  await setup(
    [thread('a'), thread('b', { comments: [item({ id: 'b1', author: 'みのる', body: '同じ字' })] })],
    { a: 40, b: 40 },
    'cards',
  )
  const first = screen.getByRole('button', { name: /はるかさんのコメントを開く/ })
  const second = screen.getByRole('button', { name: /みのるさんのコメントを開く/ })
  expect(first.style.top).toBe('40px')
  expect(Number.parseFloat(second.style.top)).toBeGreaterThan(40)
})
