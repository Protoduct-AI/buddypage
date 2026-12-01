// T2b-17（SPEC v08 2f 章 F14）: 文書の構造の数の知らせ（8 割・いっぱい）。ボードの知らせの部品（board/toolbar/
// capacity-notice.tsx）を `kind="doc"` で使う。文書は軽くできないので、主のボタンは「複製して続ける」。
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { CapacityNotice } from '@/board/toolbar/capacity-notice'
import { setLocale } from '@/i18n'
import { frameServer, withRole } from '@/shell/topbar/testing'
import { bodyField, editors, fakeRooms, renderArtifact, typeText } from './testing'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  editors.current = null
})

const NEAR = 'この文書はもうすぐいっぱいです'
const FULL = 'この文書はいっぱいです'

describe('the document screen', () => {
  test('near (80 %): an editor gets a status notice with what a copy does not carry; it closes and stays closed', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: withRole('editor') }), rooms.factory)
    await rooms.last.connect('editor')
    expect(screen.queryByRole('status', { name: NEAR })).toBeNull()
    await act(async () => {
      rooms.last.options.onCapacity?.({ level: 'near', refused: false })
    })
    const notice = screen.getByRole('status', { name: NEAR })
    expect(notice.textContent).toContain('8 割')
    expect(notice.textContent).toContain('コメント')
    expect(notice.textContent).toContain('版の履歴')
    expect(notice.textContent).toContain('共有の設定')
    // 文書は軽くできない: 「軽くする」は無く、主のボタン（黒地）は「複製して続ける」。
    expect(screen.queryByRole('button', { name: '軽くする' })).toBeNull()
    const copy = screen.getByRole('button', { name: '複製して続ける' })
    expect(copy.getAttribute('data-variant') ?? copy.className).not.toContain('secondary')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByRole('status', { name: NEAR })).toBeNull()
    // 同じ段の知らせがまた来ても、出さない。段が変われば（いっぱい）出す。
    await act(async () => {
      rooms.last.options.onCapacity?.({ level: 'near', refused: false })
    })
    expect(screen.queryByRole('status', { name: NEAR })).toBeNull()
    await act(async () => {
      rooms.last.options.onCapacity?.({ level: 'full', refused: false })
    })
    expect(screen.getByRole('alert', { name: FULL })).toBeTruthy()
  })

  for (const role of ['viewer', 'commenter'] as const) {
    test(`a ${role} gets no notice, near or full`, async () => {
      const rooms = fakeRooms()
      await renderArtifact(frameServer({ artifact: withRole(role) }), rooms.factory)
      await rooms.last.connect(role)
      await act(async () => {
        rooms.last.options.onCapacity?.({ level: 'near', refused: false })
      })
      expect(screen.queryByRole('status', { name: NEAR })).toBeNull()
      await act(async () => {
        rooms.last.options.onCapacity?.({ level: 'full', refused: false })
      })
      expect(screen.queryByRole('alert', { name: FULL })).toBeNull()
    })
  }

  test('full: a refused write shows “full” and keeps the text it could not save (nothing is lost silently)', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer(), rooms.factory)
    const room = rooms.last
    await room.connect('owner')
    await typeText('いっぱいで入らなかった文')
    // 部屋が「いっぱい」で断った（provider は、手元を捨てる前に full・refused を知らせ、送れなかった文字を渡す）。
    await act(async () => {
      room.options.onCapacity?.({ level: 'full', refused: true })
    })
    await room.replaceDocument({ text: 'いっぱいで入らなかった文', reason: 'rejected' })
    expect(screen.getByRole('alert', { name: FULL })).toBeTruthy()
    const kept = screen.getByRole('textbox', { name: '保存できなかった文字' }) as HTMLTextAreaElement
    expect(kept.value).toBe('いっぱいで入らなかった文')
    expect(bodyField()?.textContent).toBe('')
  })
})

describe('the notice part with kind="doc"', () => {
  const duplicate = mock(async (_id: string) => ({ id: 'copy-1', kind: 'doc' as const }))

  function renderNotice(level: 'near' | 'full', role: 'owner' | 'editor' | null = 'owner') {
    render(
      <MemoryRouter initialEntries={['/d/d1']}>
        <Routes>
          <Route
            path="/d/d1"
            element={
              <CapacityNotice
                kind="doc"
                artifactId="d1"
                level={level}
                role={role}
                onDismiss={() => {}}
                duplicateBoard={duplicate}
              />
            }
          />
          <Route path="/d/:id" element={<p>開いた複製</p>} />
        </Routes>
      </MemoryRouter>,
    )
  }

  test('“duplicate and continue” copies the document and opens the copy', async () => {
    duplicate.mockClear()
    renderNotice('full')
    expect(screen.getByRole('alert', { name: FULL }).textContent).toContain('読むことはできます')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '複製して続ける' }))
    })
    expect(duplicate).toHaveBeenCalledWith('d1')
    expect(await screen.findByText('開いた複製')).toBeTruthy()
  })

  test('without a role that may duplicate, only “close” is offered', () => {
    renderNotice('near', null)
    expect(screen.queryByRole('button', { name: '複製して続ける' })).toBeNull()
    expect(screen.getByRole('button', { name: '閉じる' })).toBeTruthy()
  })

  test('English words', () => {
    setLocale('en')
    renderNotice('near')
    const notice = screen.getByRole('status', { name: 'This document is almost full' })
    expect(notice.textContent).toContain('Not copied: comments, version history, sharing settings')
    expect(screen.getByRole('button', { name: 'Duplicate and continue' })).toBeTruthy()
  })
})
