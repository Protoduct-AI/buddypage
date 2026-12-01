// T3a-6: 下の浮く道具の帯、エージェントの札と「完了」、空のボードの案内、構造の数の知らせ（DOM の部品。Excalidraw は使わない。
// Excalidraw とつないだ動きは e2e/board-toolbar.spec.ts）。
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { setLocale } from '@/i18n'
import type { Peer } from '@/doc/presence'
import { unnamedButtons } from '@/shell/topbar/testing'
import { AgentStatus, DONE_MS, useAgentActivity } from './agent-status'
import { BoardToolbar } from './board-toolbar'
import { CapacityNotice } from './capacity-notice'
import { EmptyHint } from './empty-hint'
import type { BoardShape, BoardTool } from './tools'

beforeEach(() => setLocale('ja'))
afterEach(() => cleanup())

function renderBar(active: BoardTool | null = 'selection', shape: BoardShape = 'rectangle') {
  const chosen: { tool: BoardTool; byKeyboard: boolean }[] = []
  const shapes: BoardShape[] = []
  let escaped = 0
  const view = render(
    <BoardToolbar
      active={active}
      shape={shape}
      onChoose={(tool, how) => chosen.push({ tool, byKeyboard: how.byKeyboard })}
      onShape={(s) => shapes.push(s)}
      onEscape={() => escaped++}
    />,
  )
  return { view, chosen, shapes, escaped: () => escaped }
}

const bar = () => screen.getByRole('toolbar', { name: 'ボードの道具' })
const buttons = () => Array.from(bar().querySelectorAll('button'))

describe('the bottom toolbar (W2)', () => {
  test('every button is an icon with a name; the tools are in the order of the bar, with no stamp, comment or AI', () => {
    renderBar()
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      '選択',
      '手のひら（ボードを動かす）',
      '文字',
      '枠（セクション）',
      '付箋',
      'ペン',
      '図形（四角）',
      '図形の形を選ぶ',
      '矢印',
    ])
    expect(unnamedButtons(bar())).toEqual([])
    expect(screen.queryByRole('button', { name: /スタンプ|コメント|AI/ })).toBeNull()
    // 帯の使い方の案内が、帯に結びついている。
    const hint = document.getElementById(bar().getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toContain('左右の矢印')
  })

  test('the pressed tool follows the Excalidraw tool; a tool not on the bar presses nothing', () => {
    const { view } = renderBar('frame')
    expect(screen.getByRole('button', { name: '枠（セクション）' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '選択' }).getAttribute('aria-pressed')).toBe('false')
    view.rerender(
      <BoardToolbar active={null} shape="diamond" onChoose={() => {}} onShape={() => {}} onEscape={() => {}} />,
    )
    expect(bar().querySelectorAll('[aria-pressed="true"]')).toHaveLength(0)
    // 図形のボタンの名前は、今の形。
    expect(screen.getByRole('button', { name: '図形（ひし形）' })).toBeTruthy()
  })

  test('only one tool is a Tab stop; the arrows, Home and End move along the bar; Esc goes back to the board', async () => {
    const { escaped } = renderBar()
    const stops = () => buttons().filter((b) => b.tabIndex === 0)
    expect(stops()).toHaveLength(1)
    const first = buttons()[0] as HTMLButtonElement
    first.focus()
    await act(async () => {
      fireEvent.keyDown(first, { key: 'ArrowRight' })
    })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('手のひら（ボードを動かす）')
    expect(stops()).toEqual([document.activeElement as HTMLButtonElement])
    await act(async () => {
      fireEvent.keyDown(document.activeElement as Element, { key: 'End' })
    })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('矢印')
    await act(async () => {
      fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' })
    })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('選択')
    await act(async () => {
      fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowLeft' })
    })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('矢印')
    await act(async () => {
      fireEvent.keyDown(document.activeElement as Element, { key: 'Home' })
    })
    expect(document.activeElement?.getAttribute('aria-label')).toBe('選択')
    await act(async () => {
      fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    })
    expect(escaped()).toBe(1)
  })

  test('choosing a tool says which one, and whether it was the keyboard (a click with no pointer) or a pointer', async () => {
    const { chosen } = renderBar()
    await act(async () => {
      // キーボードの Enter・Space の click は detail 0。
      fireEvent.click(screen.getByRole('button', { name: '付箋' }), { detail: 0 })
      fireEvent.click(screen.getByRole('button', { name: 'ペン' }), { detail: 1 })
      fireEvent.click(screen.getByRole('button', { name: '図形（四角）' }), { detail: 1 })
    })
    expect(chosen).toEqual([
      { tool: 'note', byKeyboard: true },
      { tool: 'freedraw', byKeyboard: false },
      { tool: 'shape', byKeyboard: false },
    ])
  })
})

function Harness({ peers, raised }: { peers: Peer[]; raised: boolean }) {
  const activity = useAgentActivity(peers)
  return <AgentStatus activity={activity} raised={raised} />
}

describe('the agent’s writing mark and 完了 (W18)', () => {
  const agent = (clientId: number, name: string | null): Peer => ({
    clientId,
    userId: 'u1',
    name,
    kind: 'agent',
    cursor: null,
    pointer: { x: 1, y: 2 },
  })
  const person: Peer = { clientId: 9, userId: 'u2', name: 'はるか', kind: 'person', cursor: null, pointer: null }

  test(
    'says who is writing while an agent is there (people do not count), then 完了 for a while, then nothing',
    async () => {
      const view = render(<Harness peers={[person]} raised />)
      const status = () => screen.getByTestId('board-agent-status')
      expect(status().textContent).toBe('')
      view.rerender(<Harness peers={[person, agent(3, '整理係')]} raised />)
      expect(status().textContent).toBe('整理係 が書いています')
      expect(status().getAttribute('role')).toBe('status')
      view.rerender(<Harness peers={[person]} raised />)
      expect(status().textContent).toContain('完了')
      expect(status().textContent).toContain('整理係 の書き込みが終わりました')
      await act(async () => {
        await new Promise((r) => setTimeout(r, DONE_MS + 50))
      })
      expect(status().textContent).toBe('')
    },
    DONE_MS + 3000,
  )

  test('an agent with no name is called エージェント; the mark sits above the bar only when there is a bar', () => {
    const view = render(<Harness peers={[agent(4, null)]} raised={false} />)
    expect(screen.getByTestId('board-agent-status').textContent).toBe('エージェント が書いています')
    expect(view.container.firstElementChild?.className).toContain('bottom-4')
    view.rerender(<Harness peers={[agent(4, null)]} raised />)
    expect(view.container.firstElementChild?.className).toContain('bottom-20')
  })
})

describe('the empty board hint', () => {
  test('a heading and one line; it does not take the pointer', () => {
    render(<EmptyHint />)
    expect(screen.getByRole('heading', { name: 'まっさらなボードです' })).toBeTruthy()
    expect(screen.getByTestId('board-empty-hint').className).toContain('pointer-events-none')
  })
})

describe('the struct capacity notice (R14 (5))', () => {
  const duplicate = mock(async (_id: string) => ({ id: 'copy-1', kind: 'board' as const }))

  function renderNotice(level: 'near' | 'full', role: 'owner' | 'editor' | 'viewer' | null = 'owner') {
    let dismissed = 0
    render(
      <MemoryRouter initialEntries={['/b/b1']}>
        <Routes>
          <Route
            path="/b/b1"
            element={
              <CapacityNotice
                artifactId="b1"
                level={level}
                role={role}
                onDismiss={() => dismissed++}
                duplicateBoard={duplicate}
              />
            }
          />
          <Route path="/b/:id" element={<p>開いた複製</p>} />
        </Routes>
      </MemoryRouter>,
    )
    return { dismissed: () => dismissed }
  }

  test('near: a polite status that can be closed', async () => {
    const { dismissed } = renderNotice('near')
    const notice = screen.getByRole('status', { name: 'このボードはもうすぐいっぱいです' })
    expect(notice.textContent).toContain('8 割')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(dismissed()).toBe(1)
  })

  test('full: an alert whose “duplicate and continue” copies the board and opens the copy', async () => {
    duplicate.mockClear()
    renderNotice('full')
    expect(screen.getByRole('alert', { name: 'このボードはいっぱいです' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '複製して続ける' }))
    })
    expect(duplicate).toHaveBeenCalledWith('b1')
    expect(await screen.findByText('開いた複製')).toBeTruthy()
  })

  test('the duplicate button shows only for roles that may duplicate', () => {
    renderNotice('full', null)
    expect(screen.queryByRole('button', { name: '複製して続ける' })).toBeNull()
    expect(screen.getByRole('button', { name: '閉じる' })).toBeTruthy()
  })

  test('TC-2: people who can edit get “compact”, which asks the room to compact; viewers do not', async () => {
    const realFetch = globalThis.fetch
    const calls: { url: string; method: string }[] = []
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' })
      return Response.json({ ok: true, generation: 1, structsBefore: 900, structsAfter: 12, rev: 3, versionNo: 2 })
    }) as unknown as typeof fetch
    try {
      renderNotice('near', 'editor')
      const button = screen.getByRole('button', { name: '軽くする' })
      // 主の操作（黒地に白文字）は「軽くする」。複製は2つ目の操作。
      expect(button.getAttribute('data-variant') ?? button.className).not.toContain('secondary')
      await act(async () => {
        fireEvent.click(button)
      })
      expect(calls).toEqual([{ url: '/api/artifacts/b1/compact', method: 'POST' }])
      cleanup()
      renderNotice('near', 'viewer')
      expect(screen.queryByRole('button', { name: '軽くする' })).toBeNull()
    } finally {
      globalThis.fetch = realFetch
    }
  })
})
