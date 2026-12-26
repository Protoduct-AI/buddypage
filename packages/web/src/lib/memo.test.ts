import { beforeEach, describe, expect, test } from 'bun:test'
import { MEMO_MAX_AGE_MS, memoClear, memoGuard, memoOwner, memoRead, memoTicket, memoWrite, resetMemo } from './memo'

beforeEach(memoClear)
const answer = (status: number) => async () => new Response(null, { status })

describe('一度読んだ答えの控え', () => {
  test('入れたものを読める。5分より古いものは使わない', () => {
    memoWrite('a', 1, memoTicket(), 0)
    expect(memoRead<number>('a', MEMO_MAX_AGE_MS)).toBe(1)
    expect(memoRead<number>('a', MEMO_MAX_AGE_MS + 1)).toBeNull()
  })

  test('読むだけの呼び出しでは残り、書き換えでは全部捨てる', async () => {
    memoWrite('a', 1, memoTicket())
    await memoGuard('/api/artifacts/x', undefined, answer(200))
    expect(memoRead<number>('a')).toBe(1)
    // お知らせの設定（メールの言語など）は、一覧に関わらないので残す。
    await memoGuard('/api/notifications/mail', 'PUT', answer(200))
    expect(memoRead<number>('a')).toBe(1)
    await memoGuard('/api/artifacts/x', 'DELETE', answer(200))
    expect(memoRead<number>('a')).toBeNull()
  })

  test('書き換えの前・途中に出した読み込みの答えは、後から届いても入れない', async () => {
    const before = memoTicket()
    let during = 0
    await memoGuard('/api/artifacts/x', 'PATCH', async () => {
      during = memoTicket()
      return new Response(null, { status: 200 })
    })
    memoWrite('a', 'old', before)
    memoWrite('b', 'old', during)
    expect(memoRead('a')).toBeNull()
    expect(memoRead('b')).toBeNull()
  })

  test('書き換えが通信で失敗しても捨てる。ログインが切れた（401）ときも捨てる', async () => {
    memoWrite('a', 1, memoTicket())
    await memoGuard('/api/artifacts/x', 'POST', async () => {
      throw new Error('offline')
    }).catch(() => {})
    expect(memoRead('a')).toBeNull()
    memoWrite('a', 1, memoTicket())
    await memoGuard('/api/artifacts/x', 'GET', answer(401))
    expect(memoRead('a')).toBeNull()
  })

  test('数が増えすぎたら、古いものから捨てる', () => {
    for (let i = 0; i < 45; i++) memoWrite(`k${i}`, i, memoTicket())
    expect(memoRead('k0')).toBeNull()
    expect(memoRead<number>('k44')).toBe(44)
  })
})

describe('控えの持ち主', () => {
  test('控えを捨てた後でも、人が替わったことに気づいて捨てる', () => {
    resetMemo()
    memoOwner('a')
    memoClear() // 書き換えなどで捨てた。持ち主は忘れない。
    const stale = memoTicket()
    memoWrite('list', '前の人のもの', stale)
    memoOwner('a')
    expect(memoRead<string>('list')).toBe('前の人のもの')
    memoOwner('b')
    expect(memoRead('list')).toBeNull()
    // 前の人のうちに出した読み込みの答えは、後から届いても入れない。
    memoWrite('list', '前の人のもの', stale)
    expect(memoRead('list')).toBeNull()
  })
})
