// TY-1 の S4（SPEC_room_writes_v02 6.2）: 部屋の今の中身を読む操作は、API を呼ぶ前に、開いている部屋へ送り切って待つ。
// 部屋の入口（createRoomProvider）の代わりに、待つ関数を登録し、API（fetch）が、待ち終わった後に呼ばれることを見る。
// 待ちそのもの（送り切る・配り返しで確かめる・上限・切れたら待たない）は room-provider-batch.test.ts。
import { afterEach, expect, test } from 'bun:test'
import { commentStore } from '@/comments/store'
import { cleanupImages, removeImage } from '@/doc/images'
import { editTabs } from '@/doc/tabs/api'
import { historyApi } from '@/shell/history/api'
import { listApi } from '@/shell/list/api'
import { shareApi } from '@/shell/share/api'
import { frameApi } from '@/shell/topbar/api'
import { registerRoomSettler, settleRoom } from './room-settle'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const ID = 'doc-s4'

/** 部屋の代わり: 50 ms 待ってから「受け取った」と答える。fetch が呼ばれた時に、待ちが済んでいたかを残す。 */
function watch() {
  let settled = false
  let asked = 0
  const unregister = registerRoomSettler(ID, async () => {
    asked++
    await new Promise((r) => setTimeout(r, 50))
    settled = true
    return true
  })
  const calls: { path: string; afterSettle: boolean }[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push({ path: String(input), afterSettle: settled })
    return Response.json({}, { status: 200 })
  }) as unknown as typeof fetch
  return {
    calls,
    get asked() {
      return asked
    },
    reset() {
      settled = false
      calls.length = 0
    },
    unregister,
  }
}

test('each operation that reads the room content waits for the room before it calls the API', async () => {
  const w = watch()
  const ops: [string, () => Promise<unknown>][] = [
    ['save a version', () => historyApi.save(ID)],
    ['restore a version', () => historyApi.restore(ID, 1)],
    ['make a public link', () => shareApi.add(ID, 0, { type: 'link' })],
    ['duplicate from the top bar', () => frameApi.duplicate(ID)],
    ['duplicate from the list', () => listApi.duplicate({ id: ID } as never)],
    ['tab operations', () => editTabs(ID, [{ op: 'add_tab', title: 'x' }])],
    ['clean up images', () => cleanupImages(ID)],
    ['remove an image', () => removeImage(ID, 'a'.repeat(32))],
  ]
  for (const [name, run] of ops) {
    w.reset()
    await run().catch(() => undefined)
    expect({ name, called: w.calls.length > 0 }).toEqual({ name, called: true })
    expect({ name, afterSettle: w.calls[0]?.afterSettle }).toEqual({ name, afterSettle: true })
  }
  w.unregister()
})

test('comment writes (new, reply, edit, send to agent) wait for the room first', async () => {
  const w = watch()
  const store = commentStore(ID, 'me', globalThis.fetch)
  await store.mutate(store.listPath, 'POST', { body: 'hi' })
  const write = w.calls.find((c) => c.path === store.listPath)
  expect(write?.afterSettle).toBe(true)
  w.unregister()
})

test('a room that is not open is not waited for, and a settler that throws does not stop the operation', async () => {
  const t0 = Date.now()
  await settleRoom('nothing-open')
  expect(Date.now() - t0).toBeLessThan(20)
  const unregister = registerRoomSettler(ID, async () => {
    throw new Error('boom')
  })
  await settleRoom(ID)
  unregister()
})
