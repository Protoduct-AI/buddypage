// TS-4: シートの画面（index.tsx）。偽の部屋（doc/testing.tsx）と本物の外枠で描き、計算はこのプロセスの作り物の Worker
// （testing.ts。中身は本物の CalcCore と IronCalc）。2人の同時の入力・本物の CSP・日本語入力の本物の動きは、
// ブラウザーのテスト（e2e/sheet-edit.spec.ts）で見る。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { addSheet, readA1Book, setInput, SHEET_RULES_TARGET } from '@app/sheet'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { type FakeRoom, fakeRooms, settle } from '@/doc/testing'
import { RoomFactoryContext } from '@/doc/use-room'
import { setLocale } from '@/i18n'
import { ArtifactLayout } from '@/shell/topbar'
import { frameServer, info, withRole } from '@/shell/topbar/testing'
import { CalcWorkerContext } from './calc/worker-context'
import { Component as SheetPage } from './index'
import { FakeWorker } from './testing'

beforeEach(() => setLocale('ja'))
afterEach(() => cleanup())

const workers: FakeWorker[] = []

async function open(role: 'owner' | 'viewer' = 'owner', inputs: Record<string, string> = { A1: '2', B1: '=A1*10' }) {
  const rooms = fakeRooms()
  const artifact =
    role === 'owner'
      ? info({ id: 't1', kind: 'sheet', title: '' })
      : withRole('viewer', { id: 't1', kind: 'sheet', title: '' })
  globalThis.fetch = frameServer({ artifact }).fetcher
  toast.dismiss()
  workers.length = 0
  const router = createMemoryRouter(
    [{ id: 'artifact', Component: ArtifactLayout, children: [{ path: '/t/:id', Component: SheetPage }] }],
    { initialEntries: ['/t/t1'] },
  )
  await act(async () => {
    render(
      <CalcWorkerContext.Provider
        value={() => {
          const w = new FakeWorker()
          workers.push(w)
          return w
        }}
      >
        <RoomFactoryContext.Provider value={rooms.factory}>
          <RouterProvider router={router} />
          <Toaster />
        </RoomFactoryContext.Provider>
      </CalcWorkerContext.Provider>,
    )
  })
  await settle()
  const room = rooms.last as FakeRoom
  let sheetId = ''
  await act(async () => {
    room.doc.transact(() => {
      sheetId = addSheet(room.doc, 'Sheet1', 20, 6)
      for (const [a1, text] of Object.entries(inputs)) {
        const col = a1.charCodeAt(0) - 65
        setInput(room.doc, sheetId, Number(a1.slice(1)) - 1, col, text)
      }
    }, 'remote')
  })
  await room.connect(role, role === 'owner')
  await settle(80)
  return { room, sheetId }
}

const cellEl = (a1: string) => document.querySelector<HTMLElement>(`[data-cell="${a1}"]`)
const ta = () => screen.getByTestId('sheet-input') as HTMLTextAreaElement

/** 打った字（textarea に入って、input が起きる。本物のブラウザーと同じ順）。 */
function typeInto(text: string) {
  const el = ta()
  el.value += text
  fireEvent.input(el)
}

describe('sheet screen', () => {
  test('it names the room rules with the IronCalc version and shows calculated values', async () => {
    const { room } = await open()
    expect(room.options.rulesVersion).toBe(SHEET_RULES_TARGET)
    expect(cellEl('B1')?.textContent).toBe('20')
    expect(screen.getByRole('grid', { name: 'シート Sheet1' }).getAttribute('aria-rowcount')).toBe('20')
    expect(screen.getByRole('toolbar', { name: 'シートの道具' })).toBeTruthy()
  })

  test('the first typed character starts editing and is kept; Enter writes and moves down', async () => {
    const { room } = await open()
    fireEvent.mouseDown(cellEl('C2')!)
    typeInto('h')
    await settle()
    expect(ta().className).toContain('sheet-input-editing')
    expect(ta().value).toBe('h')
    typeInto('i')
    fireEvent.keyDown(ta(), { key: 'Enter' })
    await settle(40)
    expect(readA1Book(room.doc).sheets[0].cells.find((c) => c.row === 1 && c.col === 2)?.input).toBe("'hi")
    expect(ta().getAttribute('aria-label')).toBe('セル C3')
  })

  test('keys during an IME composition do nothing to the grid (Enter does not commit)', async () => {
    const { room } = await open()
    fireEvent.mouseDown(cellEl('C1')!)
    fireEvent.compositionStart(ta())
    await settle()
    ta().value = 'にほん'
    fireEvent.input(ta())
    fireEvent.keyDown(ta(), { key: 'Enter', keyCode: 229, isComposing: true })
    await settle(20)
    expect(readA1Book(room.doc).sheets[0].cells.some((c) => c.col === 2)).toBe(false)
    expect(ta().value).toBe('にほん')
    fireEvent.compositionEnd(ta())
    fireEvent.keyDown(ta(), { key: 'Enter' })
    await settle(40)
    expect(readA1Book(room.doc).sheets[0].cells.find((c) => c.col === 2)?.input).toBe("'にほん")
  })

  test('a bad formula is not written: the reason shows and editing continues', async () => {
    const { room } = await open()
    fireEvent.mouseDown(cellEl('A3')!)
    typeInto('=RAND()')
    fireEvent.keyDown(ta(), { key: 'Enter' })
    await settle()
    expect(screen.getByTestId('sheet-error').textContent).toContain('この関数は使えません')
    expect(ta().value).toBe('=RAND()')
    expect(readA1Book(room.doc).sheets[0].cells.some((c) => c.row === 2)).toBe(false)
  })

  test('the formula bar shows the formula in A1 form; Delete clears; undo brings it back', async () => {
    const { room } = await open()
    fireEvent.mouseDown(cellEl('B1')!)
    await settle()
    expect((screen.getByTestId('sheet-formula') as HTMLInputElement).value).toBe('=A1*10')
    fireEvent.keyDown(ta(), { key: 'Delete' })
    await settle(40)
    expect(readA1Book(room.doc).sheets[0].cells.some((c) => c.col === 1)).toBe(false)
    fireEvent.keyDown(ta(), { key: 'z', ctrlKey: true })
    await settle(40)
    expect(readA1Book(room.doc).sheets[0].cells.find((c) => c.col === 1)?.input).toBe('=A1*10')
    expect(cellEl('B1')?.textContent).toBe('20')
  })

  test('read-only people see no toolbar and cannot type', async () => {
    const { room } = await open('viewer')
    expect(screen.queryByTestId('sheet-toolbar')).toBeNull()
    expect(screen.getByTestId('sheet-read-only')).toBeTruthy()
    fireEvent.mouseDown(cellEl('A1')!)
    typeInto('9')
    fireEvent.keyDown(ta(), { key: 'Enter' })
    fireEvent.keyDown(ta(), { key: 'Delete' })
    await settle(40)
    expect(ta().readOnly).toBe(true)
    expect(readA1Book(room.doc).sheets[0].cells.find((c) => c.row === 0 && c.col === 0)?.input).toBe('2')
  })

  test('peers show on the cell they selected, with their name (ids, not positions)', async () => {
    const { room, sheetId } = await open()
    const { readBookView } = await import('@app/sheet')
    const sv = readBookView(room.doc).byId.get(sheetId)!
    await room.peer(7, {
      user: { id: 'u-haruka', name: 'はるか' },
      sheetCell: { s: sheetId, r: sv.rows.live[2], c: sv.cols.live[1] },
    })
    await settle(40)
    const peer = screen.getByTestId('sheet-peer')
    expect(peer.getAttribute('data-peer-cell')).toBe('B3')
    expect(peer.textContent).toBe('はるか')
  })
})

// TX-1b（守りの一覧 C8・N7）: シートの HYPERLINK は、押してもすぐには開かない。行き先を見せる確かめの窓が出て、
// 「開く」を押したときだけ、新しいタブ（noopener・noreferrer）で開く。編集の画面と、読むだけの人の両方で見る。
describe('links in a sheet open only after the confirmation (C8)', () => {
  const LINK = { A1: '2', C1: '=HYPERLINK("https://example.com/x","行き先")' }
  let opened: unknown[][] = []
  const realOpen = window.open
  beforeEach(() => {
    opened = []
    window.open = ((...args: unknown[]) => {
      opened.push(args)
      return null
    }) as typeof window.open
  })
  afterEach(() => {
    window.open = realOpen
  })

  for (const role of ['owner', 'viewer'] as const) {
    test(`N7 (${role}): pressing the link shows where it goes and opens nothing; only "open" opens it, with noopener and noreferrer`, async () => {
      await open(role, LINK)
      const link = () => cellEl('C1')?.querySelector<HTMLElement>('.sheet-link') ?? null
      expect(link()).toBeTruthy()
      await act(async () => {
        fireEvent.mouseDown(link()!, { button: 0 })
      })
      const dialog = screen.getByRole('alertdialog')
      expect(screen.getByTestId('slides-leave-host').textContent).toBe('example.com')
      expect(screen.getByTestId('slides-leave-url').textContent).toBe('https://example.com/x')
      expect(opened).toEqual([])
      // やめる: 何も開かない。
      const [cancel] = Array.from(dialog.querySelectorAll('button'))
      await act(async () => {
        fireEvent.click(cancel!)
      })
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(opened).toEqual([])
      // キー（Alt+Enter）でも、まず窓が出る。「開く」で初めて開く。
      await act(async () => {
        fireEvent.mouseDown(cellEl('C1')!)
      })
      await act(async () => {
        fireEvent.keyDown(ta(), { key: 'Enter', altKey: true })
      })
      expect(screen.getByRole('alertdialog')).toBeTruthy()
      expect(opened).toEqual([])
      const again = Array.from(screen.getByRole('alertdialog').querySelectorAll('button'))[1]
      expect(again).toBeTruthy()
      await act(async () => {
        fireEvent.click(again!)
      })
      expect(opened).toEqual([['https://example.com/x', '_blank', 'noopener,noreferrer']])
    })
  }
})
