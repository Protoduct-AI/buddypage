import { afterEach, expect, test } from 'bun:test'
import { memoOwner, resetMemo } from './memo'
import { loadMyName, resetMyNameForTest } from './my-name'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  resetMemo()
  resetMyNameForTest()
})

test('人が替わったら、前の人の名前を捨てて読み直す', async () => {
  let who = { id: 'a', name: '前の人', nameEditable: true }
  globalThis.fetch = (async () => Response.json({ user: who })) as unknown as typeof fetch
  memoOwner('a')
  expect((await loadMyName()).name).toBe('前の人')
  who = { id: 'b', name: '次の人', nameEditable: true }
  memoOwner('b')
  expect(await loadMyName()).toEqual({ loaded: true, userId: 'b', name: '次の人', editable: true })
})
