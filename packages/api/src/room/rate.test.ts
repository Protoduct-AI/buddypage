// TY-2: 利用者ごとの更新の回数の数え方（すべる窓）。
import { expect, test } from 'bun:test'
import { WRITE_RATE, WriteRate } from './rate'

const W = 10_000

function fill(rate: WriteRate, user: string, n: number, at: number, keep = 300) {
  for (let i = 0; i < n; i++) rate.record(user, at, keep)
}

test('the defaults are 60 (batching screens) and 300 (the rest) per 10 s', () => {
  expect(WRITE_RATE).toEqual({ windowMs: 10_000, batched: 60, single: 300 })
})

test('exactly at the limit is still fine; one more waits until the oldest leaves the window', () => {
  const rate = new WriteRate()
  for (let i = 0; i < 59; i++) rate.record('a', 1_000 + i, 300)
  expect(rate.waitFor('a', 60, W, 1_100)).toBe(0) // 59 in the window: the 60th may go
  rate.record('a', 1_100, 300)
  // 60 in the window: the 61st waits until the first (at 1000) leaves (1000 + 10000 = 11000).
  expect(rate.waitFor('a', 60, W, 1_100)).toBe(9_900)
  expect(rate.waitFor('a', 60, W, 10_999)).toBe(1)
  expect(rate.waitFor('a', 60, W, 11_000)).toBe(0)
})

test('users are counted apart', () => {
  const rate = new WriteRate()
  fill(rate, 'a', 60, 0)
  expect(rate.waitFor('a', 60, W, 0)).toBeGreaterThan(0)
  expect(rate.waitFor('b', 60, W, 0)).toBe(0)
})

test('the same log answers both tiers (the tier is chosen per connection)', () => {
  const rate = new WriteRate()
  fill(rate, 'a', 100, 0)
  expect(rate.waitFor('a', 60, W, 5_000)).toBe(5_000)
  expect(rate.waitFor('a', 300, W, 5_000)).toBe(0)
})

test('the wait for a tier below the count is when enough have left', () => {
  const rate = new WriteRate()
  for (let i = 0; i < 100; i++) rate.record('a', i * 10, 300) // 0, 10, …, 990
  // 100 in the window; 60 allows 59 more after the 41st (index 40, at 400) leaves: 400 + 10000 - 1000.
  expect(rate.waitFor('a', 60, W, 1_000)).toBe(9_400)
})

test('the log keeps only `keep` entries and forgets the window', () => {
  const rate = new WriteRate()
  fill(rate, 'a', 500, 0, 300)
  expect(rate.waitFor('a', 300, W, 0)).toBe(W)
  expect(rate.waitFor('a', 301, W, 0)).toBe(0) // only 300 kept
  expect(rate.waitFor('a', 1, W, W)).toBe(0)
  expect(rate.users).toBe(0) // all left the window: the user is forgotten
})

test('the number of remembered users is bounded (the one whose last write is oldest goes first)', () => {
  const rate = new WriteRate()
  for (let i = 0; i < 2_000; i++) rate.record(`u${i}`, i, 300)
  expect(rate.users).toBe(2_000)
  rate.record('new', 5_000, 300)
  expect(rate.users).toBe(2_000)
  // u0 (last at 0) was forgotten; u1 is still there.
  expect(rate.waitFor('u0', 1, W, 5_000)).toBe(0)
  expect(rate.waitFor('u1', 1, W, 5_000)).toBeGreaterThan(0)
})
