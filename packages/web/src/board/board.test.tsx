// T3a-5: ボードの画面（index.tsx）。描く部品（canvas.tsx。Excalidraw）は、この DOM（happy-dom）では動かないので、
// 受け取った値を見せるだけの部品に替える。Excalidraw とつなぎの本物の動きは、binding.test.ts とブラウザーのテスト
// （e2e/board-draw・board-sync）。ここで見るのは: 名乗る決まりの版、読み込み中と止まった理由、描く部品に渡す値
// （描いてよいか・部屋とそろったか・文書）、部屋に断られて捨てた変更の知らせ。
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { BOARD_RULES_TARGET } from '@app/shared'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import type * as Y from 'yjs'
import { setLocale } from '@/i18n'
import { fakeRooms, renderArtifact } from '@/doc/testing'
import { ME, frameServer, info, unnamedButtons, withRole } from '@/shell/topbar/testing'
import type { BoardCanvasProps } from './canvas'

const seen: { props: BoardCanvasProps | null } = { props: null }
mock.module('./canvas', () => ({
  default: (props: BoardCanvasProps) => {
    seen.props = props
    return (
      <div
        data-testid="canvas"
        data-can-edit={String(props.canEdit)}
        data-synced={String(props.synced)}
        data-has-doc={String(props.doc !== null)}
      />
    )
  },
}))

beforeEach(() => {
  setLocale('ja')
  seen.props = null
})
afterEach(() => cleanup())

const board = (fields: Parameters<typeof info>[0] = {}) => info({ id: 'b1', kind: 'board', title: '', ...fields })
const canvas = () => screen.findByTestId('canvas')

describe('board screen', () => {
  test('names the board rules version to the room, shows 読み込み中 until connected, then the drawing parts', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: board() }), rooms.factory, '/b/b1')
    expect(rooms.last.artifactId).toBe('b1')
    expect(rooms.last.options.rulesVersion).toBe(BOARD_RULES_TARGET)
    expect(screen.getByRole('heading', { level: 1, name: '無題のボード' })).toBeTruthy()
    expect(screen.getByText('読み込み中…')).toBeTruthy()
    expect(screen.queryByTestId('canvas')).toBeNull()
    await rooms.last.connect('owner', true, BOARD_RULES_TARGET)
    const c = await canvas()
    expect(c.dataset).toMatchObject({ canEdit: 'true', synced: 'true', hasDoc: 'true' })
    expect(seen.props?.doc).toBe(rooms.last.doc as unknown as Y.Doc)
    expect(unnamedButtons()).toEqual([])
  })

  test('a viewer gets the drawing parts read only', async () => {
    const rooms = fakeRooms()
    await renderArtifact(
      frameServer({ artifact: withRole('viewer', { id: 'b1', kind: 'board' }) }),
      rooms.factory,
      '/b/b1',
    )
    await rooms.last.connect('viewer')
    expect((await canvas()).dataset.canEdit).toBe('false')
    expect(screen.getByText('読むだけ')).toBeTruthy()
  })

  test('while reconnecting, the parts stay on screen but are told the room is not in step', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: board() }), rooms.factory, '/b/b1')
    await rooms.last.connect('owner', true, BOARD_RULES_TARGET)
    await canvas()
    await rooms.last.setState({ status: 'retrying', canEdit: false })
    expect((await canvas()).dataset.synced).toBe('false')
  })

  test('room states show on the board (signed-out asks to sign in again)', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: board() }), rooms.factory, '/b/b1')
    await rooms.last.setState({ status: 'signed-out', canEdit: false })
    expect(screen.getByRole('alert').textContent).toContain('ログインし直してください')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'つなぎ直す' }))
    })
    expect(rooms.last.reconnects).toBe(1)
  })

  test('R4 a: when the room refused and the screen dropped its own changes, it says how many and keeps their words; a new document goes to the parts', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: board() }), rooms.factory, '/b/b1')
    await rooms.last.connect('owner', true, BOARD_RULES_TARGET)
    await canvas()
    const first = seen.props?.doc
    await rooms.last.replaceDocument({ text: '付箋の文字', reason: 'rejected', items: 3 })
    const alert = screen.getByRole('alert', { name: '保存できなかった変更があります' })
    expect(alert.textContent).toContain('3 個の変更')
    expect((screen.getByRole('textbox', { name: '保存できなかった文字' }) as HTMLTextAreaElement).value).toBe(
      '付箋の文字',
    )
    expect(seen.props?.doc).not.toBe(first)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByRole('alert', { name: '保存できなかった変更があります' })).toBeNull()
  })

  test('T3a-6: the room’s 80 % signal shows “almost full” to an editor; closing it keeps it closed until the level changes; a full refusal shows “duplicate and continue”', async () => {
    const rooms = fakeRooms()
    await renderArtifact(frameServer({ artifact: board() }), rooms.factory, '/b/b1')
    await rooms.last.connect('owner', true, BOARD_RULES_TARGET)
    await canvas()
    const signal = async (level: 'ok' | 'near' | 'full', refused = false) =>
      act(async () => {
        rooms.last.options.onCapacity?.({ level, refused })
      })
    expect(screen.queryByRole('status', { name: 'このボードはもうすぐいっぱいです' })).toBeNull()
    await signal('near')
    expect(screen.getByRole('status', { name: 'このボードはもうすぐいっぱいです' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '複製して続ける' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByRole('status', { name: 'このボードはもうすぐいっぱいです' })).toBeNull()
    await signal('near')
    expect(screen.queryByRole('status', { name: 'このボードはもうすぐいっぱいです' })).toBeNull()
    // 書き込みが「いっぱい」で断られた（段の知らせが near のままでも）。断られて捨てた変更の知らせと並ぶ。
    await signal('full', true)
    await rooms.last.replaceDocument({ text: '', reason: 'rejected', items: 1 })
    expect(screen.getByRole('alert', { name: 'このボードはいっぱいです' })).toBeTruthy()
    expect(screen.getByRole('alert', { name: '保存できなかった変更があります' })).toBeTruthy()
    // 部屋がつなぎ直しで near と言っても、「いっぱい」の案内は残る（断られたことは消えない）。
    await signal('near')
    expect(screen.getByRole('alert', { name: 'このボードはいっぱいです' })).toBeTruthy()
    expect(unnamedButtons()).toEqual([])
  })

  test('T3a-6: a viewer gets no capacity notice', async () => {
    const rooms = fakeRooms()
    await renderArtifact(
      frameServer({ artifact: withRole('viewer', { id: 'b1', kind: 'board' }) }),
      rooms.factory,
      '/b/b1',
    )
    await rooms.last.connect('viewer')
    await canvas()
    await act(async () => {
      rooms.last.options.onCapacity?.({ level: 'full', refused: false })
    })
    expect(screen.queryByRole('alert', { name: 'このボードはいっぱいです' })).toBeNull()
  })

  test('leaving the screen closes the room', async () => {
    const rooms = fakeRooms()
    const { view } = await renderArtifact(frameServer({ artifact: board() }), rooms.factory, '/b/b1')
    await rooms.last.connect('owner', true, BOARD_RULES_TARGET)
    await canvas()
    view.unmount()
    expect(rooms.last.destroyed).toBe(true)
  })

  test('T3b-1: people who can comment get the board comments (an editor and a commenter can write); a viewer gets none', async () => {
    const cases = [
      ['owner', { artifactId: 'b1', viewerId: ME.id, canWrite: true }],
      ['commenter', { artifactId: 'b1', viewerId: ME.id, canWrite: true }],
      ['viewer', null],
    ] as const
    for (const [role, expected] of cases) {
      const rooms = fakeRooms()
      await renderArtifact(
        frameServer({ artifact: withRole(role, { id: 'b1', kind: 'board' }) }),
        rooms.factory,
        '/b/b1',
      )
      await rooms.last.connect(role, role === 'owner', BOARD_RULES_TARGET)
      await canvas()
      expect([role, seen.props?.comments ?? null]).toEqual([role, expected])
      cleanup()
    }
  })
})
