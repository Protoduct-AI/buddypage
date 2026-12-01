// コメントの一覧の置き場を、使う画面が全部いなくなったら捨てる（波2の小さな直し。T2a-8 のレビューの気づき2）。
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { commentStore, setStoreReleaseMsForTests, storeCountForTests } from './store'

const RELEASE = 20
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeFetch() {
  return (async () => Response.json({ threads: [] })) as unknown as typeof fetch
}

beforeEach(() => setStoreReleaseMsForTests(RELEASE))
afterEach(() => setStoreReleaseMsForTests())

test('a store nobody uses any more is dropped after a while; opening again makes a new one', async () => {
  const fetcher = fakeFetch()
  const store = commentStore('d1', 'u1', fetcher)
  const off = store.subscribe(() => {})
  const offPanel = store.onPanelRequest(() => {})
  await wait(RELEASE * 3)
  // 使っている間は残る（同じものが返る）。
  expect(commentStore('d1', 'u1', fetcher) === store).toBe(true)
  off()
  await wait(RELEASE * 3)
  // 欄を開く頼みの聞き手がまだいる（外枠）: 残る。
  expect(storeCountForTests(fetcher)).toBe(1)
  offPanel()
  await wait(RELEASE * 3)
  expect(storeCountForTests(fetcher)).toBe(0)
  expect(commentStore('d1', 'u1', fetcher) === store).toBe(false)
})

test('many documents opened and closed leave no stores behind', async () => {
  const fetcher = fakeFetch()
  for (let i = 0; i < 50; i++) {
    const store = commentStore(`d${i}`, 'u1', fetcher)
    const off = store.subscribe(() => {})
    const offReveal = store.onReveal(() => {})
    off()
    offReveal()
  }
  expect(storeCountForTests(fetcher)).toBe(50)
  await wait(RELEASE * 3)
  expect(storeCountForTests(fetcher)).toBe(0)
})

test('using it again before the delay keeps the same store; a store only made (never used) is dropped too', async () => {
  const fetcher = fakeFetch()
  const store = commentStore('d1', 'u1', fetcher)
  const off = store.subscribe(() => {})
  off()
  await wait(RELEASE / 4)
  const again = store.subscribe(() => {})
  await wait(RELEASE * 3)
  expect(commentStore('d1', 'u1', fetcher) === store).toBe(true)
  again()

  commentStore('d2', 'u1', fetcher)
  await wait(RELEASE * 3)
  expect(storeCountForTests(fetcher)).toBe(0)
})
