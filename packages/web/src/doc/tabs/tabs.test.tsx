// 文書のタブの欄（T2b-9）。本物の外枠と文書の画面を描き、部屋だけを偽物にする（../testing.tsx）。タブを変える頼み
// （POST /api/docs/:id/edit）は、ここで部屋のまねをして、偽の部屋の文書に当てる（部屋の決まりは api の room-tabs.test.ts）。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  assignIds,
  docModel,
  insertTab,
  listTabs,
  moveTab,
  parseMarkdown,
  removeTab,
  renameTab,
  tabBody,
} from '@app/editor'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, withRole } from '@/shell/topbar/testing'
import { editors, type FakeRoom, fakeRooms, renderArtifact, settle } from '../testing'
import { nextTabTitle } from './TabRail'
import { resetDocTabsForTests } from './store'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  editors.current = null
  resetDocTabsForTests()
})

type Op = { op: string; tab?: string; title?: string; after?: string | null }

/** 部屋のまね: タブの操作を偽の部屋の文書に当てる。`refuse` があれば、その理由で断る。 */
function serveTabs(
  room: () => FakeRoom,
  refuse: { reason?: string; status?: number } = {},
  /** 部屋の配信を、HTTP の答えより後に届ける（ミリ秒）。 */
  lateMs = 0,
) {
  const sent: Op[][] = []
  const inner = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname !== '/api/docs/d1/edit') return inner(input, init)
    const body = JSON.parse(String(init?.body)) as { ops: Op[]; base_version: number }
    sent.push(body.ops)
    if (refuse.status) {
      const { status, reason } = refuse
      return Response.json({ error: 'invalid', problems: reason ? [{ op: 0, reason }] : [] }, { status })
    }
    const doc = room().doc
    const results: { op: number; tab?: string }[] = []
    const apply = (fn: () => void) =>
      lateMs ? setTimeout(() => doc.transact(fn, 'remote'), lateMs) : doc.transact(fn, 'remote')
    apply(() => {
      body.ops.forEach((op, i) => {
        if (op.op === 'add_tab') {
          const id = insertTab(doc, op.title ?? '', op.after)
          docModel.insert(tabBody(doc, id), 0, assignIds([{ type: 'paragraph' }]))
          results.push({ op: i, tab: id })
        } else if (op.op === 'rename_tab') renameTab(doc, op.tab ?? '', op.title ?? '')
        else if (op.op === 'move_tab') moveTab(doc, op.tab ?? '', op.after ?? null)
        else if (op.op === 'delete_tab') removeTab(doc, op.tab ?? '')
        if (op.op !== 'add_tab') results.push({ op: i, tab: op.tab })
      })
    })
    // 遅らせた時も、答えの結果は先に作る（足す以外は、タブの ID だけ）。
    if (lateMs) {
      for (const [i, op] of body.ops.entries()) if (op.op !== 'add_tab') results.push({ op: i, tab: op.tab })
    }
    return Response.json({ ok: true, version: 1, results })
  }) as typeof fetch
  return sent
}

/** 部屋から、タブが届く（ほかの人が足した）。 */
async function remoteTab(room: FakeRoom, title: string, markdown: string): Promise<string> {
  let id = ''
  await act(async () => {
    room.doc.transact(() => {
      id = insertTab(room.doc, title, undefined)
      docModel.insert(tabBody(room.doc, id), 0, assignIds(parseMarkdown(markdown)))
    }, 'remote')
  })
  await settle()
  return id
}

const rail = () => screen.queryAllByTestId('doc-tabs').find((x) => x.dataset.layout === 'strip') ?? null
const tabButton = (name: string) => within(rail() as HTMLElement).getByRole('button', { name })
const body = () => document.querySelector<HTMLElement>('[role="textbox"]')

describe('出るか（だれに、いつ）', () => {
  test('編集の人: タブが1つでも欄が出る（足せる）。前からの文書（タブ1つ）は、そのまま開く', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.remoteMarkdown('前からの本文')
    await rooms.last.connect('owner')
    expect(rail()).toBeTruthy()
    expect(tabButton('本文').getAttribute('aria-current')).toBe('true')
    expect(within(rail() as HTMLElement).getByRole('button', { name: 'タブを足す' })).toBeTruthy()
    expect(body()?.textContent).toBe('前からの本文')
    // 欄に名前がある（読み上げで「文書のタブ」の道しるべ）。
    expect((rail() as HTMLElement).getAttribute('aria-labelledby')).toBeTruthy()
    expect(within(rail() as HTMLElement).getByRole('heading', { name: '文書のタブ' })).toBeTruthy()
  })

  test('閲覧の人: タブが1つなら出ない。2つ以上なら出るが、足す・メニューは無い', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('viewer') }), rooms.factory)
    await rooms.last.connect('viewer', false)
    expect(rail()).toBeNull()
    await remoteTab(rooms.last, '付録', '付録の文')
    expect(rail()).toBeTruthy()
    expect(within(rail() as HTMLElement).queryByRole('button', { name: 'タブを足す' })).toBeNull()
    expect(within(rail() as HTMLElement).queryByRole('button', { name: /の操作/ })).toBeNull()
    fireEvent.click(tabButton('付録'))
    await settle()
    expect(body()?.textContent).toBe('付録の文')
  })
})

describe('選ぶ・移る', () => {
  test('押すと、そのタブの本文に替わる。読み上げの名前にタブの名前が入る。上下の矢印で移る', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.remoteMarkdown('一つめの文')
    await rooms.last.connect('owner')
    await remoteTab(rooms.last, '付録', '付録の文')
    fireEvent.click(tabButton('付録'))
    await settle()
    expect(tabButton('付録').getAttribute('aria-current')).toBe('true')
    expect(tabButton('本文').getAttribute('aria-current')).toBeNull()
    expect(body()?.textContent).toBe('付録の文')
    expect(body()?.getAttribute('aria-label')).toBe('本文（付録）')
    // 矢印は焦点だけを移す（押すまで本文は替えない）。
    tabButton('付録').focus()
    fireEvent.keyDown(tabButton('付録'), { key: 'ArrowLeft' })
    await act(async () => new Promise((r) => requestAnimationFrame(() => r(null))))
    expect(document.activeElement).toBe(tabButton('本文'))
  })

  test('見ていたタブが消されたら、近いタブに移る', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    const id = await remoteTab(rooms.last, '付録', '付録の文')
    fireEvent.click(tabButton('付録'))
    await settle()
    await act(async () => {
      rooms.last.doc.transact(() => removeTab(rooms.last.doc, id), 'remote')
    })
    await settle()
    expect(tabButton('本文').getAttribute('aria-current')).toBe('true')
    expect(listTabs(rooms.last.doc)).toHaveLength(1)
  })
})

describe('変える（編集の人）', () => {
  test('足す: 「タブ 2」を足して選び、すぐ名前を打てる。Enter で名前を変える', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    const sent = serveTabs(() => rooms.last)
    fireEvent.click(within(rail() as HTMLElement).getByRole('button', { name: 'タブを足す' }))
    await settle(40)
    expect(sent[0]).toEqual([{ op: 'add_tab', title: 'タブ 2' }])
    const field = screen.getByRole('textbox', { name: 'タブの名前' }) as HTMLInputElement
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: '  付録  ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await settle(40)
    expect(sent[1]).toEqual([{ op: 'rename_tab', tab: listTabs(rooms.last.doc)[1]?.id, title: '付録' }])
    expect(tabButton('付録').getAttribute('aria-current')).toBe('true')
    expect(within(rail() as HTMLElement).getByRole('status').textContent).toBe('名前を「付録」に変えました')
  })

  test('名前を打つ欄: Esc でやめると、何も送らずにタブへ焦点が戻る。F2 で開く', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    const sent = serveTabs(() => rooms.last)
    fireEvent.keyDown(tabButton('本文'), { key: 'F2' })
    await settle()
    const field = screen.getByRole('textbox', { name: 'タブの名前' })
    fireEvent.keyDown(field, { key: 'Escape' })
    await act(async () => new Promise((r) => requestAnimationFrame(() => r(null))))
    expect(sent).toEqual([])
    expect(document.activeElement).toBe(tabButton('本文'))
  })

  test('並べ替える: Alt+Shift+矢印で1つ動かす（直前のタブを after に送る）', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    const first = listTabs(rooms.last.doc)[0]?.id
    const a = await remoteTab(rooms.last, 'A', 'a')
    const b = await remoteTab(rooms.last, 'B', 'b')
    const sent = serveTabs(() => rooms.last)
    fireEvent.keyDown(tabButton('B'), { key: 'ArrowLeft', altKey: true, shiftKey: true })
    await settle(40)
    expect(sent[0]).toEqual([{ op: 'move_tab', tab: b, after: first }])
    expect(listTabs(rooms.last.doc).map((x) => x.title)).toEqual(['本文', 'B', 'A'])
    fireEvent.keyDown(tabButton('本文'), { key: 'ArrowRight', altKey: true, shiftKey: true })
    await settle(40)
    expect(sent[1]).toEqual([{ op: 'move_tab', tab: first, after: b }])
    expect(a).toBeTruthy()
  })

  test('名前を変えた答えを待つ間に押した並べ替えも、捨てずに後から送る（TF-6）', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    const first = listTabs(rooms.last.doc)[0]?.id
    const a = await remoteTab(rooms.last, 'A', 'a')
    const sent = serveTabs(() => rooms.last)
    fireEvent.keyDown(tabButton('A'), { key: 'F2' })
    await settle()
    const field = screen.getByRole('textbox', { name: 'タブの名前' }) as HTMLInputElement
    fireEvent.change(field, { target: { value: 'A2' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    // 名前の答えが来る前に（同じ流れの中で）、並べ替えを押す。
    const button = (rail() as HTMLElement).querySelector<HTMLElement>(`[data-tab-id="${a}"]`) as HTMLElement
    fireEvent.keyDown(button, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    // 2回目（もう先頭なので送らない）も、1回目で動いた後の一覧で決める。
    fireEvent.keyDown(button, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    await settle(80)
    expect(sent).toEqual([[{ op: 'rename_tab', tab: a, title: 'A2' }], [{ op: 'move_tab', tab: a, after: null }]])
    expect(listTabs(rooms.last.doc).map((x) => x.id)).toEqual([a, first])
    expect(tabButton('A2')).toBeTruthy()
  })

  test('並べ替えの答えが部屋の配信より先に来ても、続けて押した2回目は1回目の後の並びから決める（TF-6）', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    const first = listTabs(rooms.last.doc)[0]?.id
    const a = await remoteTab(rooms.last, 'A', 'a')
    const b = await remoteTab(rooms.last, 'B', 'b')
    const sent = serveTabs(() => rooms.last, {}, 40)
    const button = (rail() as HTMLElement).querySelector<HTMLElement>(`[data-tab-id="${b}"]`) as HTMLElement
    fireEvent.keyDown(button, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    fireEvent.keyDown(button, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    await settle(150)
    expect(sent).toEqual([[{ op: 'move_tab', tab: b, after: first }], [{ op: 'move_tab', tab: b, after: null }]])
    expect(listTabs(rooms.last.doc).map((x) => x.id)).toEqual([b, first, a])
  })

  test('断られたら理由を出す（上限・権限）', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    await rooms.last.connect('owner')
    serveTabs(() => rooms.last, { status: 422, reason: 'too_many_tabs' })
    fireEvent.click(within(rail() as HTMLElement).getByRole('button', { name: 'タブを足す' }))
    await settle(40)
    expect(screen.getByText('タブは 50 個までです。足す前に、要らないタブを消してください。')).toBeTruthy()
    expect(listTabs(rooms.last.doc)).toHaveLength(1)
  })

  test('足す名前は、今ある名前と重ならない', () => {
    const tabs = [
      { id: 'a', title: '' },
      { id: 'b', title: 'タブ 3' },
    ]
    expect(nextTabTitle(tabs)).toBe('タブ 4')
  })
})
