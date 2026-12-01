// スライドの画面のテスト用の道具（テストだけが使う）。本物の外枠と本物のスライドの画面を、道 /l/:id で描く。部屋は
// 文書のテストの偽の部屋（doc/testing.tsx の FakeRoom）。デッキは、部屋から届いた更新として入れる（origin 'remote'）。
import type { DocEditor } from '@app/editor/browser'
import { createDeck, type NewSlide, type SlotName } from '@app/slides'
import { act, render } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { type FakeRoom, settle } from '@/doc/testing'
import type { RoomFactory } from '@/doc/use-room'
import { RoomFactoryContext } from '@/doc/use-room'
import { ArtifactLayout } from '@/shell/topbar'
import type { frameServer } from '@/shell/topbar/testing'
import { Component as SlidesPage, SlotProbeContext } from './index'

/** 画面の欄のエディター（スライドの ID と欄 → エディター）。 */
export const slotEditors = new Map<string, DocEditor>()
export const slotEditor = (slideId: string, slot: SlotName) => slotEditors.get(`${slideId}:${slot}`) ?? null

export async function renderSlides(server: ReturnType<typeof frameServer>, factory: RoomFactory, path = '/l/l1') {
  globalThis.fetch = server.fetcher
  toast.dismiss()
  slotEditors.clear()
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>list page</p> },
      { id: 'artifact', Component: ArtifactLayout, children: [{ path: '/l/:id', Component: SlidesPage }] },
    ],
    { initialEntries: [path] },
  )
  let view: ReturnType<typeof render> | undefined
  await act(async () => {
    view = render(
      <SlotProbeContext.Provider
        value={(slideId, slot, editor) => {
          if (editor) slotEditors.set(`${slideId}:${slot}`, editor)
          else slotEditors.delete(`${slideId}:${slot}`)
        }}
      >
        <RoomFactoryContext.Provider value={factory}>
          <RouterProvider router={router} />
          <Toaster />
        </RoomFactoryContext.Provider>
      </SlotProbeContext.Provider>,
    )
  })
  await act(async () => {})
  await settle()
  return { view: view as ReturnType<typeof render>, router }
}

/** 部屋から、デッキが届く。スライドの ID を並びの順に返す。 */
export async function seedDeck(room: FakeRoom, slides: NewSlide[]): Promise<string[]> {
  let ids: string[] = []
  await act(async () => {
    ids = createDeck(room.doc, slides, { origin: 'remote' })
  })
  await settle(30)
  return ids
}

/** 描き直し（requestAnimationFrame）を待つ。 */
export const frames = () => settle(40)
