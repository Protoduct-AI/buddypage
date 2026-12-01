// TS-6: シートの CSV の書き出しと取り込み（画面）。計算はこのプロセスの作り物の Worker（中身は本物の CalcCore と IronCalc）。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { addSheet, readA1Book, readBookView, setInput } from '@app/sheet'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { type FakeRoom, fakeRooms, settle as settleDoc } from '@/doc/testing'
import { RoomFactoryContext } from '@/doc/use-room'
import { setLocale } from '@/i18n'
import { ArtifactLayout } from '@/shell/topbar'
import { frameServer, info, press, withRole } from '@/shell/topbar/testing'
import { CalcClient } from './calc/client'
import { CalcWorkerContext } from './calc/worker-context'
import { buildSheetCsv, importCsvFile } from './csv'
import { Component as SheetPage } from './index'
import { SheetMirror } from './mirror'
import { FakeWorker, settle, sheetDoc } from './testing'

beforeEach(() => setLocale('ja'))
const realClick = HTMLAnchorElement.prototype.click
afterEach(() => {
  HTMLAnchorElement.prototype.click = realClick
  cleanup()
})

const enc = (s: string) => new TextEncoder().encode(s)
const fileOf = (bytes: Uint8Array | string, name = 'data.csv') =>
  new File([typeof bytes === 'string' ? enc(bytes) : bytes], name, { type: 'text/csv' })

function client(doc: ReturnType<typeof sheetDoc>['doc']) {
  const mirror = new SheetMirror(doc)
  const calc = new CalcClient({ mirror, createWorker: () => new FakeWorker() })
  return { mirror, calc }
}

describe('書き出し（計算の Worker が CSV を作る）', () => {
  test('計算した値・画面と同じ見え方・守り（V9）', async () => {
    const { doc } = sheetDoc(20, 6, {
      A1: '2',
      B1: '=A1*10',
      C1: "'=1+1",
      D1: '¥1,000',
      E1: "'-5",
      A2: "'@SUM(A1)",
      B2: '2026/11/26',
      C2: "'＝1",
    })
    const { mirror, calc } = client(doc)
    await settle(20)
    const r = await buildSheetCsv(mirror, calc, 0)
    expect(r).toEqual({
      text: "﻿2,20,'=1+1,\"¥1,000\",'-5\r\n'@SUM(A1),2026/11/26,'＝1,,\r\n",
      calculated: true,
    })
    calc.destroy()
    mirror.destroy()
  })

  test('計算できないとき（Worker が無い）は、入力のまま（式は守りの付いた文字）', async () => {
    const { doc } = sheetDoc(20, 6, { A1: '2', B1: '=A1*10' })
    const { mirror, calc } = client(doc)
    await settle(20)
    calc.destroy()
    const r = await buildSheetCsv(mirror, calc, 0)
    expect(r).toEqual({ text: "﻿2,'=A1*10\r\n", calculated: false })
    mirror.destroy()
  })
})

describe('取り込み（importCsvFile）', () => {
  test('UTF-8（BOM つき）を新しいシートに。`=` は文字。取り消すと消え、やり直すと戻る', async () => {
    const { doc } = sheetDoc(20, 6)
    const r = await importCsvFile(
      doc,
      fileOf(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('名前,式\nA,=1+1\n')]), '売上.csv'),
      {
        formulas: false,
        origin: 'me',
      },
    )
    expect(r).toMatchObject({ ok: true, name: '売上', cells: 4, formulas: 0, formulaTexts: 1 })
    if (!r.ok) return
    const s = readA1Book(doc).sheets[1]!
    expect(s.cells.map((c) => c.input)).toEqual(["'名前", "'式", "'A", "'=1+1"])
    expect(r.entry.undo()).toBe(true)
    expect(readBookView(doc).sheets.map((x) => x.name)).toEqual(['Sheet1'])
    expect(r.entry.redo()).toBe(true)
    expect(readBookView(doc).sheets.map((x) => x.name)).toEqual(['Sheet1', '売上'])
  })

  test('取り込んだ後にほかの人がそのシートに書いたら、取り消してもシートを消さない', async () => {
    const { doc } = sheetDoc(20, 6)
    const r = await importCsvFile(doc, fileOf('a,b\n1,2\n'), { formulas: false, origin: 'me' })
    if (!r.ok) throw new Error()
    const id = r.sheetId
    doc.transact(() => setInput(doc, id, 4, 4, 'ほかの人'), 'remote')
    expect(r.entry.undo()).toBe(false)
    expect(readBookView(doc).sheets.map((x) => x.name)).toEqual(['Sheet1', 'data'])
    expect(readA1Book(doc).sheets[1]!.cells.length).toBe(5)
  })

  test('Shift_JIS・閉じていない「"」・断る式は、何も書かずに理由を返す', async () => {
    const { doc } = sheetDoc(20, 6)
    const before = readA1Book(doc)
    expect(
      await importCsvFile(doc, fileOf(new Uint8Array([0x96, 0xbc, 0x91, 0x4f])), { formulas: false, origin: 'me' }),
    ).toEqual({
      ok: false,
      problem: { code: 'encoding' },
    })
    expect(await importCsvFile(doc, fileOf('a,"b\n'), { formulas: false, origin: 'me' })).toMatchObject({
      ok: false,
      problem: { code: 'unclosed_quote' },
    })
    expect(await importCsvFile(doc, fileOf('1,=[x.xlsx]Sheet1!A1\n'), { formulas: true, origin: 'me' })).toMatchObject({
      ok: false,
      problem: { code: 'formula', row: 1, col: 2 },
    })
    expect(readA1Book(doc)).toEqual(before)
  })
})

// ---------------------------------------------------------------- 画面（上の帯の「…」と窓）

async function open(role: 'owner' | 'viewer') {
  const rooms = fakeRooms()
  const artifact =
    role === 'owner'
      ? info({ id: 't1', kind: 'sheet', title: '在庫' })
      : withRole('viewer', { id: 't1', kind: 'sheet', title: '在庫' })
  globalThis.fetch = frameServer({ artifact }).fetcher
  toast.dismiss()
  const router = createMemoryRouter(
    [{ id: 'artifact', Component: ArtifactLayout, children: [{ path: '/t/:id', Component: SheetPage }] }],
    { initialEntries: ['/t/t1'] },
  )
  await act(async () => {
    render(
      <CalcWorkerContext.Provider value={() => new FakeWorker()}>
        <RoomFactoryContext.Provider value={rooms.factory}>
          <RouterProvider router={router} />
          <Toaster />
        </RoomFactoryContext.Provider>
      </CalcWorkerContext.Provider>,
    )
  })
  await settleDoc()
  const room = rooms.last as FakeRoom
  await act(async () => {
    room.doc.transact(() => {
      const id = addSheet(room.doc, 'Sheet1', 20, 6)
      setInput(room.doc, id, 0, 0, '2')
      setInput(room.doc, id, 0, 1, '=A1*10')
      setInput(room.doc, id, 0, 2, '\'=HYPERLINK("http://x")')
    }, 'remote')
  })
  await room.connect(role, role === 'owner')
  await settleDoc(80)
  return { room }
}

async function openMore() {
  await press(() => fireEvent.keyDown(screen.getByRole('button', { name: 'そのほかの操作' }), { key: 'Enter' }))
  return screen.findByRole('menu')
}

describe('上の帯の「…」と取り込みの窓', () => {
  test('閲覧の人: 書き出しだけ出る。押すと、計算した値の CSV を保存する', async () => {
    const saved: { name: string; href: string }[] = []
    const blobs: Blob[] = []
    const realCreate = URL.createObjectURL
    URL.createObjectURL = (b: Blob | MediaSource) => {
      blobs.push(b as Blob)
      return realCreate.call(URL, b)
    }
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, href: this.href })
    }
    try {
      await open('viewer')
      await openMore()
      expect(screen.queryByRole('menuitem', { name: 'CSV を取り込む…' })).toBeNull()
      const item = await screen.findByRole('menuitem', { name: 'CSV で書き出す（このシート）' })
      await act(async () => {
        fireEvent.click(item)
      })
      await waitFor(() => expect(saved.length).toBe(1), { timeout: 5000 })
      expect(saved[0]!.name).toBe('在庫 - Sheet1.csv')
      expect(await blobs[0]!.text()).toBe(
        '﻿2,20,\'=HYPERLINK("http://x")\r\n'.replace(`'=HYPERLINK("http://x")`, `"'=HYPERLINK(""http://x"")"`),
      )
      expect(await screen.findByText('書き出しました: 在庫 - Sheet1.csv')).toBeTruthy()
    } finally {
      URL.createObjectURL = realCreate
    }
  })

  test('編集の人: 取り込みの窓。既定は文字。Shift_JIS は断り、UTF-8 は新しいシートに入って移る', async () => {
    const { room } = await open('owner')
    await openMore()
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV を取り込む…' }))
    })
    const dialog = await screen.findByTestId('sheet-csv-dialog')
    expect(dialog.textContent).toContain('Shift_JIS の CSV は、まだ読めません')
    const check = screen.getByTestId('sheet-csv-formulas') as HTMLInputElement
    expect(check.checked).toBe(false)
    const input = screen.getByTestId('sheet-csv-file') as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [fileOf(new Uint8Array([0x96, 0xbc, 0x91, 0x4f]))] } })
    })
    expect((await screen.findByTestId('sheet-csv-problem')).textContent).toContain('UTF-8 として読めませんでした')
    expect(readBookView(room.doc).sheets.length).toBe(1)
    // Esc で閉じると、何も足さずに「…」のボタンへ焦点が戻る。
    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('sheet-csv-dialog'), { key: 'Escape' })
    })
    await settleDoc(10)
    expect(screen.queryByTestId('sheet-csv-dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'そのほかの操作' }))
    await openMore()
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV を取り込む…' }))
    })
    await screen.findByTestId('sheet-csv-dialog')
    await act(async () => {
      fireEvent.change(screen.getByTestId('sheet-csv-file'), {
        target: { files: [fileOf('品名,数\nりんご,=1+1\n', 'くだもの.csv')] },
      })
    })
    await settleDoc(40)
    expect(screen.queryByTestId('sheet-csv-dialog')).toBeNull()
    expect(readBookView(room.doc).sheets.map((s) => s.name)).toEqual(['Sheet1', 'くだもの'])
    expect(screen.getByRole('grid', { name: 'シート くだもの' })).toBeTruthy()
    expect(await screen.findByText('「くだもの」シートに 4 セルを取り込みました')).toBeTruthy()
    expect(readA1Book(room.doc).sheets[1]!.cells.find((c) => c.row === 1 && c.col === 1)?.input).toBe("'=1+1")
  })
})
