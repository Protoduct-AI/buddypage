import { afterEach, describe, expect, test } from 'bun:test'
import { setLocale } from '@/i18n'
import { ApiError } from './api'
import { failureReason, listApi } from '@/shell/list/api'
import { limitText, limitTextOf } from './limit-text'

describe('limit-text (TC-4): the screen says which limit was reached', () => {
  test('each limit has its own words with the numbers (Japanese and English)', () => {
    setLocale('ja')
    expect(limitTextOf({ error: 'limit_reached', limit: 'artifacts', max: 30, used: 30 })).toContain('30')
    expect(limitTextOf({ error: 'limit_reached', limit: 'members', max: 3, used: 3 })).toContain('メンバー')
    expect(limitTextOf({ error: 'limit_reached', limit: 'kind', kind: 'page' })).toContain('ページ')
    expect(limitTextOf({ error: 'limit_reached', limit: 'attachmentBytes', max: 1048576, used: 1048576 })).toContain(
      '1 MiB',
    )
    setLocale('en')
    expect(limitTextOf({ error: 'limit_reached', limit: 'publicLinks', max: 3, used: 3 })).toContain('3 public links')
    expect(limitTextOf({ error: 'limit_reached', limit: 'publicLinkKind', kind: 'page' })).toContain('pages')
    setLocale('ja')
  })

  test('TU-5: a new account hears until when the smaller number of public links applies', () => {
    const until = new Date(2026, 11, 27, 9, 30).getTime()
    const body = { error: 'limit_reached', limit: 'publicLinks', max: 1, used: 1, until }
    for (const locale of ['ja', 'en'] as const) {
      setLocale(locale)
      const text = limitTextOf(body)
      expect(text).toContain('27')
      expect(text).not.toBe(limitTextOf({ ...body, until: undefined }))
    }
    setLocale('ja')
  })

  test('members capped by the seats bought point to adding people in billing; other limits point to usage', () => {
    setLocale('ja')
    const seats = limitTextOf({ error: 'limit_reached', limit: 'members', max: 2, used: 2, seats: true })
    expect(seats).toContain('支払いと請求書')
    expect(seats).not.toContain('今の数と上限を確かめられます')
    expect(limitTextOf({ error: 'limit_reached', limit: 'members', max: 3, used: 3 })).toContain('今の数と上限')
    setLocale('en')
    expect(limitTextOf({ error: 'limit_reached', limit: 'members', max: 2, used: 2, seats: true })).toContain(
      'Payment and invoices',
    )
    setLocale('ja')
  })

  test('other answers are not limit answers', () => {
    expect(limitTextOf({ error: 'forbidden', message: 'no' })).toBeNull()
    expect(limitTextOf(null)).toBeNull()
    expect(limitText(new ApiError(403, 'forbidden'))).toBeNull()
    expect(
      limitText(new ApiError(403, 'limit_reached', { error: 'limit_reached', limit: 'artifacts', max: 1, used: 1 })),
    ).not.toBeNull()
  })
})

describe('the create menu shows the limit (TC-4 x TS-4)', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })
  test('making a sheet from the list, refused at the limit, says which limit and the numbers', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (path: string) => {
      calls.push(path)
      return new Response(
        JSON.stringify({ error: 'limit_reached', message: 'x', fix: 'y', limit: 'artifacts', max: 30, used: 30 }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof fetch
    setLocale('ja')
    const error = await listApi.create('sheet').catch((e: unknown) => e)
    expect(calls).toEqual(['/api/sheets'])
    expect(failureReason(error)).toBe(limitText(error) as string)
    expect(failureReason(error)).toContain('30')
  })

  test('making a page from the list, refused because pages cannot be created, names pages', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (path: string) => {
      calls.push(path)
      return new Response(
        JSON.stringify({ error: 'limit_reached', message: 'x', fix: 'y', limit: 'kind', kind: 'page' }),
        {
          status: 403,
          headers: { 'content-type': 'application/json' },
        },
      )
    }) as unknown as typeof fetch
    setLocale('ja')
    const error = await listApi.create('page').catch((e: unknown) => e)
    expect(calls).toEqual(['/api/pages'])
    expect(failureReason(error)).toContain('ページ')
  })
})
